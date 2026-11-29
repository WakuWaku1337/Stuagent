/**
 * 文档上传与索引服务：校验类型与配额、落盘、解析、脱敏、向量化，以及重解析和删除。
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import {
  findDocumentByHash,
  getDocument,
  getOcrJob,
  insertDocument,
  listChunks,
  listOcrPages,
  updateDocument,
  type ChunkRow,
  type DocumentRow,
} from '../store.ts';
import { uploadsDir } from '../storage/paths.ts';
import { checkStorageQuota } from '../storage/quota.ts';
import { chunkBlocks, type ChunkDraft } from './chunker.ts';
import { cleanBlocks } from './clean.ts';
import { type QualityAction } from './quality.ts';
import { insertDrafts, persistQuality, qualityStatus } from './persist.ts';
import { detectEncoding, parseDoc, parseDocx, parseMarkdown, parsePdf, parseText, type ParsedBlock } from './parsers.ts';
import { analyzePdf, ocrChunkDrafts, removeOcrFiles, startOcrJob } from './pdf-ocr.ts';
import { currentLearnerId } from '../learning/context.ts';
import { MAX_FILE_BYTES } from './limits.ts';

export const uploadDir = uploadsDir;
mkdir(uploadDir, { recursive: true }).catch(() => {});

const ALLOWED = new Map<string, { mime: RegExp; parse: (buf: Buffer) => ParsedBlock[] | Promise<ParsedBlock[]> }>([
  ['.pdf', { mime: /^application\/pdf$/, parse: (b) => parsePdf(b) }],
  [
    '.docx',
    {
      mime: /^application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document$/,
      parse: (b) => parseDocx(b),
    },
  ],
  ['.doc', { mime: /^(application\/msword|application\/octet-stream)$/, parse: (b) => parseDoc(b) }],
  ['.txt', { mime: /^text\/plain$/, parse: (b) => parseText(detectEncoding(b)) }],
  ['.md', { mime: /^(text\/markdown|text\/plain|application\/octet-stream)$/, parse: (b) => parseMarkdown(b.toString('utf8')) }],
  ['.markdown', { mime: /^(text\/markdown|text\/plain|application\/octet-stream)$/, parse: (b) => parseMarkdown(b.toString('utf8')) }],
]);

export interface UploadMeta {
  subject?: string;
  tags?: string;
  sourcePath?: string;
  edition?: string;
  publisher?: string;
  authorityTier?: number;
  effectiveFrom?: number;
  license?: string;
  version?: number;
  supersedes?: string;
}

export interface UploadResult {
  document_id?: string;
  filename: string;
  file_type?: string;
  chunk_count?: number;
  status: string;
  code?: string;
  message?: string;
  source_path?: string | null;
  ocr_required?: boolean;
  ocr_pages?: number;
  ocr_done?: number;
  quality_score?: number;
  quality_action?: QualityAction;
  duplicate_chunks?: number;
}

export class DocumentError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public detail?: unknown,
  ) {
    super(message);
  }
}

/**
 * 返回当前支持上传的文件扩展名列表。
 * @returns 扩展名数组。
 */
export function allowedTypes(): string[] {
  return [...ALLOWED.keys()].map((e) => e.slice(1));
}

/**
 * 规范化上传时记录的来源路径，阻止绝对路径/上跳路径并保留相对目录。
 * @param raw 原始来源路径。
 * @param fallback 缺失时的默认文件名。
 * @returns 安全的相对路径。
 */
export function normalizeSourcePath(raw: string | undefined, fallback: string): string {
  const stack: string[] = [];
  for (const part of (raw ?? '').replace(/\\/g, '/').split('/')) {
    const value = part.trim();
    if (!value || value === '.') continue;
    if (value === '..') stack.pop();
    else stack.push(value);
  }
  return (stack.join('/') || fallback).slice(0, 300);
}

/**
 * 从文件名或目录名中识别教材版本；只用于补齐用户未填写的元数据。
 * @param labels 文件名、来源路径等候选文本。
 * @returns 识别到的教材版本或年级，无法识别时为 null。
 */
export function inferEdition(...labels: Array<string | null | undefined>): string | null {
  const text = labels.filter(Boolean).join(' ');
  const editions: Array<[RegExp, string]> = [
    [/统编版|部编版/, '统编版'],
    [/人民教育出版社|人教社|人教版/, '人教版'],
    [/北京师范大学出版社|北师大版/, '北师大版'],
    [/华东师范大学出版社|华师大版/, '华师大版'],
    [/江苏教育出版社|苏教版/, '苏教版'],
    [/上海教育出版社|沪教版/, '沪教版'],
    [/外语教学与研究出版社|外研版/, '外研版'],
    [/译林出版社|译林版/, '译林版'],
    [/山东教育出版社|鲁教版/, '鲁教版'],
    [/湖南教育出版社|湘教版/, '湘教版'],
    [/河北教育出版社|冀教版/, '冀教版'],
    [/浙江教育出版社|浙教版/, '浙教版'],
    [/广东教育出版社|粤教版/, '粤教版'],
    [/岳麓书社|岳麓版/, '岳麓版'],
    [/中华书局/, '中华书局版'],
  ];
  for (const [pattern, label] of editions) {
    if (pattern.test(text)) return label;
  }
  const grades: Array<[RegExp, string]> = [
    [/七年级|初一|7年级/, '七年级'],
    [/八年级|初二|8年级/, '八年级'],
    [/九年级|初三|9年级/, '九年级'],
    [/高中|高一|高二|高三/, '高中'],
    [/初中/, '初中'],
    [/小学/, '小学'],
  ];
  for (const [pattern, label] of grades) {
    if (pattern.test(text)) return label;
  }
  return null;
}

/**
 * 从文件名或目录名识别来源权威等级；识别不出时保留上传默认值 3。
 * 等级定义：0 国家教材/课标，1 官方教辅/真题，2 校本/机构，3 用户/AI。
 * @param labels 文件名、来源路径等候选文本。
 * @returns 0、1、2 或 null。
 */
export function inferAuthorityTier(...labels: Array<string | null | undefined>): number | null {
  const text = labels.filter(Boolean).join(' ');
  if (/国家教材|统编教材|部编教材|教育部|课程标准|普通高中教科书|义务教育教科书/.test(text)) return 0;
  if (/人民教育出版社|人教社/.test(text)) return 0;
  if (/人教版/.test(text) && /教科书|教材|必修|年级|上册|下册/.test(text)) return 0;
  if (/真题|考试院|教育厅|教育局|官方/.test(text)) return 1;
  if (/校本|培训|机构/.test(text)) return 2;
  return null;
}

/**
 * 为已有文档补齐空白的教材版本，并把默认的用户上传等级提升到可识别的官方来源等级。
 * @param doc 文档记录。
 * @returns 补齐后的文档记录。
 */
function withInferredMetadata(doc: DocumentRow): DocumentRow {
  const patch: { edition?: string; authority_tier?: number } = {};
  if (!doc.edition?.trim()) {
    const edition = inferEdition(doc.filename, doc.source_path);
    if (edition) patch.edition = edition;
  }
  if ((doc.authority_tier ?? 3) === 3) {
    const tier = inferAuthorityTier(doc.filename, doc.source_path);
    if (tier !== null) patch.authority_tier = tier;
  }
  if (Object.keys(patch).length === 0) return doc;
  updateDocument(doc.document_id, patch);
  return getDocument(doc.document_id) ?? { ...doc, ...patch };
}

/**
 * 为已有文档重建切片：有 OCR 页时复用识别结果，否则重新解析原文件；不触发 OCR 队列。
 * @param id 文档 ID。
 * @returns 新切片草稿。
 */
export async function buildChunksForDocument(id: string): Promise<ChunkDraft[]> {
  const doc = getDocument(id);
  if (!doc) throw new DocumentError(404, 'DOCUMENT_NOT_FOUND', '文档不存在', { document_id: id });

  const ocrPages = listOcrPages(id);
  const ocrJob = getOcrJob(id);
  if (ocrPages.length > 0) {
    if (ocrJob && (ocrJob.status === 'running' || ocrJob.status === 'queued')) {
      throw new DocumentError(409, 'OCR_INCOMPLETE', 'OCR 任务尚未结束，不能重建切片');
    }
    if (ocrPages.some((page) => !page.markdown.trim())) {
      throw new DocumentError(409, 'OCR_INCOMPLETE', 'OCR 尚未完成，不能重建切片');
    }
    return ocrChunkDrafts(id);
  }

  const parser = ALLOWED.get(`.${doc.file_type}`);
  if (!parser) throw new DocumentError(400, 'FILE_TYPE_UNSUPPORTED', '不支持的文件类型', { file_type: doc.file_type });
  const buffer = await readFile(join(uploadDir, `${id}.${doc.file_type}`));
  const blocks = await parser.parse(buffer);
  if (blocks.length === 0) {
    throw new DocumentError(422, 'OCR_REQUIRED', '该 PDF 没有可提取的文本层，需要先 OCR');
  }
  const cleaned = cleanBlocks(blocks, { sourcePath: doc.source_path ?? doc.filename });
  return chunkBlocks(cleaned.blocks);
}

/**
 * 只重切片、不重新 OCR，也不重建向量；供迁移脚本与后台修复使用。
 * @param id 文档 ID。
 * @returns 切片数量与文档状态。
 */
export async function resliceDocument(id: string): Promise<{ chunk_count: number; status: string; quality_action?: QualityAction; duplicate_chunks?: number }> {
  const doc = getDocument(id);
  if (!doc) throw new DocumentError(404, 'DOCUMENT_NOT_FOUND', '文档不存在', { document_id: id });
  const drafts = await buildChunksForDocument(id);
  const sourcePath = doc.source_path ?? doc.filename;
  const inserted = insertDrafts(id, drafts, sourcePath, doc);
  const quality = persistQuality(id, doc, drafts, listOcrPages(id));
  updateDocument(id, { status: 'parsed', chunk_count: drafts.length, error: null });
  return {
    chunk_count: drafts.length,
    status: qualityStatus(quality.action),
    quality_action: quality.action,
    duplicate_chunks: inserted.duplicates,
  };
}

/**
 * 上传主流程：类型/大小/MIME/哈希/配额校验，落盘后解析、切片；扫描 PDF 转 OCR 队列。
 * @param file 上传文件。
 * @param meta 学科、标签和来源路径。
 * @returns 文档 ID、状态和切片数量。
 */
export async function ingestFile(file: File, meta: UploadMeta): Promise<UploadResult> {
  const filename = file.name || 'unnamed';
  const ext = extname(filename).toLowerCase();
  const parser = ALLOWED.get(ext);
  const sourcePath = normalizeSourcePath(meta.sourcePath, filename);

  if (!parser) {
    throw new DocumentError(400, 'FILE_TYPE_UNSUPPORTED', '不支持的文件类型', {
      filename,
      allowed: allowedTypes(),
    });
  }
  if (file.size === 0) throw new DocumentError(400, 'FILE_EMPTY', '空文件', { filename });
  if (file.size > MAX_FILE_BYTES) {
    throw new DocumentError(413, 'FILE_TOO_LARGE', '超过大小限制', { filename, max: `${MAX_FILE_BYTES / 1024 / 1024}MB` });
  }
  if (file.type && !parser.mime.test(file.type) && file.type !== 'application/octet-stream') {
    throw new DocumentError(415, 'INVALID_MIME', 'MIME 与扩展名不符', { filename, mime: file.type });
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const learnerId = currentLearnerId();
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  const version = Math.max(1, Math.round(meta.version ?? 1));
  const hash = version > 1 ? `${learnerId}:${sha256}:v${version}` : `${learnerId}:${sha256}`;
  const existing = findDocumentByHash(hash, learnerId);
  if (existing) {
    throw new DocumentError(409, 'DOCUMENT_EXISTS', '重复上传（哈希命中）', {
      filename,
      document_id: existing.document_id,
    });
  }

  const documentId = randomUUID();
  const quota = checkStorageQuota(buffer.length);
  if (!quota.allowed) {
    throw new DocumentError(507, 'STORAGE_QUOTA_EXCEEDED', quota.message);
  }
  const edition = meta.edition?.trim() || inferEdition(filename, sourcePath);
  const authorityTier = meta.authorityTier ?? inferAuthorityTier(filename, sourcePath) ?? 3;
  insertDocument({
    document_id: documentId,
    learner_id: learnerId,
    filename,
    file_type: ext.slice(1),
    size: buffer.length,
    hash,
    content_hash: sha256,
    version,
    edition,
    publisher: meta.publisher ?? null,
    authority_tier: authorityTier,
    effective_from: meta.effectiveFrom ?? null,
    supersedes: meta.supersedes ?? null,
    license: meta.license ?? null,
    governance_status: 'draft',
    subject: meta.subject ?? null,
    tags: meta.tags ?? null,
    source_path: sourcePath,
    status: 'uploaded',
    chunk_count: 0,
    error: null,
  });

  try {
    await writeFile(join(uploadDir, `${documentId}${ext}`), buffer);
    if (ext === '.pdf') {
      const analysis = await analyzePdf(buffer);
      if (analysis.scanned) {
        const job = startOcrJob(documentId, { analysis });
        return {
          document_id: documentId,
          filename,
          file_type: ext.slice(1),
          chunk_count: 0,
          status: 'ocr_queued',
          source_path: sourcePath,
          ocr_required: true,
          ocr_pages: job.total_pages,
          ocr_done: job.done_pages,
          message: `检测到图片型 PDF（${analysis.pageCount} 页），已开始 OCR`,
        };
      }
    }
    const blocks = await parser.parse(buffer);
    if (blocks.length === 0) throw new Error('未提取到文本内容');
    const cleaned = cleanBlocks(blocks, { sourcePath });
    const drafts = chunkBlocks(cleaned.blocks);
    if (drafts.length === 0) throw new Error('切片结果为空');
    const doc = getDocument(documentId);
    if (!doc) throw new Error('文档记录丢失');
    const inserted = insertDrafts(documentId, drafts, sourcePath, doc);
    const quality = persistQuality(documentId, doc, drafts);
    updateDocument(documentId, { status: 'parsed', chunk_count: drafts.length, error: null });
    return {
      document_id: documentId,
      filename,
      file_type: ext.slice(1),
      chunk_count: drafts.length,
      status: qualityStatus(quality.action),
      source_path: sourcePath,
      quality_score: quality.score,
      quality_action: quality.action,
      duplicate_chunks: inserted.duplicates,
      ...(quality.action === 'pass' ? {} : { message: quality.action === 'review' ? '质量评分进入待复核，暂不建向量' : '质量评分低于隔离线，已隔离，暂不建向量' }),
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    updateDocument(documentId, { status: 'failed', error: message });
    throw new DocumentError(422, 'PARSE_FAILED', '解析失败（损坏/加密/乱码）', { filename, reason: message });
  }
}

/**
 * 重新读取已落盘文件并解析；扫描 PDF 会重新进入 OCR。
 * @param id 文档 ID。
 * @returns 新解析状态和切片数量。
 */
export async function reparseDocument(id: string): Promise<UploadResult> {
  const found = getDocument(id);
  if (!found) throw new DocumentError(404, 'DOCUMENT_NOT_FOUND', '文档不存在', { document_id: id });
  const doc = withInferredMetadata(found);
  const ext = `.${doc.file_type}`;
  const parser = ALLOWED.get(ext);
  if (!parser) throw new DocumentError(400, 'FILE_TYPE_UNSUPPORTED', '不支持的文件类型', { file_type: doc.file_type });

  const buffer = await readFile(join(uploadDir, `${id}${ext}`));
  if (ext === '.pdf') {
    const analysis = await analyzePdf(buffer);
    if (analysis.scanned) {
      const job = startOcrJob(id, { analysis });
      return {
        document_id: id,
        filename: doc.filename,
        file_type: doc.file_type,
        chunk_count: 0,
        status: 'ocr_queued',
        source_path: doc.source_path,
        ocr_required: true,
        ocr_pages: job.total_pages,
        ocr_done: job.done_pages,
        message: `检测到图片型 PDF（${analysis.pageCount} 页），已重新开始 OCR`,
      };
    }
  }
  const blocks = await parser.parse(buffer);
  const sourcePath = doc.source_path ?? doc.filename;
  const cleaned = cleanBlocks(blocks, { sourcePath });
  const drafts = chunkBlocks(cleaned.blocks);
  const inserted = insertDrafts(id, drafts, sourcePath, doc);
  const quality = persistQuality(id, doc, drafts, listOcrPages(id));
  updateDocument(id, { status: 'parsed', chunk_count: drafts.length, error: null });
  return {
    document_id: id,
    filename: doc.filename,
    file_type: doc.file_type,
    chunk_count: drafts.length,
    status: qualityStatus(quality.action),
    source_path: doc.source_path,
    quality_score: quality.score,
    quality_action: quality.action,
    duplicate_chunks: inserted.duplicates,
  };
}

/**
 * 读取当前学习者的文档及其切片。
 * @param id 文档 ID。
 * @returns 文档和切片；不存在时返回 undefined。
 */
export function documentDetail(id: string): { document: DocumentRow; chunks: ChunkRow[] } | undefined {
  const document = getDocument(id);
  if (!document) return undefined;
  return { document, chunks: listChunks(id) };
}

/**
 * 删除文档主文件并清理 OCR 附属文件；数据库记录由调用方处理。
 * @param document 文档行。
 */
export async function removeDocumentFile(document: DocumentRow): Promise<void> {
  try {
    await unlink(join(uploadDir, `${document.document_id}.${document.file_type}`));
  } catch {
    // 文件已缺失时忽略
  }
  await removeOcrFiles(document.document_id);
}
