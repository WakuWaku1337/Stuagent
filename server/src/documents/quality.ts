/**
 * 质量门：100 分制评分，决定文档进入已发布、待复核还是隔离。
 *
 * 分项权重：OCR 40、文本 30、结构 20、元数据 10。
 */

import type { ChunkDraft } from './chunker.ts';
import type { OcrPageRow } from '../store.ts';
import { GOVERNANCE_QUALITY_PUBLISH, GOVERNANCE_QUALITY_REVIEW } from '../config.ts';

export type QualityAction = 'pass' | 'review' | 'quarantine';

export interface QualityMetric {
  metric: string;
  value: number;
  threshold?: number;
  action: QualityAction;
  detail?: string;
}

export interface QualityResult {
  score: number;
  action: QualityAction;
  metrics: QualityMetric[];
  problems: string[];
}

export interface QualityInput {
  chunks: ChunkDraft[];
  ocrPages?: OcrPageRow[];
  metadata?: {
    subject?: string | null;
    grade?: string | null;
    edition?: string | null;
    sourcePath?: string | null;
    authorityTier?: number;
  };
}

function clamp(value: number, min = 0, max = 1): number {
  return Math.max(min, Math.min(max, value));
}

function avg(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function garbledRatio(text: string): number {
  if (!text) return 0;
  const bad = (text.match(/[\uFFFD\u0000-\u0008\u000B\u000C\u000E-\u001F]|(?:□|■|�)/g) ?? []).length;
  return clamp(bad / text.length);
}

/** 4-gram 重复率：重复的 4 字窗口占全部窗口的比例。 */
function repetitionRatio(text: string): number {
  const normalized = text.replace(/\s+/g, '');
  if (normalized.length < 8) return 0;
  const grams = new Set<string>();
  let repeated = 0;
  let total = 0;
  for (let i = 0; i + 4 <= normalized.length; i += 1) {
    const gram = normalized.slice(i, i + 4);
    total += 1;
    if (grams.has(gram)) repeated += 1;
    else grams.add(gram);
  }
  return total === 0 ? 0 : clamp(repeated / total);
}

function cjkRatio(text: string): number {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const letters = (text.match(/[\u4e00-\u9fffA-Za-z]/g) ?? []).length;
  return letters === 0 ? 0 : cjk / letters;
}

function ocrScore(pages: OcrPageRow[] | undefined, problems: string[]): { score: number; metrics: QualityMetric[] } {
  const metrics: QualityMetric[] = [];
  const scannable = (pages ?? []).filter((page) => page.status !== 'text');
  if (scannable.length === 0) {
    metrics.push({ metric: 'ocr_skipped', value: 1, action: 'pass', detail: '无扫描页' });
    return { score: 1, metrics };
  }
  const low = scannable.filter((page) => (page.confidence ?? 0) < 0.6).length;
  const empty = scannable.filter((page) => !page.markdown.trim()).length;
  const failed = scannable.filter((page) => page.status === 'failed').length;
  const lowRatio = low / scannable.length;
  const emptyRatio = empty / scannable.length;
  const failedRatio = failed / scannable.length;
  if (lowRatio >= 0.3) problems.push(`低置信页 ${low}/${scannable.length}`);
  if (emptyRatio >= 0.2) problems.push(`空识别页 ${empty}/${scannable.length}`);
  if (failedRatio > 0) problems.push(`失败页 ${failed}/${scannable.length}`);
  const score = clamp(1 - lowRatio * 1.2 - emptyRatio * 1.5 - failedRatio * 2);
  metrics.push(
    { metric: 'ocr_low_confidence_ratio', value: lowRatio, threshold: 0.3, action: lowRatio >= 0.3 ? 'review' : 'pass' },
    { metric: 'ocr_empty_ratio', value: emptyRatio, threshold: 0.2, action: emptyRatio >= 0.2 ? 'quarantine' : 'pass' },
    { metric: 'ocr_failed_ratio', value: failedRatio, threshold: 0, action: failedRatio > 0 ? 'review' : 'pass' },
  );
  return { score, metrics };
}

function textScore(chunks: ChunkDraft[], problems: string[]): { score: number; metrics: QualityMetric[] } {
  const metrics: QualityMetric[] = [];
  const text = chunks.map((chunk) => chunk.text_plain || chunk.text).join('\n');
  const lengths = chunks.map((chunk) => chunk.text.length).filter((length) => length > 0);
  const emptyRatio = chunks.length === 0 ? 1 : chunks.filter((chunk) => chunk.text.trim().length < 10).length / chunks.length;
  const garbled = garbledRatio(text);
  const repetition = repetitionRatio(text);
  const cjk = cjkRatio(text);
  if (emptyRatio >= 0.5) problems.push(`空/极短切片占比 ${(emptyRatio * 100).toFixed(0)}%`);
  if (garbled >= 0.1) problems.push(`乱码字符占比 ${(garbled * 100).toFixed(0)}%`);
  if (repetition >= 0.35) problems.push(`重复 4-gram 占比 ${(repetition * 100).toFixed(0)}%`);
  if (lengths.length > 0 && avg(lengths) < 80) problems.push(`平均切片长度 ${avg(lengths).toFixed(0)} 字`);
  const score = clamp(
    1 - garbled * 3 - repetition * 2 - emptyRatio * 2 - (lengths.length > 0 && avg(lengths) < 80 ? 0.2 : 0),
  );
  metrics.push(
    { metric: 'text_empty_chunk_ratio', value: emptyRatio, threshold: 0.5, action: emptyRatio >= 0.5 ? 'quarantine' : 'pass' },
    { metric: 'text_garbled_ratio', value: garbled, threshold: 0.1, action: garbled >= 0.1 ? 'quarantine' : 'pass' },
    { metric: 'text_repetition_ratio', value: repetition, threshold: 0.35, action: repetition >= 0.35 ? 'review' : 'pass' },
    { metric: 'text_cjk_ratio', value: cjk, threshold: 0.2, action: cjk < 0.2 ? 'review' : 'pass' },
    { metric: 'text_avg_chunk_length', value: avg(lengths), threshold: 80, action: lengths.length > 0 && avg(lengths) < 80 ? 'review' : 'pass' },
  );
  return { score, metrics };
}

function structureScore(chunks: ChunkDraft[], problems: string[]): { score: number; metrics: QualityMetric[] } {
  const metrics: QualityMetric[] = [];
  const headingRatio = chunks.length === 0 ? 0 : chunks.filter((chunk) => chunk.chapter.trim()).length / chunks.length;
  const pageRatio = chunks.length === 0 ? 0 : chunks.filter((chunk) => chunk.page !== undefined).length / chunks.length;
  const countScore = chunks.length >= 5 ? 1 : chunks.length >= 2 ? 0.6 : 0.2;
  if (headingRatio < 0.3) problems.push('章节标题覆盖率低');
  if (chunks.length < 2) problems.push('切片数量不足');
  const score = clamp(headingRatio * 0.45 + pageRatio * 0.15 + countScore * 0.4);
  metrics.push(
    { metric: 'structure_heading_ratio', value: headingRatio, threshold: 0.3, action: headingRatio < 0.3 ? 'review' : 'pass' },
    { metric: 'structure_page_ratio', value: pageRatio, threshold: 0.3, action: pageRatio < 0.3 ? 'review' : 'pass' },
    { metric: 'structure_chunk_count', value: chunks.length, threshold: 2, action: chunks.length < 2 ? 'review' : 'pass' },
  );
  return { score, metrics };
}

function metadataScore(metadata: QualityInput['metadata'] | undefined, problems: string[]): { score: number; metrics: QualityMetric[] } {
  const metrics: QualityMetric[] = [];
  const hasSubject = Boolean(metadata?.subject?.trim());
  const hasGradeOrEdition = Boolean(metadata?.grade?.trim() || metadata?.edition?.trim());
  const hasSource = Boolean(metadata?.sourcePath?.trim());
  const hasAuthority = (metadata?.authorityTier ?? 3) <= 2;
  const score = (Number(hasSubject) + Number(hasGradeOrEdition) + Number(hasSource) + Number(hasAuthority)) / 4;
  if (!hasSubject) problems.push('缺少学科');
  if (!hasGradeOrEdition) problems.push('缺少年级/教材版本');
  metrics.push(
    { metric: 'metadata_subject', value: Number(hasSubject), action: hasSubject ? 'pass' : 'review' },
    { metric: 'metadata_grade_or_edition', value: Number(hasGradeOrEdition), action: hasGradeOrEdition ? 'pass' : 'review' },
    { metric: 'metadata_source', value: Number(hasSource), action: hasSource ? 'pass' : 'review' },
    { metric: 'metadata_authority', value: Number(hasAuthority), action: hasAuthority ? 'pass' : 'review' },
  );
  return { score, metrics };
}

/**
 * 对一份文档的切片和 OCR 结果评分。
 * @param input 切片、OCR 页面与元数据。
 * @returns 总分、动作和分项指标。
 */
export function scoreDocument(input: QualityInput): QualityResult {
  const problems: string[] = [];
  const ocr = ocrScore(input.ocrPages, problems);
  const text = textScore(input.chunks, problems);
  const structure = structureScore(input.chunks, problems);
  const metadata = metadataScore(input.metadata, problems);
  const score = Math.round((ocr.score * 40 + text.score * 30 + structure.score * 20 + metadata.score * 10) * 10) / 10;

  const hardQuarantine = problems.some((problem) => problem.startsWith('空识别页') || problem.startsWith('乱码字符') || problem.startsWith('空/极短切片'));
  const action: QualityAction =
    hardQuarantine || score < GOVERNANCE_QUALITY_REVIEW
      ? 'quarantine'
      : score < GOVERNANCE_QUALITY_PUBLISH
        ? 'review'
        : 'pass';

  const merged = [...ocr.metrics, ...text.metrics, ...structure.metrics, ...metadata.metrics].map((metric) => ({
    ...metric,
    action: action === 'quarantine' ? 'quarantine' : metric.action,
  }));
  if (problems.length > 0) {
    merged.push({ metric: 'quality_problems', value: problems.length, action, detail: problems.join('；') });
  }
  return { score, action, metrics: merged, problems };
}
