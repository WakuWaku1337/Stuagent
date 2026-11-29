/**
 * RAG 主服务：文档索引、混合检索、RRF 融合、精排和引用上下文构造。
 */

import { getChunkConflictInfo, getDocument, listChunks, markChunksIndexed, updateDocument } from '../store.ts';
import { latexToPlain, makeSnippet } from '../documents/math-text.ts';
import { embedTexts } from './embedding.ts';
import { collectionVersion, deleteBySource, hybridRecall, insertVectors, type SearchHit } from './milvus.ts';
import { getSemanticCache, invalidateRagCache, putSemanticCache } from './cache.ts';
import { rerank } from './rerank.ts';
import { invalidateAnswerCache } from '../chat/answer-cache.ts';
import { currentLearnerId } from '../learning/context.ts';
import {
  GOVERNANCE_AUTHORITY_BOOST,
  GOVERNANCE_RECENCY_BOOST,
  RAG_CANDIDATE_K,
  RAG_RECALL_LIMIT,
  RAG_TOP_K,
  RERANK_MIN_QUERY_CHARS,
} from '../config.ts';

export interface Citation {
  index: number;
  chunk_id: string;
  source_id: string;
  source_name: string;
  chapter: string;
  page: number;
  score: number;
  snippet: string;
  authority_tier?: number;
  version?: number;
  /** 冲突组 ID；存在时回答应提示多来源差异。 */
  conflict_group?: string;
  /** 冲突当前状态；open 表示尚未裁决。 */
  conflict_status?: 'open' | 'resolved';
  /** 完整切片原文，仅供服务端拼上下文；SSE/消息落库前会裁掉 */
  content?: string;
}

/**
 * 去掉仅服务端使用的完整原文，供 SSE、消息落库和公开检索接口使用。
 * @param citation 检索引用。
 * @returns 不含 content 的引用。
 */
export function publicCitation(citation: Citation): Citation {
  const { content: _content, ...rest } = citation;
  return rest;
}

/**
 * 把文档切片写入向量库：先删旧向量，再批量向量化、写入并更新索引状态；失败时回退为 parsed。
 * @param documentId 文档 ID。
 * @returns 已索引切片数。
 */
export async function indexDocument(documentId: string): Promise<number> {
  const doc = getDocument(documentId);
  if (!doc) throw new Error('文档不存在');
  if (doc.governance_status && doc.governance_status !== 'published') {
    throw new Error(`文档治理状态为 ${doc.governance_status}，未发布不能建向量`);
  }
  const chunks = listChunks(documentId).filter(
    (chunk) => (chunk.governance_status ?? 'active') === 'active' && !chunk.canonical_chunk_id,
  );
  if (chunks.length === 0) throw new Error('没有可灌库的切片');

  updateDocument(documentId, { status: 'indexing', error: null });
  try {
    await deleteBySource(documentId, doc.learner_id);
    const texts = chunks.map((c) => c.text_plain.trim() || latexToPlain(c.text));
    const vectors = await embedTexts(texts);
    if (vectors.length !== chunks.length) throw new Error(`向量数量不一致 ${vectors.length}/${chunks.length}`);
    await insertVectors(
      chunks.map((c, i) => ({
        chunk_id: c.chunk_id,
        text: c.text,
        text_plain: c.text_plain,
        dense: vectors[i],
        subject: doc.subject ?? '',
        source_id: documentId,
        source_name: doc.filename,
        chapter: c.chapter ?? '',
        page: c.page ?? 0,
        created_at: doc.created_at,
        grade: '',
        authority_tier: doc.authority_tier ?? 3,
        doc_version: doc.version ?? 1,
        role: c.role ?? 'content',
        governance_status: doc.governance_status ?? 'published',
        conflict_group: c.conflict_group ?? '',
        start_ms: c.start_ms ?? 0,
        end_ms: c.end_ms ?? 0,
      })),
      doc.learner_id,
    );
    markChunksIndexed(documentId);
    updateDocument(documentId, { status: 'indexed' });
    invalidateRagCache(doc.learner_id);
    invalidateAnswerCache(doc.learner_id);
    lastIndexAt.set(doc.learner_id, Date.now());
    return chunks.length;
  } catch (e) {
    updateDocument(documentId, { status: 'parsed', error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

const lastIndexAt = new Map<string, number>();

export interface RagResult {
  query: string;
  citations: Citation[];
  cached?: boolean;
}

/**
 * 执行 RAG 检索：向量化、语义缓存、混合召回、刚索引可见性补偿、精排降级和引用构造。
 * @param query 查询文本。
 * @param opts 返回条数、候选数、学科和是否跳过缓存。
 * @returns 查询及带引用的结果。
 */
export async function searchKnowledge(
  query: string,
  opts: { topK?: number; candidateK?: number; subject?: string; noCache?: boolean; includeAnswers?: boolean; grade?: string } = {},
): Promise<RagResult> {
  const topK = opts.topK ?? RAG_TOP_K;
  const candidateK = opts.candidateK ?? RAG_CANDIDATE_K;
  const [dense] = await embedTexts([query]);
  const cacheSubject = [opts.subject ?? '', opts.includeAnswers ? 'answers' : '', opts.grade ?? ''].filter(Boolean).join('|');
  const cached = opts.noCache ? null : getSemanticCache<RagResult>(dense, cacheSubject, topK);
  if (cached) return { ...cached, query, cached: true };
  let recalled = await hybridRecall(query, dense, RAG_RECALL_LIMIT, opts.subject, currentLearnerId(), {
    includeAnswers: opts.includeAnswers,
    grade: opts.grade,
  });
  if (recalled.length === 0) {
    const learnerId = currentLearnerId();
    const recent = lastIndexAt.get(learnerId) ?? 0;
    if (Date.now() - recent < 10_000) {
      // 已实现的降级路径：Milvus 新写入的切片可能短暂不可见，刚索引完的问题重查一次。
      // 这里是一次有上限的可见性补偿，不再叠加 withRetry，避免与 RAG_RETRY_MAX 形成重复重试。
      await new Promise((resolve) => setTimeout(resolve, 300));
      recalled = await hybridRecall(query, dense, RAG_RECALL_LIMIT, opts.subject, currentLearnerId(), {
        includeAnswers: opts.includeAnswers,
        grade: opts.grade,
      });
    }
  }
  if (recalled.length === 0) return { query, citations: [] };

  const candidates = recalled.slice(0, candidateK);
  const rerankMinChars = RERANK_MIN_QUERY_CHARS;
  let ordered: SearchHit[];
  if (candidates.length <= topK || query.trim().length < rerankMinChars) {
    // 简单短查询直接使用 RRF 粗排，省掉一次 Cross-Encoder 推理
    ordered = candidates.slice(0, topK);
  } else {
    try {
      const ranked = await rerank(query, candidates.map((c) => c.textPlain || latexToPlain(c.text)), Math.min(topK, candidates.length));
      const byIndex = new Map(ranked.map((r) => [r.index, r.score]));
      ordered = candidates
        .map((c, i) => ({ ...c, score: byIndex.get(i) ?? 0 }))
        .filter((c) => c.score > 0)
        .sort((a, b) => b.score - a.score);
      if (ordered.length === 0) ordered = candidates.slice(0, topK);
    } catch {
      // 已实现的降级路径：精排不可用时退化为 RRF 粗排结果。
      // rerank 自身的超时/重试由 rag/resilience.ts 负责，这里只保留最终降级，不重复重试。
      ordered = candidates.slice(0, topK);
    }
  }

  if (collectionVersion() === 'v3') {
    ordered = ordered
      .map((hit) => {
        const tier = Math.max(0, Math.min(3, hit.authorityTier ?? 3));
        const authorityBoost = (3 - tier) * GOVERNANCE_AUTHORITY_BOOST;
        const recentBoost = hit.createdAt && Date.now() - hit.createdAt < 180 * 24 * 3600_000 ? GOVERNANCE_RECENCY_BOOST : 0;
        return { ...hit, score: hit.score + authorityBoost + recentBoost };
      })
      .sort((a, b) => b.score - a.score);
  }
  ordered = selectDiverse(ordered, topK);
  const conflicts = getChunkConflictInfo(ordered.map((hit) => hit.chunk_id), currentLearnerId());
  ordered = ordered.map((hit) => {
    const info = conflicts.get(hit.chunk_id);
    return info ? { ...hit, conflictGroup: info.group, conflictStatus: info.status } : hit;
  });

  const result: RagResult = {
    query,
    citations: ordered.slice(0, topK).map((c, i) => ({
      index: i + 1,
      chunk_id: c.chunk_id,
      source_id: c.source_id,
      source_name: c.source_name,
      chapter: c.chapter,
      page: c.page,
      score: c.score,
      authority_tier: c.authorityTier,
      version: c.docVersion,
      conflict_group: c.conflictGroup || undefined,
      conflict_status: c.conflictStatus,
      snippet: makeSnippet(c.textPlain || latexToPlain(c.text), 160),
      content: c.text,
    })),
    cached: false,
  };
  if (!opts.noCache && result.citations.length > 0) putSemanticCache(dense, cacheSubject, topK, result);
  return result;
}

/** 每份文档最多取 2 个切片，避免同一页/同一文档刷屏。 */
function selectDiverse(hits: SearchHit[], topK: number): SearchHit[] {
  const out: SearchHit[] = [];
  const counts = new Map<string, number>();
  for (const hit of [...hits].sort((a, b) => b.score - a.score)) {
    const count = counts.get(hit.source_id) ?? 0;
    if (count >= 2) continue;
    counts.set(hit.source_id, count + 1);
    out.push(hit);
    if (out.length >= topK) break;
  }
  return out;
}

/**
 * 把引用片段拼接为带编号和来源的上下文，供模型回答时标注。
 * @param citations 检索引用。
 * @returns 上下文文本。
 */
export function buildCitationContext(citations: Citation[]): string {
  return citations
    .map((c) => {
      const source = `[${c.index}] 《${c.source_name}》${c.chapter ? ` · ${c.chapter}` : ''}${c.page ? ` · 第${c.page}页` : ''}`;
      const conflict = c.conflict_group
        ? `\n[冲突标记] 该引用存在${c.conflict_status === 'resolved' ? '已裁决' : '未决'}冲突，回答时说明不同来源的差异，不要把它当作唯一结论。`
        : '';
      return `${source}${conflict}\n${c.content ?? c.snippet}`;
    })
    .join('\n\n');
}