# 施工文档：PDF/OCR 公式切片与检索乱码治理

| 项 | 内容 |
| --- | --- |
| 版本 | v0.1（执行稿） |
| 编制时间 | 2026-11-25 |
| 事实基线 | `7d1b232` + 当前工作区未提交改动（`server/scripts` 注释整理） |
| 触发问题 | 知识库引用列表 6 条全部出现 `$e^x \geq x+1$`、`\begin{cases}`、`ac{a+m}{b+m}`、`**十一、基本不等式**` 等“乱码” |
| 方案性质 | 修复切片边界 + 引入原文/可读文本双字段 + 调整检索字段；不重跑 OCR、不换解析引擎 |
| 预估工期 | 4.5 人日（P0 2 人日 / P1 1.5 人日 / P2 1 人日） |
| 当前状态 | 待实施 |

## 0. 结论摘要

这不是字符编码乱码。OCR（Docling / 视觉模型）按提示词把公式输出成 LaTeX，而切片器在**字符级硬切**，把 `\frac{...}` 这类命令切成两半；原文又未经处理直接进入 embedding、BM25、引用 snippet 和模型上下文，所以每条都“带字符乱码”。

当前实现有 5 个结构性问题：

1. **公式先被拆散**：`parseMarkdown` 以空行分段，`chunkBlocks` 又用 `split(/\n+/)` 二次拆段，多行 `$$...$$` 被拆成 `$$`、`\begin{cases}`、`\end{cases}` 几个“段落”。
2. **按字符硬切**：`windowSplit` 按 720 字符切，只认 `。；\n`，不认 `$...$`；公式内没有句号时必然腰斩。
3. **重叠区从命令中间起头**：`applyOverlap` 直接取前片最后 80 字符，再按标点裁，起点可能落在 `\dfrac` 中间，下一片开头就是 `ac{a+m}` 这类残片。
4. **原文直接入库**：`chunks.text` 同时用于 embedding、BM25、snippet 和 LLM 上下文，`\dfrac`、`$$` 成了检索噪声，前端又是纯文本展示，所以“全是乱码”。
5. **上下文只看 160 字**：`buildCitationContext` 用的是 `snippet`，公式经常在截断处断开，模型拿到的也是断片。

实测复现（当前代码，见 §1.2）：一个 1380 字的公式段落被切成 3 片，`$` 数量分别为 1 / 1 / 3，全部不平衡；第 1 片以 `=\d` 结尾，第 2 片以 `b_{5}-a_{5}m` 开头。

修复分三层，互不依赖、可独立上线：

- **P0 切片完整性**：识别数学段 → 公式作为原子单元 → 只在单元边界切 → 安全重叠。解决“断片”。
- **P1 可读性与上下文**：新增 `text_plain` 字段（LaTeX→可读文本），embedding / snippet / 精排改用 `text_plain`；原文保留给 KaTeX 和模型；上下文改用完整切片而非 160 字。
- **P2 检索字段**：Milvus 升 v2 collection，BM25 输入改为 `text_plain`，与 dense 对齐；全量重建索引。

## 1. 现象与证据

### 1.1 截图逐条判定

| # | 可见片段 | 判定 |
| --- | --- | --- |
| [1] | `$e^x \geq x + 1$`、`$x \in \R$` | LaTeX 源码未渲染；`\R` 是 Docling 的非标准简写 |
| [2] | `$L(a,b)=\begin{cases}\dfrac{a-b}{\ln a-\ln b}(a\neq b)\\a(a=b)\end{cases}$` | 公式完整但被压成一行、`\begin{cases}` 未换行，可读性差 |
| [3] | `⑯ $h(x)=\ln x-\dfrac{(x+5)(x-1)}{4x+2}\leq 0$` | OCR 噪声字符 + LaTeX + `**题型三**` Markdown 残留 |
| [4] | `**1、ALG 不等式的证明(指数)**` | Markdown 加粗标记未清理 |
| [5] | `ac{a+m}{b+m}-\dfrac{a}{b}=...` | **真断片**：`\frac` 丢了 `\fr`，重叠/硬切从命令中间开始 |
| [6] | `$e^x \geq ex$` … `\dfrac{e}{2}x^2+c$` | LaTeX 未渲染；`ex` 是 e·x 的连写，纯文本下与 `e^x` 易混，应写成 `e\cdot x` |

共同特征：多数条目 `chapter` 为空（界面显示“未分章”，仅 [4] 解析出 `>> (3) 指数平均不等式` 层级），snippet 取前 160 字，公式很容易在截断点断掉。

### 1.2 当前实现实测复现

用当前 `chunkBlocks` 跑一个含长公式的段落（完整脚本见附录 B）：

```ts
// 输入：1380 字段落 = 前言 + 12 段 \dfrac 恒等式 + 结论（完整构造见附录 B）
const chunks = chunkBlocks([{ text, chapter: '基本不等式', page: 7 }]);
```

实际输出：

```text
--- [1] len=720
start: "证明如下恒等式。$\\begin{aligned}\\dfrac{a_{0"
end  : "m}{b_{6}+m}-\\dfrac{a_{6}}{b_{6}}=\\d"
dollars: 1 UNBALANCED
--- [2] len=720
start: "b_{5}-a_{5}m}{b_{5}^{2}+b_{5}m}+\\df"
end  : "_{11}^{2}+b_{11}m}\\end{aligned}$，由此"
dollars: 1 UNBALANCED
--- [3] len=100
start: "{a_{11}b_{11}+b_{11}m-a_{11}b_{11}-"
dollars: 3 UNBALANCED
```

第 1 片末尾 `=\d` 是 `\dfrac` 的前两个字符；第 2 片开头是公式中间；三片的 `$` 都不成对。这与截图 [5] 的 `ac{a+m}` 是同一类问题。

### 1.3 链路与责任点

```text
PDF → analyzePdf ─┬─ 文本页 → parsePdf / parseText ───────────────┐
                  └─ 扫描页 → Docling / 视觉 OCR → ocr_pages.markdown → parseMarkdown ─┤
                                                                                    ├→ chunkBlocks
                                                                                    └→ rebuildChunksFromOcr ─┘
                                                                    ↓
                                                    chunks.text（原文，无副本）
                                                                    ↓
                    embedTexts(text) + Milvus text（BM25 + 展示） + snippet(160) + buildCitationContext
```

| 阶段 | 代码位置 | 问题 |
| --- | --- | --- |
| Markdown 分段 | `server/src/documents/parsers.ts:16-43` | 空行即 flush，多行公式被拆开 |
| 二次拆段 | `server/src/documents/chunker.ts:37-40` | `block.text.split(/\n+/)` 把公式行拆成独立“段落” |
| 硬切 | `server/src/documents/chunker.ts:73-92` | 720 字硬切，只找 `。；\n` |
| 重叠 | `server/src/documents/chunker.ts:94-102` | `slice(-80)` 后按标点裁，可从命令中间起头 |
| OCR 提示词 | `server/src/documents/pdf-ocr.ts:317-322` | 明确要求输出 LaTeX，但没有约束命令集/加粗 |
| 切片重建 | `server/src/documents/pdf-ocr.ts:439-461` | 直接把 markdown 原文写进 `chunks.text` |
| 索引 | `server/src/rag/service.ts:44` | `embedTexts(chunks.map(c => c.text))` |
| 精排 | `server/src/rag/service.ts:116` | Cross-Encoder 输入同样是原文 |
| 引用 | `server/src/rag/service.ts:140` | snippet = `text.slice(0,160)` |
| 上下文 | `server/src/rag/service.ts:153-160` | 模型只拿到 160 字 snippet |
| 前端 | `web/src/views/ChatView.vue:642` | `<p>{{ c.snippet }}</p>` 纯文本，不渲染公式 |
| 向量库 | `server/src/rag/milvus.ts:63-106` | `text` 同时承担 BM25 输入和展示 |

### 1.4 为什么“每条都带”

这是一本 108 页的公式手册，500–800 字的窗口里通常有 3–8 个 `$...$`。按字符切时，边界落在公式内部的概率与公式字符占比同阶；一次切错还会通过 80 字重叠污染下一片。因此不是偶发，而是每条必中。

## 2. 目标、非目标与验收口径

### 2.1 目标

| 编号 | 目标 | 对应问题 |
| --- | --- | --- |
| G1 | 任何 chunk 内公式完整：`$` 成对、`\begin/\end` 配对、不出现被截断的命令 | 断片 |
| G2 | 公式作为原子单元参与切片，长度上限允许被单个超长公式突破 | 硬切 |
| G3 | 新增 `text_plain`：无 `$`、无 `\`、无 `**`，公式转为可读文本 | 乱码展示 |
| G4 | embedding、BM25、精排、snippet 使用 `text_plain`；原文只用于展示/生成 | 检索噪声 |
| G5 | 模型上下文使用完整切片（≤800 字），不再用 160 字 snippet | 上下文截断 |

### 2.2 非目标

- 不重新 OCR、不更换 Docling / 视觉模型、不调整 `OCR_DPI`。
- 不引入 MathML、公式图片或公式检索专用索引。
- 不重做前端 Markdown 渲染；复用现有 `web/src/utils/math.ts` 的 KaTeX 管线。
- 不改分页、章节推断、权限与多账号模型。

### 2.3 验收口径

| 指标 | 现状 | 目标 |
| --- | --- | --- |
| 目标 PDF 的断片 chunk（`$` 不成对或命令截断） | 抽样 6/6 命中 | 0 |
| 引用 snippet 含 `$` / `\frac` / `**` | 6/6 | 0 |
| 单 chunk 长度 | 有 720 硬切 | 重叠前 ≤800；含重叠 ≤880；单个超长公式例外 |
| 目标查询“对数平均不等式”Top1 | 片段从公式中间开始 | 以完整中文句开头，snippet 可读 |
| `check:chunk-math` | 不存在 | ALL PASS |
| `tsc -p server/tsconfig.json --noEmit` | 基线 | 不新增错误 |
| Web 构建 | 通过 | 通过 |

## 3. 总体设计

### 3.1 三层防线

```text
第一层 输入规范化   compactMath：公式压成单行、统一命令、去 \\[2pt]
第二层 切片保完整   splitMathUnits：公式=原子单元；packUnits：只在单元边界切；safeOverlap：整单元重叠
第三层 双文本       text（原文，展示/生成） + text_plain（可读，embedding/BM25/snippet/精排）
```

### 3.2 目标数据流

```text
ocr_pages.markdown / parsePdf 文本
        ↓ compactMath（多行公式压平、\le→\leq、去 \\[2pt]）
        ↓ parseMarkdown（标题/段落）
        ↓ splitMathUnits：text 句 / math 原子 / paragraph break
        ↓ packUnits：500–800 字，章节或页码变化即 flush
        ↓ safeOverlap：只重叠完整单元
chunks { text, text_plain, chapter, page }
        ├→ embedding(text_plain)
        ├→ Milvus v2：text=原文（展示）、text_plain（BM25）
        └→ snippet(text_plain) / buildCitationContext(text)
```

### 3.3 不变量

| 编号 | 不变量 | 校验方式 |
| --- | --- | --- |
| I1 | 每个 chunk 的未转义 `$` 数量为偶数，`$$` 成对 | 正则计数 |
| I2 | 不存在以 `\命令` 结尾或从参数中间开头的 chunk | 结束符/起始符检查 + 公式区间包含检查 |
| I3 | 重叠前 `len ≤ 800`；含重叠 `≤880`；单个原子单元本身超长时例外 | 长度断言 |
| I4 | `text_plain` 不含 `$`、反斜杠命令、`**`、`` ` `` | 字符集断言 |
| I5 | 同输入两次切片结果完全一致 | 快照对比 |
| I6 | 除空白归一外不丢原文；`text` 仍是 OCR 原文 | 与源文对比（忽略数学段内空白） |

## 4. 详细设计

### 4.1 新增模块 `server/src/documents/math-text.ts`

对外 API：

```ts
export interface MathUnit { kind: 'text' | 'math' | 'break'; text: string }

/** 公式压平 + 命令归一；返回未闭合数量，供 OCR 质量统计 */
export function compactMath(markdown: string): { text: string; unclosed: number }

/** 把文本切成句子/段落/公式原子单元 */
export function splitMathUnits(text: string): MathUnit[]

/** LaTeX → 可读纯文本（保留数学含义，不保留命令） */
export function latexToPlain(input: string): string

/** 未转义 $ 是否成对、\begin/\end 是否配对 */
export function hasBalancedMath(text: string): boolean

/** 从可读文本生成 ≤160 字、尽量落在句末的引用摘要 */
export function makeSnippet(plain: string, limit = 160): string
```

#### 4.1.1 数学段扫描规则

- 先处理代码围栏与行内代码：围栏内、反引号内的内容原样保留，不识别为公式。
- 块级公式 `$$...$$`：允许跨行（compact 之后通常单行）；最多向后找 4000 字符，找不到闭合则视为普通文本。
- 行内公式 `$...$`：必须在同一行内闭合；长度 ≤200 直接认定为公式。200–4000 字时还必须同时含数学特征（`\`、`^`、`_`、`{`、`}`、`=`、`<`、`>`、`+`、`-`、`*`、`/`、`≤`、`≥`）且不含中文句号/分号，否则整对 `$` 都按普通文本处理（避免把“价格 $5 元 … 下一处 $”误判为公式，也兼容 OCR 产出的超长单行公式）。
- `\$` 为转义美元，跳过。
- `\[...\]` / `\(...\)` 统一转成 `$$...$$` / `$...$`。
- 未闭合计数 `unclosed` 写入 OCR 页面统计，不计入置信度惩罚（避免历史页大面积降分），仅用于迁移报告。

#### 4.1.2 `compactMath` 规则

1. 每个公式段内部：连续空白（含换行、多个空格）→ 单个空格；`\\` 行分隔符保持。
2. `\[...\]`、`\(...\)` → `$$...$$`、`$...$`。
3. `\le`（后面不是字母）→ `\leq`；`\ge` → `\geq`。
4. 去掉可选行距 `\\[2pt]`、`\\[6pt]` 等，保留 `\\`。
5. 不去除 `**`、不删除 `⑯`；这些在 `latexToPlain` 阶段处理，原文保留。
6. 幂等：对已 compact 的文本再跑一次结果不变。

`compactMath` 必须在 `parseMarkdown` / `parseText` **之前**调用；否则空行已经把多行公式拆散，后续无法还原。落点：

- `pdf-ocr.ts` 的 `pageBlocks()`：`parseMarkdown(compactMath(row.markdown).text)`；
- `documents/service.ts` 的文本解析路径：`parsePdf` / `parseMarkdown` / `parseText` 的入口统一 compact（建议直接在 `parsers.ts` 各解析函数开头调用，避免遗漏）。

#### 4.1.3 `latexToPlain`

实现要点：

1. 先清理 Markdown：`**x**`、`__x__` → `x`；行内代码反引号去掉；`[文字](url)` → `文字`；`[图]` 保留。
2. 公式段交给递归解析器：读 `\command`，按需读 `{...}` 参数（支持嵌套花括号），按下表输出。
3. 未知命令：去掉反斜杠保留命令名，参数内容拼接输出（如 `\foo{甲}{乙}` → `foo甲乙`），保证不丢字。
4. 命令表（节选，实施时按此扩展）：

| LaTeX | 纯文本 | 说明 |
| --- | --- | --- |
| `\frac{a}{b}` / `\dfrac` / `\tfrac` | `a/b` 或 `(a)/(b)` | 参数为单 token 时不加括号 |
| `\sqrt{x}` | `√(x)` | |
| `\sqrt[n]{x}` | `x^(1/n)` | |
| `x^{2}` / `x_{n}` | `x^(2)` / `x_(n)` | 上下标保留含义 |
| `\begin{cases}…\end{cases}` | `{ 行1；行2 }` | 行内 `&` → `，`，`\\` → `；` |
| `\begin{aligned}…\end{aligned}` | 行用 `；` 连接 | 多行推导 |
| `\R` / `\N` / `\Z` / `\Q` / `\C` | `ℝ` / `ℕ` / `ℤ` / `ℚ` / `ℂ` | Docling 简写 |
| `\leq` `\geq` `\neq` `\approx` `\equiv` | `≤ ≥ ≠ ≈ ≡` | |
| `\in` `\notin` `\subset` `\subseteq` `\cup` `\cap` | `∈ ∉ ⊂ ⊆ ∪ ∩` | |
| `\forall` `\exists` `\infty` `\varnothing` | `∀ ∃ ∞ ∅` | |
| `\Rightarrow` `\Leftrightarrow` `\to` `\rightarrow` | `⇒ ⇔ → →` | |
| `\times` `\cdot` `\div` `\pm` `\mp` | `× · ÷ ± ∓` | |
| `\angle` `\triangle` `\odot` `\parallel` `\perp` | `∠ △ ⊙ ∥ ⊥` | |
| `\alpha`…`\omega` | 对应希腊字母 | 常用 24 个全量映射 |
| `\text{…}` `\mathrm{…}` `\operatorname{…}` | 参数内容 | |
| `\left` `\right` `\,` `\;` `\:` `\quad` `\qquad` `\!` | 空 / 单个空格 | |
| `\\`（非 cases） | `, ` | 换行转逗号 |
| `\%` `\{` `\}` | `%` `{` `}` | |

5. 输出后再做一次空白归一：多空格→单空格，去掉公式前后的多余标点（如 `，$` 后紧跟 `，` 时去重）。
6. 示例：

| 输入 | 输出 |
| --- | --- |
| `$e^x \geq x+1$` | `e^x≥x+1` |
| `$x \in \R$` | `x∈ℝ` |
| `$\dfrac{a-b}{\ln a-\ln b}$` | `(a-b)/(ln a-ln b)` |
| `$\sqrt{ab}\leq\dfrac{a+b}{2}$` | `√(ab)≤(a+b)/2` |
| `$\begin{cases}6,&x\leq-3\\-2x,&-3<x<3\\-6,&x\geq3\end{cases}$` | `{ 6，x≤-3；-2x，-3<x<3；-6，x≥3 }` |
| `$L(a,b)=\begin{cases}\dfrac{a-b}{\ln a-\ln b},&a\neq b\\a,&a=b\end{cases}$` | `L(a,b)={ (a-b)/(ln a-ln b)，a≠b；a，a=b }` |

#### 4.1.4 `makeSnippet`

1. 输入 `text_plain`，换行与连续空白→单空格。
2. 超过 `limit` 时，从 `limit` 位置向前找最近的 `。！？；`，切在其后；找不到且已超过 `limit*0.6`，直接硬切。
3. 去掉开头残留的 `，` `；` `、` `)` 等；结尾补 `…`。
4. 输出不含 `$`、`\`、`**`。

### 4.2 `chunker.ts` 重写

常量不变：`TARGET_MAX=800`、`MIN_CHUNK=500`、`OVERLAP=80`。

```ts
interface ChunkInternal {
  text: string; text_plain: string; chapter: string; page?: number;
  units: MathUnit[]                     // 仅内存，用于 safeOverlap，不落库
}

function chunkBlocks(blocks: ParsedBlock[]): ChunkDraft[] {
  const out: ChunkInternal[] = []
  let buffer: MathUnit[] = []
  let chapter = '', page: number | undefined

  const flush = () => {
    if (!buffer.length) return
    const raw = joinUnits(buffer)        // 单元直接拼接；句子标点已随单元保留
    out.push({ text: raw, text_plain: latexToPlain(raw), chapter, page, units: buffer })
    buffer = []
  }
  const emitAtomic = (unit: MathUnit) => {
    out.push({ text: unit.text, text_plain: latexToPlain(unit.text), chapter, page, units: [unit] })
  }

  for (const block of blocks) {
    if (block.chapter !== chapter || block.page !== page) flush()
    chapter = block.chapter; page = block.page
    for (const unit of splitMathUnits(block.text)) {
      if (unit.kind === 'break') { flush(); continue }
      // 单个公式/句子超过上限：独占一片，不拆
      if (unit.text.length > TARGET_MAX) { flush(); emitAtomic(unit); continue }
      // 超出上限就先 flush；MIN_CHUNK 只用于后处理合并，不参与切分
      if (buffer.length && bufferLen(buffer) + unit.text.length > TARGET_MAX) flush()
      buffer.push(unit)
      if (bufferLen(buffer) >= TARGET_MAX) flush()
    }
  }
  flush()
  return mergeShortChunksAndOverlap(out)
}
```

关键规则：

1. **公式原子**：`math` 单元永不拆分；公式或整句本身 >800 时独占一个 chunk（允许突破上限）。
2. **flush 时机**：章节变化、页码变化、段落 break、达到上限、遇到超长公式前。
3. **短块合并**：后处理把 `<500` 且同章节同页的相邻块合并，前提是合并后 ≤800；不再使用“buffer 未满就无条件追加”的旧逻辑（旧逻辑可能超过 800）。长度判定在 overlap 之前，overlap 最多再加 80 字。
4. **句子切分**：`text` 单元在 `。！？；\n` 后断开，标点跟随前句；不切逗号，避免公式前后的短句被拆碎。
5. **重叠**：

```ts
function safeOverlap(prev: ChunkInternal, cur: ChunkInternal): ChunkInternal {
  if (prev.chapter !== cur.chapter || prev.page !== cur.page) return cur
  const tail: MathUnit[] = []
  let len = 0
  for (const u of [...prev.units].reverse()) {
    if (len + u.text.length > OVERLAP) break
    tail.unshift(u); len += u.text.length
  }
  if (!tail.length) return cur
  const prefix = joinUnits(tail).replace(/^\s+/, '')
  if (!prefix) return cur
  return {
    ...cur,
    text: `${prefix}\n${cur.text}`,
    text_plain: `${latexToPlain(prefix)}\n${cur.text_plain}`,
    units: [...tail, ...cur.units],
  }
}
```

6. **保留 `units`**：`ChunkInternal` 保存单元数组（不落库），仅用于 overlap；对外只暴露 `text` / `text_plain`。
7. **确定性**：不使用随机数；同一输入顺序固定。

### 4.3 数据模型变更（SQLite）

```sql
ALTER TABLE chunks ADD COLUMN text_plain TEXT NOT NULL DEFAULT '';
```

`store.ts` 同步：

- `CREATE TABLE chunks` 增加列（新库）；
- 启动时 `if (!hasColumn('chunks','text_plain')) db.exec(...)`（旧库，沿用现有 `hasColumn` 模式，见 `store.ts:474`）；
- `ChunkRow` 增加 `text_plain: string`；
- `insertChunks` 的 INSERT 语句增加该列；
- 所有插入点必须传值：

| 插入点 | 文件:行 |
| --- | --- |
| 上传解析 | `server/src/documents/service.ts:193-203` |
| 重新解析 | `server/src/documents/service.ts:257-267` |
| OCR 切片重建 | `server/src/documents/pdf-ocr.ts:448-458` |

`char_count` 继续存 `text.length`（原文长度），不改成 plain 长度。

### 4.4 Milvus v2 collection

**为什么必须新建 collection**：现有 collection 的 BM25 function 绑定在 `text` 上，Milvus 不支持原地改 function 输入；新增字段也需重建 schema。采用版本化 collection，旧集合保留可回滚。

命名与开关：

```ts
// 每次调用读取环境变量，脚本内可临时切换；不要在模块顶层缓存成常量
export function collectionVersion(): 'v1' | 'v2' {
  return (process.env.RAG_COLLECTION_VERSION ?? 'v1').trim().toLowerCase() === 'v2' ? 'v2' : 'v1';
}
// v1: edu_chunks / edu_chunks_<learner>
// v2: edu_chunks_v2 / edu_chunks_v2_<learner>
```

默认保持 `v1`，迁移完成后再切 `v2`，避免部署瞬间检索为空。

v2 schema 差异：

| 字段 | v1 | v2 |
| --- | --- | --- |
| `text` | VarChar 65535 + jieba 分析器 + BM25 输入 | VarChar 65535，**不启用分析器**，仅展示 |
| `text_plain` | 无 | VarChar 65535，`enable_analyzer=true`、`enable_match=true`、jieba + `cnalphanumonly` |
| BM25 function | `input=text` | `input=text_plain` |
| `dense_vector` | 1024 维 HNSW/COSINE | 不变 |
| `sparse_vector` | BM25 倒排 | 不变 |

代码改动：

- `insertVectors` 增加 `text_plain`；
- `hybridRecall` 的 `output_fields` 增加 `text_plain`；
- `SearchHit` 增加 `textPlain`；
- **按版本分支**：`insertVectors` / `hybridRecall` 读取 `collectionVersion()`；v1 不写、不请求 `text_plain`（旧 schema 没有该字段），v2 才启用。默认 v1 期间服务仍可正常读写旧集合。

### 4.5 索引、召回与引用

1. **embedding**：`embedTexts(chunks.map(c => c.text_plain.trim() || c.text))`。`text_plain` 为空时回退原文，保证迁移未完成的文档仍可索引。
2. **精排**：`rerank(query, candidates.map(c => c.textPlain || c.text))`，不再把 `\dfrac` 喂给 Cross-Encoder。
3. **snippet**：`makeSnippet(c.textPlain || c.text, 160)`；不含 LaTeX，前端 `<p>` 直接可读。
4. **模型上下文**：`Citation` 增加 `content?: string`（完整原文，通常 ≤800 字，超长公式除外），`buildCitationContext` 优先用 `content`，没有时回退 `snippet`。
   - SSE 与消息落库前裁剪：在 `chat/handler.ts` 的 `saveAssistant` 与 `emit('citations')` 前执行 `citations.map(({ content, ...c }) => c)`，避免每条消息多存约 4KB。
   - `answer-cache` 写入前同样裁剪；语义缓存 `rag/cache.ts` **保留** `content`，否则命中缓存后上下文会退回 160 字 snippet，单行体积约 +4KB。
5. **缓存**：索引/重建后已有 `invalidateRagCache` / `invalidateAnswerCache` 调用，无需新增；语义缓存键是 query 向量，不受 chunk 文本影响，但旧结果会被失效。
6. **兼容**：`Citation.content` 可选（`content?: string`），旧缓存/旧消息没有该字段时回退 `snippet`，不报错。

### 4.6 前端

必改：无。snippet 已是可读纯文本，`ChatView.vue:642` 保持不变。

可选（建议下一批）：引用展开时显示原文并用 KaTeX 渲染，需要在 `web/src/utils/math.ts:64` 的 `katex.renderToString` 增加 macros：

```ts
macros: { '\\R': '\\mathbb{R}', '\\N': '\\mathbb{N}', '\\Z': '\\mathbb{Z}', '\\Q': '\\mathbb{Q}', '\\C': '\\mathbb{C}' }
```

否则 Docling 的 `\R` 在 KaTeX 中会报错（当前 `throwOnError:false` 只保证不崩，不保证好看）。

### 4.7 OCR 提示词与清洗

`VISION_PROMPT` 追加约束：

```text
公式只用 KaTeX 可渲染的命令：集合符号写 \mathbb{R}，不要写 \R；
分段函数用 \begin{cases}…\end{cases}，行间用 \\ 分隔；
行内公式保持在同一行，不跨行；
不要输出 ** 加粗、不要输出页码圆圈数字。
```

说明：Docling 的输出无法用提示词约束，仍需 `compactMath` + `latexToPlain` 兜底；提示词只降低新增数据的噪声。

### 4.8 附带修复

| 问题 | 处理 | 优先级 |
| --- | --- | --- |
| “未分章” | OCR 页无 Markdown 标题时，取首行 ≤30 字作为 chapter（复用 `textChapter` 逻辑，`pdf-ocr.ts:413`） | P1，可选 |
| `**加粗**` 残留 | 只在 `text_plain` 清理；`text` 保留给模型 | P1 |
| `⑯` 等 OCR 噪声 | 不全局删除（可能是题号）；迁移报告统计，人工校对页处理 | 不做 |
| 160 字上下文 | §4.5 第 4 条 | P1 |

## 5. 任务拆分

| ID | 任务 | 主要文件 | 产出 | 预估 | 依赖 |
| --- | --- | --- | --- | --- | --- |
| T1 | 新增数学文本模块 | `server/src/documents/math-text.ts` | `compactMath` / `splitMathUnits` / `latexToPlain` / `hasBalancedMath` / `makeSnippet` | 1.0 人日 | — |
| T2 | 重写切片器 | `server/src/documents/chunker.ts` | 原子单元 packing、safeOverlap、`text_plain` 产出 | 0.5 人日 | T1 |
| T3 | 解析链路接入 | `parsers.ts`、`pdf-ocr.ts`、`documents/service.ts` | compact 前置、`buildChunksForDocument` / `resliceDocument` 抽取、插入点补字段 | 0.5 人日 | T1/T2 |
| T4 | DB 字段与迁移 | `server/src/store.ts` | `text_plain` 列、类型、`insertChunks` | 0.25 人日 | T2 |
| T5 | 检索与引用改造 | `rag/service.ts`、`rag/milvus.ts`、`chat/handler.ts` | plain 索引/精排、snippet、content 上下文、v2 schema | 0.75 人日 | T4 |
| T6 | 迁移脚本 | `server/scripts/migrate-chunks-math.ts` | dry-run/apply、重切片、重建索引、报告 | 0.5 人日 | T3/T5 |
| T7 | 单元与回归脚本 | `server/scripts/check-chunk-math.ts`、`package.json` | 切片不变量 + 转换用例 + `check:chunk-math` | 0.5 人日 | T1/T2 |
| T8 | 联调与人工验收 | 目标 PDF、前端引用列表 | 截图前后对比、索引报告 | 0.5 人日 | T5/T6 |
| 合计 | | | | **4.5 人日** | |

里程碑：

- **M1（P0，2 人日）**：T1 + T2 + T7 的切片用例 → 断片为 0，先不合入检索改动。
- **M2（P1，1.5 人日）**：T3 + T4 + T5 的 plain/snippet/context → 引用可读。
- **M3（P2，1 人日）**：v2 collection + T6 迁移 + T8 → 全量检索质量生效。

## 6. 迁移与上线

### 6.1 前置备份

```powershell
cd D:\stu
npm run backup --workspace server     # SQLite + uploads
```

确认输出路径与文件大小；生产环境按现有备份流程另存一份 `.env`。

### 6.2 执行顺序

1. 合入 T1–T5、T7；保持 `RAG_COLLECTION_VERSION` 未设置（默认 v1），服务可正常启动。
2. 跑 `check:chunk-math`，ALL PASS。
4. dry-run：确认每篇文档的“断片数 / 新切片数 / plain 空值数”。
5. `--apply --skip-index`：只重切片，核对迁移报告。
6. `--apply`：重建 v2 索引（脚本显式设置 `RAG_COLLECTION_VERSION=v2`）。
7. 服务 `.env` 设 `RAG_COLLECTION_VERSION=v2`，重启。
8. 抽查引用列表与 `check-rag` 查询；观察 24 小时。
9. 旧 `edu_chunks*` 保留 7 天后再清理（清理前确认回滚窗口已过）。

迁移期间建议停服（或至少停止上传与 OCR 任务）：SQLite 单写，重切片 + 重建索引会连续写 `chunks` 与向量库，在线执行容易出现锁等待和半套结果。只读的 `searchKnowledge` 可在停服前继续跑。

### 6.3 迁移脚本 `server/scripts/migrate-chunks-math.ts`

参数：

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `--apply` | 关闭（dry-run） | 不写库、不写向量；只统计 |
| `--doc <id>` | 全部 | 只处理指定文档 |
| `--learner <id>` | 当前学习者 | 指定账号 |
| `--all` | 关闭 | 遍历 `learners` 表全部账号 |
| `--version v2` | `v2` | 写入哪个 collection |
| `--skip-index` | 关闭 | 只重切片，不重建向量 |
| `--report <path>` | 控制台 | 输出 JSON 报告 |

流程：

1. 读取目标账号的 `documents`。
2. 每篇文档选择重切片来源：
   - 有 `ocr_pages` 且所有页 `markdown` 非空、job 状态不是 `running/queued` → 用 `ocr_pages` 重切片（`buildChunksForDocument`）；
   - 无 OCR 页 → 读原文件重新解析（`resliceDocument`，**不触发 OCR 队列**）；
   - 无 OCR 页且 `analyzePdf` 判定为扫描件 → 跳过，标 `OCR_REQUIRED`，不生成空切片。
3. 统计旧/新切片数、断片数（`hasBalancedMath`）、plain 空值、平均长度。
4. `--apply` 时替换 `chunks`，再 `indexDocument` 写 v2。
5. 每篇文档在 `runWithLearner({ learnerId: doc.learner_id, ... })` 内执行，避免多账号串库。
6. 报告字段：`document_id / learner_id / filename / route / old_chunks / new_chunks / avg_len / broken_before / broken_after / font_garbage / plain_empty / indexed / duration_ms / error`。`font_garbage` 统计字体缺 ToUnicode 产生的乱码片（含无意义 `$`），不计入 `broken_*`。顶层另有 `stored_citations: {messages, citations}`，记录旧消息引用清洗量。

注意：

- 迁移只重切片，不重跑 Docling；人工校对过的页直接复用 `ocr_pages.markdown`。
- 若 `ocr_pages` 有缺页（`status='pending'`），跳过该文档并标 `OCR_INCOMPLETE`，不生成半套切片。
- 索引失败不回滚切片（切片本身已修复），文档状态回退 `parsed` 并记录错误，可单独重试 `POST /api/documents/:id/index`。
- `embedding_cache` 以文本为 key，plain 文本会生成新缓存；这是预期成本，不清理旧缓存。

### 6.4 多账号

- 迁移脚本默认只处理当前账号；生产执行 `--all`。
- v2 collection 按 learner 分库（`edu_chunks_v2_<learner>`），与现有隔离策略一致。
- `default` 账号沿用无后缀名 `edu_chunks_v2`。

### 6.5 回滚

| 层级 | 操作 | 影响 |
| --- | --- | --- |
| 检索 | `.env` 设 `RAG_COLLECTION_VERSION=v1`，重启 | 回到旧向量；旧 `text` 字段仍存旧切片原文，引用可显示 |
| 切片 | 保留迁移前 `chunks` 表备份；需要时还原 `documents.db` | 新 plain 字段丢失，但可重跑迁移 |
| 代码 | 回退本次提交 | 旧代码不读 `text_plain`，ADD COLUMN 不影响运行 |

旧 v1 collection 的 `chunk_id` 与新切片可能同名不同文，回滚后引用以 Milvus 存储的旧 `text` 为准，可能出现页码/内容与 SQLite 轻微不一致；这是只读回滚的可接受代价，回滚窗口建议 ≤7 天。

### 6.6 本次实施结果（2026-11-25）

- 代码：T1–T7 已落地。新增 `math-text.ts`、重写 `chunker.ts`、`parsers.ts`/`pdf-ocr.ts`/`service.ts` 接入 plain、`store.ts` 增加 `text_plain`、`milvus.ts` v1/v2 双 schema、`rag/service.ts` plain embedding/精排/snippet、`chat/handler.ts` 出口裁剪、`migrate-chunks-math.ts` 与 `check-chunk-math.ts`。
- 迁移：先 `npm run backup -- --with-uploads`，备份 `server/data/backups/edu-2026-11-25T07-09-33.db` 与 `uploads-2026-11-25T07-09-33`；随后执行 `node --import jiti/register scripts/migrate-chunks-math.ts --all --apply --version v2`。
- 结果：首次迁移全库 688 → 558 片，`broken_before=27` → `broken_after=0`，`plain_empty=0`，`indexed=5`；目标 108 页 PDF 413 → 374 片，断片 27 → 0；v2 collection `edu_chunks_v2` 按 `source_id` 查询 558 条（多次重跑后 collection statistics 会因软删除暂时显示 566，以 query 结果为准）。
- 字体乱码：化学 PDF 有 16 片字体缺 ToUnicode（`ď$Ď$B`、老挝/僧伽罗字符），已单独计入 `font_garbage`，不再冒充公式断片；本次不重跑 OCR。
- 旧消息引用：`messages.citations` 里存的是旧切片原文，迁移脚本一并清洗了 4 条消息、21 个引用；其中 2 个从中段公式开始的碎片无法还原，替换为“旧版切片公式不完整；知识库已重建，请重新提问获取完整引用”。清洗后库内已无 `$` / `\command` / `**` 残留的引用 JSON。
- 配置：`server/.env` 已设 `RAG_COLLECTION_VERSION=v2`；旧 `edu_chunks*` 保留 7 天回滚窗口。
- 验证：`check:chunk-math` ALL PASS；`check-documents.ts` / `check-markdown-math.ts` ALL PASS；`npx tsc -p server/tsconfig.json --noEmit` 0 error；`npm run build --workspace web` 通过；服务在 3101 端口启动后 `/health` 返回 200；`check-rag search "基本不等式 e^x ≥ x+1"` 命中 p99，snippet 为 `一切从e^x≥ x+1在x∈ R恒成立开始…`，无 `$`/`\frac`/`**`。
- 已知偏差：目标 PDF `avg_len=275`，未落到 500–800；原因是 OCR 页有 193 片 <200 字，主要是 `[公式]`/`[图]` 占位和短小节。`>=300` 字的 130 片平均 567，落在目标区间；断片与引用可读性不受影响。若要进一步提高均值，应回到 OCR 页把 `[公式]` 占位替换为真实 LaTeX，或放宽“同章同页合并”的章节边界，均超出本次“不重跑 OCR”的范围。
- 未做：前端引用列表人工逐条抽查、生产 `8.148.185.212` 同步迁移与切换。

## 7. 验收与回归

### 7.1 自动

新增 `server/scripts/check-chunk-math.ts`（`npm run check:chunk-math --workspace server`）：

| 用例 | 断言 |
| --- | --- |
| 长公式段落（附录 B） | 所有 chunk `$` 成对；无 `\\command` 结尾；长度 ≤880（含重叠）或单公式独占 |
| `\begin{cases}` 多行 | `begin/end` 同片；不出现半截 `\begin` |
| 60 字短段 + 500 字长段 | 短段与同章节相邻块合并，合并后 ≤800 |
| 跨页 | 不产生跨页 chunk；overlap 不跨页 |
| 货币 `$` 文本 | 不误判为公式，plain 与原文一致 |
| `latexToPlain` 12 组（§4.1.3） | 输出符合表 |
| `makeSnippet` | 不含 `$`/`\`，长度 ≤161（含省略号） |
| 幂等 | 两次 `chunkBlocks` 输出完全一致 |

已有脚本回归：

```powershell
cd D:\stu
npm run check:chunk-math --workspace server
npm run build --workspace web
npx tsc -p server/tsconfig.json --noEmit
cd D:\stu\server
node --import jiti/register scripts/check-rag.ts search "对数平均不等式"
npm run check:continuation
```

`check:rag` 增加断言（可放在脚本 `search` 分支）：Top1 `snippet` 不含 `$`、`\frac`、`**`，且包含查询关键词。

### 7.2 人工

1. 目标 PDF 的引用列表 6 条：全部为中文可读句，公式位置是 `e^x≥x+1`、`{ 6，x≤-3；… }` 形式，无 `$`。
2. 点开一条引用，页码/章节仍正确；同一片段在回答里引用编号一致。
3. 回答正文里的公式仍由 KaTeX 正常渲染（原有 `check:continuation` 不回归）。
4. 对话上下文中模型能引用 800 字片段：问一个需要跨段推理的题，回答不应只复述开头一句。

> 状态（2026-11-25）：第 1–3 项的数据层已通过迁移审计与 v2 检索验证；浏览器最终视觉和第 4 项长片段回答仍需人工执行。

### 7.3 指标采集

迁移报告汇总：

```text
documents=5
chunks_before=688（首次）/ 558（复跑）
chunks_after=558
broken_before=27 / broken_after=0
plain_empty=0
avg_len=359（全库）/ 275（目标 PDF）
index_ok=5 / index_failed=0
font_garbage=16（化学 PDF 字体缺 ToUnicode）
stored_citations=4 条消息 / 21 个引用
```

验收标准：`broken_after=0`、`plain_empty=0`、`index_failed=0`；`avg_len` 落在 500–800。

## 8. 风险与对策

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| Milvus schema 不能原地改 | v2 需全量重建，期间检索可能为空 | 默认先跑 v1；迁移完成再切 `RAG_COLLECTION_VERSION=v2`；旧集合保留 |
| LaTeX→plain 有损 | 复杂公式含义丢失 | 原文 `text` 完整保留；plain 只用于检索/展示；单测覆盖典型结构 |
| `$` 误判（货币/英文） | 非公式文本被当公式 | 行内公式同行为前提；≤200 直接认定，200–4000 需数学特征且无中文句号/分号；未闭合按文本处理；用例覆盖 |
| OCR 输出非法 TeX（`\R`） | 前端 KaTeX 报错（不崩） | plain 展示兜底；可选 macros；不阻塞本次 |
| 多账号上下文串库 | 写错 collection | 迁移逐文档 `runWithLearner`；`--all` 前先 dry-run |
| 重建索引成本 | embedding 调用量与时间 | 分批 + `--doc` 灰度；缓存命中降低重复；目标 PDF 约数百片，成本可控 |
| SQLite 体积增大 | `chunks` 文本量约翻倍 | 单文档数百片、单片 ≤800 字，增量在 MB 级；迁移报告输出体积 |
| 消息体积增大 | 每条多约 4KB | `content` 落库/SSE 前裁剪；`answer_cache` 同步；语义缓存保留（约 +4KB/行） |
| 旧引用缓存无 `content` | 上下文回退 snippet | `content?: string` 可选 + 回退分支 |

## 9. 变更清单

| 文件 | 类型 | 变更 |
| --- | --- | --- |
| `server/src/documents/math-text.ts` | 新增 | 数学段扫描、compact、LaTeX→plain、snippet |
| `server/src/documents/chunker.ts` | 重写 | 原子单元 packing、safeOverlap、`text_plain` |
| `server/src/documents/parsers.ts` | 修改 | 解析入口先 `compactMath` |
| `server/src/documents/pdf-ocr.ts` | 修改 | `ocrChunkDrafts`；`pageBlocks` compact；插入 `text_plain`；提示词约束 |
| `server/src/documents/service.ts` | 修改 | `buildChunksForDocument` / `resliceDocument`；OCR job 状态守卫；插入 `text_plain` |
| `server/src/store.ts` | 修改 | `text_plain` 列、`ChunkRow`、`insertChunks` |
| `server/src/rag/service.ts` | 修改 | plain embedding/精排、snippet、`Citation.content`、上下文、`publicCitation` |
| `server/src/rag/milvus.ts` | 修改 | v2 collection、`text_plain` 字段、BM25 输入、output fields |
| `server/src/chat/handler.ts` | 修改 | 引用落库/SSE 前裁剪 `content` |
| `server/src/index.ts` | 修改 | `/api/knowledge/search` 出口裁剪 `content` |
| `server/scripts/migrate-chunks-math.ts` | 新增 | 重切片 + v2 索引 + 报告 + 旧消息引用清洗 |
| `server/scripts/check-chunk-math.ts` | 新增 | 切片不变量与转换用例 |
| `server/package.json` | 修改 | `check:chunk-math` / `migrate:chunks-math` 脚本 |
| `PROGRESS.md` / `README.md` | 修改 | 记录本次治理与 `RAG_COLLECTION_VERSION` 配置 |

## 10. 附录

### A. 截图样例 before / after

| 场景 | 当前（断片/源码） | 修复后 `text_plain` |
| --- | --- | --- |
| 指数不等式 | `一切从 $e^x \geq x + 1$ 在 $x \in \R$ 恒成立开始` | `一切从 e^x≥x+1 在 x∈ℝ 恒成立开始` |
| 对数平均 | `$L(a,b)=\begin{cases}\dfrac{a-b}{\ln a-\ln b}(a\neq b)\\a(a=b)\end{cases}$` | `L(a,b)={ (a-b)/(ln a-ln b)，a≠b；a，a=b }` |
| 断片 | `ac{a+m}{b+m}-\dfrac{a}{b}=...` | 整段公式完整保留在 `text`；plain 为 `(a+m)/(b+m)-a/b=...` |
| Markdown 残留 | `**十一、基本不等式**` | `十一、基本不等式` |

### B. 复现脚本（当前代码）

```ts
import { chunkBlocks } from 'D:/stu/server/src/documents/chunker.ts';

const body = Array.from({ length: 12 }, (_, i) =>
  `\\dfrac{a_{${i}}+m}{b_{${i}}+m}-\\dfrac{a_{${i}}}{b_{${i}}}=` +
  `\\dfrac{a_{${i}}b_{${i}}+b_{${i}}m-a_{${i}}b_{${i}}-a_{${i}}m}{b_{${i}}^{2}+b_{${i}}m}`,
).join('+');
const text = `证明如下恒等式。$\\begin{aligned}${body}\\end{aligned}$，由此可得结论成立，且等号条件为 $a=b$。`;

const chunks = chunkBlocks([{ text, chapter: '基本不等式', page: 7 }]);
for (const c of chunks) {
  console.log(c.text.length, c.text.slice(0, 30), c.text.slice(-30));
}
```

运行：

```powershell
cd D:\stu\server
node --import jiti/register <脚本路径>
```

当前输出即 §1.2 的三片不平衡结果；T2 完成后同一脚本应输出所有 chunk `$` 成对、无命令截断。

### C. 术语

| 术语 | 含义 |
| --- | --- |
| 数学段 / math span | 一对 `$$...$$` 或 `$...$` 包住的完整公式 |
| 原子单元 | 切片时不可再分的最小片段，公式即原子单元 |
| 断片 | 公式被 chunk 边界切开，导致 `$` 不成对或命令不完整 |
| 双文本 | `text`（OCR 原文）+ `text_plain`（可读文本） |
| safeOverlap | 只从前片完整的数学/句子单元取重叠，不从字符中间切 |
