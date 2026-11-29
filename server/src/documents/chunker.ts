/**
 * 文档切片：数学段作为原子单元，按句子/段落打包到不超过 800 字，重叠只取完整单元。
 */

import type { ParsedBlock } from './parsers.ts';
import { latexToPlain, splitMathUnits, type MathUnit } from './math-text.ts';
import { documentPiiRedactEnabled } from '../config.ts';
import { redactPII } from '../security/guard.ts';

export interface ChunkDraft {
  text: string;
  text_plain: string;
  chapter: string;
  page?: number;
  role?: 'content' | 'answer' | 'exercise' | 'note';
  headingPath?: string;
  start_ms?: number | null;
  end_ms?: number | null;
  bbox?: string | null;
}

interface ChunkInternal extends ChunkDraft {
  units: MathUnit[];
}

const TARGET_MAX = 800;
const MIN_CHUNK = 500;
const OVERLAP = 80;

function unitLength(units: MathUnit[]): number {
  return units.reduce((sum, unit) => sum + unit.text.length, 0);
}

function joinUnits(units: MathUnit[]): string {
  return units
    .map((unit) => unit.text)
    .join('')
    .replace(/^[，、；：,;:]+/, '');
}

/**
 * 语义优先：公式/长句不拆，累计到 500–800 字一片；相邻片只重叠完整单元。
 * @param blocks 解析后的文本块。
 * @returns 带原文与可读文本的切片。
 */
export function chunkBlocks(blocks: ParsedBlock[]): ChunkDraft[] {
  // 开启脱敏后切片只保留脱敏文本，引用无法回查原文（默认关闭）
  const source = documentPiiRedactEnabled()
    ? blocks.map((block) => ({ ...block, text: redactPII(block.text).text }))
    : blocks;
  const chunks: ChunkInternal[] = [];
  let buffer: MathUnit[] = [];
  let chapter = '';
  let page: number | undefined;
  let role: ChunkDraft['role'] = 'content';

  const flush = () => {
    const raw = joinUnits(buffer).trim();
    if (raw) {
      chunks.push({
        text: raw,
        text_plain: latexToPlain(raw),
        chapter,
        page,
        role,
        headingPath: chapter,
        units: buffer,
      });
    }
    buffer = [];
  };

  const emitAtomic = (unit: MathUnit) => {
    const raw = unit.text.trim();
    if (!raw) return;
    chunks.push({
      text: raw,
      text_plain: latexToPlain(raw),
      chapter,
      page,
      role,
      headingPath: chapter,
      units: [unit],
    });
  };

  for (const block of source) {
    if (block.chapter !== chapter || block.page !== page) flush();
    chapter = block.chapter;
    page = block.page;
    role = block.role ?? 'content';

    for (const unit of splitMathUnits(block.text)) {
      if (unit.kind === 'break') {
        flush();
        continue;
      }
      // 单个公式或整句超过上限：独占一片，不再切字符
      if (unit.text.length > TARGET_MAX) {
        flush();
        emitAtomic(unit);
        continue;
      }
      if (buffer.length && unitLength(buffer) + unit.text.length > TARGET_MAX) flush();
      buffer.push(unit);
      if (unitLength(buffer) >= TARGET_MAX) flush();
    }
  }
  flush();

  const merged = mergeShortChunks(chunks);
  return applyOverlap(merged).map(({ units: _units, ...draft }) => draft);
}

/** 相邻短块合并，前提是同章节同页且合并后不超过上限 */
function mergeShortChunks(chunks: ChunkInternal[]): ChunkInternal[] {
  const out: ChunkInternal[] = [];
  for (const chunk of chunks) {
    const prev = out[out.length - 1];
    if (
      prev &&
      prev.chapter === chunk.chapter &&
      prev.page === chunk.page &&
      prev.text.length < MIN_CHUNK &&
      (prev.text.length + chunk.text.length + 1 <= TARGET_MAX ||
        (chunk.text.length > TARGET_MAX && prev.text.length < MIN_CHUNK))
    ) {
      const raw = `${prev.text}\n${chunk.text}`;
      prev.text = raw;
      prev.text_plain = latexToPlain(raw);
      prev.units = [...prev.units, { kind: 'text', text: '\n' }, ...chunk.units];
      continue;
    }
    out.push(chunk);
  }
  return out;
}

/** 从前一片末尾取完整单元作为重叠，绝不从公式或命令中间切 */
function applyOverlap(chunks: ChunkInternal[]): ChunkInternal[] {
  return chunks.map((chunk, index) => {
    const prev = chunks[index - 1];
    if (!prev || prev.chapter !== chunk.chapter || prev.page !== chunk.page) return chunk;
    const tail: MathUnit[] = [];
    let length = 0;
    for (const unit of [...prev.units].reverse()) {
      if (length + unit.text.length + 1 > OVERLAP) break;
      tail.unshift(unit);
      length += unit.text.length;
    }
    if (tail.length === 0) return chunk;
    const prefix = joinUnits(tail).trim();
    if (!prefix || chunk.text.startsWith(prefix)) return chunk;
    const mergedText = `${prefix}\n${chunk.text}`;
    return {
      ...chunk,
      text: mergedText,
      text_plain: latexToPlain(mergedText),
      units: [...tail, ...chunk.units],
    };
  });
}
