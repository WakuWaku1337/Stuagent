/**
 * 最终回答缓存：以学习者、模型、角色、历史、问题与已发布文档版本集为键，缓存回答及其引用。
 */

import { createHash } from 'node:crypto';
import { db } from '../store.ts';
import { currentLearnerId } from '../learning/context.ts';
import type { Citation } from '../rag/service.ts';

const TTL_MS = Number(process.env.ANSWER_CACHE_TTL_MIN ?? 60) * 60_000;
const versionCache = new Map<string, string>();

/**
 * 当前学习者所有已发布文档的版本集哈希。
 * 资料发布/废弃/重建后版本集变化，旧回答缓存自然失效。
 * @param learnerId 学习者作用域。
 * @returns 版本集哈希；无已发布文档时返回固定值。
 */
export function documentVersionSet(learnerId = currentLearnerId()): string {
  const cached = versionCache.get(learnerId);
  if (cached) return cached;
  const rows = db
    .prepare(
      `SELECT document_id, version FROM documents
       WHERE learner_id = ? AND governance_status = 'published'
       ORDER BY document_id`,
    )
    .all(learnerId) as unknown as { document_id: string; version: number }[];
  const digest = rows.length
    ? createHash('sha256')
        .update(rows.map((row) => `${row.document_id}:${row.version ?? 1}`).join('\n'))
        .digest('hex')
        .slice(0, 24)
    : 'none';
  versionCache.set(learnerId, digest);
  return digest;
}

export interface CachedAnswer {
  answer: string;
  citations: Citation[];
}

/**
 * 读取未过期的最终回答缓存。
 * @param key 由学习者、模型、角色、历史和问题共同生成的键。
 * @returns 回答与引用；不存在或过期时返回 null。
 */
export function getAnswerCache(key: string): CachedAnswer | null {
  const row = db.prepare('SELECT answer, citations, created_at FROM answer_cache WHERE cache_key = ?').get(key) as
    | { answer: string; citations: string | null; created_at: number }
    | undefined;
  if (!row) return null;
  if (TTL_MS > 0 && Date.now() - row.created_at > TTL_MS) {
    db.prepare('DELETE FROM answer_cache WHERE cache_key = ?').run(key);
    return null;
  }
  let citations: Citation[] = [];
  try {
    const parsed = row.citations ? (JSON.parse(row.citations) as unknown) : [];
    if (Array.isArray(parsed)) citations = parsed as Citation[];
  } catch {
    citations = [];
  }
  return { answer: row.answer, citations };
}

/**
 * 写入最终回答缓存；TTL 关闭或回答为空时直接忽略。
 * @param key 缓存键。
 * @param answer 最终回答文本。
 * @param citations 回答引用的教材片段。
 */
export function putAnswerCache(key: string, answer: string, citations: Citation[]): void {
  if (TTL_MS <= 0 || !answer.trim()) return;
  db.prepare(
    `INSERT INTO answer_cache (cache_key, learner_id, answer, citations, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(cache_key) DO UPDATE SET answer = excluded.answer, citations = excluded.citations, created_at = excluded.created_at`,
  ).run(key, currentLearnerId(), answer, citations.length ? JSON.stringify(citations) : null, Date.now());
}

/**
 * 清除某个学习者的全部回答缓存，避免资料或设置变化后返回旧答案。
 * @param learnerId 目标学习者，默认当前上下文。
 */
export function invalidateAnswerCache(learnerId = currentLearnerId()): void {
  db.prepare('DELETE FROM answer_cache WHERE learner_id = ?').run(learnerId);
  versionCache.delete(learnerId);
}
