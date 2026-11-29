/**
 * 文档治理结果落库：切片写入（含哈希/去重指针）与质量评分事件。
 *
 * 上传、重解析、OCR 重建共用这一层，避免三条路径的质量逻辑分叉。
 */

import {
  db,
  insertChunks,
  insertGovernanceEvent,
  insertQualityEvent,
  updateDocument,
  type DocumentRow,
  type OcrPageRow,
} from '../store.ts';
import { chunkContentHash, findDuplicateChunk, simhashHex } from './dedupe.ts';
import { scoreDocument, type QualityAction } from './quality.ts';
import { governanceQualityGateEnabled } from '../config.ts';
import type { ChunkDraft } from './chunker.ts';

function folderOf(sourcePath: string): string {
  const parts = sourcePath.split('/').filter(Boolean);
  parts.pop();
  return parts.join(' / ');
}

/** 把来源目录拼到章节前，保留资料库层级。 */
export function chapterWithFolder(chapter: string | undefined, sourcePath: string): string | null {
  const folder = folderOf(sourcePath);
  if (!folder) return chapter || null;
  return chapter ? `${folder} / ${chapter}` : folder;
}

/** 把切片写入 chunks 表，补内容哈希、SimHash、角色与去重指针。 */
export function insertDrafts(
  documentId: string,
  drafts: ChunkDraft[],
  sourcePath: string,
  doc: DocumentRow,
): { duplicates: number } {
  db.prepare('DELETE FROM chunks WHERE document_id = ?').run(documentId);
  let duplicates = 0;
  insertChunks(
    drafts.map((draft, index) => {
      const plain = draft.text_plain || draft.text;
      const contentHash = chunkContentHash(plain);
      const duplicate = findDuplicateChunk({
        text: plain,
        edition: doc.edition,
        subject: doc.subject,
        learnerId: doc.learner_id,
      });
      if (duplicate) duplicates += 1;
      return {
        chunk_id: `${documentId}-${String(index + 1).padStart(4, '0')}`,
        document_id: documentId,
        seq: index + 1,
        text: draft.text,
        text_plain: draft.text_plain,
        chapter: chapterWithFolder(draft.chapter, sourcePath),
        page: draft.page ?? null,
        char_count: draft.text.length,
        content_hash: contentHash,
        heading_path: chapterWithFolder(draft.headingPath ?? draft.chapter, sourcePath),
        bbox: draft.bbox ?? null,
        role: draft.role ?? 'content',
        start_ms: draft.start_ms ?? null,
        end_ms: draft.end_ms ?? null,
        canonical_chunk_id: duplicate?.canonicalChunkId ?? null,
        governance_status: duplicate ? 'duplicate' : 'active',
        simhash: simhashHex(plain),
      };
    }),
  );
  return { duplicates };
}

/** 把质量评分写入文档、质量事件和治理审计；返回最终动作。 */
export function persistQuality(
  documentId: string,
  doc: DocumentRow,
  drafts: ChunkDraft[],
  ocrPages: OcrPageRow[] = [],
  stage = 'ingest',
): { action: QualityAction; score: number } {
  const result = scoreDocument({
    chunks: drafts,
    ocrPages,
    metadata: {
      subject: doc.subject,
      edition: doc.edition,
      sourcePath: doc.source_path,
      authorityTier: doc.authority_tier,
    },
  });
  const action = governanceQualityGateEnabled() ? result.action : 'pass';
  const governanceStatus = action === 'pass' ? 'published' : action === 'review' ? 'draft' : 'quarantined';
  updateDocument(documentId, {
    quality_score: result.score,
    governance_status: governanceStatus,
  });
  for (const metric of result.metrics) {
    insertQualityEvent({
      learner_id: doc.learner_id,
      document_id: documentId,
      stage,
      metric: metric.metric,
      value: metric.value,
      threshold: metric.threshold ?? null,
      action: metric.action,
      detail: metric.detail ?? null,
    });
  }
  insertGovernanceEvent({
    learner_id: doc.learner_id,
    document_id: documentId,
    action: 'quality_gate',
    actor: 'system',
    detail: JSON.stringify({ stage, score: result.score, action, problems: result.problems }),
  });
  return { action, score: result.score };
}

/** 把质量动作映射为上传/重解析对外的处理状态。 */
export function qualityStatus(action: QualityAction): string {
  return action === 'pass' ? 'parsed' : action === 'review' ? 'review' : 'quarantined';
}
