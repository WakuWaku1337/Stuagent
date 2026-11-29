/**
 * 文档清洗层：在切片之前处理页眉页脚、页码、水印广告、断行、全半角和重复段落。
 *
 * 设计约束：
 * - 公式片段不参与全半角/空白归一化，避免把 LaTeX 改坏。
 * - 清洗只做保守删除；不确定的句子保留，交给质量门和人工复核。
 */

import type { ParsedBlock } from './parsers.ts';

export const CLEAN_RULES_VERSION = 'clean-v1';

export type CleanRule =
  | 'page-number'
  | 'page-header-footer'
  | 'watermark-ad'
  | 'broken-line'
  | 'unicode-normalize'
  | 'duplicate-paragraph'
  | 'empty-block';

export interface CleanLog {
  rule: CleanRule;
  count: number;
  detail?: string;
}

export interface CleanResult {
  blocks: ParsedBlock[];
  log: CleanLog[];
}

interface CleanContext {
  sourcePath?: string;
  pageCount?: number;
}

const PAGE_NUMBER_RE =
  /^\s*(?:第\s*\d+\s*页(?:\s*(?:\/|／|共)\s*\d+\s*页)?|-\s*\d+\s*-|page\s+\d+(?:\s*(?:of|\/)\s*\d+)?|\d+\s*\/\s*\d+)\s*$/i;
const AD_RE =
  /(扫码|扫一扫|二维码|关注公众号|添加微信|加微信|QQ群|下载APP|下载应用|版权所有|翻印必究|盗版必究|内部资料|仅供内部|http[s]?:\/\/|www\.)/i;
const ANSWER_RE = /^(参考答案|答案与解析|答案|解析|解答|参考解答|详解)\s*[：:]?/;
const EXERCISE_RE = /^(例题|练习|习题|作业|巩固练习|课后练习)\s*[：:]?/;
const NOTE_RE = /^(注意|提示|说明|备注)\s*[：:]?/;
const HEADING_RE =
  /^(第[一二三四五六七八九十百0-9]+[章节讲单元]|[一二三四五六七八九十]+[、.]|\d+(?:\.\d+){0,3}[、.\s]|附录|知识点|考点)/;

function normalizePlain(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/[ \t]+/g, ' ')
    // 中文之间的空格通常来自 PDF 断字，直接去掉；英文单词之间保留一个空格。
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .trim();
}

/** 保护 $...$、\(...\)、\[...\] 与 $$...$$ 中的公式，只归一化普通文本。 */
function normalizeOutsideMath(text: string): string {
  const spans: string[] = [];
  const protectedText = text.replace(
    /\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$\$[\s\S]*?\$\$|\$[^$\n]+\$/g,
    (match) => {
      const index = spans.push(match) - 1;
      return `\u0000MATH${index}\u0000`;
    },
  );
  return normalizePlain(protectedText).replace(/\u0000MATH(\d+)\u0000/g, (_match, index: string) => spans[Number(index)] ?? '');
}

function isHeading(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.length > 0 && trimmed.length <= 42 && HEADING_RE.test(trimmed);
}

function lineKey(line: string): string {
  return normalizePlain(line).replace(/\s+/g, '').toLowerCase();
}

function detectBoilerplate(blocks: ParsedBlock[]): Set<string> {
  const pages = new Map<string, Set<number>>();
  let maxPage = 1;
  for (const block of blocks) {
    const page = block.page ?? 1;
    maxPage = Math.max(maxPage, page);
    for (const line of block.text.split('\n')) {
      const key = lineKey(line);
      if (!key || key.length > 80 || isPageNumber(line) || isAdLine(line)) continue;
      const pageSet = pages.get(key) ?? new Set<number>();
      pageSet.add(page);
      pages.set(key, pageSet);
    }
  }
  const result = new Set<string>();
  const minPages = Math.max(3, Math.ceil(maxPage * 0.3));
  for (const [key, pageSet] of pages) {
    if (pageSet.size >= minPages) result.add(key);
  }
  return result;
}

function isPageNumber(line: string): boolean {
  return PAGE_NUMBER_RE.test(line.trim());
}

function isAdLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.length > 0 && trimmed.length <= 100 && AD_RE.test(trimmed) && !/[。！？]\s*$/.test(trimmed);
}

function mergeBrokenLines(lines: string[]): { lines: string[]; merged: number } {
  const out: string[] = [];
  let merged = 0;
  for (const raw of lines) {
    const line = raw.trimEnd();
    const prev = out[out.length - 1];
    if (!prev || !line.trim()) {
      out.push(line);
      continue;
    }
    const prevTrim = prev.trim();
    const nextTrim = line.trim();
    const endsWithDash = /[-—–]$/.test(prevTrim);
    const endsWithConnector = /[，、；：,;:（(]$/.test(prevTrim);
    const prevIsHeading = isHeading(prevTrim);
    const nextIsHeading = isHeading(nextTrim);
    const shouldMerge =
      !prevIsHeading &&
      !nextIsHeading &&
      (endsWithDash ||
        endsWithConnector ||
        (/[\u4e00-\u9fff]$/.test(prevTrim) && !/[。！？；：、，,.!?;:]\s*$/.test(prevTrim) && /^[\u4e00-\u9fff]/.test(nextTrim)) ||
        (/[A-Za-z]$/.test(prevTrim) && /^[a-z]/.test(nextTrim)));
    if (!shouldMerge) {
      out.push(line);
      continue;
    }
    const joiner = endsWithDash ? '' : /[\u4e00-\u9fff]$/.test(prevTrim) ? '' : ' ';
    out[out.length - 1] = `${prevTrim.replace(/[-—–]$/, '')}${joiner}${nextTrim}`;
    merged += 1;
  }
  return { lines: out, merged };
}

function roleOf(text: string, chapter: string): ParsedBlock['role'] {
  const head = text.split('\n').find((line) => line.trim())?.trim() ?? '';
  if (ANSWER_RE.test(head) || ANSWER_RE.test(chapter)) return 'answer';
  if (EXERCISE_RE.test(head) || EXERCISE_RE.test(chapter)) return 'exercise';
  if (NOTE_RE.test(head) || NOTE_RE.test(chapter)) return 'note';
  return 'content';
}

/**
 * 清洗解析后的块，返回可直接切片的块和规则命中日志。
 * @param blocks 解析器输出的块。
 * @param ctx 源文件与页数信息。
 * @returns 清洗后的块与日志。
 */
export function cleanBlocks(blocks: ParsedBlock[], ctx: CleanContext = {}): CleanResult {
  const log: CleanLog[] = [];
  const boilerplate = detectBoilerplate(blocks);
  const seenParagraphs = new Set<string>();
  const out: ParsedBlock[] = [];
  let pageNumbers = 0;
  let boilerplateCount = 0;
  let adCount = 0;
  let brokenLines = 0;
  let duplicateCount = 0;
  let emptyCount = 0;

  for (const block of blocks) {
    const page = block.page ?? 1;
    const rawLines = block.text.split(/\r?\n/);
    const keptLines: string[] = [];
    for (const line of rawLines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (isPageNumber(trimmed)) {
        pageNumbers += 1;
        continue;
      }
      if (block.page !== undefined && boilerplate.has(lineKey(trimmed))) {
        boilerplateCount += 1;
        continue;
      }
      if (isAdLine(trimmed)) {
        adCount += 1;
        continue;
      }
      keptLines.push(trimmed);
    }
    const merged = mergeBrokenLines(keptLines);
    brokenLines += merged.merged;
    const text = normalizeOutsideMath(merged.lines.join('\n')).trim();
    if (!text) {
      emptyCount += 1;
      continue;
    }
    const paragraphKey = lineKey(text);
    if (text.length >= 30 && seenParagraphs.has(paragraphKey)) {
      duplicateCount += 1;
      continue;
    }
    if (text.length >= 30) seenParagraphs.add(paragraphKey);
    out.push({
      ...block,
      text,
      role: roleOf(text, block.chapter ?? ''),
    });
  }

  const push = (rule: CleanRule, count: number, detail?: string) => {
    if (count > 0) log.push({ rule, count, detail });
  };
  push('page-number', pageNumbers);
  push('page-header-footer', boilerplateCount, '跨页重复行');
  push('watermark-ad', adCount);
  push('broken-line', brokenLines);
  push('duplicate-paragraph', duplicateCount);
  push('empty-block', emptyCount);

  return { blocks: out, log };
}
