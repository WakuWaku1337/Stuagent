/**
 * RAG 语义缓存：缓存检索结果，并在文档或账号数据变化时失效。
 */

import { currentLearnerId } from '../learning/context.ts';

interface CacheEntry {
  vector: number[];
  subject: string | null;
  topK: number;
  result: unknown;
  created_at: number;
}

const TTL_MS = Number(process.env.RAG_CACHE_TTL_MIN ?? 10) * 60_000;
const MAX_ENTRIES = Number(process.env.RAG_CACHE_MAX ?? 80);
const THRESHOLD = Number(process.env.RAG_CACHE_THRESHOLD ?? 0.96);
const stores = new Map<string, CacheEntry[]>();

function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na > 0 && nb > 0 ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * 按查询向量相似度读取 RAG 语义缓存。
 * @param vector 查询向量。
 * @param subject 学科过滤。
 * @param topK 结果条数。
 * @param learnerId 账号作用域。
 * @returns 缓存结果或 null。
 */
export function getSemanticCache<T>(
  vector: number[],
  subject: string | undefined,
  topK: number,
  learnerId = currentLearnerId(),
): T | null {
  const entries = stores.get(learnerId);
  if (!entries?.length) return null;
  const now = Date.now();
  let best: { score: number; entry: CacheEntry } | null = null;
  for (const entry of entries) {
    if (TTL_MS > 0 && now - entry.created_at > TTL_MS) continue;
    if ((entry.subject ?? undefined) !== subject || entry.topK !== topK) continue;
    const score = cosine(vector, entry.vector);
    if (score >= THRESHOLD && (!best || score > best.score)) best = { score, entry };
  }
  return best ? (best.entry.result as T) : null;
}

/**
 * 写入查询向量与检索结果，并按容量淘汰旧项。
 * @param vector 查询向量。
 * @param subject 学科。
 * @param topK 条数。
 * @param result 检索结果。
 * @param learnerId 账号作用域。
 */
export function putSemanticCache<T>(
  vector: number[],
  subject: string | undefined,
  topK: number,
  result: T,
  learnerId = currentLearnerId(),
): void {
  if (THRESHOLD >= 1) return;
  let entries = stores.get(learnerId);
  if (!entries) {
    entries = [];
    stores.set(learnerId, entries);
  }
  entries.push({ vector, subject: subject ?? null, topK, result, created_at: Date.now() });
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
}

/**
 * 清空指定学习者的 RAG 语义缓存。
 * @param learnerId 账号作用域。
 */
export function invalidateRagCache(learnerId = currentLearnerId()): void {
  stores.delete(learnerId);
}
