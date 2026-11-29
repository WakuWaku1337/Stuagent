/**
 * RAG 治理自检：表结构、清洗规则、质量门、SimHash 与 Milvus v3 开关。
 *
 * 用法：node --import jiti/register scripts/check-governance.ts
 */

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const envPath = resolve(import.meta.dirname, '..', '.env');
if (existsSync(envPath)) process.loadEnvFile(envPath);

const { db } = await import('../src/store.ts');
const { cleanBlocks } = await import('../src/documents/clean.ts');
const { scoreDocument } = await import('../src/documents/quality.ts');
const { simhash64, hamming64, chunkContentHash } = await import('../src/documents/dedupe.ts');
const { collectionVersion } = await import('../src/rag/milvus.ts');
const { preferredConflictChunk } = await import('../src/governance/conflicts.ts');

let failed = 0;

function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`PASS ${name}`);
  } else {
    failed += 1;
    console.error(`FAIL ${name}${detail ? `: ${detail}` : ''}`);
  }
}

function tableExists(name: string): boolean {
  return Boolean(
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as unknown as
      | { name: string }
      | undefined),
  );
}

function columnExists(table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[];
  return cols.some((item) => item.name === column);
}

check('documents governance columns', ['content_hash', 'version', 'authority_tier', 'governance_status', 'quality_score', 'supersedes'].every((column) => columnExists('documents', column)));
check('chunks governance columns', ['content_hash', 'role', 'simhash', 'canonical_chunk_id', 'governance_status', 'conflict_group'].every((column) => columnExists('chunks', column)));
check('governance tables', ['conflicts', 'quality_events', 'governance_events', 'source_rules', 'term_aliases'].every(tableExists));

const cleanResult = cleanBlocks(
  [
    { text: '第 1 页\n第一章 集合\n这是正文第一段，讲集合的定义。', chapter: '第一章 集合', page: 1 },
    { text: '第 2 页\n第一章 集合\n这是正文第二段，讲集合的运算。', chapter: '第一章 集合', page: 2 },
    { text: '第 3 页\n第一章 集合\n这是正文第三段，讲集合的应用。', chapter: '第一章 集合', page: 3 },
  ],
  { sourcePath: '数学/必修一.pdf' },
);
check('clean removes page numbers', cleanResult.blocks.every((block) => !/第\s*\d+\s*页/.test(block.text)));
check('clean removes repeated header', cleanResult.blocks.every((block) => !block.text.includes('第一章 集合\n第')));

const goodChunks = Array.from({ length: 10 }, (_, index) => ({
  text: `第${index + 1}节 知识点${index}：` + Array.from({ length: 580 }, (_, i) => String.fromCharCode(0x4e00 + index * 600 + i)).join(''),
  text_plain: `第${index + 1}节 知识点${index}：` + Array.from({ length: 580 }, (_, i) => String.fromCharCode(0x4e00 + index * 600 + i)).join(''),
  chapter: `第${index + 1}节`,
}));
const goodQuality = scoreDocument({
  chunks: goodChunks,
  metadata: { subject: '数学', edition: '人教版 2024', sourcePath: '数学/必修一.pdf', authorityTier: 0 },
});
check('quality good document passes', goodQuality.action === 'pass' && goodQuality.score >= 80, `${goodQuality.score}/${goodQuality.action}`);

const badQuality = scoreDocument({
  chunks: [{ text: '�'.repeat(600), text_plain: '�'.repeat(600), chapter: '' }],
  metadata: {},
});
check('quality garbled document quarantines', badQuality.action === 'quarantine', `${badQuality.score}/${badQuality.action}`);

const hashA = chunkContentHash('集合的定义：某些指定的对象集在一起。');
const hashB = chunkContentHash('  集合的定义：某些指定的对象集在一起。 ');
check('chunk hash ignores whitespace', hashA === hashB);
const simA = simhash64('集合的定义：某些指定的对象集在一起，称为集合。');
const simB = simhash64('集合的定义：某些指定的对象集在一起，称为集合！');
check('simhash near duplicate <= 3', hamming64(simA, simB) <= 3, `distance=${hamming64(simA, simB)}`);

const { buildCitationContext } = await import('../src/rag/service.ts');
check(
  'conflict preferred maps to pair order',
  preferredConflictChunk('pair-a', 'pair-b', 'a') === 'pair-a' &&
    preferredConflictChunk('pair-a', 'pair-b', 'b') === 'pair-b' &&
    preferredConflictChunk('pair-a', 'pair-b', 'none') === null,
);
const conflictContext = buildCitationContext([
  {
    index: 1,
    chunk_id: 'chunk-1',
    source_id: 'doc-1',
    source_name: '数学必修一',
    chapter: '第一章',
    page: 3,
    score: 0.8,
    snippet: '示例片段',
    conflict_group: 'conflict-1',
    conflict_status: 'open',
  },
]);
check('conflict context marks citation', conflictContext.includes('[冲突标记]') && conflictContext.includes('未决'));

const previous = process.env.RAG_COLLECTION_VERSION;
process.env.RAG_COLLECTION_VERSION = 'v3';
check('milvus collection supports v3', collectionVersion() === 'v3');
if (previous === undefined) delete process.env.RAG_COLLECTION_VERSION;
else process.env.RAG_COLLECTION_VERSION = previous;

const missingDocs = db.prepare(
  "SELECT COUNT(*) AS count FROM documents WHERE content_hash IS NULL OR governance_status IS NULL",
).get() as unknown as { count: number };
const missingChunks = db.prepare(
  "SELECT COUNT(*) AS count FROM chunks WHERE content_hash IS NULL OR simhash IS NULL",
).get() as unknown as { count: number };
check('legacy documents backfilled', missingDocs.count === 0, `missing=${missingDocs.count}`);
check('legacy chunks backfilled', missingChunks.count === 0, `missing=${missingChunks.count}`);

if (failed > 0) {
  console.error(`\n${failed} FAILED`);
  process.exit(1);
}
console.log('\nALL PASS');
