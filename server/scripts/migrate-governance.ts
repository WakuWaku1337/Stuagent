/**
 * RAG 治理迁移：回填 documents.content_hash/version/治理状态，以及 chunks 的内容哈希与 SimHash。
 *
 * 用法：
 *   npx tsx server/scripts/migrate-governance.ts          # 只统计
 *   npx tsx server/scripts/migrate-governance.ts --apply  # 写库
 */

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const envPath = resolve(import.meta.dirname, '..', '.env');
if (existsSync(envPath)) process.loadEnvFile(envPath);

const { db } = await import('../src/store.ts');
const { chunkContentHash, simhashHex } = await import('../src/documents/dedupe.ts');

const apply = process.argv.includes('--apply');

interface DocRow {
  document_id: string;
  learner_id: string;
  hash: string;
  content_hash: string | null;
  version: number | null;
  governance_status: string | null;
  authority_tier: number | null;
}

interface ChunkRow {
  chunk_id: string;
  text: string;
  text_plain: string | null;
  chapter: string | null;
  content_hash: string | null;
  simhash: string | null;
  role: string | null;
}

const docs = db
  .prepare('SELECT document_id, learner_id, hash, content_hash, version, governance_status, authority_tier FROM documents')
  .all() as unknown as DocRow[];
const chunks = db
  .prepare('SELECT chunk_id, text, text_plain, chapter, content_hash, simhash, role FROM chunks')
    .all() as unknown as ChunkRow[];

let docHashMissing = 0;
let docVersionMissing = 0;
let docStatusMissing = 0;
let chunkHashMissing = 0;
let chunkSimhashMissing = 0;
let chunkHeadingMissing = 0;
let chunkRoleMissing = 0;

const updateDoc = db.prepare(
  'UPDATE documents SET content_hash = ?, version = ?, governance_status = ?, authority_tier = ?, visibility = COALESCE(visibility, ?) WHERE document_id = ?',
);
const updateChunk = db.prepare(
  'UPDATE chunks SET content_hash = ?, simhash = ?, heading_path = COALESCE(heading_path, ?), role = COALESCE(role, ?) WHERE chunk_id = ?',
);

for (const doc of docs) {
  const contentHash =
    doc.content_hash ??
    (doc.hash.includes(':') ? doc.hash.slice(doc.hash.indexOf(':') + 1) : doc.hash);
  const version = doc.version ?? 1;
  const status = doc.governance_status ?? 'published';
  const authority = doc.authority_tier ?? 3;
  if (!doc.content_hash) docHashMissing += 1;
  if (!doc.version) docVersionMissing += 1;
  if (!doc.governance_status) docStatusMissing += 1;
  if (apply) updateDoc.run(contentHash, version, status, authority, 'private', doc.document_id);
}

for (const chunk of chunks) {
  const plain = (chunk.text_plain ?? chunk.text).trim();
  const contentHash = chunk.content_hash ?? chunkContentHash(plain);
  const simhash = chunk.simhash ?? simhashHex(plain);
  if (!chunk.content_hash) chunkHashMissing += 1;
  if (!chunk.simhash) chunkSimhashMissing += 1;
  if (!chunk.chapter) chunkHeadingMissing += 1;
  if (!chunk.role) chunkRoleMissing += 1;
  if (apply) updateChunk.run(contentHash, simhash, chunk.chapter ?? null, chunk.role ?? 'content', chunk.chunk_id);
}

console.log(
  JSON.stringify(
    {
      apply,
      documents: {
        total: docs.length,
        content_hash_missing: docHashMissing,
        version_missing: docVersionMissing,
        governance_status_missing: docStatusMissing,
      },
      chunks: {
        total: chunks.length,
        content_hash_missing: chunkHashMissing,
        simhash_missing: chunkSimhashMissing,
        heading_path_missing: chunkHeadingMissing,
        role_missing: chunkRoleMissing,
      },
    },
    null,
    2,
  ),
);
