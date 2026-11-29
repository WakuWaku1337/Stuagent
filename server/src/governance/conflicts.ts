/**
 * 增量冲突检测：候选召回 -> 数值规则先判 -> LLM 三分类判定 -> 落 conflicts。
 *
 * 原则：冲突不合并、不删除；只标注、保留证据，由管理端裁决。
 */

import { randomUUID } from 'node:crypto';
import {
  db,
  getDocument,
  insertGovernanceEvent,
  listChunks,
  updateChunk,
  type ChunkRow,
  type DocumentRow,
} from '../store.ts';
import { currentLearnerId } from '../learning/context.ts';
import { chatJson } from '../learning/llm.ts';
import { GOVERNANCE_CONFLICT_MAX_PAIRS, governanceConflictEnabled } from '../config.ts';

export type ConflictType = 'numeric' | 'definition' | 'answer' | 'edition' | 'other';
export type ConflictSeverity = 'high' | 'medium' | 'low';

export interface ConflictRow {
  conflict_id: string;
  learner_id: string;
  chunk_a: string;
  chunk_b: string;
  document_a: string;
  document_b: string;
  conflict_type: ConflictType;
  severity: ConflictSeverity;
  scope_key: string | null;
  evidence_a: string | null;
  evidence_b: string | null;
  judge_model: string | null;
  judge_confidence: number | null;
  status: string;
  resolution: string | null;
  preferred_chunk_id: string | null;
  resolved_by: string | null;
  resolved_at: number | null;
  created_at: number;
}

interface CandidatePair {
  a: ChunkRow;
  b: ChunkRow;
  scope: string;
}

interface JudgeConflict {
  a: number;
  b: number;
  type?: ConflictType;
  severity?: ConflictSeverity;
  reason?: string;
  preferred?: 'a' | 'b' | 'none';
  confidence?: number;
}

const TYPE_VALUES: ConflictType[] = ['numeric', 'definition', 'answer', 'edition', 'other'];
const SEVERITY_VALUES: ConflictSeverity[] = ['high', 'medium', 'low'];

function tokenSet(text: string): Set<string> {
  const normalized = text.normalize('NFKC').toLowerCase();
  const words = normalized.match(/[\u4e00-\u9fff]{1,2}|[a-z0-9_]+/g) ?? [];
  return new Set(words);
}

function overlapScore(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let common = 0;
  for (const token of a) if (b.has(token)) common += 1;
  return common / Math.sqrt(a.size * b.size);
}

function numericValues(text: string): string[] {
  return text.match(/-?\d+(?:\.\d+)?\s*(?:%|℃|°C|mol|kg|g|mg|m|cm|mm|km|s|min|h|N|V|A|Ω|欧|伏|安)?/g) ?? [];
}

function numericConflict(a: ChunkRow, b: ChunkRow): boolean {
  if ((a.chapter ?? '').trim() !== (b.chapter ?? '').trim()) return false;
  const left = numericValues(a.text_plain || a.text);
  const right = numericValues(b.text_plain || b.text);
  if (left.length === 0 || right.length === 0 || left.length > 6 || right.length > 6) return false;
  return left.some((value) => !right.includes(value)) || right.some((value) => !left.includes(value));
}

/** 召回同一学习者、同一学科、排除答案角色的候选切片，按词重叠取 top-N。 */
function candidatePairs(documentId: string, chunks: ChunkRow[], doc: DocumentRow): CandidatePair[] {
  if (!doc.subject) return [];
  const conditions = [
    'd.learner_id = ?',
    'd.governance_status = ?',
    'd.subject = ?',
    'c.document_id <> ?',
    "c.governance_status = 'active'",
    "c.role <> 'answer'",
  ];
  const values: (string | number)[] = [doc.learner_id, 'published', doc.subject, documentId];
  const rows = db
    .prepare(
      `SELECT c.* FROM chunks c JOIN documents d ON d.document_id = c.document_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY c.rowid DESC LIMIT 3000`,
    )
    .all(...values) as unknown as ChunkRow[];

  const pairs: CandidatePair[] = [];
  const seen = new Set<string>();
  for (const chunk of chunks) {
    const chunkTokens = tokenSet(chunk.text_plain || chunk.text);
    const ranked = rows
      .map((candidate) => {
        const score =
          overlapScore(chunkTokens, tokenSet(candidate.text_plain || candidate.text)) +
          ((chunk.chapter ?? '').trim() === (candidate.chapter ?? '').trim() ? 0.25 : 0);
        return { candidate, score };
      })
      .filter((item) => item.score >= 0.18)
      .sort((a, b) => b.score - a.score)
      .slice(0, 10);
    for (const { candidate } of ranked) {
      const key = [chunk.chunk_id, candidate.chunk_id].sort().join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push({ a: chunk, b: candidate, scope: chunk.chapter || candidate.chapter || '' });
      if (pairs.length >= GOVERNANCE_CONFLICT_MAX_PAIRS) return pairs;
    }
  }
  return pairs;
}

function normalizeType(value: string | undefined): ConflictType {
  return TYPE_VALUES.includes(value as ConflictType) ? (value as ConflictType) : 'other';
}

function normalizeSeverity(value: string | undefined): ConflictSeverity {
  return SEVERITY_VALUES.includes(value as ConflictSeverity) ? (value as ConflictSeverity) : 'medium';
}

/**
 * 将 LLM 的候选相对编号映射为真实切片 ID，避免 chunk_a/chunk_b 排序后错位。
 * @param chunkA 候选对第一片的 chunk_id。
 * @param chunkB 候选对第二片的 chunk_id。
 * @param preferred LLM 给出的偏好。
 * @returns 偏好切片 ID；无偏好返回 null。
 */
export function preferredConflictChunk(
  chunkA: string,
  chunkB: string,
  preferred?: 'a' | 'b' | 'none',
): string | null {
  return preferred === 'a' ? chunkA : preferred === 'b' ? chunkB : null;
}

function storeConflict(pair: CandidatePair, input: {
  type: ConflictType;
  severity: ConflictSeverity;
  reason?: string;
  preferred?: 'a' | 'b' | 'none';
  confidence?: number;
  judgeModel?: string;
}, learnerId = currentLearnerId()): string {
  const [chunkA, chunkB] = [pair.a.chunk_id, pair.b.chunk_id].sort();
  const docA = chunkA === pair.a.chunk_id ? pair.a.document_id : pair.b.document_id;
  const docB = chunkB === pair.b.chunk_id ? pair.b.document_id : pair.a.document_id;
  const existing = db
    .prepare('SELECT conflict_id FROM conflicts WHERE chunk_a = ? AND chunk_b = ? AND conflict_type = ?')
    .get(chunkA, chunkB, input.type) as unknown as { conflict_id: string } | undefined;
  if (existing) return existing.conflict_id;

  const conflictId = randomUUID();
  const preferredChunk = preferredConflictChunk(pair.a.chunk_id, pair.b.chunk_id, input.preferred);
  db.prepare(
    `INSERT INTO conflicts (conflict_id, learner_id, chunk_a, chunk_b, document_a, document_b, conflict_type,
       severity, scope_key, evidence_a, evidence_b, judge_model, judge_confidence, status, resolution,
       preferred_chunk_id, resolved_by, resolved_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, NULL, NULL, ?)`,
  ).run(
    conflictId,
    learnerId,
    chunkA,
    chunkB,
    docA,
    docB,
    input.type,
    input.severity,
    pair.scope || null,
    pair.a.text.slice(0, 500),
    pair.b.text.slice(0, 500),
    input.judgeModel ?? null,
    input.confidence ?? null,
    input.reason ?? null,
    preferredChunk,
    Date.now(),
  );
  updateChunk(chunkA, { conflict_group: conflictId });
  updateChunk(chunkB, { conflict_group: conflictId });
  insertGovernanceEvent({
    learner_id: learnerId,
    document_id: pair.a.document_id,
    chunk_id: chunkA,
    action: 'conflict_detected',
    actor: 'system',
    detail: JSON.stringify({ conflict_id: conflictId, type: input.type, severity: input.severity }),
  });
  return conflictId;
}

async function judgePairs(pairs: CandidatePair[]): Promise<JudgeConflict[]> {
  if (pairs.length === 0) return [];
  const payload = pairs.map((pair, index) => ({
    index,
    scope: pair.scope,
    a: pair.a.text.slice(0, 700),
    b: pair.b.text.slice(0, 700),
  }));
  const result = await chatJson<{ conflicts?: JudgeConflict[] }>(
    [
      {
        role: 'system',
        content:
          '你是教材内容冲突审核员。判断两组片段是否在同一知识点/同一题干下给出互不相容的事实。' +
          '只输出 JSON：{"conflicts":[{"a":序号,"b":序号,"type":"numeric|definition|answer|edition|other",' +
          '"severity":"high|medium|low","reason":"一句话","preferred":"a|b|none","confidence":0到1}]}。' +
          '不是冲突就不要输出；版本差异、不同题型、不同条件不算冲突；答案片段不参与。',
      },
      { role: 'user', content: JSON.stringify(payload) },
    ],
    { scenario: 'analysis', temperature: 0 },
  );
  return (result.conflicts ?? []).filter(
    (item) => Number.isInteger(item.a) && Number.isInteger(item.b) && item.a >= 0 && item.b >= 0 && item.a < pairs.length && item.b < pairs.length,
  );
}

/**
 * 对单份文档做增量冲突检测；只处理新增/变更文档，不重跑历史文档。
 * @param documentId 文档 ID。
 * @returns 候选对数、落库冲突数与新增冲突 ID。
 */
export async function detectDocumentConflicts(documentId: string): Promise<{
  pairs: number;
  created: number;
  conflict_ids: string[];
}> {
  if (!governanceConflictEnabled()) return { pairs: 0, created: 0, conflict_ids: [] };
  const doc = getDocument(documentId);
  if (!doc) throw new Error('文档不存在');
  if (doc.governance_status && doc.governance_status !== 'published') {
    return { pairs: 0, created: 0, conflict_ids: [] };
  }
  const chunks = listChunks(documentId)
    .filter((chunk) => (chunk.governance_status ?? 'active') === 'active' && (chunk.role ?? 'content') !== 'answer')
    .slice(0, 60);
  if (chunks.length === 0) return { pairs: 0, created: 0, conflict_ids: [] };

  const pairs = candidatePairs(documentId, chunks, doc);
  const conflictIds: string[] = [];
  const llmPairs: CandidatePair[] = [];

  for (const pair of pairs) {
    if (numericConflict(pair.a, pair.b)) {
      conflictIds.push(
        storeConflict(pair, {
          type: 'numeric',
          severity: 'high',
          reason: '同章节数值不一致（规则判定）',
          preferred: 'none',
        }, doc.learner_id),
      );
    } else {
      llmPairs.push(pair);
    }
  }

  for (let offset = 0; offset < llmPairs.length; offset += 8) {
    const batch = llmPairs.slice(offset, offset + 8);
    try {
      const judged = await judgePairs(batch);
      for (const item of judged) {
        const pair = batch[item.a];
        if (!pair || item.a === item.b) continue;
        conflictIds.push(
          storeConflict(pair, {
            type: normalizeType(item.type),
            severity: normalizeSeverity(item.severity),
            reason: item.reason,
            preferred: item.preferred,
            confidence: typeof item.confidence === 'number' ? Math.max(0, Math.min(1, item.confidence)) : undefined,
            judgeModel: 'analysis',
          }, doc.learner_id),
        );
      }
    } catch (error) {
      insertGovernanceEvent({
        learner_id: doc.learner_id,
        document_id: documentId,
        action: 'conflict_llm_skipped',
        actor: 'system',
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const unique = [...new Set(conflictIds)];
  insertGovernanceEvent({
    learner_id: doc.learner_id,
    document_id: documentId,
    action: 'conflict_scan',
    actor: 'system',
    detail: JSON.stringify({ pairs: pairs.length, created: unique.length }),
  });
  return { pairs: pairs.length, created: unique.length, conflict_ids: unique };
}

/**
 * 查询冲突列表。
 * @param status 状态，默认 open。
 * @param learnerId 学习者作用域。
 * @returns 冲突列表。
 */
export function listConflicts(status = 'open', learnerId = currentLearnerId()): ConflictRow[] {
  return db
    .prepare('SELECT * FROM conflicts WHERE learner_id = ? AND status = ? ORDER BY created_at DESC')
    .all(learnerId, status) as unknown as ConflictRow[];
}

/**
 * 裁决冲突：只改 status/preferred，不删除任何切片。
 * @param conflictId 冲突 ID。
 * @param input 裁决结果与操作者。
 * @returns 更新后的冲突行。
 */
export function resolveConflict(
  conflictId: string,
  input: { resolution: string; preferred_chunk_id?: string | null; resolved_by?: string },
  learnerId = currentLearnerId(),
): ConflictRow | undefined {
  const conflict = db
    .prepare('SELECT * FROM conflicts WHERE conflict_id = ? AND learner_id = ?')
    .get(conflictId, learnerId) as unknown as ConflictRow | undefined;
  if (!conflict) return undefined;
  const preferred = input.preferred_chunk_id === conflict.chunk_a || input.preferred_chunk_id === conflict.chunk_b
    ? input.preferred_chunk_id
    : null;
  db.prepare(
    `UPDATE conflicts SET status = 'resolved', resolution = ?, preferred_chunk_id = ?, resolved_by = ?, resolved_at = ?
     WHERE conflict_id = ?`,
  ).run(input.resolution, preferred, input.resolved_by ?? 'admin', Date.now(), conflictId);
  insertGovernanceEvent({
    learner_id: learnerId,
    document_id: conflict.document_a,
    chunk_id: preferred ?? conflict.chunk_a,
    action: 'conflict_resolved',
    actor: input.resolved_by ?? 'admin',
    detail: JSON.stringify({ conflict_id: conflictId, resolution: input.resolution, preferred }),
  });
  return db.prepare('SELECT * FROM conflicts WHERE conflict_id = ?').get(conflictId) as unknown as ConflictRow;
}
