/**
 * T7 回归：公式切片与纯文本化。
 * 用法（在 server/ 目录下）：
 *   node --import jiti/register scripts/check-chunk-math.ts
 */

import { chunkBlocks, type ChunkDraft } from '../src/documents/chunker.ts';
import { compactMath, hasBalancedMath, latexToPlain, makeSnippet, splitMathUnits } from '../src/documents/math-text.ts';
import type { ParsedBlock } from '../src/documents/parsers.ts';

let failures = 0;
function report(ok: boolean, name: string, detail = ''): void {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
}

function chunksOf(text: string, page = 1): ChunkDraft[] {
  return chunkBlocks([{ text, chapter: '测试章', page }]);
}

function allBalanced(chunks: ChunkDraft[]): boolean {
  return chunks.every((chunk) => hasBalancedMath(chunk.text));
}

function hasBrokenEnding(chunks: ChunkDraft[]): boolean {
  return chunks.some((chunk) => /\\[a-zA-Z]+\s*$/.test(chunk.text));
}

function hasMarkdownResidue(chunks: ChunkDraft[]): boolean {
  return chunks.some((chunk) => chunk.text_plain.includes('**') || chunk.text_plain.includes('$') || /\\[a-zA-Z]+/.test(chunk.text_plain));
}

// 1. 长公式段落：公式整体保留，不在 \frac / 命令中间断开
const rows = Array.from(
  { length: 20 },
  (_, i) => `\\dfrac{a_{${i + 1}}b_{${i + 1}}}{b_{${i + 1}}^{2}+b_{${i + 1}}m}=1`,
).join('\\\\');
const longFormula =
  `证明如下恒等式。$\\begin{aligned}${rows}\\end{aligned}$，由此可得结论成立，且等号条件为$a=b$。`;
const longChunks = chunksOf(longFormula);
report(longChunks.length <= 2, '长公式段落不被切碎', `${longChunks.length} chunks`);
report(allBalanced(longChunks), '长公式切片 $ 成对');
report(!hasBrokenEnding(longChunks), '长公式切片不以 \\command 结尾');
report(longChunks.some((chunk) => chunk.text.includes('\\begin{aligned}') && chunk.text.includes('\\end{aligned}')), 'aligned 环境同片');
report(longChunks.every((chunk) => chunk.text.length <= 880 || chunk.text.includes('\\begin{aligned}')), '普通片 <=880，原子公式独占');

// 2. cases 环境同片
const cases = '$L(a,b)=\\begin{cases}\\dfrac{a-b}{\\ln a-\\ln b},&a\\neq b\\\\a,&a=b\\end{cases}$';
const casesChunks = chunksOf(`对数平均不等式：${cases}，常用于极值点偏移。`);
report(casesChunks.length === 1, 'cases 短段不拆', `${casesChunks.length} chunks`);
report(casesChunks[0].text.includes('\\begin{cases}') && casesChunks[0].text.includes('\\end{cases}'), 'cases 环境同片');
report(!casesChunks[0].text_plain.includes('\\begin'), 'cases 纯文本无 begin 残留');
report(casesChunks[0].text_plain.includes('{') && casesChunks[0].text_plain.includes('}'), 'cases 纯文本保留花括号');

// 3. 同章同页短块合并
const shortBlocks: ParsedBlock[] = [
  { text: '第一段'.repeat(60), chapter: 'A', page: 1 },
  { text: '第二段'.repeat(60), chapter: 'A', page: 1 },
];
const merged = chunkBlocks(shortBlocks);
report(merged.length === 1, '同章同页短块合并', `${merged.length} chunks`);
report(merged[0].text.startsWith('第一段') && merged[0].text.includes('第二段'), '合并保留两段内容');

// 4. 跨页不合并、不重叠
const crossPage = chunkBlocks([
  { text: `第一页标记${'甲'.repeat(400)}`, chapter: 'A', page: 1 },
  { text: `第二页标记${'乙'.repeat(400)}`, chapter: 'A', page: 2 },
]);
report(crossPage.length === 2, '跨页保持两片', `${crossPage.length} chunks`);
report(crossPage[0].text.includes('第一页标记') && !crossPage[0].text.includes('第二页标记'), '第一片不含第二页');
report(crossPage[1].text.includes('第二页标记') && !crossPage[1].text.includes('第一页标记'), '第二片不含第一页');

// 5. 货币 $ 不误判为公式
const currency = latexToPlain('价格 $5 元，下一处 $6，合计 11 元。');
report(currency === '价格 5 元，下一处 6，合计 11 元。', '货币 $ 不当公式', currency);
report(!currency.includes('$'), '货币纯文本无 $');

// 6. latexToPlain 12 组
const plainCases: [string, string][] = [
  ['$e^x \\geq x+1$', 'e^x ≥ x+1'],
  ['$x \\in \\R$', 'x ∈ ℝ'],
  ['$\\frac{a}{b}$', 'a/b'],
  ['$\\dfrac{a+b}{2}$', '(a+b)/(2)'],
  ['$\\sqrt{ab}$', '√(ab)'],
  ['$\\binom{n}{k}$', 'C(n,k)'],
  ['$\\mathbb{R}$', 'ℝ'],
  ['$a \\leq b$', 'a ≤ b'],
  ['$x^2+y_1$', 'x^2+y_1'],
  ['**加粗** $x$', '加粗 x'],
  ['价格 $5 元', '价格 5 元'],
  ['$\\begin{cases}1,&x>0\\\\0,&x\\leq 0\\end{cases}$', '{ 1，x>0；0，x≤ 0 }'],
];
for (const [input, expected] of plainCases) {
  const actual = latexToPlain(input);
  report(actual === expected, `latexToPlain ${input}`, actual);
}

// 7. 纯文本不得残留命令、$、Markdown
for (const chunk of longChunks.concat(casesChunks)) {
  report(!hasMarkdownResidue([chunk]), `纯文本无残留 ${chunk.text.slice(0, 16)}`, chunk.text_plain.slice(0, 40));
}

// 8. makeSnippet 落在句末且不超长
const longPlain = `${'甲'.repeat(100)}。${'乙'.repeat(100)}。${'丙'.repeat(100)}。`;
const snippet = makeSnippet(longPlain, 160);
report(snippet.length <= 161, 'snippet <= limit+1', `${snippet.length}`);
report(snippet.endsWith('…'), 'snippet 截断带省略号');
report(!snippet.includes('$') && !snippet.includes('\\'), 'snippet 无数学源码');
report(makeSnippet('短文本', 160) === '短文本', 'snippet 短文本原样返回');

// 9. 幂等：compact 与 chunkBlocks 重复执行结果一致
const compacted = compactMath(longFormula).text;
report(compactMath(compacted).text === compacted, 'compactMath 幂等');
report(JSON.stringify(chunksOf(longFormula)) === JSON.stringify(longChunks), 'chunkBlocks 幂等');

// 10. splitMathUnits 公式为原子单元
const units = splitMathUnits('甲$\\frac{a}{b}$乙');
report(units.some((unit) => unit.kind === 'math' && unit.text === '$\\frac{a}{b}$'), '公式是原子单元');

console.log(failures === 0 ? 'ALL PASS' : `---\n${failures} FAILED`);
process.exitCode = failures === 0 ? 0 : 1;
