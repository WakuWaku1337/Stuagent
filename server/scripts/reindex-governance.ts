/**
 * RAG 治理向量重建：把已发布文档按当前 collection 版本重新灌库。
 *
 * 默认 dry-run；`--apply` 写向量。切换 `RAG_COLLECTION_VERSION=v3` 后先用本脚本预热，
 * 再重启应用，避免新 collection 为空导致检索短暂不可用。
 *
 * 用法：
 *   node --import jiti/register scripts/reindex-governance.ts
 *   node --import jiti/register scripts/reindex-governance.ts --apply
 *   node --import jiti/register scripts/reindex-governance.ts --apply --learner default
 */

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const envPath = resolve(import.meta.dirname, '..', '.env');
if (existsSync(envPath)) process.loadEnvFile(envPath);

const { db } = await import('../src/store.ts');
const { runWithLearner } = await import('../src/learning/context.ts');
const { indexDocument } = await import('../src/rag/service.ts');
const { collectionVersion } = await import('../src/rag/milvus.ts');

const apply = process.argv.includes('--apply');
const learnerIndex = process.argv.indexOf('--learner');
const learner = learnerIndex >= 0 ? process.argv[learnerIndex + 1] : undefined;

const docs = (
  learner
    ? db
        .prepare(
          `SELECT document_id, filename, learner_id FROM documents
           WHERE governance_status = 'published' AND learner_id = ?
           ORDER BY created_at ASC`,
        )
        .all(learner)
    : db
        .prepare(
          `SELECT document_id, filename, learner_id FROM documents
           WHERE governance_status = 'published'
           ORDER BY created_at ASC`,
        )
        .all()
) as unknown as { document_id: string; filename: string; learner_id: string }[];

console.log(`collection=${collectionVersion()} published_docs=${docs.length} apply=${apply ? 'yes' : 'no'}`);
if (!apply || docs.length === 0) {
  console.log('dry-run：未写向量。加 --apply 执行重建。');
  process.exit(0);
}

let ok = 0;
let failed = 0;
for (const doc of docs) {
  try {
    const count = await runWithLearner(
      { learnerId: doc.learner_id, userId: doc.learner_id, role: 'user' },
      () => indexDocument(doc.document_id),
    );
    ok += 1;
    console.log(`PASS ${doc.document_id} ${doc.filename} chunks=${count}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${doc.document_id} ${doc.filename}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

console.log(`\nreindex done: ${ok} OK / ${failed} FAILED`);
if (failed > 0) process.exit(1);
