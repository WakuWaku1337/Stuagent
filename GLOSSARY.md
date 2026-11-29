# 领域词汇表（GLOSSARY）

本文件是本项目 single-context 领域文档的入口，解释代码、设计文档和对话中反复出现、但容易歧义的术语。新增术语时保持一句话定义，并指向权威实现或文档。

## Agent 与对话

- **AgentSession**：一个绑定学习者、模型、角色、密钥与工具集的 Pi 会话；对话历史与工具状态按会话隔离。
- **角色路由（router）**：根据显式角色、带权正则和轻量 LLM 分类，为每条用户消息选择 tutor / quizzer / analyst / solver 之一；不是多智能体协作。
- **主对话**：`server/src/chat/handler.ts` 的统一入口，负责门限、锁、RAG 工具、SSE 与答案缓存。

## RAG 与文档

- **chunk（切片）**：文档解析后进入向量库的最小单位；治理、质量、去重、冲突都以 chunk 为最小单位，不以整份文档为单位。
- **text_plain**：切片去掉 LaTeX 命令后的纯文本，用于 BM25、embedding、精排与 snippet；`text` 保留原始公式用于引用回查。
- **Collection v1/v2/v3**：Milvus 集合版本。v1 为旧集合；v2 引入 `text_plain` 与 BM25；v3 增加治理元数据字段（发布状态、权威等级、版本、角色、冲突组、时间轴）。
- **documentVersionSet**：当前学习者所有 `published` 文档的 `document_id:version` 排序哈希；进入最终回答缓存键，发布/废弃/重建后旧缓存自然失效。

## 治理

- **治理状态（governance_status）**：文档级 `draft / verified / published / deprecated / quarantined`；切片级 `active / duplicate / deprecated / quarantined`。默认只检索 `published` 文档的 `active` 切片。
- **质量门（quality gate）**：100 分制评分（OCR 40 / 文本 30 / 结构 20 / 元数据 10）；≥80 自动发布，60–79 待复核，<60 隔离。元数据 10 分由学科、年级/教材版本、来源、权威等级四项组成。
- **质量事件（quality event）**：`quality_events` 中按指标逐条记录的值、阈值、动作和说明；治理台通过 `document_id` 关联文档文件名展示，阶段/指标/动作只做展示层中文映射，API 枚举保持不变。
- **权威等级（authority_tier）**：0 国家教材/课标，1 官方教辅/真题，2 校本/机构，3 用户/AI；质量门按 `<=2` 判权威性通过。上传/重解析在字段缺失时从文件名与来源路径推断，显式填写优先，无法识别保留 3；检索时按等级加权，冲突裁决时优先高等级来源。
- **元数据推断（metadata inference）**：只在 `edition` / `authority_tier` 缺省时，从文件名和来源路径识别教材版本、年级与官方来源等级；不读取封面图或正文，不做强制覆盖。
- **冲突（conflict）**：同一知识点/题干下互不相容的事实、数值、定义或答案。冲突不合并、不删除，只落 `conflicts` 保留双方证据并由管理员裁决。
- **冲突感知引用（conflict-aware citation）**：检索命中带 `conflict_group` 的切片时，引用附加 `conflict_status` 并在卡片标记“未决/已裁决”；回答上下文提示模型说明来源差异，不把单一片段当作唯一结论。
- **canonical chunk**：重复切片指向的已有代表切片；重复切片保留审计，但 `governance_status='duplicate'` 且不进入向量索引。
- **版本链（supersedes）**：一个 `documents` 行即一个版本，`supersedes` 指向被替代的旧版本；发布新版本时自动废弃旧版本并删除旧向量。

## 专注与番茄钟

- **专注会话（focus session）**：`focus_sessions` 中的一轮计时；`phase` 为 `focus / short_break / long_break`，服务端保存 `ends_at/elapsed_seconds/status`，客户端只做展示与触发结算。
- **服务端权威计时**：剩余时间以服务端 `server_now` 与 `ends_at` 为准，前端用 `performance.now()` 单调时钟渲染，不依赖 tick 累计；页面隐藏或刷新后以服务端状态恢复。
- **接管（takeover）**：同账号同一时间只允许一个 `running/paused` 会话；另一个窗口可显式接管，旧窗口后续操作返回 `409 FOCUS_CONTROLLED_ELSEWHERE`。
- **待休息（pendingBreak）**：专注到点但页面关闭/未自动开休时，服务端只结算专注；前端显示“待休息”，用户点击后才创建休息，不补开休息。
- **专注入口（focus chip）**：全局顶栏的常驻胶囊，`FocusEntry.vue` 是唯一调用 `focus.init()` 的组件；桌面开 352px 浮层，≤900px 开底部抽屉，两者共用 `FocusSheet.vue` 与 `FocusPanel.vue`。
- **专注统计口径**：只统计 `phase='focus' AND status='completed' AND elapsed_seconds>=30`；暂停时长不计，跳过不计；按 `planId + taskId` 或 `subject` 筛选，日期按 `Asia/Shanghai`。与 #8 验收口径（跳过但 ≥30 秒也应计入分钟）暂时不一致，统一前以本定义为准。
- **任务确认**：关联今日计划任务的专注完成后只弹确认，用户点“标记完成”才调用 `togglePlanTask`；自动下一轮不继承上一轮任务。
- **系统通知降级**：仅 `window.isSecureContext` 且用户授权时启用 Web Notification；HTTP 环境隐藏开关，保留页面提示音、标题倒计时与振动。

## 运维

- **治理任务（governance task）**：`tasks/queue.ts` 中的后台任务类型，对单份新增/变更文档做增量冲突检测；不重跑全库。
- **回填迁移（migrate-governance）**：把旧 `documents.hash` 拆出 sha256 写入 `content_hash`，并为旧切片补齐 `content_hash/simhash/heading_path/role`；默认 dry-run。

## 事实来源

- 设计：`智学Agent项目设计文档.md` §5.7.10、§6.8；`施工文档-番茄钟专注功能.md`。
- 实现：`server/src/documents/clean.ts`、`quality.ts`、`dedupe.ts`、`persist.ts`、`service.ts`、`server/src/governance/conflicts.ts`、`server/src/rag/milvus.ts`、`server/src/rag/service.ts`、`server/src/routes/governance.ts`、`web/src/views/GovernanceView.vue`、`web/src/views/ChatView.vue`；番茄钟为 `server/src/learning/focus.ts`、`server/src/routes/focus.ts`、`server/src/store.ts`、`web/src/stores/focus.ts`、`web/src/components/FocusEntry.vue`、`FocusSheet.vue`、`FocusPanel.vue`。
- 决策记录：`docs/adr/0001-rag-data-governance.md`。
