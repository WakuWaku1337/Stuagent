/**
 * 迁移脚本：按新的公式感知切片重建 chunks，并重建 v2 向量索引。
 * 默认 dry-run；只有 --apply 才写 SQLite 和 Milvus。
 *
 * 用法（在 server/ 目录下）：
 *   node --import jiti/register scripts/migrate-chunks-math.ts
 *   node --import jiti/register scripts/migrate-chunks-math.ts --apply --version v2 --report ../migration-report.json
 *   node --import jiti/register scripts/migrate-chunks-math.ts --doc <document_id> --apply
 *   node --import jiti/register scripts/migrate-chunks-math.ts --learner <learner_id> --apply
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { DocumentRow } from '../src/store.ts';

const envPath = resolve(import.meta.dirname, '..', '.env');
if (existsSync(envPath)) process.loadEnvFile(envPath);

interface ReportRow {
  document_id: string;
  learner_id: string;
  filename: string;
  route: 'ocr' | 'file' | 'skip';
  old_chunks: number;
  new_chunks: number;
  avg_len: number;
  broken_before: number;
  broken_after: number;
  font_garbage: number;
  plain_empty: number;
  indexed: boolean;
  duration_ms: number;
  error: string | null;
}

function argValue(name: string): string | undefined {
  const inline = process.argv.find((arg) => arg.startsWith(`${name}=`));
  if (inline) return inline.slice(name.length + 1);
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const apply = process.argv.includes('--apply');
const skipIndex = process.argv.includes('--skip-index');
const all = process.argv.includes('--all');
const onlyDoc = argValue('--doc');
const onlyLearner = argValue('--learner');
const version = (argValue('--version') ?? 'v2').toLowerCase();
const reportPath = argValue('--report');

if (!['v1', 'v2'].includes(version)) {
  console.error(`ERROR --version 只支持 v1 / v2，收到 ${version}`);
  process.exit(1);
}
if (!apply && !all && !onlyDoc && !onlyLearner) {
  console.log('未指定范围，默认只处理当前账号；仅统计，不写库。加 --apply 才执行迁移。');
}
process.env.RAG_COLLECTION_VERSION = version;

const { db, getOcrJob, listChunks, listOcrPages } = await import('../src/store.ts');
const { currentLearnerId, runWithLearner } = await import('../src/learning/context.ts');
const { buildChunksForDocument, resliceDocument } = await import('../src/documents/service.ts');
const { ocrChunkDrafts, rebuildChunksFromOcr } = await import('../src/documents/pdf-ocr.ts');
const { hasBalancedMath, latexToPlain, makeSnippet } = await import('../src/documents/math-text.ts');
const { indexDocument } = await import('../src/rag/service.ts');

function isFontGarbage(text: string): boolean {
  // PDF 字体缺少 ToUnicode 时会出现拉丁扩展/老挝/僧伽罗等乱码；这类 $ 不是公式
  return (text.match(/[\u0100-\u024F\u0D80-\u0DFF\u0E00-\u0EFF\u1000-\u109F\uFFFD]/g) ?? []).length >= 3;
}

function isBrokenMath(text: string): boolean {
  return !isFontGarbage(text) && !hasBalancedMath(text);
}

function brokenCount(texts: string[]): number {
  return texts.filter(isBrokenMath).length;
}

function fontGarbageCount(texts: string[]): number {
  return texts.filter(isFontGarbage).length;
}

function plainEmptyCount(drafts: { text_plain: string }[]): number {
  return drafts.filter((draft) => !draft.text_plain.trim()).length;
}

interface StoredCitation {
  snippet?: string;
  chapter?: string;
  content?: string;
  [key: string]: unknown;
}

function cleanStoredCitation(citation: StoredCitation): boolean {
  let changed = false;
  if (citation.content !== undefined) {
    delete citation.content;
    changed = true;
  }
  const snippet = typeof citation.snippet === 'string' ? citation.snippet : '';
  if (snippet && (/^(?:\\|eft|\|})/.test(snippet.trim()) || snippet.includes('$') || snippet.includes('\\') || snippet.includes('**'))) {
    const plain = makeSnippet(latexToPlain(snippet), 160);
    citation.snippet = /^(?:\\|eft|\|})/.test(snippet.trim())
      ? '旧版切片公式不完整；知识库已重建，请重新提问获取完整引用'
      : plain;
    changed = true;
  }
  const chapter = typeof citation.chapter === 'string' ? citation.chapter : '';
  if (chapter && (chapter.includes('$') || chapter.includes('\\') || chapter.includes('**'))) {
    citation.chapter = latexToPlain(chapter);
    changed = true;
  }
  return changed;
}

/** 旧回答的 citations 里存的是切片原文，迁移后只清洗展示字段，不改 chunk_id/页码 */
function refreshStoredCitations(): { messages: number; citations: number } {
  const rows = db.prepare('SELECT message_id, citations FROM messages WHERE citations IS NOT NULL').all() as unknown as {
    message_id: string;
    citations: string;
  }[];
  const update = db.prepare('UPDATE messages SET citations = ? WHERE message_id = ?');
  let messages = 0;
  let citations = 0;
  for (const row of rows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.citations);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    let changed = false;
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      if (cleanStoredCitation(item as StoredCitation)) {
        citations += 1;
        changed = true;
      }
    }
    if (changed) {
      update.run(JSON.stringify(parsed), row.message_id);
      messages += 1;
    }
  }
  return { messages, citations };
}

function errorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return (error as { code: string }).code;
  }
  return error instanceof Error ? error.message : String(error);
}

const allDocs = db
  .prepare('SELECT document_id, learner_id, filename FROM documents ORDER BY created_at ASC')
  .all() as unknown as Pick<DocumentRow, 'document_id' | 'learner_id' | 'filename'>[];

const targetLearner = all ? undefined : onlyLearner ?? (onlyDoc ? undefined : currentLearnerId());
const selected = allDocs.filter((doc) => {
  if (onlyDoc && doc.document_id !== onlyDoc) return false;
  if (targetLearner && doc.learner_id !== targetLearner) return false;
  return true;
});

if (onlyDoc && selected.length === 0) {
  console.error(`ERROR 找不到文档 ${onlyDoc}${targetLearner ? `（learner=${targetLearner}）` : ''}`);
  db.close();
  process.exit(1);
}
if (selected.length === 0) {
  console.log('没有需要迁移的文档。');
  db.close();
  process.exit(0);
}

const rows: ReportRow[] = [];
let migrated = 0;
let skipped = 0;
let failed = 0;

for (const doc of selected) {
  const started = Date.now();
  const row: ReportRow = {
    document_id: doc.document_id,
    learner_id: doc.learner_id,
    filename: doc.filename,
    route: 'file',
    old_chunks: 0,
    new_chunks: 0,
    avg_len: 0,
    broken_before: 0,
    broken_after: 0,
    font_garbage: 0,
    plain_empty: 0,
    indexed: false,
    duration_ms: 0,
    error: null,
  };
  try {
    await runWithLearner({ learnerId: doc.learner_id, userId: doc.learner_id, role: 'admin' }, async () => {
      const oldChunks = listChunks(doc.document_id);
      row.old_chunks = oldChunks.length;
      row.broken_before = brokenCount(oldChunks.map((chunk) => chunk.text));
      row.font_garbage = fontGarbageCount(oldChunks.map((chunk) => chunk.text));

      const pages = listOcrPages(doc.document_id);
      const job = getOcrJob(doc.document_id);
      if (pages.length > 0 && (pages.some((page) => !page.markdown.trim()) || (job && ['running', 'queued'].includes(job.status)))) {
        row.route = 'skip';
        row.error = 'OCR_INCOMPLETE';
        skipped += 1;
        return;
      }
      row.route = pages.length > 0 ? 'ocr' : 'file';

      const drafts = row.route === 'ocr'
        ? ocrChunkDrafts(doc.document_id)
        : await buildChunksForDocument(doc.document_id);
      row.new_chunks = drafts.length;
      row.avg_len = drafts.length
        ? Math.round(drafts.reduce((sum, draft) => sum + draft.text.length, 0) / drafts.length)
        : 0;
      row.broken_after = brokenCount(drafts.map((draft) => draft.text));
      row.font_garbage = fontGarbageCount(drafts.map((draft) => draft.text));
      row.plain_empty = plainEmptyCount(drafts);

      if (!apply) return;

      db.exec('BEGIN IMMEDIATE');
      try {
        if (row.route === 'ocr') {
          const count = rebuildChunksFromOcr(doc.document_id);
          row.new_chunks = count;
        } else {
          const result = await resliceDocument(doc.document_id);
          row.new_chunks = result.chunk_count;
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }

      if (!skipIndex) {
        await indexDocument(doc.document_id);
        row.indexed = true;
      }
      migrated += 1;
    });
    if (row.error === 'OCR_INCOMPLETE' && row.route === 'skip') {
      console.log(`SKIP ${doc.document_id} ${doc.filename}: OCR 页不完整`);
    } else {
      console.log(
        `${apply ? 'MIGRATED' : 'WOULD MIGRATE'} ${doc.document_id} ${doc.filename}: ` +
          `${row.old_chunks} -> ${row.new_chunks} chunks, broken ${row.broken_before} -> ${row.broken_after}`,
      );
    }
  } catch (error) {
    row.error = errorCode(error);
    if (row.error === 'OCR_REQUIRED' || row.error === 'OCR_INCOMPLETE') {
      row.route = 'skip';
      skipped += 1;
      console.log(`SKIP ${doc.document_id} ${doc.filename}: ${row.error}`);
    } else {
      failed += 1;
      console.error(`FAIL ${doc.document_id} ${doc.filename}: ${row.error}`);
    }
  } finally {
    row.duration_ms = Date.now() - started;
    rows.push(row);
  }
}

const storedCitations = apply ? refreshStoredCitations() : { messages: 0, citations: 0 };

const totals = rows.reduce(
  (sum, row) => ({
    documents: sum.documents + 1,
    old_chunks: sum.old_chunks + row.old_chunks,
    new_chunks: sum.new_chunks + row.new_chunks,
    new_chars: sum.new_chars + row.avg_len * row.new_chunks,
    avg_len: 0,
    broken_before: sum.broken_before + row.broken_before,
    broken_after: sum.broken_after + row.broken_after,
    font_garbage: sum.font_garbage + row.font_garbage,
    plain_empty: sum.plain_empty + row.plain_empty,
    indexed: sum.indexed + (row.indexed ? 1 : 0),
  }),
  { documents: 0, old_chunks: 0, new_chunks: 0, new_chars: 0, avg_len: 0, broken_before: 0, broken_after: 0, font_garbage: 0, plain_empty: 0, indexed: 0 },
);
totals.avg_len = totals.new_chunks ? Math.round(totals.new_chars / totals.new_chunks) : 0;

const summary = {
  generated_at: new Date().toISOString(),
  mode: apply ? 'apply' : 'dry-run',
  collection_version: version,
  skip_index: skipIndex,
  migrated,
  skipped,
  failed,
  stored_citations: storedCitations,
  totals,
  documents: rows,
};

if (reportPath) {
  const absolute = resolve(reportPath);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  console.log(`report: ${absolute}`);
}
console.log(JSON.stringify({ mode: summary.mode, migrated, skipped, failed, totals }, null, 2));

db.close();
if (failed > 0 || totals.broken_after > 0) process.exitCode = 1;
