/**
 * chunk 去重：精确内容哈希 + 64 位 SimHash 近似去重。
 *
 * 同教材版本内才允许判重；跨版本的同名知识点保留，交给冲突检测处理。
 */

import { createHash } from 'node:crypto';
import { db, findChunkByContentHash, type ChunkRow } from '../store.ts';
import { currentLearnerId } from '../learning/context.ts';

export interface DuplicateHit {
  chunkId: string;
  kind: 'exact' | 'near';
  distance?: number;
  canonicalChunkId: string;
}

/** 对切片正文做空白与全半角归一化后取 sha256。 */
export function chunkContentHash(text: string): string {
  const normalized = text
    .normalize('NFKC')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return createHash('sha256').update(normalized).digest('hex');
}

function fnv1a64(value: string): bigint {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= BigInt(value.charCodeAt(i));
    hash = BigInt.asUintN(64, hash * prime);
  }
  return hash;
}

function tokens(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\u4e00-\u9fff]|[a-z0-9_]+/g) ?? [];
}

/** 64 位 SimHash；中文按单字、英文/数字按词。 */
export function simhash64(text: string): bigint {
  const weights = new Array<number>(64).fill(0);
  for (const token of tokens(text)) {
    const hash = fnv1a64(token);
    for (let bit = 0; bit < 64; bit += 1) {
      const set = (hash >> BigInt(bit)) & 1n;
      weights[bit] += set === 1n ? 1 : -1;
    }
  }
  let result = 0n;
  for (let bit = 0; bit < 64; bit += 1) {
    if (weights[bit] > 0) result |= 1n << BigInt(bit);
  }
  return result;
}

export function simhashHex(text: string): string {
  return simhash64(text).toString(16).padStart(16, '0');
}

export function hamming64(a: bigint, b: bigint): number {
  let value = a ^ b;
  let count = 0;
  while (value > 0n) {
    count += Number(value & 1n);
    value >>= 1n;
  }
  return count;
}

/**
 * 查找重复切片。
 * @param input 切片正文、所属文档的教材版本与学科。
 * @returns 命中则返回已有切片 ID；未命中返回 null。
 */
export function findDuplicateChunk(input: {
  text: string;
  edition?: string | null;
  subject?: string | null;
  learnerId?: string;
}): DuplicateHit | null {
  const learnerId = input.learnerId ?? currentLearnerId();
  const edition = input.edition?.trim() || null;
  const subject = input.subject?.trim() || null;
  const contentHash = chunkContentHash(input.text);
  const exact = findChunkByContentHash(contentHash, learnerId, { subject, edition });
  if (exact) {
    return { chunkId: exact.chunk_id, kind: 'exact', distance: 0, canonicalChunkId: exact.canonical_chunk_id ?? exact.chunk_id };
  }
  if (input.text.trim().length < 40) return null;

  const simhash = simhash64(input.text);
  const conditions = ["c.governance_status = 'active'", "c.simhash IS NOT NULL", 'd.learner_id = ?'];
  const values: (string | number)[] = [learnerId];
  conditions.push(edition ? 'd.edition = ?' : 'd.edition IS NULL');
  if (edition) values.push(edition);
  conditions.push(subject ? 'd.subject = ?' : 'd.subject IS NULL');
  if (subject) values.push(subject);
  const rows = db
    .prepare(
      `SELECT c.chunk_id, c.simhash, c.canonical_chunk_id FROM chunks c
       JOIN documents d ON d.document_id = c.document_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY c.rowid DESC LIMIT 2000`,
    )
    .all(...values) as unknown as Pick<ChunkRow, 'chunk_id' | 'simhash' | 'canonical_chunk_id'>[];

  let best: { chunkId: string; distance: number; canonical: string } | null = null;
  for (const row of rows) {
    if (!row.simhash) continue;
    let existing: bigint;
    try {
      existing = BigInt(`0x${row.simhash}`);
    } catch {
      continue;
    }
    const distance = hamming64(simhash, existing);
    if (distance <= 3 && (!best || distance < best.distance)) {
      best = { chunkId: row.chunk_id, distance, canonical: row.canonical_chunk_id ?? row.chunk_id };
    }
  }
  return best ? { chunkId: best.chunkId, kind: 'near', distance: best.distance, canonicalChunkId: best.canonical } : null;
}
