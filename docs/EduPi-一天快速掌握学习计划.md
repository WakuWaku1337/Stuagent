# 智学 Agent（EduPi）一天快速掌握学习计划

> 适用对象：第一次接手本仓库、需要在一天内建立完整心智模型的开发者。
>
> 代码基线：`main` 分支，当前核对提交 `efd5b98`（2026-11-14）。本次核对时 Node.js 为 `v24.14.0`，已存在 `node_modules`、`server/.env`、`server/data/edu.db` 和 `web/dist`；后端与前端当前未启动。
>
> 本计划的目标不是“读完所有代码”，而是：**能画出架构图、说清目录职责、追踪两条关键链路（对话与 RAG）、解释学习闭环，并完成一次可验证的小实践**。

---

## 0. 先看结论：这个项目是什么

### 0.1 一句话定位

EduPi 是一个**本地优先的高中学习智能体**：Vue3 学习台通过 REST / SSE / WebSocket 调用 Node（Hono）服务；Node 服务把 Pi Coding Agent 包装成可管理的 Agent Runtime，再通过工具、技能和 MCP 把“资料检索、出题、错题、掌握度、计划、复盘”串成学习闭环；业务数据主要落在 SQLite 与本地文件，教材向量落在按账号隔离的 Milvus collection。

### 0.2 最重要的分层

```mermaid
flowchart TD
    U["浏览器：Vue3 SPA"] -->|REST / SSE / WebSocket| P["Vite 代理（开发）或 Nginx（生产）"]
    P --> H["Hono API<br/>server/src/index.ts"]
    H --> A["CSRF + requireAuth<br/>AsyncLocalStorage: learnerId/userId/role"]
    A --> R["routes/*<br/>HTTP 适配层"]
    R --> C["chat/handler.ts<br/>对话编排、SSE、幂等、持久化"]
    C --> PI["pi.ts<br/>Pi Agent Runtime"]
    PI --> AG["agents/*<br/>Tutor / Quizzer / Analyst / Solver"]
    AG --> T["learning/tools.ts + rag/tool.ts + MCP 工具"]
    T --> L["learning/*<br/>BKT、错题、计划、考试"]
    T --> RAG["rag/* + documents/*<br/>切片、Embedding、混合检索、重排"]
    PI --> DB[("SQLite: store.ts")]
    L --> DB
    RAG --> MV[("Milvus：按 learner_id 分 collection")]
    H --> FS["server/uploads、server/data、agent-workspace"]
```

### 0.3 一天内必须建立的四个心智模型

1. **组合根**：`server/src/index.ts` 装配 Hono、认证、路由、WebSocket、静态 SPA 和后台维护任务。
2. **对话主链路**：`web ChatView -> chat store -> /api/chat -> chat/handler.ts -> pi.ts -> AgentSession -> 工具 -> SSE`。
3. **知识链路**：上传文档 -> 解析成 block/chunk -> 写 SQLite -> Embedding -> Milvus -> 混合检索 -> RRF/精排 -> 引用。
4. **学习闭环**：出题 -> 作答 -> BKT 更新掌握度 -> 错题入本 -> SM-2 复习 -> 计划/诊断/复盘。

---

## 1. 一天时间表（含休息与午餐）

| 时间 | 阶段 | 有效时长 | 主要产出 |
|---|---|---:|---|
| 08:45–09:00 | 阶段 0：准备与目标对齐 | 15 分钟 | 学习笔记文件、三个待回答问题 |
| 09:00–10:00 | 阶段 1：环境搭建与可运行性检查 | 60 分钟 | 能启动 dev、访问 `/health`、完成一次前端构建 |
| 10:00–10:45 | 阶段 2：整体浏览与目录地图 | 45 分钟 | 一页架构图 + 目录职责表 |
| 10:45–10:55 | 休息 | 10 分钟 | — |
| 10:55–12:05 | 阶段 3：入口文件与启动流程 | 70 分钟 | 启动时序图 + 路由清单 |
| 12:05–13:05 | 午餐 | 60 分钟 | — |
| 13:05–14:15 | 阶段 4A：Agent 与对话主链路 | 70 分钟 | 对话时序图 + 角色/工具表 |
| 14:15–14:25 | 休息 | 10 分钟 | — |
| 14:25–15:25 | 阶段 4B：文档、RAG 与检索 | 60 分钟 | RAG 流程图 + 降级路径清单 |
| 15:25–15:35 | 休息 | 10 分钟 | — |
| 15:35–16:20 | 阶段 4C：学习闭环与数据模型 | 45 分钟 | 学习闭环图 + 核心表关系 |
| 16:20–16:30 | 休息 | 10 分钟 | — |
| 16:30–17:20 | 阶段 5：前端与端到端串联 | 50 分钟 | 从前端事件到后端服务的完整链路 |
| 17:20–18:10 | 阶段 6：简单实践 | 50 分钟 | 一次运行验证或一次只读代码实验 |
| 18:10–18:45 | 阶段 7：自测、复盘与补齐 | 35 分钟 | 自测答案、未解决问题、后续阅读清单 |
| 18:45–19:00 | 缓冲 | 15 分钟 | 处理环境或理解上的意外 |

**总跨度约 10 小时 15 分钟；有效学习约 8 小时 20 分钟。** 如果当天只有 6 小时，按第 7 节的“压缩方案”执行。

### 1.1 当天完成标准

完成后应能不看文档回答：

- [ ] 这个仓库为什么是 npm workspaces，`server` 与 `web` 各自负责什么？
- [ ] `server/src/index.ts` 在启动时做了哪些事，顺序是什么？
- [ ] 一个聊天请求从浏览器到模型再回到浏览器，经过哪些文件和事件？
- [ ] 用户隔离为什么能贯穿 SQLite、Milvus、媒体和 WebSocket？
- [ ] `chat/handler.ts` 与 `pi.ts` 的职责边界是什么？
- [ ] 文档上传后如何变成可检索的引用？
- [ ] 答错一道题后，掌握度和错题本分别发生了什么？
- [ ] 开发模式和生产模式的静态资源、代理方式有什么不同？

---

## 2. 项目结构与目录地图

### 2.1 顶层目录

```text
D:\stu
├─ package.json                 # npm workspaces；dev/build/测试/运维命令的总入口
├─ README.md                    # 运行方式、配置、API、页面、限制；最先读
├─ 智学Agent项目设计文档.md      # 设计背景与详细方案；只挑重点章节读
├─ PROGRESS.md                  # 长进度记录；只扫标题和最近条目
├─ AGENTS.md                    # Agent 工作约定（issue、triage、domain docs）
├─ server/                      # Node 24 + TypeScript + Hono + Pi 内核
│  ├─ src/index.ts              # 服务端组合根
│  ├─ src/config.ts             # 环境变量与运行护栏参数
│  ├─ src/store.ts              # SQLite 建表、迁移与数据访问
│  ├─ src/pi.ts                 # Pi Runtime / Session / 模型调用编排
│  ├─ src/routes/               # 15 组 HTTP 路由
│  ├─ src/chat/                 # 对话处理器、幂等、锁、并发门限、缓存、完整性
│  ├─ src/agents/               # 四个角色及规则/LLM 路由
│  ├─ src/learning/             # BKT、出题、错题、计划、考试、记忆、可视化
│  ├─ src/documents/            # 文档解析、切片、Docling/OCR
│  ├─ src/rag/                  # Embedding、Milvus、RRF、重排、缓存
│  ├─ src/auth/                 # 会话、Cookie、CSRF、权限中间件
│  ├─ src/settings/             # Provider、模型、密钥、生成参数
│  ├─ src/tasks/                # 后台任务队列
│  ├─ src/media/                # 图片/媒体上传与 OCR
│  ├─ src/voice/                # ASR
│  ├─ src/storage/              # 配额、清理、路径
│  ├─ src/usage/                # Token/成本/延迟统计
│  ├─ src/mcp/                  # MCP 服务发现、工具授权与同步
│  ├─ agent-workspace/          # 每个角色的 AGENTS.md 与 .pi/skills
│  ├─ scripts/                  # 回归、认证、隔离、RAG、OCR、可视化检查脚本
│  ├─ data/                     # SQLite、Pi 配置、记忆镜像（运行数据）
│  └─ uploads/                  # 上传资料与媒体文件
├─ web/                         # Vue3 + Vite SPA
│  ├─ src/main.ts               # 前端组合根
│  ├─ src/App.vue               # 登录保护、侧栏、顶栏、健康探测
│  ├─ src/router/index.ts       # 路由表与认证守卫
│  ├─ src/stores/               # Pinia：auth、chat
│  ├─ src/api/                  # REST 封装与手写 SSE 流解析
│  ├─ src/views/                # 21 个页面
│  └─ src/components/           # Markdown、可视化、历史记录等组件
├─ shared/                      # 前后端共享：表达式编译、VizPlan schema/类型
├─ docker/                      # Compose、Dockerfile、Milvus 配置
├─ deploy/                      # Nginx、部署脚本、环境样例
└─ docs/                        # Agent 文档、教学资料、核对报告
```

### 2.2 目录阅读的优先级

| 优先级 | 路径 | 当天要解决的问题 |
|---|---|---|
| P0 | `README.md`、`server/src/index.ts`、`server/src/pi.ts`、`server/src/chat/` | 服务如何启动，对话如何完成 |
| P0 | `server/src/routes/`、`server/src/store.ts` | API 边界与持久化模型 |
| P0 | `server/src/documents/`、`server/src/rag/` | 教材如何变成引用 |
| P0 | `server/src/learning/`、`web/src/stores/`、`web/src/api/chat.ts` | 学习闭环与前端主链路 |
| P1 | `server/src/auth/`、`tasks/`、`media/`、`settings/`、`usage/` | 多用户、后台任务、模型配置 |
| P1 | `server/src/voice/`、`storage/`、`mcp/` | 扩展能力与运维边界 |
| P2 | `server/src/learning/visualize*`、`shared/viz/`、`documents/pdf-ocr.ts` | 可视化/OCR 专线，当天只建立入口认知 |
| 暂不深入 | `node_modules/`、`web/dist/`、`server/data/`、`server/uploads/`、`PROGRESS.md` 全文 | 生成物或历史记录，不是架构主线 |

---

## 3. 核心模块划分与关键业务逻辑

### 3.1 模块总表

| 模块 | 入口/关键文件 | 关键逻辑 | 当天深度 |
|---|---|---|---|
| 服务装配 | `server/src/index.ts`、`server/src/config.ts` | 环境加载、认证中间件、路由挂载、WebSocket、静态 SPA、后台启动 | 精读 |
| 认证与隔离 | `server/src/auth/middleware.ts`、`server/src/learning/context.ts` | HttpOnly 会话 Cookie、CSRF、`runWithLearner`、`learner_id` 贯穿业务 | 精读 |
| 对话编排 | `server/src/chat/handler.ts`、`chat/` 子目录 | 输入安全、幂等、媒体 OCR、会话持久化、路由、SSE、缓存、续写 | 精读 |
| Pi 运行时 | `server/src/pi.ts`、`server/src/agents/roles.ts`、`learning/tools.ts` | 模型注册、Provider Key、Session LRU、角色工具集、调用步数/时长/token 限制 | 精读 |
| 文档与 RAG | `server/src/documents/`、`server/src/rag/` | 解析、切片、Embedding、Milvus 双路召回、RRF、Cross-Encoder、引用 | 精读 |
| 学习闭环 | `server/src/learning/{bkt,quiz,wrongbook,mastery,daily,plan,exams,memory}.ts` | BKT 更新、SM-2 复习、题库、计划、整卷复盘 | 精读 |
| 前端 | `web/src/main.ts`、`router/`、`stores/`、`api/`、`views/` | 路由守卫、Pinia 状态、SSE 解析、页面编排 | 精读主链路 |
| 后台任务 | `server/src/tasks/queue.ts` | 单 worker、SQLite 队列、重试/超时/取消、WebSocket 推送 | 选读 |
| 媒体/语音 | `server/src/media/service.ts`、`voice/asr.ts`、`web/src/composables/` | 图片上传、视觉/OCR、录音与 ASR | 选读 |
| 设置/用量 | `server/src/settings/`、`usage/` | Provider/Key 加密、场景参数、Token/成本统计 | 选读 |
| 可视化/MCP | `server/src/learning/visualize*`、`mcp/`、`shared/viz/` | VizPlan v2、严格 schema、工具授权与副作用确认 | 只读入口 |
| 部署 | `docker/`、`deploy/` | 单实例应用、Milvus、Nginx、健康检查、数据卷 | 只读入口 |

### 3.2 关键边界：`handler` 与 `pi.ts` 不要混为一谈

- `chat/handler.ts` 是**HTTP/SSE 产品层**：处理请求格式、安全、幂等、会话记录、媒体、路由决策、引用合并、缓存和最终落库。
- `pi.ts` 是**模型运行时层**：管理 Provider Runtime、候选 Key、Session LRU、角色 session、工具注册、prompt、流事件、续写和用量记录。
- 排查“请求没到模型”先看 handler；排查“模型返回了但前端没有”先看 SSE/redactor/持久化；排查“模型调用失败/Key 切换/上下文跳变”看 `pi.ts`。

### 3.3 不要被文档规模吓到

`智学Agent项目设计文档.md` 很长，且包含规划和实现口径；当天只读以下章节即可：

- §5.1 总体分层架构图
- §5.2 智能体运行流程图
- §5.4 工程目录结构（注意其中的“实现对齐”说明）
- §5.8 前后端分离
- §5.9 认证与多账号
- §6.1 自定义工具、§6.7 子智能体、§6.8 知识库上传与解析
- §6.9–6.12（模型、用量、完整性、会话/多模态）按需查
- §6.14 可视化只在阶段 4 末尾花 10 分钟看入口，不展开

`PROGRESS.md` 和 `施工文档-*.md` 是变更记录，不是入门教材；当天最多用它们确认某个模块的近期改动。

---

## 4. 关键入口文件与运行流程

### 4.1 启动流程：服务端

```text
npm run dev
  -> package.json: concurrently dev:server + dev:web
  -> server/package.json: node --watch --watch-path=src --import jiti/register src/index.ts
  -> server/src/index.ts
       1. 计算 serverRoot，读取 server/.env（存在时）
       2. 检查 AUTH_ENABLED；生产环境禁止关闭认证
       3. 创建 Hono app
       4. app.use('/api/*', csrfGuard)
       5. app.use('/api/*', requireAuth)
       6. 创建 Node WebSocket，注册 /ws
       7. 挂载 tasks、health、model、auth、documents、learning、reviews、
          courseware、settings、usage、conversations、media、plan、daily、mcp、
          visualize、voice 等路由
       8. 注册 /api/chat；如果存在 web/dist/index.html，则挂静态 SPA 和 fallback
       9. serve(port=3000)
      10. startQueue / recoverOcrJobs / startStorageJanitor / startMaintenance
          / syncMcpJson
```

阅读时重点看三件事：

1. **顺序**：`csrfGuard` 和 `requireAuth` 在路由之前；`/api/auth/*` 在 `requireAuth` 内部被放行。
2. **上下文**：`requireAuth` 不只检查登录，还用 `runWithLearner({ learnerId, userId, role }, next)` 把当前用户放进 `AsyncLocalStorage`。
3. **启动副作用**：服务开始监听后才启动队列、OCR 恢复、存储清理、维护任务和 MCP 同步。

### 4.2 启动流程：前端

```text
web/src/main.ts
  -> createApp(App) + Pinia + Router + Element Plus
  -> 监听 window 的 edupi:unauthorized
  -> App.vue
       - auth.ready 之前显示 boot screen
       - public 路由直接渲染
       - 私有路由渲染 SideNav + topbar + router-view
       - 认证就绪后每 30s probe /health、/api/model、/api/wrongbook
  -> router.beforeEach
       - 首次进入先 auth.bootstrap()
       - 未登录跳 /login，并保留 redirect
       - must_change_password 强制 /account
       - adminOnly 页面检查 role
```

### 4.3 对话主链路（必须能背下来）

```mermaid
sequenceDiagram
    participant V as ChatView
    participant S as chat store
    participant A as api/chat.ts
    participant H as Hono + handleChat
    participant P as pi.chat()
    participant R as AgentSession
    participant T as Tools
    participant D as SQLite

    V->>S: send(text, reasoning)
    S->>A: streamChatIn(conversationId, ...)
    A->>H: POST /api/chat 或 /api/conversations/:id/messages
    H->>H: trace / 幂等 / 输入安全 / 媒体 / OCR
    H->>D: 创建或读取会话，写用户消息，构建历史
    H->>H: routeMessage 或使用指定 agent
    H->>P: chat(conversationId, modelInput, onEvent)
    P->>P: 候选 Key、固定 Key、会话锁、并发门限、Session LRU
    P->>R: create/get AgentSession + 角色工具 + MCP 工具
    R->>T: 模型按需调用 knowledge_search / quiz / memory 等
    T-->>P: 工具结果，可能产生 citations
    P-->>H: delta / citations / continuation / incomplete / done
    H->>D: 保存 assistant 消息与引用
    H-->>A: SSE 事件
    A-->>S: 手写解析 SSE，更新 reply
    S-->>V: 增量渲染 Markdown / 公式 / 引用 / 可视化
```

关键细节：

- 新会话请求 `POST /api/chat`；已有会话由前端改为 `POST /api/conversations/:id/messages`。
- 前端为每次发送生成 `clientRequestId`；服务端以 `(learner_id, clientRequestId)` 去重，重发命中已完成记录会重放，处理中返回 409。
- `routeMessage` 先规则匹配，短问题直接 Tutor；规则不中且足够长才调用 LLM 分类，失败回退 Tutor。
- `pi.chat()` 内部同时使用**会话锁**（同一 conversation 只能一个生成）和 **ChatGate**（单用户/全局并发门限）；前者防同一会话互相踩，后者防资源被单用户打满。
- 同一会话正常路径固定 provider key；只有失败才切换，并通过数据库历史重建 session，避免上下文跳变。
- 回复完整性由 `MAX_CONTINUATIONS`、`looksIncomplete`、`stopReason === 'length'` 和墙钟/token/工具步数限制共同处理。

### 4.4 文档到 RAG 的流程

```text
POST /api/documents
  -> documents 路由 handleUpload
  -> documents/service.ts ingestFile()
       - 扩展名/MIME/大小/配额校验
       - SHA-256 去重（hash 带 learner_id）
       - 写 uploads + documents 表
       - PDF / DOCX / DOC / TXT / Markdown 解析为 ParsedBlock
       - 图片型 PDF 走 pdf-ocr.ts / Docling
       - chunkBlocks() 切片，写 chunks 表
  -> POST /api/documents/:id/index（或自动索引路径）
  -> rag/service.ts indexDocument()
       - embedTexts()
       - Milvus ensureCollection(learner_id)
       - insertVectors()
       - markChunksIndexed / status=indexed
  -> 对话时 knowledge_search 工具
  -> searchKnowledge()
       - embedding
       - semantic cache
       - hybridRecall(): dense + native BM25
       - Milvus RRF(k=60)
       - candidateK 截断
       - Cross-Encoder rerank（可用时）
       - 失败降级为 RRF 粗排
       - 返回 Citation[] 并回传 SSE
```

当天要能解释两个边界：

1. **SQLite 与 Milvus 各存什么**：SQLite 存资料元数据、chunk 文本和索引状态；Milvus 存向量和检索字段。两者通过 `document_id/chunk_id` 对齐。
2. **降级策略**：短查询或候选很少时跳精排；rerank 失败不阻断问答；Milvus 新写入短暂不可见时有 300ms 可见性补偿。

### 4.5 学习闭环

```text
生成练习
  -> learning/quiz.ts generateQuiz()
  -> LLM 返回结构化 JSON
  -> questions 表 + quiz_sessions 表
作答
  -> answerQuestion()
  -> 比对答案，写 quiz_answers
  -> updateMastery()：BKT 贝叶斯更新
  -> 答错：addWrongRecord() 写 wrong_records
复习
  -> reviewWrongRecord()：简化 SM-2，更新 ease / interval / next_review
诊断与计划
  -> mastery_report / wrongbook_due / plan_make 工具
  -> daily.ts 每日聚焦；plan.ts 生成并持久化计划
考试
  -> exams.ts recognize -> savePaper -> analyzeExam / compareExams
```

关键数据表（从 `server/src/store.ts` 建表语句看）：

- 资料：`documents`、`chunks`、`ocr_jobs`、`ocr_pages`
- 对话：`conversations`、`messages`、`media`、`chat_idempotency`、`answer_cache`
- 学习：`memories`、`questions`、`quiz_sessions`、`quiz_answers`、`wrong_records`、`mastery`
- 计划/考试：`learning_plans`、`daily_practices`、`exam_papers`、`exam_questions`、`exam_reviews`
- 账号/配置：`users`、`sessions`、`auth_events`、`model_settings`、`provider_keys`
- 扩展/运维：`mcp_servers`、`mcp_tool_confirmations`、`visualizations`、`usage_records`、`tasks`、`storage_cleanups`

个人资源表以 `learner_id` 为归属键；`messages` 通过 `conversation_id` 归属，读取时必须先校验 conversation 的 owner。不要新增第二套 owner 字段，这是项目的关键约束。

---

## 5. 分阶段学习清单

### 阶段 0（08:45–09:00，15 分钟）：准备与目标对齐

**目标**：建立“问题驱动”的学习方式，避免从头到尾翻代码。

- 在 `docs/` 或自己的笔记工具创建 `eduPi-learning-notes.md`。
- 写下三个当天必须回答的问题：
  1. 一条聊天消息如何变成流式回复？
  2. 一份教材如何变成带页码的引用？
  3. 一道错题如何改变掌握度和下次复习时间？
- 记下当天不碰的区域：可视化渲染细节、Docling 内部、MCP 协议细节、部署脚本。
- 快速浏览 `README.md` 的“能做什么 / 技术栈 / 快速开始 / 主要 API / 页面”五节。

**验收**：笔记里有目标、边界和三个问题。

### 阶段 1（09:00–10:00，60 分钟）：环境搭建与可运行性检查

**目标**：确认“能跑、能构建、能看日志”，但不要求把所有外部能力跑通。

按顺序执行：

```powershell
# 1. 版本与依赖
node --version          # 应为 24.x
npm --version
npm install             # 已有 node_modules 时通常很快

# 2. 启动开发环境（两个进程）
npm run dev

# 3. 另开终端验证
Invoke-RestMethod http://localhost:3000/health
Invoke-RestMethod http://localhost:3000/api/agents
Invoke-WebRequest http://localhost:5173 -UseBasicParsing

# 4. 前端生产构建
npm run build
```

可选依赖服务：

```powershell
# 仅启动 Milvus（README 推荐写法）
docker compose -f docker/docker-compose.yml up -d etcd milvus

# 扫描件 OCR（可选，镜像较大）
npm run docling:up
```

**检查点**：

- `3000/health` 返回 `status: ok` 和 `edu-agent-server`。
- `5173` 能打开登录页或学习台。
- `/api/agents` 能返回四个角色：`tutor`、`quizzer`、`analyst`、`solver`。
- `npm run build` 退出码为 0，生成/更新 `web/dist`。
- 不把 `server/.env` 的密钥值复制到笔记或终端输出里。

**如果只有静态环境**：跳过模型对话和 Milvus 检索，仍完成后续代码追踪；阶段 6 使用“无外部服务实践”。

**验收**：记录启动命令、端口、健康检查结果和构建结果；能解释为什么开发时是 5173 + 3000，生产时可由 3000 直接托管 SPA。

### 阶段 2（10:00–10:45，45 分钟）：整体浏览与目录地图

**目标**：先建立“文件在哪里、谁负责什么”的地图。

阅读顺序：

1. `README.md`：技术栈、快速开始、主要 API、页面、已知限制。
2. `智学Agent项目设计文档.md` §5.1、§5.2、§5.4、§5.8、§5.9。
3. `server/src` 一级目录和 `web/src` 一级目录。
4. `server/agent-workspace/` 的角色目录，理解每个角色有独立 `AGENTS.md` 和 `.pi/skills`。

命令示例：

```powershell
Get-ChildItem server/src -Directory | Select-Object Name
Get-ChildItem web/src -Directory | Select-Object Name
Get-ChildItem server/agent-workspace/roles -Recurse -File | Select-Object FullName
```

**产出**：手画或 Mermaid 画一张“浏览器 -> Hono -> chat/pi -> 工具 -> SQLite/Milvus”的图；为每个顶层目录写一句职责。

**验收**：能不看代码说出：`server/src/routes` 是 HTTP 适配层，`learning` 是业务规则，`store.ts` 是 SQLite 访问，`web/src/views` 是页面，`web/src/api` 是网络边界。

### 阶段 3（10:55–12:05，70 分钟）：入口文件与启动流程

**目标**：能从 `npm run dev` 追到服务监听、认证上下文和路由挂载。

阅读清单：

- `package.json`、`server/package.json`：workspaces 和脚本。
- `server/src/index.ts`：组合根。
- `server/src/config.ts`：环境变量、并发/超时/预算护栏。
- `server/src/auth/middleware.ts`：CSRF 之后的 `requireAuth`、`requireAdmin`、Cookie。
- `server/src/learning/context.ts`：`runWithLearner`、`currentLearnerId`。
- `server/src/store.ts` 的开头建表部分和 `dbPath` 附近：先看表清单，不逐字段背。
- `server/src/routes/`：按文件名建立路由清单，不逐个 handler 精读。

**建议阅读方式**：

```powershell
# 先看函数/路由边界，再决定读哪一段
Select-String -Path server/src/index.ts -Pattern '^app\.|^const app|^const server|^start'
Select-String -Path server/src/routes/*.ts -Pattern '\.(get|post|put|patch|delete)\('
```

**产出**：写一段“启动时序”说明：

```text
load .env -> auth guard -> Hono middleware -> routes -> listen -> queue/OCR/storage/maintenance
```

并列出至少 8 个路由组：auth、admin、documents、learning、reviews、conversations、tasks、settings、usage、media、plan、daily、mcp、visualize、voice。

**验收**：能解释 `requireAuth` 为什么要把用户放进 `AsyncLocalStorage`，以及为什么业务 SQL 都必须带 `learner_id`。

### 阶段 4A（13:05–14:15，70 分钟）：Agent 与对话主链路

**目标**：掌握最核心、最容易被追问的“聊天如何工作”。

阅读清单：

- `server/src/chat/handler.ts`：先看顶部 imports、`ChatBody`、`handleContinuation`，再看 `handleChat` 的完整分支。
- `server/src/pi.ts`：重点看 `getRuntime`、`getSession`、`chat()` 和 `dropAgentConversationSessions`。
- `server/src/agents/roles.ts`：四个角色及各自工具集。
- `server/src/agents/router.ts`：规则 -> LLM -> 默认 Tutor。
- `server/src/learning/tools.ts`：工具如何落到学习业务函数。
- `server/src/chat/{lock,gate,idempotency,integrity}.ts`：四个护栏各自解决什么问题。
- `server/src/security/guard.ts`：输入拦截、PII 脱敏、输出过滤。

**阅读技巧**：`handler.ts` 约 31KB，`pi.ts` 约 23KB，不要逐行通读。先看导出函数边界，再读 `handleChat` 和 `chat()` 两个长函数。

**产出**：一张时序图（可复用 4.3 节）和一张角色表：

| 角色 | 主要职责 | 关键工具 |
|---|---|---|
| Tutor | 默认答疑、概念讲解、引导 | `knowledge_search`、记忆、错题、计划、可视化 |
| Quizzer | 出题、练习、记录作答 | `quiz_generate`、`mastery_update`、`mastery_report` |
| Analyst | 诊断、薄弱点、复盘 | `mastery_report`、`wrongbook_due`、`exam_analyze`、`exam_compare` |
| Solver | 复杂题分步推理、验算 | `knowledge_search`、`visualize_generate` |

**验收**：能区分 `handleChat` 和 `pi.chat()`；能解释幂等、会话锁、并发门限分别防什么；能说明为什么引用通过 `citationSinks` 回传到 SSE。

### 阶段 4B（14:25–15:25，60 分钟）：文档、RAG 与检索

**目标**：能把“上传一份 PDF”追到“回答中出现 `[1]` 引用”。

阅读清单：

- `server/src/routes/documents.ts`：上传、索引、OCR、重解析接口。
- `server/src/documents/service.ts`：`ingestFile` 的校验、去重、写库、解析、切片。
- `server/src/documents/chunker.ts`、`parsers.ts`：切片和格式适配。
- `server/src/rag/service.ts`：`indexDocument` 与 `searchKnowledge`。
- `server/src/rag/milvus.ts`：collection 命名、dense + BM25、RRF。
- `server/src/rag/tool.ts`：Agent 如何调用检索并回传引用。
- `server/src/rag/resilience.ts`、`rerank.ts`：超时、重试、降级。

**产出**：画两条线——入库线（upload -> chunks -> embeddings -> Milvus）和查询线（query -> recall -> RRF -> rerank -> citations），并标出每一条降级路径。

**验收**：能回答“为什么 SQLite 和 Milvus 都要有”“什么情况下没有引用”“rerank 失败会怎样”。

### 阶段 4C（15:35–16:20，45 分钟）：学习闭环与数据模型

**目标**：理解项目的教育业务价值，而不是只把它当作聊天应用。

阅读清单：

- `server/src/learning/bkt.ts`：BKT 四个参数和一次更新。
- `server/src/learning/quiz.ts`：`recommendDifficulty`、`generateQuiz`、`answerQuestion`、`submitSession`。
- `server/src/learning/wrongbook.ts`：错题快照与简化 SM-2。
- `server/src/learning/mastery.ts`：掌握度查询/保存。
- `server/src/learning/memory.ts`：记忆、画像、`profileContext`。
- `server/src/learning/daily.ts`、`plan.ts`、`exams.ts`：每日练习、计划、考试复盘。
- `server/src/store.ts` 中对应的表定义。

**产出**：画出：

```text
答题 -> BKT -> mastery
  └─ 答错 -> wrong_records -> SM-2 -> 下次复习
每日练习/计划/诊断 -> 从 mastery + wrong_records 读取薄弱点
考试复盘 -> exam_reviews + mastery + wrong_records
```

**验收**：能解释“答对”和“答错”分别更新什么；“到期错题”如何计算；为什么 `profileContext` 会把掌握度和长期记忆注入下一轮对话。

### 阶段 5（16:30–17:20，50 分钟）：前端与端到端串联

**目标**：把后端能力映射到用户看到的页面和事件。

阅读清单：

- `web/src/main.ts`、`web/src/App.vue`、`web/src/router/index.ts`
- `web/src/stores/auth.ts`、`web/src/stores/chat.ts`
- `web/src/api/http.ts`、`web/src/api/chat.ts`
- `web/src/views/ChatView.vue` 的 `send()` 和事件处理部分
- 至少浏览 `DocumentsView.vue`、`QuizView.vue`、`MasteryView.vue`、`WrongbookView.vue` 的顶部 API 调用
- `web/src/components/MarkdownView.vue`、`VizRenderer.vue` 只建立入口认知

**产出**：一张“前端事件 -> 后端事件”的映射表，例如：

| 前端/服务端事件 | 前端表现 |
|---|---|
| `conversation` | 创建或确认 conversation id、标题 |
| `route` | 显示当前角色 |
| `delta` | 增量拼接 Markdown |
| `citations` | 追加引用卡片 |
| `thinking` | 显示思考中状态 |
| `continuation` | 自动续写提示 |
| `incomplete` | 显示“继续生成/重新生成” |
| `visualization` | 渲染内联可视化 |
| `done` | 结束流式状态 |
| `error` | 显示错误 |

**验收**：能从前端 `send()` 一路指到后端 `handleChat()`，再指回 `delta` 的 UI 更新；能解释 `api/chat.ts` 为什么不是原生 `EventSource`。

### 阶段 6（17:20–18:10，50 分钟）：简单实践

#### 轨道 A：有模型和 Milvus 时（推荐）

1. 启动 `npm run dev`，登录或按 README 初始化本机管理员。
2. 在 `/documents` 上传一份 Markdown/TXT 教材或笔记，确认状态从解析到 indexed。
3. 在 `/chat` 问一个文档中明确存在答案的问题，检查：
   - 是否出现教材引用；
   - 是否显示角色路由；
   - 流式输出是否逐字出现。
4. 在 `/quiz` 生成 3 道题，故意答错 1 道。
5. 打开 `/wrongbook` 和 `/mastery`，确认错题出现、掌握度变化。
6. 在 `/tasks` 触发一个后台任务，观察 WebSocket 状态。

#### 轨道 B：只有代码环境时（无外部服务）

1. 运行只读脚本，打印角色与工具映射：

   ```powershell
   cd D:\stu\server
   node --import jiti/register --input-type=module -e "import('./src/agents/roles.ts').then((m)=>console.log(Object.keys(m.default)))"
   ```

2. 用 `Select-String` 统计 15 个路由文件和 26 个 `learning` 文件，写下每个文件的职责。
3. 在笔记中手工模拟一次请求：
   `ChatView.send -> streamChatIn -> handleChat -> routeMessage -> pi.chat -> AgentSession -> delta -> chat store`。
4. 找出一处你认为可以改进的地方（例如重复的错误响应格式、可抽取的工具注册），只写 proposal，不改代码。

**验收**：轨道 A 能完成一次“资料 -> 问答 -> 出题 -> 错题”的闭环；轨道 B 能说清链路并给出一个有依据的改进点。

### 阶段 7（18:10–18:45，35 分钟）：自测与复盘

先合上文档，回答下面的问题，再对照答案：

1. 为什么服务端可以直接运行 `.ts`？
2. `requireAuth` 之后，业务代码如何知道当前 `learner_id`？
3. `chat/handler.ts` 和 `pi.ts` 的职责边界是什么？
4. 会话锁和并发门限分别解决什么问题？
5. 角色路由的优先级是什么？
6. 文档检索的粗排、精排和降级路径是什么？
7. 答错一道题会触发哪些表和业务动作？
8. 前端为什么在 SSE 重试时要复用 `clientRequestId`？
9. 开发和生产模式下 SPA 的静态资源分别由谁提供？
10. 为什么项目强调单实例 SQLite，而不是多容器共享数据库？

**参考答案（简要）**：

1. `server/package.json` 使用 `node --import jiti/register`，jiti 在运行时转译 TypeScript；`tsc` 主要是 `noEmit` 类型门禁。
2. `requireAuth` 用 `runWithLearner` 写入 `AsyncLocalStorage`，业务通过 `currentLearnerId()` 读取。
3. handler 负责 HTTP/SSE、安全、幂等、消息持久化和路由；pi 负责模型 runtime、session、工具、Key 和流事件。
4. 会话锁保证同一 conversation 不并发生成；ChatGate 控制单用户/全局并发，保护进程与 Provider 额度。
5. 规则命中优先；否则短问题直接 Tutor；足够长才调用 LLM 分类；失败回退 Tutor。
6. 先 dense + BM25 双路召回并 RRF；候选足够且查询不短时 Cross-Encoder 精排；精排失败回退 RRF，短查询直接 RRF。
7. `quiz_answers` 记录作答，`updateMastery` 更新 `mastery`，答错写 `wrong_records`；复习时 SM-2 更新 `ease/interval/next_review`。
8. 服务端用 `(learner_id, clientRequestId)` 去重，避免断线重发造成重复写入或重复生成。
9. 开发时 Vite 5173 提供 SPA 并代理 API；存在 `web/dist/index.html` 时 Hono 在 3000 提供静态 SPA。
10. SQLite WAL 允许并发读和一定并发写，但项目是单 Node 进程 + 单 DB 文件；多容器共享卷会破坏写入假设。

**收尾**：把仍不清楚的 3 个问题写成后续阅读清单；优先补“今天实际用到的链路”，不要在第一天展开 MCP、可视化渲染和部署细节。

---

## 6. 当天建议产出的三份笔记

不需要写成长文，每份 1 页即可：

1. `architecture-map.md`：分层图 + 目录职责 + 数据存储。
2. `chat-flow.md`：对话时序图 + SSE 事件表 + 四个护栏。
3. `learning-loop.md`：出题/作答/BKT/错题/SM-2/计划/复盘的闭环图。

如果只来得及做一份，做 `chat-flow.md`，因为它同时覆盖前端、路由、Agent、工具、持久化和流式输出。

---

## 7. 时间不够时的压缩方案

### 只有 6 小时

保留：

- 阶段 1：环境与健康检查（45 分钟）
- 阶段 2：架构与目录（30 分钟）
- 阶段 3：入口与启动（45 分钟）
- 阶段 4A：Agent 与对话（90 分钟）
- 阶段 4B：RAG 主线（45 分钟）
- 阶段 4C：学习闭环（30 分钟）
- 阶段 6：只读实践（30 分钟）
- 阶段 7：自测（30 分钟）

舍弃：前端页面逐个浏览、任务/媒体/语音/MCP/可视化细节、完整文档阅读。

### 只有 3 小时

只做一条主线：

```text
index.ts -> routes -> chat/handler.ts -> pi.ts -> agents/roles.ts
-> learning/tools.ts -> store.ts -> web/src/api/chat.ts
```

目标从“掌握全项目”降为“能独立解释并修改一条聊天链路”。

---

## 8. 常见误区

1. **把设计文档当成当前代码**：文档同时包含规划与实现口径，遇到冲突以代码和 README 的“实现口径”说明为准。
2. **直接读 `PROGRESS.md`**：它记录的是长周期施工过程，信息密度低于源码；只扫标题和最近日期。
3. **把 `web/dist` 当源码**：它是构建产物；源码在 `web/src`。
4. **忽略 `learner_id`**：这是多账号隔离的核心，不是普通字段；新增查询必须带账号范围。
5. **只读 `routes` 不看 service**：路由通常很薄，真正的业务规则在 `chat/`、`learning/`、`rag/`、`documents/`。
6. **把 `pi.ts` 当普通 API 客户端**：它管理 Provider Runtime、Session 生命周期、Key 固定/切换、工具注册和流事件，是 Agent 内核适配层。
7. **一开始就研究可视化和 OCR**：它们是重要的专线，但不是理解主系统的最短路径。

---

## 9. 快速命令卡

```powershell
# 安装与启动
npm install
npm run dev

# 单独启动
npm run dev:server
npm run dev:web

# 健康检查
Invoke-RestMethod http://localhost:3000/health
Invoke-RestMethod http://localhost:3000/api/agents
Invoke-RestMethod http://localhost:3000/api/model

# 构建前端
npm run build

# 依赖服务
docker compose -f docker/docker-compose.yml up -d etcd milvus
npm run docling:up

# 账号初始化（仅在需要时）
npm run auth:bootstrap

# 常用回归（在 server 目录）
cd server
node --import jiti/register scripts/regression.ts
node --import jiti/register scripts/check-auth.ts
node --import jiti/register scripts/check-isolation.ts
node --import jiti/register scripts/eval-rag.ts
```

---

## 10. 结语

一天内不可能掌握这个项目的所有专线。正确的目标是把**主系统**压缩成一条可复述的路径：

> Vue 页面发起请求 -> Hono 认证与路由 -> chat handler 负责产品级编排 -> pi.ts 负责 Agent Runtime -> 角色工具调用 RAG/学习能力 -> SQLite/Milvus 持久化 -> SSE 回到前端。

只要这条路径能讲清、能跑通一个最小闭环、能指出关键边界和降级策略，就已经达到“快速掌握该项目”的目标。