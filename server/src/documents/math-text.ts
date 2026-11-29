/**
 * 数学文本处理：识别公式段、压平多行公式、LaTeX 转可读文本，以及引用摘要生成。
 * 切片与检索只依赖本模块，不引入第三方数学解析库。
 */

export interface MathUnit {
  kind: 'text' | 'math' | 'break';
  text: string;
}

interface MathSpan {
  start: number;
  end: number;
  display: boolean;
  body: string;
}

const INLINE_MATH_MAX = 200;
const DISPLAY_MATH_MAX = 4000;

const TEXT_WRAPPER_COMMANDS = new Set([
  'text',
  'textbf',
  'textit',
  'textrm',
  'textsf',
  'texttt',
  'mathrm',
  'mathbf',
  'mathit',
  'mathsf',
  'mathtt',
  'mathcal',
  'operatorname',
  'overline',
  'underline',
  'vec',
  'bar',
  'hat',
  'widehat',
  'overrightarrow',
  'overleftarrow',
]);

const SYMBOL_MAP: Record<string, string> = {
  leq: '≤',
  le: '≤',
  geq: '≥',
  ge: '≥',
  neq: '≠',
  ne: '≠',
  approx: '≈',
  equiv: '≡',
  sim: '∼',
  in: '∈',
  notin: '∉',
  subset: '⊂',
  subseteq: '⊆',
  supset: '⊃',
  supseteq: '⊇',
  cup: '∪',
  cap: '∩',
  forall: '∀',
  exists: '∃',
  nexists: '∄',
  infty: '∞',
  varnothing: '∅',
  emptyset: '∅',
  times: '×',
  cdot: '·',
  div: '÷',
  pm: '±',
  mp: '∓',
  ast: '*',
  to: '→',
  rightarrow: '→',
  leftarrow: '←',
  Rightarrow: '⇒',
  Leftarrow: '⇐',
  Leftrightarrow: '⇔',
  leftrightarrow: '↔',
  angle: '∠',
  triangle: '△',
  odot: '⊙',
  parallel: '∥',
  perp: '⊥',
  circ: '∘',
  degree: '°',
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  iota: 'ι',
  kappa: 'κ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  pi: 'π',
  rho: 'ρ',
  sigma: 'σ',
  tau: 'τ',
  upsilon: 'υ',
  phi: 'φ',
  varphi: 'φ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
  Gamma: 'Γ',
  Delta: 'Δ',
  Theta: 'Θ',
  Lambda: 'Λ',
  Xi: 'Ξ',
  Pi: 'Π',
  Sigma: 'Σ',
  Phi: 'Φ',
  Psi: 'Ψ',
  Omega: 'Ω',
  R: 'ℝ',
  N: 'ℕ',
  Z: 'ℤ',
  Q: 'ℚ',
  C: 'ℂ',
  ldots: '…',
  cdots: '…',
  dots: '…',
  textstyle: '',
  displaystyle: '',
  scriptstyle: '',
  limits: '',
  nolimits: '',
  sin: 'sin',
  cos: 'cos',
  tan: 'tan',
  cot: 'cot',
  sec: 'sec',
  csc: 'csc',
  arcsin: 'arcsin',
  arccos: 'arccos',
  arctan: 'arctan',
  ln: 'ln',
  log: 'log',
  lg: 'lg',
  exp: 'exp',
  lim: 'lim',
  max: 'max',
  min: 'min',
  sup: 'sup',
  inf: 'inf',
  sum: 'Σ',
  prod: '∏',
  int: '∫',
  iint: '∬',
  oint: '∮',
  left: '',
  right: '',
  middle: '',
  big: '',
  Big: '',
  bigg: '',
  Bigg: '',
};

const DOUBLE_STRUCK: Record<string, string> = { R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ' };

const SPACING_COMMANDS = new Map<string, string>([
  [',', ' '],
  [';', ' '],
  [':', ' '],
  ['!', ''],
  [' ', ' '],
  ['quad', ' '],
  ['qquad', ' '],
  ['enspace', ' '],
  ['thinspace', ' '],
  ['medspace', ' '],
  ['thickspace', ' '],
  ['negthinspace', ''],
  ['negmedspace', ''],
  ['negthickspace', ''],
]);

function isCodeFence(text: string, index: number): number {
  if (!text.startsWith('```', index)) return -1;
  const end = text.indexOf('```', index + 3);
  return end < 0 ? text.length : end + 3;
}

function isInlineCode(text: string, index: number): number {
    const end = text.indexOf('`', index + 1);
    if (end < 0) return -1;
    const body = text.slice(index + 1, end);
    return body.includes('\n') ? -1 : end + 1;
}

/** 只在代码段之外执行替换，避免把代码里的 $、反引号当公式或 Markdown */
function mapOutsideCode(text: string, fn: (chunk: string) => string): string {
  const pattern = /(```[\s\S]*?```|`[^`\n]*`)/g;
  let out = '';
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    out += fn(text.slice(last, match.index));
    out += match[0];
    last = match.index + match[0].length;
  }
  out += fn(text.slice(last));
  return out;
}

/** 把 \[...\] / \(...\) 统一成 $$...$$ / $...$，代码段保持原样 */
function normalizeDelimiters(text: string): string {
  return mapOutsideCode(text, (chunk) =>
    chunk
      .replace(/\\\[([\s\S]*?)\\\]/g, (_match, body: string) => `$$${body}$$`)
      .replace(/\\\(([\s\S]*?)\\\)/g, (_match, body: string) => `$${body}$`),
  );
}

/** 找出所有公式区间；行内公式要求同行闭合且不超过 200 字，块级公式上限 4000 字 */
function findMathSpans(text: string): { spans: MathSpan[]; unclosed: number } {
  const spans: MathSpan[] = [];
  let unclosed = 0;
  let i = 0;
  while (i < text.length) {
    const fenceEnd = isCodeFence(text, i);
    if (fenceEnd >= 0) {
      i = fenceEnd;
      continue;
    }
    if (text[i] === '`') {
      const codeEnd = isInlineCode(text, i);
      if (codeEnd >= 0) {
        i = codeEnd;
        continue;
      }
    }
    if (text[i] === '\\' && text[i + 1] === '$') {
      i += 2;
      continue;
    }
    if (text[i] !== '$') {
      i += 1;
      continue;
    }
    if (text[i + 1] === '$') {
      const end = text.indexOf('$$', i + 2);
      if (end >= 0 && end - i <= DISPLAY_MATH_MAX) {
        spans.push({ start: i, end: end + 2, display: true, body: text.slice(i + 2, end) });
        i = end + 2;
      } else {
        unclosed += 1;
        i += 2;
      }
      continue;
    }
    let close = -1;
    let cursor = i + 1;
    while (cursor < text.length) {
      const ch = text[cursor];
      if (ch === '\n') break;
      if (ch === '\\' && text[cursor + 1] === '$') {
        cursor += 2;
        continue;
      }
      if (ch === '$') {
        close = cursor;
        break;
      }
      cursor += 1;
    }
    if (close >= 0) {
      const body = text.slice(i + 1, close);
      const mathSignal = /\\|[{^_}=<>+\-*/]|≤|≥/.test(body);
      const looksLikeMath =
        body.length <= INLINE_MATH_MAX ||
        (body.length <= DISPLAY_MATH_MAX && mathSignal && !/[。；]/.test(body));
      if (looksLikeMath) {
        spans.push({ start: i, end: close + 1, display: false, body });
        i = close + 1;
      } else {
        // 成对的 $ 但内容是普通文字（如货币区间），两个 $ 都按文本处理
        i = close + 1;
      }
      continue;
    }
    // 本行没有闭合：视为普通文本，跳到行尾，避免把后面的 $ 错配
    unclosed += 1;
    const newline = text.indexOf('\n', i + 1);
    i = newline < 0 ? text.length : newline + 1;
  }
  return { spans, unclosed };
}

function compactMathBody(body: string): string {
  return body
    .replace(/\s+/g, ' ')
    .replace(/(?:\\\\\[\s*\d+(?:\.\d+)?\s*(?:pt|ex|em|mm)\s*\])+/g, '\\\\')
    .replace(/\\le(?![a-zA-Z])/g, '\\leq')
    .replace(/\\ge(?![a-zA-Z])/g, '\\geq')
    .trim();
}

/** 公式压成单行并统一命令；不改变公式之外的文字 */
export function compactMath(markdown: string): { text: string; unclosed: number } {
  const normalized = normalizeDelimiters(markdown);
  const { spans, unclosed } = findMathSpans(normalized);
  let out = '';
  let last = 0;
  for (const span of spans) {
    out += normalized.slice(last, span.start);
    out += span.display ? '$$' : '$';
    out += compactMathBody(span.body);
    out += span.display ? '$$' : '$';
    last = span.end;
  }
  out += normalized.slice(last);
  return { text: out, unclosed };
}

/** 文本段按句号/分号/段落断开；保留标点，公式之间的短句不拆碎 */
function pushTextUnits(units: MathUnit[], text: string): void {
  let buffer = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    buffer += ch;
    if (ch === '\n' && text[i + 1] === '\n') {
      while (i + 1 < text.length && text[i + 1] === '\n') {
        buffer += text[i + 1];
        i += 1;
      }
      const trimmed = buffer.trim();
      if (trimmed) units.push({ kind: 'text', text: trimmed });
      units.push({ kind: 'break', text: '' });
      buffer = '';
      continue;
    }
    if ('。！？；!?;'.includes(ch)) {
      const trimmed = buffer.trim();
      if (trimmed) units.push({ kind: 'text', text: trimmed });
      buffer = '';
    }
  }
  const tail = buffer.trim();
  if (tail) units.push({ kind: 'text', text: tail });
}

/** 切成句子/段落/公式原子单元；公式整体不拆 */
export function splitMathUnits(text: string): MathUnit[] {
  const normalized = normalizeDelimiters(text);
  const { spans } = findMathSpans(normalized);
  const units: MathUnit[] = [];
  let cursor = 0;
  for (const span of spans) {
    pushTextUnits(units, normalized.slice(cursor, span.start));
    units.push({ kind: 'math', text: normalized.slice(span.start, span.end) });
    cursor = span.end;
  }
  pushTextUnits(units, normalized.slice(cursor));
  return units;
}

function readGroup(input: string, index: number): { content: string; next: number } {
  if (input[index] === '{') {
    let depth = 1;
    let cursor = index + 1;
    let content = '';
    while (cursor < input.length && depth > 0) {
      const ch = input[cursor];
      if (ch === '\\') {
        content += ch + (input[cursor + 1] ?? '');
        cursor += 2;
        continue;
      }
      if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          cursor += 1;
          break;
        }
      }
      content += ch;
      cursor += 1;
    }
    return { content, next: cursor };
  }
  if (input[index] === '\\') {
    const match = /^\\([a-zA-Z]+|[\s\S])/.exec(input.slice(index));
    if (match) return { content: match[0], next: index + match[0].length };
  }
    const single = input[index] ?? '';
    return { content: single, next: Math.min(input.length, index + 1) };
}

function formatRows(body: string): string {
  const rows = body
    .split(/\\\\/)
    .map((row) => row.trim())
    .filter(Boolean);
  return rows
    .map((row) =>
      row
        .split('&')
        .map((cell) => convertLatexBody(cell.trim()).replace(/^[，,；;]\s*/, '').replace(/[，,；;]\s*$/, ''))
        .filter(Boolean)
        .join('，'),
    )
    .join('；');
}

function formatFraction(numerator: string, denominator: string): string {
  const top = convertLatexBody(numerator);
  const bottom = convertLatexBody(denominator);
  const simple = /^[0-9A-Za-z\u4e00-\u9fa5]+$/;
  if (simple.test(top) && simple.test(bottom)) return `${top}/${bottom}`;
  return `(${top})/(${bottom})`;
}

function convertLatexBody(input: string): string {
  let text = input
    .replace(/\\begin\{cases\}([\s\S]*?)\\end\{cases\}/g, (_match, body: string) => `\\{ ${formatRows(body)} \\}`)
    .replace(
      /\\begin\{(aligned|align|array|gathered|split)\}([\s\S]*?)\\end\{\1\}/g,
      (_match, _env: string, body: string) => formatRows(body.replace(/^\s*\{[^{}]*\}/, '')),
    )
    .replace(/\\begin\{[a-zA-Z*]+\}|\\end\{[a-zA-Z*]+\}/g, '');

  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      const match = /^\\([a-zA-Z]+|[\s\S])/.exec(text.slice(i));
      if (!match) {
        i += 1;
        continue;
      }
      const token = match[1];
      i += match[0].length;
      if (token === '\\') {
        out += ', ';
        continue;
      }
      if (SPACING_COMMANDS.has(token)) {
        out += SPACING_COMMANDS.get(token) ?? '';
        continue;
      }
      if (token === 'frac' || token === 'dfrac' || token === 'tfrac' || token === 'cfrac') {
        const numerator = readGroup(text, i);
        i = numerator.next;
        const denominator = readGroup(text, i);
        i = denominator.next;
        out += formatFraction(numerator.content, denominator.content);
        continue;
      }
      if (token === 'binom') {
        const top = readGroup(text, i);
        i = top.next;
        const bottom = readGroup(text, i);
        i = bottom.next;
        out += `C(${convertLatexBody(top.content)},${convertLatexBody(bottom.content)})`;
        continue;
      }
      if (token === 'sqrt') {
        let degree = '';
        if (text[i] === '[') {
          const close = text.indexOf(']', i + 1);
          if (close > i) {
            degree = convertLatexBody(text.slice(i + 1, close));
            i = close + 1;
          }
        }
        const group = readGroup(text, i);
        i = group.next;
        const content = convertLatexBody(group.content);
        out += degree ? `${content}^(1/${degree})` : `√(${content})`;
        continue;
      }
      if (token === 'mathbb') {
        const group = readGroup(text, i);
        i = group.next;
        const content = convertLatexBody(group.content);
        out += DOUBLE_STRUCK[content] ?? content;
        continue;
      }
      if (TEXT_WRAPPER_COMMANDS.has(token)) {
        const group = readGroup(text, i);
        i = group.next;
        out += convertLatexBody(group.content);
        continue;
      }
      if (SYMBOL_MAP[token] !== undefined) {
        out += SYMBOL_MAP[token];
        continue;
      }
      // 未知命令保留名字和参数内容，避免整段丢失
      out += token;
      if (text[i] === '{') {
        const group = readGroup(text, i);
        i = group.next;
        out += convertLatexBody(group.content);
      }
      continue;
    }
    if (ch === '^' || ch === '_') {
      const group = readGroup(text, i + 1);
      i = group.next;
      const content = convertLatexBody(group.content);
      out += content.length === 1 ? `${ch}${content}` : `${ch}(${content})`;
      continue;
    }
    if (ch === '{') {
      const group = readGroup(text, i);
      i = group.next;
      out += convertLatexBody(group.content);
      continue;
    }
    if (ch === '}') {
      i += 1;
      continue;
    }
    if (ch === '&') {
      out += '，';
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function stripMarkdown(text: string): string {
  return text
    .replace(/```(?:markdown|md|ts|text)?\s*([\s\S]*?)```/gi, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/__([^_]+)__/g, '$1');
}

/** LaTeX/混合 Markdown 转可读纯文本；输出不含 $、反斜杠命令与 ** */
export function latexToPlain(input: string): string {
  const normalized = normalizeDelimiters(input);
  const { spans } = findMathSpans(normalized);
  let out = '';
  let last = 0;
  for (const span of spans) {
    out += normalized.slice(last, span.start);
    out += convertLatexBody(span.body);
    last = span.end;
  }
  out += normalized.slice(last);
  return stripMarkdown(out)
    .replace(/\\[a-zA-Z]+(?:\{[^{}]*\})?/g, '')
    .replace(/\\/g, '')
    .replace(/\$/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,;])/g, '$1')
    .replace(/^[，。；、,;:：)）\s]+/, '')
    .replace(/\s*([，。；、！？：])\s*/g, '$1')
    .trim();
}

/** 检查 $ 是否成对、公式内花括号与 begin/end 是否配对 */
export function hasBalancedMath(text: string): boolean {
  const normalized = normalizeDelimiters(text);
  const { spans, unclosed } = findMathSpans(normalized);
  if (unclosed > 0) return false;
  for (const span of spans) {
    const body = span.body.replace(/\\[{}]/g, '').replace(/\\\\/g, '');
    let braces = 0;
    for (const ch of body) {
      if (ch === '{') braces += 1;
      else if (ch === '}') braces -= 1;
      if (braces < 0) return false;
    }
    if (braces !== 0) return false;
    const begins = (body.match(/\\begin\{/g) ?? []).length;
    const ends = (body.match(/\\end\{/g) ?? []).length;
    if (begins !== ends) return false;
  }
  return true;
}

/** 引用摘要：尽量落在句末，不把公式断在半截；输入应当是 plain 文本 */
export function makeSnippet(plain: string, limit = 160): string {
  const text = plain.replace(/\s+/g, ' ').trim();
  if (text.length <= limit) return text;
  const head = text.slice(0, limit);
  let cut = -1;
  for (const mark of ['。', '！', '？', '；', '.', '!', '?', ';']) {
    cut = Math.max(cut, head.lastIndexOf(mark));
  }
  if (cut < Math.floor(limit * 0.6)) cut = limit - 1;
  const result = text.slice(0, cut + 1).replace(/^[，。；、,;:：)）\s]+/, '').trimEnd();
  return `${result}…`;
}
