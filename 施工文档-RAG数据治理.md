# 施工文档：RAG 数据治理（2026-11-27，2026-11-29 增补）

## 0. 结论与范围

目标：让知识库从“能检索”变成“可治理”。核心不是换向量库，而是把 **原始文件 → 解析产物 → 清洗文本 → chunk → 向量 → 发布版本 → 回答引用** 每一层都留下质量分、来源等级、版本和冲突记录。

本次范围：

- 文档清洗：页眉页脚、页码、水印、广告、断行、全半角、CJK 间距、公式保护。
- 质量门：OCR 置信度、乱码率、重复率、结构完整度打分；低质量文档隔离。
- 去重：文件级精确去重 + chunk 级 SimHash 近似去重。
- 冲突治理：同知识点断言抽取、冲突判定、人工裁决、回答显式呈现。
- 版本与发布：`draft / verified / published / deprecated`，支持新版 supersedes 旧版。
- 检索治理：按发布状态、年级、学科、教材版本过滤；权威/时效加权；冲突感知回答。
- 管理端：待复核文档、冲突队列、质量事件、版本链。

非目标（本次不做）：

- 不做全库两两冲突扫描；只对新增/变更文档做增量检测。
- 不自动改写原文；清洗只做表示层归一化，引用必须能回查原文。
- 不引入 Postgres / Elasticsearch / 多实例。
- 不做跨租户共享知识库；共享教材只预留 `visibility` 字段和 ACL 接口。
- 不做自动判卷、自动改答案；答案冲突只标记和裁决。

## 1. 现状证据

| 问题 | 证据 |
| --- | --- |
| 上传后直接解析、切片、索引，没有质量门 | `server/src/documents/service.ts` 的 `ingestFile`：解析 → `chunkBlocks` → `insertDrafts`，失败才 `failed`；没有质量评分和隔离状态 |
| 文档没有版本、教材版本、来源等级 | `server/src/store.ts` 的 `documents` 表字段只有 `subject / tags / source_path / status` |
| chunk 没有内容哈希、标题路径、角色、质量分、冲突组 | `server/src/store.ts` 的 `chunks` 表字段只有 `chunk_id / document_id / seq / text / text_plain / chapter / page / char_count / indexed` |
| 清洗只有公式压缩和可选 PII 脱敏 | `server/src/documents/chunker.ts` 仅调用 `compactMath` 与 `redactPII`；`parsers.ts` 没有页眉页脚/广告/水印规则 |
| 去重只有文件级精确哈希 | `server/src/documents/service.ts` 用 `learnerId + sha256` 判重；chunk 级没有去重 |
| 没有冲突表和冲突组 | 全库搜不到 `conflicts` / `conflict_group`；检索命中冲突资料时无法标记 |
| 检索只按学科过滤 | `server/src/rag/milvus.ts` 的 `hybridRecall` 只有 `subject` 表达式；Milvus schema 没有 `authority_tier / version / governance_status / grade` |
| 缓存失效粒度粗 | `server/src/rag/service.ts` 索引后按 learner 全量 `invalidateAnswerCache`；`answerCacheKey` 只含账号/模型/角色/历史/问题，不含文档版本集合 |
| 管理端没有治理入口 | `web/src/views/AdminView.vue` 只有用户、审计、系统检查；没有待复核/冲突/版本页面 |
| 任务队列只有 quiz / analysis | `server/src/tasks/queue.ts` 的 `TaskType = 'quiz' \| 'analysis'`，冲突检测没有异步类型 |

## 2. 改动清单

| ID | 优先级 | 改动 | 主要文件 |
| --- | --- | --- | --- |
| G0 | P0 | 扩展 `documents` / `chunks` 字段，新增治理表 | `server/src/store.ts`、`server/scripts/migrate-governance.ts` |
| G1 | P0 | 新增清洗层，接入上传/重解析/OCR 三条路径 | `server/src/documents/clean.ts`、`documents/service.ts`、`documents/pdf-ocr.ts` |
| G2 | P0 | 新增质量评分与隔离门 | `server/src/documents/quality.ts`、`documents/service.ts` |
| G3 | P1 | chunk 级精确 + SimHash 去重 | `server/src/documents/dedupe.ts`、`documents/service.ts`、`store.ts` |
| G4 | P1 | 冲突抽取、候选生成、判定、落库 | `server/src/governance/conflicts.ts`、`server/src/tasks/queue.ts` |
| G5 | P1 | 冲突裁决 API 与管理页 | `server/src/routes/governance.ts`、`web/src/views/GovernanceView.vue` |
| G6 | P2 | 版本链、发布/废弃、supersedes | `server/src/governance/versioning.ts`、`routes/governance.ts` |
| G7 | P2 | Milvus v3 schema、过滤与权威加权 | `server/src/rag/milvus.ts`、`rag/service.ts`、`chat/handler.ts` |
| G8 | P1 | 缓存键加文档版本集合、治理事件审计 | `server/src/chat/answer-cache.ts`、`chat/handler.ts`、`store.ts` |
| G9 | P1 | 治理校验脚本与金标题评测 | `server/scripts/check-governance.ts`、`server/scripts/eval-rag.ts` |

## 3. 详细设计

### 3.1 数据分层与不变量

| 层 | 内容 | 不变量 |
| --- | --- | --- |
| L0 原始文件 | 上传的 PDF / DOCX / 图片等 | 不可变；保留 `content_hash`、文件名、大小、上传人 |
| L1 解析产物 | Docling / OCR 的文本块、bbox、置信度 | 不覆盖 L0；每块能回查页码/坐标 |
| L2 清洗文本 | 去页眉页脚、归一化后的文本 | 只做表示层变换；公式、表格、题干不重写 |
| L3 chunk | 500–800 字、带标题路径和角色 | 每个 chunk 有唯一 `chunk_id`、`content_hash` |
| L4 向量 | dense + sparse，带治理元数据 | 只有 `published` 文档的 `active` chunk 可检索 |
| L5 发布版本 | version / supersedes / effective | 同一知识点的当前版本可判定；旧版保留可回滚 |
| L6 回答与反馈 | citations、冲突提示、用户反馈 | 每个结论必须能落到 `chunk_id → 文档 → 页码` |

四条硬不变量：

1. 原文不可变：清洗后的文本另存，引用展示原文。
2. 无来源不发布：缺 `source_path`、页码/时间戳、授权信息的 chunk 不进 `published`。
3. 冲突不合并：同一 scope 的冲突保留双方，由权威/时效排序，回答显式说明。
4. 租户不越界：去重、冲突、向量都按 `learner_id` 隔离；跨租户共享只走 `visibility='shared'` 的白名单。

### 3.2 数据模型

SQLite 采用增量 `ALTER TABLE`，不重建旧表；新表用 `IF NOT EXISTS`。

```sql
-- documents：现有 status 继续表示流水线状态；governance_status 单独表示治理状态
ALTER TABLE documents ADD COLUMN content_hash TEXT;
ALTER TABLE documents ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE documents ADD COLUMN edition TEXT;
ALTER TABLE documents ADD COLUMN publisher TEXT;
ALTER TABLE documents ADD COLUMN authority_tier INTEGER NOT NULL DEFAULT 3;
ALTER TABLE documents ADD COLUMN effective_from INTEGER;
ALTER TABLE documents ADD COLUMN effective_to INTEGER;
ALTER TABLE documents ADD COLUMN supersedes TEXT;
ALTER TABLE documents ADD COLUMN language TEXT;
ALTER TABLE documents ADD COLUMN quality_score REAL;
ALTER TABLE documents ADD COLUMN governance_status TEXT NOT NULL DEFAULT 'published';
ALTER TABLE documents ADD COLUMN license TEXT;
ALTER TABLE documents ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private';

CREATE INDEX IF NOT EXISTS idx_documents_content_hash
  ON documents(learner_id, content_hash, version);
CREATE INDEX IF NOT EXISTS idx_documents_governance
  ON documents(learner_id, governance_status);

-- chunks
ALTER TABLE chunks ADD COLUMN content_hash TEXT;
ALTER TABLE chunks ADD COLUMN heading_path TEXT;
ALTER TABLE chunks ADD COLUMN bbox TEXT;
ALTER TABLE chunks ADD COLUMN role TEXT NOT NULL DEFAULT 'content';
ALTER TABLE chunks ADD COLUMN start_ms INTEGER;
ALTER TABLE chunks ADD COLUMN end_ms INTEGER;
ALTER TABLE chunks ADD COLUMN quality_score REAL;
ALTER TABLE chunks ADD COLUMN conflict_group TEXT;
ALTER TABLE chunks ADD COLUMN canonical_chunk_id TEXT;
ALTER TABLE chunks ADD COLUMN governance_status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE chunks ADD COLUMN embedding_model TEXT;
ALTER TABLE chunks ADD COLUMN embedding_version TEXT;

CREATE INDEX IF NOT EXISTS idx_chunks_hash ON chunks(document_id, content_hash);
CREATE INDEX IF NOT EXISTS idx_chunks_conflict ON chunks(conflict_group);
CREATE INDEX IF NOT EXISTS idx_chunks_governance ON chunks(governance_status);
```

新增治理表：

```sql
CREATE TABLE IF NOT EXISTS conflicts (
  conflict_id TEXT PRIMARY KEY,
  learner_id TEXT NOT NULL,
  chunk_a TEXT NOT NULL,
  chunk_b TEXT NOT NULL,
  document_a TEXT NOT NULL,
  document_b TEXT NOT NULL,
  conflict_type TEXT NOT NULL,      -- definition | fact | numeric | answer | version | term | internal
  severity TEXT NOT NULL,           -- high | medium | low
  scope_key TEXT,                   -- grade|subject|edition|knowledge_point
  evidence_a TEXT,
  evidence_b TEXT,
  judge_model TEXT,
  judge_confidence REAL,
  status TEXT NOT NULL DEFAULT 'open',  -- open | resolved | ignored
  resolution TEXT,                  -- prefer_a | prefer_b | both | deprecate_a | deprecate_b
  preferred_chunk_id TEXT,
  resolved_by TEXT,
  resolved_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_conflicts_pair
  ON conflicts(chunk_a, chunk_b, conflict_type);
CREATE INDEX IF NOT EXISTS idx_conflicts_status
  ON conflicts(learner_id, status, severity);

CREATE TABLE IF NOT EXISTS quality_events (
  event_id TEXT PRIMARY KEY,
  learner_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  chunk_id TEXT,
  stage TEXT NOT NULL,              -- parse | clean | chunk | index | publish
  metric TEXT NOT NULL,
  value REAL,
  threshold REAL,
  action TEXT NOT NULL,             -- pass | review | quarantine
  detail TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quality_doc ON quality_events(document_id, created_at);

CREATE TABLE IF NOT EXISTS governance_events (
  event_id TEXT PRIMARY KEY,
  learner_id TEXT NOT NULL,
  document_id TEXT,
  chunk_id TEXT,
  action TEXT NOT NULL,             -- upload | clean | score | publish | deprecate | resolve | reindex
  actor TEXT,
  detail TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS source_rules (
  rule_id TEXT PRIMARY KEY,
  learner_id TEXT,
  match_type TEXT NOT NULL,         -- publisher | filename_prefix | subject
  match_value TEXT NOT NULL,
  authority_tier INTEGER NOT NULL,
  edition TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS term_aliases (
  alias TEXT PRIMARY KEY,
  canonical TEXT NOT NULL,
  subject TEXT,
  source TEXT,
  updated_at INTEGER NOT NULL
);
```

版本与 `hash` 约定：

- 现有 `documents.hash` 是 `UNIQUE`，值为 `${learnerId}:${sha256}`；不能塞两个版本。新版本写成 `${learnerId}:${sha256}:v${version}`，保持唯一约束。
- `content_hash` 只存纯 `sha256`，供去重和版本比较。
- 一个版本一行 `documents`，`supersedes` 指向上一版的 `document_id`，不额外建 `doc_versions` 表。
- `documents.status` 继续表示 `uploaded/parsed/ocr_queued/indexed/failed`；`governance_status` 表示 `draft/verified/published/deprecated/quarantined`。
- 迁移时回填旧数据：`content_hash` 取 `hash` 冒号后的 sha256，`version=1`，`governance_status='published'`，`authority_tier=3`；不阻塞现有检索。

Milvus v3 schema（在 `ensureCollection` 中按 `RAG_COLLECTION_VERSION` 选择）：

| 字段 | 类型 | 用途 |
| --- | --- | --- |
| `chunk_id` | VarChar(100) | 主键 |
| `text` | VarChar(65535) | 引用原文 |
| `text_plain` | VarChar(65535) | BM25 / 检索 |
| `sparse_vector` | SparseFloatVector | BM25 |
| `dense_vector` | FloatVector(dim) | 语义 |
| `subject` | VarChar(32) | 学科过滤 |
| `grade` | VarChar(16) | 年级过滤 |
| `source_id` | VarChar(100) | 文档 ID |
| `source_name` | VarChar(256) | 文件名 |
| `chapter` | VarChar(256) | 章节 |
| `page` | Int64 | 页码 |
| `created_at` | Int64 | 时间 |
| `authority_tier` | Int64 | 0–3 权威等级 |
| `doc_version` | Int64 | 文档版本 |
| `role` | VarChar(16) | content/answer/exercise/note |
| `governance_status` | VarChar(16) | published/deprecated |
| `conflict_group` | VarChar(64) | 冲突组 |
| `start_ms` / `end_ms` | Int64 | 音视频时间戳，文本为 0 |

检索表达式统一追加：

```text
governance_status == "published" && role != "answer"
```

问“答案/解析”时由路由层显式放开 `role` 过滤，不在默认检索中带出答案。

### 3.3 清洗层

新增 `server/src/documents/clean.ts`，导出：

```ts
export const CLEAN_RULES_VERSION = '2026-11-27.1';
export function cleanBlocks(blocks: ParsedBlock[], ctx: CleanContext): {
  blocks: ParsedBlock[];
  ops: CleanOp[];
};
```

规则：

| 类别 | 规则 | 备注 |
| --- | --- | --- |
| 页眉页脚 | 同一行在 ≥30% 页面重复且长度 ≤60，判为 running header/footer | 只从解析结果删除，L0 原图保留 |
| 页码 | `第 x 页 / 共 y 页`、纯数字行、`- x -` | 与页眉页脚合并判断，避免误删正文数字 |
| 水印/广告 | “扫码关注 / 添加微信 / QQ群 / 下载APP / 版权所有” | 正则 + 低信息密度判定 |
| 断行 | 行尾连字符、中文行末无标点且下一行小写开头，合并 | 英文连字符保留词内 `-` |
| 全半角 | NFKC；中文之间去多余空格；统一引号、破折号 | 公式区间不处理 |
| 公式保护 | `$...$`、`\(...\)`、`\[...\]`、`\begin{...}` 内不归一化 | 复用 `math-text.ts` 的 span 识别 |
| 表格 | 保留 Markdown 表格；跨页表头只留一次 | 表格不拆 chunk |
| 角色 | 标题含“参考答案/解析/答案”后，后续块标 `role='answer'` | 默认检索排除 answer，问“答案/解析”时放开 |
| 去重 | 连续重复段落、页脚重复、目录重复只留一份 | 不删不同教材版本的相同正文 |

清洗只改 `text_plain` 和结构；`text` 保持可引用原文。每次清洗把 `ops` 写入 `quality_events.detail`，规则版本落 `CLEAN_RULES_VERSION`。

接入点：

- `ingestFile`：`parser.parse` 后先 `cleanBlocks`，再 `chunkBlocks`。
- `reparseDocument`：同上。
- `pdf-ocr.ts` 的 `confirmOcrDocument` / `ocrChunkDrafts`：OCR 页 markdown 先清洗再切片。
- `resliceDocument`：复用同一清洗函数，保证重切片结果一致。

### 3.4 质量门

新增 `server/src/documents/quality.ts`：

```ts
export function scoreDocument(input: {
  chunks: ChunkDraft[];
  ocrPages?: OcrPageRow[];
  metadata: DocMetadata;
}): { score: number; action: 'pass' | 'review' | 'quarantine'; metrics: QualityMetric[] };
```

建议初始权重（可配置，不写死）：

| 维度 | 指标 | 权重 |
| --- | --- | --- |
| OCR | 低置信页占比（`confidence < 0.6`）、空页占比 | 40 |
| 文本 | 乱码率（`�`、控制字符、异常符号）、4-gram 重复率、CJK 占比 | 30 |
| 结构 | 标题层级、表格/公式解析成功率、chunk 长度合规率 | 20 |
| 元数据 | 学科、年级、教材版本、来源、授权完整度 | 10 |

动作阈值：

- `score >= 80`：`pass`，可自动索引/发布。
- `60 <= score < 80`：`review`，进管理端待复核，暂不发布。
- `score < 60`：`quarantine`，不建向量，保留 chunk 供修复。

环境变量：

```text
GOVERNANCE_QUALITY_GATE=1
GOVERNANCE_QUALITY_PUBLISH=80
GOVERNANCE_QUALITY_REVIEW=60
```

质量门关闭时（`GOVERNANCE_QUALITY_GATE=0`）退回现有行为：解析后直接索引。

### 3.5 去重

新增 `server/src/documents/dedupe.ts`：

```ts
export function simhash64(text: string): bigint;
export function hamming64(a: bigint, b: bigint): number;
export function findDuplicateChunk(input: {
  learnerId: string;
  contentHash: string;
  simhash: bigint;
  edition?: string;
  subject?: string;
}): { chunkId: string; kind: 'exact' | 'near' } | null;
```

策略：

1. 文件级：先比 `content_hash`。同 learner、同 hash、同 version → 直接返回已有 document；同 hash、不同 version → 建新版本，不覆盖旧版。
2. chunk 级精确：`content_hash` 相同且同 learner → 标 `canonical_chunk_id`，不重复建向量。
3. chunk 级近似：SimHash 64 位，汉明距离 ≤3 视为近似；只在同 `edition` / 同 `subject` 内比较。
4. 语义兜底：embedding 余弦 ≥0.95 仅用于人工复核候选，不自动删除；避免把“同一定义的两种表述”误删。
5. 不跨教材版本去重：人教版/北师大版同一段落保留两份，靠 `edition` 过滤，不靠去重。

去重结果写 `chunks.canonical_chunk_id`；重复 chunk 不建向量，引用仍指回 canonical。

### 3.6 冲突治理

冲突不是“错误”，先判断是否同 scope：年级、学科、教材版本、地区任一不同，只算不同资料，不算冲突。

| 类型 | 判定 | 裁决 |
| --- | --- | --- |
| definition | 定义/定理/公式的主谓宾或符号不同 | 最高权威（L0）优先；低权威只能补充 |
| fact | 事实、时间、地点、人物不一致 | 同权威看时效；不同权威并列展示 |
| numeric | 数值/单位/有效数字不一致 | 归一化单位后比较；超容差才判冲突；回答给计算过程 |
| answer | 答案/解析不一致 | 官方答案优先；多解全保留；错误答案隔离 |
| version | 新旧教材/课标/地区版本 | 不合并；按 `edition` / `effective_from` 过滤 |
| term | 术语/译名/缩写 | 不是冲突；统一 canonical，保留 aliases |
| internal | 同文档前后矛盾 | 标 errata，人工确认后旧 chunk 置 `deprecated` |

权威等级：

```text
0 = 国家教材 / 课程标准
1 = 官方教辅 / 中考高考真题
2 = 校本讲义 / 机构资料
3 = 用户上传 / AI 生成
```

冲突流水线（增量，不做全库两两）：

1. **断言抽取**：对新文档每 10 个 chunk 调一次 LLM，输出 `{chunk_id, claims:[{entity, relation, value, unit, qualifiers, polarity}]}`；结果只放内存/临时表，不长期存原始 prompt。
2. **候选生成**：按 `knowledge_point` / `entity` / `chapter` 取同 learner 下 top-20 相似 chunk；相似度用现有 BM25 + dense，不额外建索引。
3. **规则先判**：数值、单位、日期、答案字符串先做确定性比较；能判则不再调 LLM。
4. **LLM 判定**：输入两段原文、scope、authority_tier，输出 `conflict/type/severity/confidence/reason`；同一对 chunk 用 `chunk_a+chunk_b+type` 唯一键缓存。落库前把 `chunk_a` / `chunk_b` 按字典序排序，避免 A-B 与 B-A 重复。
5. **落库**：高严重度（definition/numeric/answer）进 `conflicts` 待裁决；低严重度只打 `conflict_group`，不阻断发布。
6. **成本控制**：`GOVERNANCE_CONFLICT_MAX_PAIRS=50` / 文档；只处理新增或变更文档；失败重试不改变候选集。

裁决规则：

- `prefer_a` / `prefer_b`：被弃方 `chunks.governance_status='deprecated'`，删对应向量；保留 chunk 供审计。
- `both`：两片都保留，回答必须并列引用。
- `deprecate_a` / `deprecate_b`：整篇文档废弃，走版本废弃流程。
- 所有裁决写 `governance_events`，记录 `resolved_by`、时间、理由。

回答侧：

- 未裁决的高严重度冲突，检索时两片一起进 prompt，要求“分别引用并说明差异”，禁止静默选一个。
- 已裁决冲突只召回 preferred chunk；旧 chunk 不删库，但 `governance_status='deprecated'`，不参与检索。

### 3.7 版本与发布

状态机：

```text
uploaded → parsed → quality_checked → chunked → indexed → published
                                                    ↘ review
published → deprecated
```

规则：

- 新文档默认 `governance_status='draft'`；质量门 `pass` 且无高严重度冲突 → `published`。
- `review` 文档不建向量；管理端“通过”后补索引并置 `published`。
- 同一 `content_hash` 再上传：若 `version` 相同，返回 `409 DOCUMENT_EXISTS`；若用户显式“作为新版本”，`version+1`、`supersedes=旧 document_id`。
- 发布新版本时，旧版本置 `deprecated`，向量按 `source_id` 删除；旧 chunk 保留在 SQLite 供回滚和审计。
- `effective_from / effective_to` 用于教材改版；检索过滤 `effective_from <= now < effective_to`（空值视为不限）。
- 重建索引走新 collection：`edu_chunks_v3_<learner>`；成功后切 `RAG_COLLECTION_VERSION=v3`，失败切回 v2，不原地覆盖。

### 3.8 检索与回答

`hybridRecall` 增加过滤对象：

```ts
interface RecallFilter {
  subject?: string;
  grade?: string;
  edition?: string;
  includeDeprecated?: boolean;
}
```

Milvus 表达式示例：

```text
governance_status == "published" && subject == "数学" && grade == "高一"
```

排序：

- 先按 RRF/rerank 得到基础分。
- 权威加权：`score * (1 + 0.10 * (3 - authority_tier))`。
- 时效加权：新版本 +0.02；已过 `effective_to` 不参与。
- 冲突惩罚：同 `conflict_group` 且未裁决，保留双方，不扣分；已裁决只留 preferred。
- 多样性：每个 `source_id` 最多 2 个 chunk；同一文档不连续堆叠。

引用扩展：

```ts
interface Citation {
  chunk_id: string;
  document_id: string;
  source_name: string;
  page: number | null;
  chapter: string | null;
  version?: number;
  authority_tier?: number;
  conflict_group?: string | null;
}
```

回答提示词增加一段：

```text
若资料存在冲突：分别引用双方页码/版本，说明差异；不要合并成一个结论。
若资料不足：说明缺少哪个范围/版本的资料，不要凭记忆补全。
```

缓存：

- `answerCacheKey` 增加 `docVersionSet`：当前 learner 所有 `published` 文档的 `document_id:version` 排序后哈希；该集合按 learner 缓存在内存，发布/废弃/重建时失效，避免每次聊天都查全表。
- 文档发布/废弃/重建索引时，`invalidateAnswerCache(learnerId)` 继续保留；另加 `invalidateAnswerCacheByDocument(documentId)` 供精确清理。
- `rag/cache.ts` 的语义缓存键已按 learner 隔离，索引后 `invalidateRagCache` 保留。

### 3.9 API 与管理端

新增 `server/src/routes/governance.ts`，挂载：

```ts
app.route('/api/governance', governanceRoutes);
```

`governance.use('*', requireAdmin)`，复用 `auth/middleware.ts`。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/governance/summary` | 待复核数、冲突数、低质量数、版本数 |
| GET | `/api/governance/documents?status=review` | 待复核/隔离文档列表 |
| POST | `/api/governance/documents/:id/publish` | 复核通过，补索引并发布 |
| POST | `/api/governance/documents/:id/deprecate` | 废弃版本，删向量 |
| POST | `/api/governance/documents/:id/reindex` | 重建切片与向量 |
| GET | `/api/governance/conflicts?status=open` | 冲突队列 |
| POST | `/api/governance/conflicts/:id/resolve` | 裁决 prefer_a/prefer_b/both/deprecate |
| GET | `/api/governance/events?document_id=` | 治理事件审计 |
| GET | `/api/governance/quality/:documentId` | 质量明细 |

上传接口扩展可选字段：`authority_tier`、`edition`、`publisher`、`effective_from`、`license`。前端上传表单默认 `authority_tier=3`，管理员可在上传后批量改。

管理端新增 `web/src/views/GovernanceView.vue`：

- Tab 1：待复核文档（质量分、低置信页、失败原因、通过/隔离）。
- Tab 2：冲突队列（双方引用、类型、严重度、权威等级、裁决按钮）。
- Tab 3：质量事件（按文档/规则筛选）。
- Tab 4：版本链（当前版本、supersedes、发布/废弃）。

路由注册与侧边栏入口按现有 `web/src/router` 和导航组件加一项，仅 admin 可见。

## 4. 实施顺序

### P0（1–2 天）

1. `store.ts` 增量字段 + 新表 + 索引；写 `migrate-governance.ts`，默认 dry-run，`--apply` 才执行。
2. `clean.ts`：页眉页脚/页码/水印/断行/全半角/公式保护/角色标记。
3. `quality.ts`：文档质量分、pass/review/quarantine。
4. `documents/service.ts`、`pdf-ocr.ts` 接入清洗 + 质量门；`review/quarantine` 不调 `indexDocument`。
5. 管理端“待复核”列表 + 通过/隔离接口（最小 UI 可先用表格页）。

验收：上传带页眉页脚/扫码广告的 PDF，chunk 中无页脚和广告；低质量扫描件进 `quarantine`，检索不到。

### P1（3–5 天）

1. `dedupe.ts`：chunk `content_hash` + SimHash；重复 chunk 不建向量。
2. `governance/conflicts.ts`：断言抽取、候选生成、数值规则、LLM 判定、落库。
3. `tasks/queue.ts` 增加 `governance` 类型；上传后异步跑冲突检测。
4. `routes/governance.ts` + `GovernanceView.vue` 冲突队列与裁决。
5. `answerCacheKey` 加 `docVersionSet`；发布/废弃时精确失效。

验收：构造 10 组同知识点冲突（定义/数值/答案各若干），人工确认准确率 ≥80%；裁决后检索只返回 preferred。

### P2（1 周）

1. 版本链：`version`、`supersedes`、`effective_from/to`、发布/废弃。
2. Milvus v3 schema + `RAG_COLLECTION_VERSION=v3`；迁移脚本建新集合、回灌、切换。
3. 检索权威加权、年级/版本过滤、冲突感知 prompt。
4. `check-governance.ts` + `eval-rag.ts` 增加治理用例；看板指标。

验收：v2 发布后 v1 自动 deprecated，检索只命中 v2；回滚可切回 v1；缓存不返回旧答案。

## 5. 验收标准

| 编号 | 场景 | 通过标准 |
| --- | --- | --- |
| V1 | 清洗 | 含页眉/页脚/页码/扫码广告的 PDF，清洗后 chunk 文本不含这些行；公式与表格完整 |
| V2 | 质量门 | 低置信 OCR / 乱码文档进 `quarantine`，`/api/knowledge/search` 不返回 |
| V3 | 去重 | 同一文件重复上传返回 `409`；近似 chunk 只保留一个 canonical，向量数不增加 |
| V4 | 冲突检测 | 同 scope 的定义/数值/答案冲突进 `conflicts`；跨教材版本不误报 |
| V5 | 冲突裁决 | `prefer_a/prefer_b/both/deprecate` 生效；被弃 chunk 不再被检索；审计有记录 |
| V6 | 版本 | 新版本 supersedes 旧版；旧版 `deprecated`；检索只返回当前版本 |
| V7 | 引用 | 每条 citation 能回到 `document_id + page + chunk_id`；版本号可见 |
| V8 | 隔离 | A 账号的冲突/版本/重建不影响 B 账号 collection |
| V9 | 缓存 | 发布/废弃后，同问题的旧缓存答案不再返回 |
| V10 | 兼容 | `npx tsc --noEmit` 0 error；`check-docs` / `check-api-docs` / `check-config-keys` 全 PASS |

## 6. 测试计划

单元测试：

- `clean.ts`：页眉页脚阈值、公式区间不被归一化、答案角色识别。
- `quality.ts`：低置信页、乱码率、重复率、阈值边界。
- `dedupe.ts`：SimHash 汉明距离、同 edition 才去重。
- `conflicts.ts`：数值容差、单位换算、权威比较、同 scope 判定。

集成测试：

- 上传 → 清洗 → 质量 → 切片 → 索引 → 检索 → 引用，全链路。
- OCR 扫描 PDF：`ocr_queued → confirm → clean → quality → index`。
- 冲突：构造 A/B 两段，检测 → 裁决 → 检索只返回 preferred。
- 版本：v1 发布 → v2 上传 → supersedes → 检索 v2 → 回滚 v1。

回归：

```bash
cd server
npx tsc --noEmit -p tsconfig.json
node --import jiti/register scripts/check-docs.ts
node --import jiti/register scripts/check-api-docs.ts
node --import jiti/register scripts/check-config-keys.ts
node --import jiti/register scripts/check-governance.ts
```

评测：

- 每个学科 50 道金标题，覆盖定义/数值/图表/答案。
- 20 组冲突对，人工标注 expected resolution。
- 指标：Hit@5、引用准确率、答案有据率、冲突准确率、重复率、隔离率。

## 7. 风险与回滚

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 清洗误删正文 | 引用缺失 | 只在 `text_plain` 清洗，`text` 保留原文；规则版本化；抽检 20 篇 |
| 质量门过严 | 新文档不可检索 | 阈值 env 可调；`GOVERNANCE_QUALITY_GATE=0` 退回旧行为 |
| 冲突误报 | 管理端噪音 | 只对新增/变更文档；同 scope + 同实体；低严重度不阻断 |
| LLM 判定成本 | 上传变慢 | 候选 top-20、每文档上限 50 对、规则先判、异步任务 |
| 版本迁移失败 | 检索不可用 | 新 collection + alias；保留 v2；失败切回 |
| SQLite ALTER 锁 | 上传短暂阻塞 | 低峰执行；先备份 `edu.db`；只加列不重建 |
| 旧数据未回填 | 老文档无版本/质量分 | 默认 `version=1`、`published`、`authority_tier=3`；`backfill --apply` 可选 |

回滚开关：

```text
GOVERNANCE_QUALITY_GATE=0
GOVERNANCE_CONFLICT_ENABLED=0
RAG_COLLECTION_VERSION=v2
```

数据库为增量字段，回滚代码后旧字段不影响现有查询；新表可保留。Milvus v3 不动 v2 collection，切 env 即回滚。

## 8. 进度记录

| 日期 | 阶段 | 状态 | 备注 |
| --- | --- | --- | --- |
| 2026-11-27 | 施工文档 | 已完成 | 按 G0–G9 本地施工；详细记录与偏差见附录 D |
|  | G0 数据模型 | 完成 | 治理列/表 + 回填脚本；本地 5 文档 / 558 切片已回填 |
|  | G1 清洗 | 完成 | 上传、重解析、OCR 重建三条路径接入 |
|  | G2 质量门 | 完成 | pass/review/quarantine 三档，事件写 `quality_events` |
|  | G3 去重 | 完成 | 文件 sha256 + chunk 哈希 + SimHash 64 位 |
|  | G4 冲突检测 | 完成 | 数值规则 + LLM 三分类，`governance` 后台任务 |
|  | G5 裁决 UI | 完成 | 概览、待复核、冲突、质量事件、版本链 |
|  | G6 版本 | 完成 | `supersedes` 版本链，发布新版自动废弃旧版并删旧向量 |
|  | G7 检索治理 | 完成 | Milvus v3、published/answer 过滤、权威/时效加权 |
|  | G8 缓存 | 完成 | `documentVersionSet` 进入答案缓存键 |
|  | G9 校验/评测 | 完成 | `check:governance` 14/14 PASS，`tsc` 0 error，Web 构建通过 |
| 2026-11-29 | 治理台增补 | 已完成 | 质量事件中文化/文件名列、数值格式、教材版本与权威等级自动识别；见附录 E |

## 附录 A：元数据字典

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| `authority_tier` | 0–3 | 0 国家教材/课标，1 官方教辅/真题，2 校本，3 用户/AI |
| `edition` | 人教版/北师大版/苏教版/自定义 | 教材版本，决定冲突 scope |
| `grade` | 初一…高三/通用 | 检索过滤 |
| `subject` | 数学/物理/化学/… | 检索过滤 |
| `role` | content/answer/exercise/note | answer 默认不检索 |
| `governance_status` | draft/verified/published/deprecated/quarantined | 文档 |
| `chunks.governance_status` | active/deprecated/quarantined | 切片 |
| `visibility` | private/shared | 共享教材预留 |
| `effective_from/to` | epoch ms | 教材改版时效 |

## 附录 B：冲突判定输出格式

```json
{
  "conflict": true,
  "type": "definition | fact | numeric | answer | version | term | internal",
  "severity": "high | medium | low",
  "scope": { "grade": "高一", "subject": "数学", "edition": "人教A版" },
  "claims": [
    { "chunk_id": "a", "text": "定义……", "value": "……", "unit": null },
    { "chunk_id": "b", "text": "定义……", "value": "……", "unit": null }
  ],
  "reason": "两段对同一符号的定义不同",
  "confidence": 0.86
}
```

## 附录 C：环境变量

```text
GOVERNANCE_QUALITY_GATE=1
GOVERNANCE_QUALITY_PUBLISH=80
GOVERNANCE_QUALITY_REVIEW=60
GOVERNANCE_CONFLICT_ENABLED=1
GOVERNANCE_CONFLICT_MAX_PAIRS=50
GOVERNANCE_AUTHORITY_BOOST=0.10
GOVERNANCE_RECENCY_BOOST=0.02
RAG_COLLECTION_VERSION=v3
```

---

## 附录 D：施工记录（2026-11-27，本地开发库）

### D.1 已完成

| 项 | 文件 | 状态 |
| --- | --- | --- |
| G0 数据模型 | `server/src/store.ts`、`server/scripts/migrate-governance.ts` | 完成；本地 5 文档 / 558 切片回填，`content_hash_missing=0`、`simhash_missing=0` |
| G1 清洗 | `server/src/documents/clean.ts`、`persist.ts` | 完成；上传、重解析、OCR 重建三条路径均接入 |
| G2 质量门 | `server/src/documents/quality.ts`、`persist.ts` | 完成；pass/review/quarantine 三档，事件写 `quality_events` |
| G3 去重 | `server/src/documents/dedupe.ts` | 完成；文件级 sha256 + chunk 精确哈希 + SimHash 64 位（≤3） |
| G4 冲突 | `server/src/governance/conflicts.ts`、`tasks/queue.ts` | 完成；数值规则 + LLM 三分类，`governance` 后台任务 |
| G4.5 冲突感知引用 | `server/src/rag/service.ts`、`store.ts`、`web/src/views/ChatView.vue` | 完成；检索时读 SQLite 冲突状态，引用卡片标记未决/已裁决，回答上下文提示差异 |
| G5 管理端 | `server/src/routes/governance.ts`、`web/src/views/GovernanceView.vue` | 完成；概览/待复核/冲突/质量事件/版本链 |
| G6 版本 | `documents.supersedes`、发布接口 | 完成；发布新版本自动废弃旧版本并删旧向量 |
| G7 检索治理 | `server/src/rag/milvus.ts`、`rag/service.ts`、`rag/tool.ts` | 完成；v3 字段、published/answer 过滤、权威/时效加权、每文档 2 片 |
| G8 缓存 | `server/src/chat/answer-cache.ts`、`chat/handler.ts` | 完成；`documentVersionSet` 进入答案缓存键 |
| G9 校验 | `server/scripts/check-governance.ts`、`check-config-keys.ts` 等 | 完成；`check:governance` 14/14 PASS，`tsc` 0 error，Web 构建通过 |
| 生产同步 | `8.148.185.212:/opt/edu-agent`、`docker_app_data` | 完成；2 文档 / 553 切片回填，v3 重建 2 文档成功，`RAG_COLLECTION_VERSION=v3`，容器 healthy，`check:governance` 14/14 与 `check:multiuser:all` 全 PASS |

### D.2 与文档的偏差

1. `chunks.simhash` 为新增列，原文 DDL 只描述了 SimHash 算法，未列字段；已补入迁移与自检。
2. 重复切片使用 `governance_status='duplicate'` + `canonical_chunk_id`，不进入向量；原文状态枚举未包含 `duplicate`。
3. 版本上传通过表单 `version` + `supersedes` 显式指定，不自动从文件名推断版本；2026-11-29 起，仅在字段为空时从文件名推断 `edition` / `authority_tier`（见附录 E）。
4. 冲突感知引用已补齐；检索时按 `chunk_id` 回查 SQLite 冲突状态，解决“先索引、后检测”导致 Milvus 字段延迟的问题。
5. 生产 2026-11-27 已完成备份、迁移与 v3 重建：2 文档 / 553 切片，容器 healthy；本次只迁移存量，冲突检测仍按新文档/手动扫描触发。

### D.3 回滚

- 切 v3 前先 `npm run reindex:governance -- --apply` 预热新 collection；应用重启后再切 `RAG_COLLECTION_VERSION=v3`。
- 本次生产备份：`/opt/edu-agent-backups/edu-before-rag-2026-11-27.db`、`uploads-before-rag-2026-11-27/`、`env-before-rag-2026-11-27`、`code-before-rag-governance-20261127T163012.tar.gz`；容器数据卷为 `docker_app_data`。
- 关闭质量门：`GOVERNANCE_QUALITY_GATE=0`；关闭冲突检测：`GOVERNANCE_CONFLICT_ENABLED=0`。
- 检索回滚到 v2：`RAG_COLLECTION_VERSION=v2`（旧 collection 保留）。
- 代码回滚：解压 code tar 到 `/opt/edu-agent` 后 `docker compose -f docker-compose.cloud.yml up -d --build`；数据回滚：停止容器后从备份恢复 `docker_app_data` 中的 SQLite。

---

## 附录 E：治理台质量事件与元数据识别增补（2026-11-29）

### E.1 问题与根因

| 问题 | 现象 | 根因 |
| --- | --- | --- |
| 事件表无法对应文件 | 「文档」列只显示 UUID，用户不知道是哪份上传资料 | 质量事件写库只有 `document_id`，接口未关联 `documents.filename` |
| 阶段/指标/动作仍是英文 | `ingest`、`quality_problems`、`review` 等直接显示后端枚举 | 前端直接绑定原始字段，未做展示层映射 |
| 长小数撑行 | `0.872624492688269` 等值换行，表格难读 | 未做数值格式化 |
| 教材版本识别失败 | 人教版教材的「年级 / 教材版本」仍为 0 | 上传页只提交 `subject`；`edition` 未提交、未从文件名推断，质量门只读 `metadata.grade / edition` |
| 人教版教材被判低权威 | 「元数据权威性」为 0 / 待复核 | 上传默认 `authority_tier=3`；质量门规则为 `authority_tier <= 2`，未识别官方教材来源 |

`metadata_score` 计算口径：

```text
metadata_score = (有学科 + 有年级/教材版本 + 有来源 + 权威等级<=2) / 4
quality_score = OCR*40% + 文本*30% + 结构*20% + metadata*10%
```

`authority_tier` 定义沿用 `GLOSSARY.md`：0 国家教材/课标、1 官方教辅/真题、2 校本/机构、3 用户/AI。

### E.2 代码改动

| 模块 | 文件 | 改动 |
| --- | --- | --- |
| 质量事件接口 | `server/src/routes/governance.ts` | `quality_events` 左连接 `documents`，返回 `filename`；保留原质量事件字段 |
| 前端类型 | `web/src/api/governance.ts` | `QualityEvent` 增加 `filename` |
| 治理台表格 | `web/src/views/GovernanceView.vue` | 「文档」列改为文件名（缺失时回退 UUID）；阶段/指标/动作中文映射；值/阈值最多两位小数；17 个指标全部中文 |
| 教材版本识别 | `server/src/documents/service.ts` | 新增 `inferEdition()`：从文件名/来源路径识别人教版、统编版、北师大版、苏教版等，以及七/八/九年级、高中等 |
| 权威等级识别 | `server/src/documents/service.ts` | 新增 `inferAuthorityTier()`：国家教材/课标/人教社/普通高中教科书→0，真题/考试院/教育厅→1，校本/机构→2，其余保留默认 3 |
| 写入路径 | `server/src/documents/service.ts` | 上传时仅在 `edition` 为空时推断版本；仅在 `authority_tier` 未显式给出时推断等级。重解析时由 `withInferredMetadata()` 补齐空白版本，并把默认 3 提升到可识别的 0/1/2 |
| 质量事件重算 | 生产数据脚本 | 对已有官方教材回填 `edition`、`authority_tier`，清理该文档旧质量事件并按现有切片重算，避免同指标新旧记录并存 |

展示层中文映射包含：

```text
ingest → 入库；pass → 通过；review → 待复核；quarantine → 隔离
quality_problems → 质量问题
metadata_authority → 元数据权威性
metadata_source → 元数据来源
metadata_grade_or_edition → 年级 / 教材版本
metadata_subject → 学科标注
structure_chunk_count → 切片数量
structure_page_ratio → 页码覆盖率
structure_heading_ratio → 章节覆盖率
text_avg_chunk_length → 平均切片长度
text_cjk_ratio → 中文字符占比
text_repetition_ratio → 文本重复率
text_garbled_ratio → 乱码率
text_empty_chunk_ratio → 空切片占比
ocr_skipped → 跳过文字识别
ocr_low_confidence_ratio → 低置信页占比
ocr_empty_ratio → 空识别页占比
ocr_failed_ratio → 识别失败页占比
```

### E.3 数据修正与验收

生产文档 `f9ff86b5-bd59-4b55-9a51-757ca1a7707a`（`2026【人教版】高中化学•必修第一册.pdf`）：

| 字段/指标 | 修正前 | 修正后 |
| --- | --- | --- |
| `edition` | `null` | `人教版` |
| `authority_tier` | `3`（用户上传） | `0`（国家教材） |
| `metadata_grade_or_edition` | `0 / 待复核` | `1 / 通过` |
| `metadata_authority` | `0 / 待复核` | `1 / 通过` |
| `quality_score` | `78.8` | `81.3` |
| 质量事件 | 14 条，含旧「缺少年级/教材版本」 | 13 条，全部 `pass` |
| `governance_status` | `published` | `published`（保持不变） |

验收：

- `npx vue-tsc -b`、`npm run build` 通过；生产 `GovernanceView-8yAWvf9V.js` / `GovernanceView-OlDO5kGx.css`。
- 质量事件接口返回 `filename`，前端「文档」列显示上传文件名。
- 生产容器 `health=200`、`/governance=200`，容器 `healthy`。
- 数据修正前已备份：`/opt/edu-agent/edu.db.bak-quality-20261129-111527`、`/opt/edu-agent/edu.db.bak-authority-20261129-112455`。

### E.4 已知边界

- 版本/权威等级目前只从**文件名/来源路径**推断；文件名不含「人教版/教科书/七年级」等标记时，仍保留 `authority_tier=3`，需要人工标注。
- 不从封面图片或正文内容识别出版信息；后续可接 OCR/版面模型提取封面元数据，但会增加上传耗时。
- 历史文档不会在上线时自动批量重算；需要重解析或按脚本回填。本次只修正了已确认的生产教材记录。


