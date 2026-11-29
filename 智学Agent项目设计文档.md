# 智学 Agent（EduPi）项目设计文档

| 项目   | 内容                         |
| ---- | -------------------------- |
| 文档版本 | v0.36（专注与番茄钟） |
| 编写日期 | 2026-11-06                 |
| 修订日期 | 2026-11-29（v0.36）          |
| 项目代号 | EduPi（中文名 "智学"，可改名）        |
| 基础框架 | Pi Coding Agent（pi.dev）    |
| 文档状态 | 当前实现基线（未实现项已标注） |

> v0.36 变更：新增 §6.18 专注与番茄钟（服务端权威计时、休息循环、跨窗口接管、计划任务联动、统计口径与已知差异）；§3.1、§6.5、§7.1、§8、附录 B 同步；前端入口为顶栏胶囊 + 浮层（桌面）/ 底部弹层（手机）。
>
> v0.35 变更：治理台质量事件按上传文件名展示，阶段/指标/动作中文化、数值两位小数；上传/重解析在字段缺失时从文件名与来源路径推断教材版本和权威等级，并补齐人教版教材的生产存量数据。

***

## 1. 项目概述

### 1.1 背景与问题

高中生在日常学习中存在以下痛点：

* 答疑不及时：课堂之外遇到难题无人讲解，普通聊天机器人只能给答案，缺少 "引导式" 教学。

* 缺少个性化：刷题量大但无法针对个人薄弱点，错题记了却难以系统复盘。

* 知识无沉淀：学习资料、试卷、错题分散，缺少长期记忆和持续的学习者画像。

* 隐私与成本顾虑：希望本地优先、数据可控，并能使用低成本或本地模型。

### 1.2 项目定位

智学 Agent 是一个**面向高中生的本地优先、可长期陪伴的 AI 学习智能体**。它以 Pi 为内核，通过工具、技能（Skill）、MCP 服务和单层角色路由，把教材资料变成 "会答疑、会出题、会诊断、会复盘" 的个性化私教；前端采用 Vue3 构建，浏览器访问本地服务即可使用。

部署形态以公网个人网站为生产目标：账号使用简单的用户名 + 密码，注册时可填手机号、邮箱作为联系信息，不发送验证码；保留 HTTPS、数据隔离、管理员重置密码、基本限流与每日备份。也保留本地单机模式用于开发与家庭内使用。

### 1.3 项目目标

1. 支持教材 / 资料的知识库问答（RAG），答案可溯源。

2. 建立长期记忆与学习者画像，越用越懂学生。

3. 自动出题、组卷、模考，并按掌握度动态调整难度。

4. 提供错题本、拍照答疑、交互课件等完整学习闭环。

5. 本地优先、隐私可控，支持云端与本地（Ollama）两种模型。

### 1.4 目标用户

* 主要用户：高中阶段学生（单机单账号，或多账号实例中的一名学生）。

* 公开访客：用用户名 + 密码直接注册，手机号与邮箱仅作联系信息。

* 次要用户：家长（后续查看学习情况，本期不做）、教师（后续可扩展备课能力，本期不做）、实例管理员（管理账号与模型配置，不读取他人学习内容）。

***

## 2. 使用场景与用户故事

| 编号    | 场景    | 用户故事                                                           |
| ----- | ----- | -------------------------------------------------------------- |
| US-01 | 资料答疑  | 作为学生，我上传教材 PDF 后提问，希望得到基于教材、带引用的讲解，而不是泛泛而谈。                    |
| US-02 | 引导解题  | 作为学生，我遇到难题时，希望老师先启发我思考，而不是直接给答案。                               |
| US-03 | 自动出题  | 作为学生，我希望针对刚学的知识点自动出题，并根据我的作答校准难度。                              |
| US-04 | 模考练习  | 作为学生，我希望上传试卷后自动提取题目，进行每日练习和模拟考试。                               |
| US-05 | 错题复盘  | 作为学生，我希望自动收录错题、标注原因，并定期推送复习。                                   |
| US-06 | 掌握度诊断 | 作为学生，我希望看到每个知识点的掌握程度和薄弱点报告。                                    |
| US-07 | 拍照答疑  | 作为学生，我希望拍一道题的照片就能识别并讲解。                                        |
| US-08 | 交互课件  | 作为学生，我希望把几何 / 化学难点生成可交互的 3D 课件帮助理解。                            |
| US-09 | 考试复盘  | 作为学生，我希望考完拍照上传整卷，自动识别题目、作答与批改分数，生成逐题分析、错因归类和提分建议的复盘报告，并自动收录错题。 |
| US-10 | 账号与隔离 | 作为学生，我希望注册并登录自己的账号，只看到自己的资料、对话、错题与掌握度；作为管理员，我希望控制谁能注册，并能重置密码或停用账号。 |
| US-11 | 简单注册与维护 | 作为访客，我希望用用户名和密码快速注册，手机号/邮箱只作联系方式；作为管理员，我希望建号、停用账号和重置密码，不需要邮件验证码。 |

***

## 3. 产品功能需求

### 3.1 功能清单

| 模块     | 功能                                 | 优先级 | 参考来源                   |
| ------ | ---------------------------------- | --- | ---------------------- |
| Web 前端 | 对话 / 答题 / 错题 / 复盘等界面、流式输出、公式与图表渲染  | P0  | 自研（Vue3）               |
| 知识库问答  | 混合检索、RRF 粗融合、Cross-Encoder 精排、答案引用 | P0  | DeepTutor / StudyAlpha |
| 记忆与画像  | 长期记忆、学习者画像、跨会话持久化                  | P0  | DeepTutor              |
| 智能出题   | 按知识点出题、难度校准、解析生成                   | P0  | DeepTutor / StudyAlpha |
| 错题本    | 自动收录、错因标注、复习推送                     | P0  | Hermes / DeepTutor     |
| 题库与模考  | 试卷抽题、每日练习、模拟考试                     | P1  | DeepStudent            |
| 掌握度评估  | BKT 知识追踪、薄弱点预测                     | P1  | OATutor / StudyAlpha   |
| 多角色     | 主讲、出题、诊断、解题四套角色提示词与工具权限，单会话内路由选择 | P1  | DeepTutor              |
| 拍照答疑   | 图片识别（OCR / 多模态）、讲解                 | P1  | Hermes                 |
| 考试复盘   | 拍照 / 上传整卷识别、逐题判分、错因归类、复盘报告、历史对比    | P1  | 自研（OCR / 多模态）          |
| 交互课件   | 几何 / 化学 3D 交互 HTML 课件              | P2  | edulab                 |
| 解题视频   | 中文配音、双语字幕解题视频                      | P2  | edulab                 |
| 安全治理   | 防注入、输出过滤、隐私脱敏                      | P2  | SuperAgent（安全 SDK）     |
| 账号与认证  | 用户名密码注册登录、手机号/邮箱联系信息、会话管理、按账号隔离学习数据、管理员建号/停用/重置密码 | P1（公网部署必需） | 自研（会话 Cookie + scrypt） |
| 专注与番茄钟 | 顶栏胶囊入口、服务端权威计时、跨窗口接管、休息循环、今日计划任务联动、专注统计 | P1 | 自研 |

### 3.2 功能边界（本期不做）

* 多用户 SaaS 的计费、班级管理、教师端与家长独立账号；本期只做账号注册登录与个人数据隔离，不做组织架构和付费能力。

* 第三方登录（OAuth/SSO）、短信验证、邮箱验证码、邮件找回密码、CAPTCHA、管理员 2FA；本期只用用户名 + 密码，手机号/邮箱仅作联系信息。

* 按账号用量配额与邀请码；本期用注册开关、登录限流与现有月预算控制成本。

* 教师备课、家校沟通平台。

* 完整的视频生成管线（P2 优先接外部 MCP，不自研渲染）。

***

## 4. 技术选型

### 4.1 选型结论

**采用 Pi 的 "极简内核 + 扩展原语" 思路，不采用平台化（SuperAgent 旧形态 / Dify 类）思路。**

### 4.2 选型依据

| 维度         | Pi（内核派）                              | 平台化框架（Dify/SuperAgent 类） | 本项目适配       |
| ---------- | ------------------------------------ | ------------------------ | ----------- |
| 形态         | 极简内核 + Tool/Skill/MCP/ 子 Agent       | 后端 + 数据库 + 队列 + Web 仪表盘  | 小规模本地，Pi 更轻 |
| 部署         | 本地 CLI/TUI，文件持久化                     | docker-compose 多服务，运维重   | Pi 胜出       |
| 定制深度       | 教学逻辑自由扩展                             | 受平台抽象约束                  | Pi 胜出       |
| 复用成本       | 原生支持 Skill 与 MCP，可直接复用 edulab/Hermes | 需按平台规范改造                 | Pi 胜出       |
| 本地模型       | 系统提示精简，本地模型友好、成本低                    | 资源占用高                    | Pi 胜出       |
| 多用户 / SaaS | 需自行实现                                | 开箱即用                     | 本期自研轻量账号与数据隔离，不做 SaaS |

### 4.3 尽职调查说明（重要事实）

经核查官方仓库当前状态：`superagent-ai/superagent` **已从 "用 API 跑 Agent 的应用框架" 转型为 AI 安全 SDK**，当前定位是防护 prompt 注入、PII 脱敏、仓库扫描与红队测试（MIT 协议，提供 TS/Python SDK 与 MCP）。因此它不能作为本项目主框架，当前未接入；如后续需要，再作为可选安全组件评估。选型结论以官方仓库当前 About/topics/README 为准，而非旧文章描述。

### 4.4 技术栈

| 层         | 技术                                                             |
| --------- | -------------------------------------------------------------- |
| 内核        | Pi Coding Agent（`@earendil-works/pi-coding-agent`）             |
| 开发语言      | TypeScript（jiti 免编译，直接运行 .ts）                                  |
| 参数校验      | typebox@1.3.27（仅工具参数 schema）                            |
| 持久化       | node:sqlite（Node ≥22.5，实际 Node 24）+ 本地 Markdown/JSON 文件  |
| 扩展协议      | 自研 @modelcontextprotocol/sdk 客户端 + Pi customTools            |
| 角色路由      | 规则 + LLM 路由，按角色加载提示词与工具（按角色隔离的 AgentSession）                     |
| 模型        | 云端 6 家 Provider（OpenAI / Anthropic / Google / DeepSeek / 通义千问 / 智谱 GLM）、环境变量自定义 Provider，或本地 Ollama（OpenAI 兼容接口） |
| RAG       | Milvus 混合检索（Dense + 原生 BM25）→ RRFRanker 粗融合 → Cross-Encoder 精排 |
| 向量数据库     | Milvus：Standalone（Docker，Node SDK）为主，Lite（Python 嵌入式）为备选       |
| Embedding | text-embedding-v4（云端 OpenAI 兼容 /embeddings，1024 维）         |
| Reranker  | gte-rerank-v2（云端 DashScope 风格端点）                          |
| 前端框架      | Vue3 + Vite + TypeScript                                       |
| 前端生态      | Pinia、Vue Router、Element Plus、Axios、KaTeX、ECharts              |
| 后端服务      | Node.js + Hono（内嵌 Pi，提供 REST + SSE；可替换 Express）                |
| 认证        | 自研服务端会话（HttpOnly Cookie）+ Node `crypto.scrypt` 密码哈希；不引入 JWT/OAuth 依赖 |
| 反代与 TLS  | Caddy（自动 HTTPS）或 Nginx + Let's Encrypt；应用层限流 |
| 生产部署      | Linux VPS + Docker Compose；应用、Milvus、Docling 分服务；运行时 Node.js 24 |
| 监控与备份    | 健康检查 + 外部 uptime；SQLite/uploads 每日备份 |

***

## 5. 系统架构

### 5.1 总体分层架构图（核心架构图）

```mermaid
flowchart TD
    User["学生（浏览器：自然语言 / 图片 / 导航）"]

    subgraph L1["交互层：Vue3 Web 前端"]
        Web["Vue3 SPA：对话/答题/错题/复盘页面"]
        Components["答题/确认/上传组件（KaTeX 公式、ECharts）"]
    end

    subgraph L2["角色层：单会话角色模板"]
        Tutor["Tutor 主讲引导"]
        Quizzer["Quizzer 出题组卷"]
        Analyst["Analyst 诊断分析"]
        Solver["Solver 解题推理"]
    end

    subgraph L3["教学法层：按角色分发的 Skills"]
        Socratic["苏格拉底引导"]
        QuizSkill["出题规范"]
        Mind["心智理论推断"]
        EduLab["edulab 交互课件（未实现）"]
    end

    subgraph L4["能力层：自定义工具 Tools"]
        KB["知识库问答"]
        Quiz["出题测验"]
        Bank["题库/模考"]
        Wrong["错题本"]
        Mastery["掌握度 BKT"]
        Memory["记忆/画像"]
        Plan["学习计划"]
    end

    subgraph L5["外部能力与 MCP"]
        VecMCP["Milvus RAG（原生检索，非 MCP）"]
        OcrMCP["Docling / 视觉 OCR"]
        TtsMCP["TTS"]
        GuardMCP["MCP 扩展（可选）"]
    end

    subgraph L6["持久化层（本地）"]
        SQLite[("SQLite：画像/题库/错题/掌握度")]
        Files["Markdown/JSON：记忆、笔记、课件"]
    end

    subgraph L7["Pi 内核"]
        Loop["Agent Loop 编排"]
        Provider["模型 Provider（云端 / Ollama）"]
    end

    User --> Web
    Web --> L2
    Components --> L2
    L2 --> L3
    L2 --> L4
    L4 --> L5
    L4 --> L6
    L5 --> L7
    L6 --> L7
    L3 -.教学法约束.-> L4
    Loop --> Provider
```

### 5.2 智能体运行流程图

```mermaid
flowchart TD
    A["学生输入问题/图片"] --> B["input 事件：拦截与改写"]
    B --> C["before_agent_start：注入学习者画像与可用工具"]
    C --> D{"是否需要外部能力？"}
    D -->|知识问答| E["RAG 工具 -> 向量库检索（带引用）"]
    D -->|出题/模考| F["题库/出题工具"]
    D -->|复杂任务| G["单层角色路由：选定单一角色"]
    D -->|普通对话| H["模型直接生成"]
    E --> I["汇总上下文，生成引导式回答"]
    F --> I
    G --> I
    H --> I
    I --> J["tool_result / turn_end：更新记忆、错题、掌握度"]
    J --> K["结果持久化到 SQLite/文件"]
    K --> L["输出给学生"]
```

> 实现补充（v0.32）：上述流程图描述模型内部路径；HTTP 入口在进入模型前还会经过 CSRF/认证 → 会话锁（同会话并发返回 409）→ 用户/全局并发门限（超限返回 429）→ 固定 provider key → Session LRU/TTL。详见 §5.10。

### 5.3 角色层与单层路由（当前实现）

不设独立子智能体编排器。Tutor / Quizzer / Analyst / Solver 是四套角色提示词、工具权限与行为约束；同一会话下按角色创建独立的 `AgentSession`，互不共享上下文。`server/src/agents/router.ts` 用 7 条带权正则加轻量 LLM 分类选定单一角色后直接回复；后台的出题、复盘分析等任务由 `server/src/tasks/queue.ts` 单 Worker 串行执行，不构成多智能体协作。

> 历史 Router/Worker 方案未落地，差异见附录 B。

### 5.4 工程目录结构

当前目录以已实现代码为准，不再使用 Pi 扩展目录结构：

```text
stu/
├── server/
│   ├── src/                 # Hono 服务与 Pi 运行时包装
│   │   ├── agents/          # 角色提示词与单层路由
│   │   ├── auth/            # 注册、登录、会话、CSRF
│   │   ├── chat/            # 主对话、锁、并发门限、缓存
│   │   ├── documents/       # 上传、解析、清洗、质量门、切片
│   │   ├── governance/      # 冲突检测与治理任务
│   │   ├── learning/        # 题库、计划、掌握度、复盘、可视化
│   │   ├── mcp/             # MCP 配置、发现与调用
│   │   ├── rag/             # Embedding、Milvus、RRF、精排、检索
│   │   ├── routes/          # REST/SSE 路由
│   │   ├── security/        # 请求与工具调用防护
│   │   ├── settings/        # 平台/用户模型与密钥
│   │   ├── storage/         # 文件、配额与引用
│   │   ├── tasks/           # 后台单 Worker 队列
│   │   ├── usage/           # 用量与预算
│   │   └── voice/           # ASR / TTS
│   ├── agent-workspace/roles/<role>/.pi/skills/  # 按角色分发的 Skills
│   └── data/pi-agent/mcp.json                    # 服务端生成的 MCP 配置
├── web/
│   └── src/{api,components,composables,router,stores,styles,utils,views}
├── shared/                  # subjects、expression 与 viz schema
└── deploy/                  # compose、Nginx、部署脚本
```

前端为同仓库 `web/` 工程，使用 Vue3 + Vite + Element Plus；后端托管构建产物，开发期由 Vite 提供 5173 端口。

### 5.5 历史方案：DSH Router/Worker 未采用

早期设计参考 DSH Super-agent 的双层 Router/Worker、spawn 子 Agent 与 append-only 会话日志，计划用于多任务并行与长程续接。该方案没有落地：当前学习场景以串行对话为主，Pi 侧也未启用独立子智能体运行时。

实际实现改为按角色隔离的 `AgentSession` + 单层角色路由；后台任务由单 Worker 队列串行执行，超时用 `AbortController` 中止。角色与路由见 §5.3，多用户并发护栏见 §5.10。原双层架构图与 spawn 细节已删除，避免与当前实现混淆。

### 5.6 考试复盘流程（拍照识别 + 复盘）

#### 5.6.1 当前实现流程图

```mermaid
flowchart TD
    P["上传单份试卷：图片或 PDF"] --> OCR["OCR / 多模态识别：题目、学生作答、批改痕迹"]
    OCR --> Struct["结构化试卷：题号、题型、分值、学生答案、正确答案、得分"]
    Struct --> Read["读取识别出的 got_score / is_correct"]
    Read --> Reason["逐题错因归类：知识漏洞/审题失误/计算错误/表达不规范/时间分配"]
    Reason --> Link["关联知识点：更新 BKT 掌握度，错题按 learner_id 自动入错题本"]
    Link --> Report["生成复盘报告：得分率、题型/知识点失分分布、提分建议、下次目标"]
    Report --> Trend["历史对比：多次考试趋势分析"]
    Trend --> Out["输出 Markdown 报告"]
```

【未实现，v0.31】多图自动拼接、图像纠偏、分页处理、确定性自动判分、报告导出。

#### 5.6.2 复盘报告内容（当前实现）

* **总体情况**：总分、得分率。
* **失分分布**：按题型与知识点统计；章节维度未实现。
* **错因归类**：知识漏洞、审题失误、计算错误、表达不规范、时间分配。
* **行动建议**：薄弱知识点清单、下次目标分；变式题推荐未实现。
* **自动联动**：错题进入错题本、更新掌握度、调整后续复习计划。
* **未实现**：用时统计、报告导出；与上次考试对比已实现（`compareExams`），趋势页与 Markdown 报告展示可用。

### 5.7 RAG 混合检索与重排流程

检索采用 "**混合检索 → RRF 粗融合 → Cross-Encoder 精排**" 三级管线，先保证召回覆盖，再逐步提升精度。

#### 5.7.1 检索流程图

```mermaid
flowchart TD
    Q["用户问题 Query"] --> Hy["Milvus 混合检索：多路并行召回"]
    Hy --> Dense["Dense 稠密向量（Embedding 语义）"]
    Hy --> Sparse["Sparse 稀疏向量（Milvus 内置 BM25 全文）"]
    Dense --> RRF["Milvus RRFRanker 倒数排名融合（k=60，粗融合）"]
    Sparse --> RRF
    RRF --> Coarse["粗排候选集 Top-N"]
    Coarse --> CE["Cross-Encoder 精排（应用层，query+doc 交叉编码）"]
    CE --> Fine["精排 Top-K"]
    Fine --> Ctx["上下文组装（带引用来源）"]
    Ctx --> LLM["大模型生成答案"]
```

#### 5.7.2 各阶段说明

| 阶段   | 方法                              | 作用               | 典型组件 / 模型                            |
| ---- | ------------------------------- | ---------------- | ------------------------------------ |
| 混合召回 | Dense 向量 + Sparse BM25 并行       | 兼顾语义相似与关键词精确匹配   | Milvus（text-embedding-v4 向量 + 内置 BM25 Function） |
| 粗融合  | RRF：score = Σ 1/(k + rank)，k≈60 | 无需分数归一化，鲁棒融合多路排名 | Milvus 原生 RRFRanker（k=60）            |
| 精排   | Cross-Encoder 对 query+doc 拼接后打分 | 高精度相关性重排（应用层）    | gte-rerank-v2（云端 DashScope 风格端点）  |
| 生成   | 精排 Top-K 组装带引用上下文               | 交给 LLM 生成可溯源答案   | Pi 模型                                |

#### 5.7.3 关键参数（建议初始值，按评测调优）

* 每路召回：Top 50–100。

* RRF 常数：k = 60。

* 精排候选：召回上限 50（`RAG_RECALL_LIMIT`），粗排候选 30（`RAG_CANDIDATE_K`），最终取 Top 5（`RAG_TOP_K`）。

* 文档切片：语义 / 固定窗口 chunk，保留章节与页码元数据用于引用。

#### 5.7.4 设计理由

* 纯向量检索对专有名词、公式、术语编号等精确匹配弱，BM25 补齐关键词能力。

* 两路分数尺度不同，RRF 只看排名、免归一化，简单稳健。

* Cross-Encoder 精度高但计算慢，只对粗排后的少量候选做，兼顾效果与延迟。

#### 5.7.5 Milvus 部署形态与选型

| 形态                | 部署方式                                  | SDK / 限制                                                                   | 适配情况                 |
| ----------------- | ------------------------------------- | -------------------------------------------------------------------------- | -------------------- |
| Milvus Standalone | Docker 容器（含 etcd/MinIO），gRPC 端口 19530 | Node.js（`@zilliz/milvus2-sdk-node`）等全语言，功能完整（BM25/RRF/HNSW）                | **本项目 TS/Node 后端首选** |
| Milvus Lite       | 嵌入式本地 .db 文件，零 Docker                 | 仅 Python（PyMilvus），仅 FLAT 索引；官方仅支持 Ubuntu/macOS，**原生 Windows 不支持（需 WSL2）** | 适合 Python 路线、小规模     |
| Zilliz Cloud      | 全托管云服务                                | 全 SDK                                                                      | 数据上云，不符合本地优先，仅备选     |

**结论**：本机为 Windows + TS/Node 后端，采用 Docker 运行 Milvus Standalone；若后续确定 Python 二次开发路线，在 WSL2 或 macOS 环境下可改用 Milvus Lite 嵌入式。

#### 5.7.6 Collection 与字段设计

当前只使用 `edu_chunks`（教材 / 资料切片）；早期设想的 `edu_questions` 题库向量化未实现，已不在实现范围内。

**Collection 1：edu\_chunks（知识块）**

| 字段             | 类型                    | 说明                    |
| -------------- | --------------------- | --------------------- |
| chunk\_id      | VARCHAR(100)          | 主键，auto\_id           |
| text           | VARCHAR(65535)        | 切片原文，启用 jieba 分词与文本匹配 |
| sparse\_vector | SPARSE\_FLOAT\_VECTOR | BM25 Function 自动生成    |
| dense\_vector  | FLOAT\_VECTOR(1024)   | 语义向量                  |
| subject        | VARCHAR(32)           | 学科，标量过滤               |
| source\_id     | VARCHAR(100)          | 来源文档 ID               |
| source\_name   | VARCHAR(256)          | 文档名                   |
| chapter        | VARCHAR(256)          | 章节                    |
| page           | INT64                 | 页码（引用溯源）              |
| created\_at    | INT64                 | 入库时间戳                 |
| grade | VARCHAR(32) | 年级（v3） |
| authority\_tier | INT64 | 权威等级 0–3（v3） |
| doc\_version | INT64 | 文档版本（v3） |
| role | VARCHAR(16) | content / answer / exercise / note（v3） |
| governance\_status | VARCHAR(16) | published / draft / quarantined / deprecated（v3） |
| conflict\_group | VARCHAR(100) | 冲突组 ID（v3） |
| start\_ms / end\_ms | INT64 | 音视频时间轴（v3，非音视频为 0） |

#### 5.7.7 向量维度与 Embedding 对照

| Embedding 模型      | 维度   | 适用                  |
| ----------------- | ---- | ------------------- |
| BGE-small-zh-v1.5 | 512  | 轻量、本地推理快            |
| BGE-base-zh-v1.5  | 768  | 均衡                  |
| text-embedding-v4 | 1024 | 本项目默认（云端）                |
| BGE-large-zh-v1.5 | 1024 | 精度高、资源占用大           |

维度必须与所选模型一致，建集合后不可改；更换模型需重建集合并重新灌库。

embedding 与 rerank 会把 query / chunk 原文发往云端模型服务，不是本地部署；检索链路默认无 PII 脱敏（DOCUMENT_PII_REDACT 可选开关）。

#### 5.7.8 索引与检索参数

| 字段             | 索引类型                    | 度量     | 参数                               |
| -------------- | ----------------------- | ------ | -------------------------------- |
| dense\_vector  | HNSW（Standalone）        | COSINE | M=16，efConstruction=200，查询 ef=64 |
| sparse\_vector | SPARSE\_INVERTED\_INDEX | BM25   | —                                |

* 混合检索：dense、sparse 各发一个 AnnSearchRequest（各 limit 50），用 RRFRanker (k=60) 融合出粗排 50 条，再交应用层 Cross-Encoder 取精排 Top 5–10。

* 分区策略：单个账号数据量有限，**不强制分区**，用 subject/chapter 标量字段过滤即可；确需物理隔离再按学科建 Partition（Lite 不支持分区）。

#### 5.7.9 建表 Schema 示例（Node SDK，结构化示意）

```
import { MilvusClient, DataType, FunctionType, MetricType } from '@zilliz/milvus2-sdk-node';

const client = new MilvusClient({ address: 'localhost:19530' });

// 中文分词：jieba + 仅保留中文、字母、数字
const analyzerParams = { tokenizer: 'jieba', filter: ['cnalphanumonly'] };

await client.createCollection({
  collection_name: 'edu_chunks',
  schema: [
    { field_name: 'chunk_id', data_type: DataType.VarChar, is_primary: true, autoID: true, max_length: 100 },
    { field_name: 'text', data_type: DataType.VarChar, max_length: 65535,
      analyzer_params: analyzerParams, enable_match: true, enable_analyzer: true },
    { field_name: 'sparse_vector', data_type: DataType.SparseFloatVector },
    { field_name: 'dense_vector', data_type: DataType.FloatVector, dim: 1024 },
    { field_name: 'subject', data_type: DataType.VarChar, max_length: 32 },
    { field_name: 'source_id', data_type: DataType.VarChar, max_length: 100 },
    { field_name: 'source_name', data_type: DataType.VarChar, max_length: 256 },
    { field_name: 'chapter', data_type: DataType.VarChar, max_length: 256 },
    { field_name: 'page', data_type: DataType.Int64 },
    { field_name: 'created_at', data_type: DataType.Int64 },
  ],
  functions: [{
    name: 'bm25',
    function_type: FunctionType.BM25,
    input_field_names: ['text'],
    output_field_names: ['sparse_vector'],
  }],
  index_params: [
    { field_name: 'dense_vector', index_type: 'HNSW', metric_type: MetricType.COSINE,
      params: { M: 16, efConstruction: 200 } },
    { field_name: 'sparse_vector', index_type: 'SPARSE_INVERTED_INDEX', metric_type: 'BM25' },
  ],
});
```

字段命名（如 data\_type、autoID）以实际使用的 Node SDK 版本 API 参考为准。

#### 5.7.10 文档灌库流程

```mermaid
flowchart TD
    A["上传文档（PDF/Word/Markdown/扫描件）"] --> B["解析提取：正文/表格/公式/图片"]
    B --> C["清洗：去页眉页脚、目录、水印；扫描件 OCR"]
    C --> D["切分 Chunk：按标题层级语义切，固定窗口兜底"]
    D --> E["附加元数据：source/chapter/page"]
    E --> F["text-embedding-v4 批量生成 dense 向量"]
    F --> G["写入 Milvus edu_chunks"]
    G --> H["BM25 Function 自动生成 sparse 向量"]
    H --> I["校验：数量、抽样可检索性"]
```

#### 5.7.11 切片策略与参数

* 优先按文档结构（标题 / 章节 / 段落）做语义切分，固定窗口兜底。

* 切片长度：500–800 中文字符，重叠 overlap 50–100，避免语义断裂。

* 表格、公式（LaTeX）整体保留，避免被切断。

* 每个 chunk 保留章节路径与页码，用于引用溯源。

* 进阶可选父子切片：小块负责精准检索，大块负责提供完整上下文。

#### 5.7.12 检索评测指标

评测集为 8 题小样本：学生真实问题 + 人工标注相关 chunk 与标准答案，按学科分组。

已实现指标：Hit@1/3/5、Recall@5、MRR、P50/P95、Precision@5、nDCG@5、引用命中率（Citation Precision@5）。

| 指标          | 含义                | 关注理由           |
| ----------- | ----------------- | -------------- |
| Recall@K    | 前 K 个结果中包含相关文档的比例 | RAG 召回核心，漏检即答错 |
| Precision@K | 前 K 中相关文档占比       | 衡量噪声多少         |
| MRR         | 首个相关文档排名倒数的平均     | 正确结果是否靠前       |
| nDCG@K      | 考虑相关性等级与位置的折损增益   | 整体排序质量         |
| Hit Rate@K  | 是否至少命中一个相关文档      | 粗看可用性          |
| 引用正确率       | 答案引用是否真实支撑结论      | 防幻觉            |
| 延迟 P50/P95  | 检索 + 生成耗时         | 本地体验           |

> 引用正确率：答案级判定不可计算，需 expected_citations 与生成答案标注；脚本仅输出检索级代理并明确标注。高级指标标注缺失时输出「不可计算」且退出码 0。

#### 5.7.13 评测方法与方案对比

* 离线对比四种方案：纯 dense、纯 BM25、混合 + RRF、混合 + RRF + Cross-Encoder。【未实现】

* 每次调整 chunk 大小、RRF k、召回数、reranker 后跑回归，比较 Recall@K、nDCG、MRR。

* 端到端小批量人工复核答案与引用，记录拒答率与引用正确率。

* 评测脚本纳入工程，保证后续改动可回归、可量化。

#### 5.7.14 RAG 数据治理

治理以 **chunk 为最小单位**，不以文档为单位整份丢弃；冲突不合并、不删除，只做来源分级、版本标注和显式呈现。

| 环节 | 实现 |
| --- | --- |
| 清洗 | `documents/clean.ts`：页眉页脚、页码、水印广告、PDF 断行、全半角、跨页重复段落；公式片段保护 |
| 质量门 | `documents/quality.ts`：OCR 40 / 文本 30 / 结构 20 / 元数据 10；≥80 发布、60–79 待复核、<60 隔离。元数据项为学科、年级/教材版本、来源路径、权威等级四项；`authority_tier <= 2` 才算权威性通过 |
| 元数据推断 | `documents/service.ts`：上传/重解析在字段为空时从文件名与来源路径推断 `edition` 和 `authority_tier`；人教/统编/普通高中教科书→0，真题/考试院/教育厅→1，校本/机构→2，无法识别保留 3；不覆盖用户显式填写值 |
| 去重 | 文件级 sha256；chunk 级精确哈希 + SimHash 64 位（汉明 ≤3）；同 edition 才去重 |
| 冲突 | `governance/conflicts.ts`：同知识点候选 top-N → 数值规则 → LLM 三分类 → `conflicts`；检索时回查 SQLite 状态，引用卡片标记未决/已裁决冲突 |
| 版本 | 一个 `documents` 行即一个版本，`supersedes` 串链；发布新版本自动废弃旧版本 |
| 检索 | 默认 `governance_status == "published" && role != "answer"`；权威加权 0.10、时效 0.02、每文档最多 2 片 |
| 缓存 | 答案缓存键加入已发布文档版本集，发布/废弃/重建后旧键不再命中 |
| 管理端 | `/api/governance/*` + `GovernanceView.vue`：待复核、冲突裁决、质量事件、版本链；质量事件关联 `documents.filename` 展示文件名，阶段/指标/动作中文映射，值/阈值最多两位小数 |

Pi 内核不直接面向浏览器，由 Node 后端包装为本地 HTTP 服务；Vue3 SPA 通过 REST + SSE 调用。数据仍全部保存在本机，本地优先不变。

### 5.8 前后端架构与页面

#### 5.8.1 前后端架构图

```mermaid
flowchart TD
    Browser["浏览器（Vue3 SPA）"]

    subgraph FE["前端 Vue3 + Vite + TypeScript"]
        Pages["页面：对话/模考/错题本/掌握度/考试复盘/计划/课件"]
        Pinia["Pinia 状态管理"]
        Net["Axios + EventSource（SSE 流式）"]
    end

    subgraph BE["Node 后端（Hono）"]
        API["API 路由（Hono）"]
        Session["会话管理 + 单层角色路由"]
        Pi["Pi 内核：Agent Loop + 工具/技能/MCP"]
    end

    DB[("SQLite + 本地文件")]
    Milvus[("Milvus 向量库（Standalone）")]

    Browser --> FE
    Net -->|"REST / SSE"| API
    API --> Session
    Session --> Pi
    Pi --> DB
    Pi --> Milvus
```

#### 5.8.2 前端页面

| 页面 | 主要功能 |
| --- | --- |
| `/` | 学习台：学习概览与快捷入口 |
| `/plan` | 学习计划查看与调整 |
| `/chat` | 流式问答、图片/拍照上传、引用与公式渲染 |
| `/documents` | 资料上传与管理 |
| `/governance` | 知识库治理：待复核/隔离、冲突裁决、质量事件、版本链 |
| `/quiz` | 出题测验 |
| `/wrongbook` | 错题列表、错因与复习 |
| `/mastery` | BKT 掌握度、薄弱点、Element Plus 进度组件 |
| `/exam` | 模拟考试：答题、计时、交卷、解析 |
| `/tasks` | 后台任务列表与状态 |
| `/review` | 考试复盘：整卷上传、复盘报告、历史趋势 |
| `/visualize` | 统一可视化；`/courseware` 重定向到此 |
| `/my-model` | 用户模型、Provider 与 API Key |
| `/settings` | 平台兜底设置（管理员） |
| `/usage` | 用量统计 |
| `/storage` | 存储用量与清理 |
| `/mcp` | MCP 服务管理 |
| `/admin` | 账号管理：建号、启停、改角色/联系方式、重置密码、审计、上线检查 |
| `/account` | 修改密码、活跃会话、退出所有设备 |
| `/privacy`、`/terms` | 占位视图；正文/备案/联系方式待提供，登记为上线阻断 |

#### 5.8.3 通信方式

* **REST**：普通查询与写入、文件上传（multipart）。

* **SSE**：对话流式输出，逐字返回（P0）。

* **WebSocket**：后台任务、可续任务的事件推送（P1）。

### 5.9 认证与多账号架构

认证放在 HTTP 入口层统一完成，业务服务不自行解析 Cookie；通过中间件把当前 `user_id / learner_id / role` 放进请求上下文，个人数据查询必须带账号范围。这样避免每个路由各写一套校验，也避免漏掉 SSE、文件下载、WebSocket 等非 REST 入口。

```mermaid
flowchart TD
    B["浏览器（Vue3 SPA）"]
    Proxy["Caddy / Nginx：HTTPS、限流"]

    subgraph AUTH["认证入口"]
        Login["/api/auth/login /register"]
        Guard{"requireAuth 中间件"}
        Ctx["RequestContext：userId / learnerId / role"]
    end

    subgraph DOMAIN["业务服务"]
        Chat["对话 / SSE"]
        Docs["资料 / RAG"]
        Learn["出题 / 错题 / 掌握度 / 复盘"]
        Media["媒体 / 可视化 / 后台任务"]
    end

    subgraph ADMIN["管理员能力"]
        AdminApi["/api/admin/*"]
        Global["模型密钥 / MCP / 存储配置（全局）"]
    end

    users[("users")]
    sessions[("sessions")]
    db[("SQLite：个人数据按 learner_id 隔离")]
    milvus[("Milvus：每账号独立 collection")]

    B --> Proxy
    Proxy -->|"未登录"| Login
    Proxy -->|"Cookie：edu_session"| Guard
    Login --> users
    Login --> sessions
    Guard -->|401| Login
    Guard -->|"通过"| Ctx
    Ctx --> Chat & Docs & Learn & Media
    Chat & Docs & Learn & Media --> db
    Docs --> milvus
    B -->|"管理员"| AdminApi
    AdminApi --> users
    AdminApi --> Global
```

关键约束：

* 登录态使用服务端会话 + `HttpOnly` Cookie，不在前端保存 token；会话可随时撤销。
* 公网流量必须经过反向代理终止 HTTPS，应用端口不直接暴露；限流与上传大小在代理层和应用层各做一层。
* 注册默认开放；数据隔离完成后，任何访客都可注册，设置 `REGISTRATION_OPEN=0` 可关闭。本期不发送邮箱验证码，手机号/邮箱只作联系信息。
* 管理员重置密码是唯一找回方式；重置密码、改角色等高风险操作必须审计。
* 个人数据统一以 `learner_id = user_id` 归属；不引入第二套 owner 字段。
* 模型密钥、Provider 配置、MCP、存储配额属于实例级资源，仅管理员可读写；普通用户只能使用，不能查看密钥。
* 管理员默认不能读取他人的对话、资料、错题与复盘内容，只可管理账号状态、邀请与聚合用量。
* SSE `/api/chat`、文件下载、WebSocket `/ws` 必须与 REST 走同一套会话校验，事件只推送给任务所属账号。

### 5.10 多用户运行护栏

单实例部署下，多个用户共享同一个 Node 进程、SQLite 文件与 provider 额度。为防止“一个用户拖垮所有人”，在进入 Agent 前增加四层护栏：

```mermaid
flowchart LR
    Req["/api/chat"] --> Auth["CSRF + requireAuth"]
    Auth --> CLock{"会话锁"}
    CLock -->|忙| R409["409 CONVERSATION_BUSY"]
    CLock -->|空闲| Gate{"用户/全局并发门限"}
    Gate -->|超限| R429["429 CHAT_BUSY"]
    Gate --> Pin["固定 provider key"]
    Pin --> Cache["Session LRU / TTL"]
    Cache --> Pi["Pi Agent Loop"]
    Pi --> DB[("SQLite + 历史回放")]
```

关键约束：

* **单实例**：默认一个 Node 进程 + 一个 SQLite 文件；不要让多个应用容器共享同一个 `app_data` 卷。SQLite 已启用 WAL 与 `busy_timeout=5000`，但不支持多写实例。
* **会话固定 key**：同一 `agent + conversation` 正常路径固定一个 provider key；只有调用失败才切换，切换时只丢弃该角色在该会话下的旧 session，并从数据库历史重建，避免上下文跳变。
* **会话互斥**：同一会话同时只允许一个生成任务；第二个请求返回 `409 CONVERSATION_BUSY`，且在写入用户消息前拒绝。
* **并发门限**：`AGENT_MAX_CONCURRENT`（默认 6）与 `AGENT_MAX_CONCURRENT_PER_USER`（默认 2）；全局满时最多排队 `AGENT_QUEUE_WAIT_MS`（默认 15s），超时返回 `429 CHAT_BUSY`。
* **缓存上限**：Pi `AgentSession` 使用 LRU + 空闲 TTL（默认 300 条 / 60 分钟），避免长期运行内存无界增长。
* **周期清理**：每 `MAINTENANCE_INTERVAL_HOURS`（默认 6h）清理过期 `chat_idempotency`、`answer_cache` 与已结束 `tasks`。
* **容器运维护栏**：`docker-compose.cloud.yml` 带 `/health` healthcheck 与 json-file 日志轮转；Nginx 上传上限 210m，与应用 200MB 单批限制对齐。
* **生产默认**：公网多用户设 `REGISTRATION_OPEN=0`，由管理员建号；`.env` 权限 600，`EDUPI_SETTINGS_SECRET` 必须异地备份。

***

## 6. 核心模块设计

### 6.1 自定义工具（defineTool）

| 工具名                   | 输入（要点）         | 输出                              | 持久化            |
| --------------------- | -------------- | ------------------------------- | -------------- |
| knowledge.search      | 问题、学科、教材范围     | 混合检索 + RRF+Cross-Encoder 精排，带引用 | 读知识库           |
| quiz.generate         | 知识点、难度、题量      | 题目 + 答案 + 解析                    | 写测验记录          |
| bank.extract          | 试卷文件           | 结构化题目集                          | 写题库            |
| wrongbook.add         | 题目、学生答案、错因     | 错题记录                            | 写错题本           |
| mastery.update        | 知识点、作答结果       | 更新后的掌握概率                        | 写掌握度           |
| memory.recall / write | 记忆内容           | 画像 / 记忆                         | 写画像            |
| plan.make             | 目标、时间、薄弱点      | 学习计划                            | 写计划            |
| exam.recognize        | 整卷照片 / PDF（多页） | 结构化试卷（题目 / 作答 / 批改 / 分数）        | 写考试记录          |
| exam.analyze          | 考试 ID          | 逐题判分、错因、复盘报告                    | 写复盘 / 掌握度 / 错题 |
| exam.compare          | 科目、时间范围        | 多次考试趋势对比                        | 读考试记录          |

实现命名对照（v0.31）：表内点号命名实际为下划线——`knowledge_search`、`memory_write` / `memory_recall`、`wrongbook_add`、`mastery_update`、`quiz_generate`、`plan_make`、`exam_analyze`、`exam_compare`、`visualize_generate`；另增 `wrongbook_due`、`mastery_report` 与动态 `mcp__*`。`bank.extract`、`exam.recognize` 无对应 Pi 工具，功能由 REST 接口承担；注册方式为 `defineTool` 而非 `registerTool`。

### 6.2 技能（Skills，SKILL.md）

* socratic：规定 "先提问启发、不直接给答案" 的对话流程。

* quiz-gen：出题规范、难度分级与解析模板。

* mind：心智理论，先推断学生理解状态再讲解。

* edulab：生成可离线打开的 MathJax/3D 交互 HTML 课件。【未实现，v0.31】

### 6.3 MCP 服务（mcp.json）

MCP 用于接入管理员配置的外部工具服务，不是内置 RAG / OCR / TTS 的载体；当前 RAG、文档解析与语音均由 `server/src/rag`、`documents`、`voice` 原生实现。MCP 支持 stdio、HTTP 与 SSE，服务与工具授权存加密 DB；`server/data/pi-agent/mcp.json` 仅同步命令 / URL / 工具开关，不写解密后的 env/headers。远程 MCP 只允许 `http` / `https`，可用 `MCP_ALLOWED_HOSTS` 收紧来源主机。断线重连、长期健康检查、管理页日志与推荐模板未实现。

### 6.4 关键钩子（Hooks）

未注册 Pi 自定义 hook 扩展；以下为等价实现清单：

* `before_agent_start` → `server/src/pi.ts` 画像注入 + `server/src/agents/roles.ts` 工具白名单。

* `tool_call` → `server/src/chat/handler.ts` 输入拦截（**危险工具拦截未实现**，工具集无系统级工具）。

* `turn_end` → `chat/handler.ts` done 落库 + 工具主动写回。

* `session_before_compact` → `server/src/config.ts` 历史回放 16 条 / 单条 6000 字。

> v0.32 补充：会话互斥与缓存生命周期不是 Pi hook，而由 `server/src/chat/lock.ts`（同会话互斥）与 `server/src/chat/session-cache.ts`（LRU/TTL）在 `pi.ts` 外层管理；删除会话时同步清理该会话全部角色 session 与 key 绑定。

### 6.5 后端 API 接口（REST）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| POST | /api/chat | 发起对话（SSE 流式返回；支持 `clientRequestId` 幂等） |
| GET | /api/conversations/:id/messages | 拉取会话消息历史 |
| POST | /api/documents、/api/documents/batch | 单文件 / 批量上传知识库文件 |
| GET | /api/documents/:id/ocr | OCR 任务详情 |
| GET/PUT | /api/documents/:id/ocr/pages/:page(/image) | 扫描页原图与 Markdown 校对 |
| POST | /api/documents/:id/ocr/confirm、/ocr/retry | OCR 确认写回与重试 |
| GET/PUT | /api/settings/generation | 读取 / 更新生成参数 |
| GET | /api/settings/keys | 模型密钥列表（脱敏） |
| GET/POST | /api/mcp/servers；POST /api/mcp/servers/:id/test | MCP 服务管理与连接测试 |
| PUT/POST | /api/mcp/servers/:id/tools/:toolName(/confirm) | 工具启停与副作用确认 |
| POST | /api/tasks/:id/cancel | 取消后台任务 |
| GET/DELETE | /api/visualize/:id | 可视化详情与删除 |
| GET/POST | /api/asr、/api/tts | 语音识别与服务端 TTS |
| GET | /api/admin/system-check | 上线检查 |
| GET | /api/wrongbook | 错题列表 |
| POST | /api/quiz/generate、/api/quiz/answer | 生成题目 / 提交作答 |
| GET | /api/mastery | 掌握度 |
| POST | /api/reviews/recognize、/api/reviews/:id/analyze | 试卷识别与复盘分析 |
| GET | /api/plan | 学习计划 |
| GET/POST | /api/focus/state、/stats、/start；PUT /api/focus/settings；POST /api/focus/:id/pause\|resume\|takeover\|complete\|skip | 番茄钟状态、统计与会话动作 |

> 本表为主要 API 摘要，非完整清单；完整路由以 `server/src/routes` 为准。POST /api/chat 由请求体 stream 字段决定是否 SSE。
### 6.6 BKT 贝叶斯知识追踪

BKT 把每个知识点视为二元隐状态（已掌握 / 未掌握），根据每次答题对错用贝叶斯更新掌握概率。

#### 6.6.1 模型参数（每个知识点一组）

| 参数    | 含义                 | 建议初始值 |
| ----- | ------------------ | ----- |
| P(L₀) | 初始掌握概率             | 0.3   |
| P(T)  | 学习转移概率（一次练习后由不会变会） | 0.1   |
| P(S)  | 失误概率（已掌握却答错）       | 0.1   |
| P(G)  | 猜测概率（未掌握却答对）       | 0.2   |

P (S)、P (G) 一般限制在 0.3 以下，避免模型把答对都解释为猜测、答错都解释为失误而退化。

#### 6.6.2 状态更新流程

```mermaid
flowchart TD
    L["当前先验 P(L_t)"] --> Obs{"本次作答结果"}
    Obs -->|答对| C["贝叶斯更新 P(L|correct)"]
    Obs -->|答错| W["贝叶斯更新 P(L|wrong)"]
    C --> T["学习转移：P(L_{t+1}) = P(L|obs) + (1−P(L|obs))·P(T)"]
    W --> T
    T --> Judge{"P(L) ≥ 0.95？"}
    Judge -->|是| M["标记已掌握"]
    Judge -->|否| N["继续推荐该知识点练习"]
```

#### 6.6.3 贝叶斯更新公式

答对时：

$P(L_t \mid correct) = \frac{P(L_t)(1-P(S))}{P(L_t)(1-P(S)) + (1-P(L_t))P(G)}$

答错时：

$P(L_t \mid wrong) = \frac{P(L_t)P(S)}{P(L_t)P(S) + (1-P(L_t))(1-P(G))}$

再经学习转移得到下一次先验：

$P(L_{t+1}) = P(L_t\mid obs) + (1-P(L_t\mid obs))P(T)$

#### 6.6.4 参数估计与冷启动

* 单个学习者数据少，冷启动先用保守经验先验，随答题在线更新。

* 数据积累后用观测序列拟合（MLE/EM 或网格搜索），可先借用题库全局先验再做个体调整。

* 掌握阈值取 P (L) ≥ 0.95。

#### 6.6.5 与其他模块联动

* 出题 / 组卷：优先选 P (L) 低的知识点，难度自适应。

* 考试复盘：错题对应知识点 P (L) 下调，复习答对后回升。

* 掌握度页面：用 Element Plus 进度条展示各知识点 P (L) 与薄弱点；ECharts 图表未使用。

#### 6.6.6 局限与扩展

标准 BKT 假设知识点相互独立、不区分题目难度。后续可加入题目难度、知识点前置依赖（知识图谱约束），或升级为深度知识追踪（DKT），P1 阶段先采用标准 BKT。

### 6.7 角色职责与系统提示词

#### 6.7.1 职责总表（以 `server/src/agents/roles.ts` 为准）

| 角色 | 核心职责 | 可调用工具 | 触发场景 |
| --- | --- | --- | --- |
| Tutor 主讲 | 启发式对话、概念讲解、统一入口 | `knowledge_search`、`memory_write`、`memory_recall`、`wrongbook_add`、`plan_make`、`visualize_generate`、`mcp__*` | 日常答疑、概念讲解 |
| Quizzer 出题 | 出题、组卷、难度校准、解析 | `quiz_generate`、`mastery_update`、`mastery_report`、`knowledge_search`、`mcp__*` | 自动出题、模考、每日练习 |
| Analyst 诊断 | 掌握度、薄弱点、考试复盘、趋势 | `mastery_report`、`wrongbook_due`、`knowledge_search`、`exam_analyze`、`exam_compare`、`plan_make`、`mcp__*` | 诊断报告、考试复盘 |
| Solver 解题 | 复杂题分步推理、验算、拍照题讲解 | `knowledge_search`、`visualize_generate`、`mcp__*` | 难题、多步推理、拍照答疑 |

`mcp__*` 表示管理页启用后动态注册的 MCP 工具（命名格式 `mcp__<server>__<tool>`）。

#### 6.7.2 系统提示词

系统提示词以仓库内文件为唯一来源，不在设计文档中维护副本：

* `server/agent-workspace/roles/tutor/AGENTS.md`
* `server/agent-workspace/roles/quizzer/AGENTS.md`
* `server/agent-workspace/roles/analyst/AGENTS.md`
* `server/agent-workspace/roles/solver/AGENTS.md`

各角色技能位于同目录 `.pi/skills/*/SKILL.md`。同一会话下每个角色使用独立的 Pi AgentSession，互不共享上下文；`spawn` 子智能体与编排器未实现（见附录 B）。
#### 6.7.3 路由规则

* Tutor 为默认入口，简单问题自行处理；需出题转 Quizzer，需诊断 / 复盘转 Analyst，复杂推理转 Solver。

* 对应 5.3 的单层角色路由：路由由独立模块 `server/src/agents/router.ts` 以 7 条带权正则 + LLM 分类完成，不在 Tutor 侧；双层 Router/Worker 运行时未实现。

### 6.8 知识库文件上传与解析

用户可上传属于自己的资料构建个人知识库，支持 PDF、Word、TXT、Markdown 四类文件。

#### 6.8.1 上传接口规范

| 项            | 内容                                    |
| ------------ | ------------------------------------- |
| 接口           | POST /api/documents                   |
| Content-Type | multipart/form-data                   |
| 表单字段         | file（单 / 多文件）、subject（学科）、tags、source_path、edition、publisher、authority_tier（0–3）、version、supersedes（旧版本 document_id） |
| 支持格式         | .pdf、.docx、.doc、.txt、.md、.markdown    |
| 大小限制         | 单文件 50MB、单批 50 个 / 200MB（硬限制，见 `server/src/documents/limits.ts`） |
| 校验           | 扩展名 + MIME 双重校验，非法类型直接拒绝              |

> 前端上传组件目前只提交 `subject` 与文件夹来源路径；`edition/publisher/authority_tier` 由上传接口接收，缺省时后端从文件名与来源路径推断（见 §5.7.14）。无法识别的来源仍保留 `authority_tier=3`。

响应字段：

| 字段                    | 说明                          |
| --------------------- | --------------------------- |
| document\_id          | 文档唯一 ID                     |
| filename / file\_type | 文件名、类型                      |
| chunk\_count          | 解析后的切片数                     |
| status                | `ocr_queued` → `parsed`（质量通过）→ `indexed`；`review` / `quarantined` 不建向量 |

#### 6.8.2 多格式解析方案

| 格式         | 解析库（Node/TS）       | 说明                      |
| ---------- | ------------------ | ----------------------- |
| PDF        | pdfjs-dist         | 提取文本；扫描件后续走 OCR         |
| Word .docx | mammoth            | 转文本 / Markdown，保留标题层级   |
| Word .doc  | word-extractor     | 老二进制格式，建议优先使用 .docx     |
| TXT        | fs + iconv-lite    | 自动识别 UTF-8/GBK 编码       |
| Markdown   | 直接读取 + gray-matter | 保留标题结构，可选处理 frontmatter |

#### 6.8.3 处理流程

1. 接收并校验文件，原文件保存到本地 `uploads/`。

2. 按类型选择解析器提取纯文本。

3. 清洗多余空白、页眉页脚。

4. 按 5.7.11 切片策略切分，附 source/chapter/page 元数据。

5. 写文档记录，状态置为 parsed；后续向量化灌库后置为 indexed。

6. 返回 document\_id 与切片数。

#### 6.8.4 文档管理接口

| 方法     | 路径                          | 用途            |
| ------ | --------------------------- | ------------- |
| GET    | /api/documents              | 文档列表          |
| GET    | /api/documents/{id}         | 文档详情与切片       |
| DELETE | /api/documents/{id}         | 删除文档（连同切片与向量） |
| POST   | /api/documents/{id}/reparse | 重新解析          |

#### 6.8.5 前端上传组件

* 基于 el-upload：支持拖拽与点选、多文件，accept 限定四类格式。

* 表单字段只有学科与文件夹来源路径；教材版本、权威等级由后端从文件名/来源路径推断，未识别时按用户上传 3 处理，不阻塞上传。

* 前置校验格式与大小，显示上传进度条。

* 列表展示处理状态（解析中 / 已入库 / 失败），支持删除与重新解析。

#### 6.8.6 错误码与异常返回约定

统一错误响应结构：

```
{
  "code": "FILE_TYPE_UNSUPPORTED",
  "message": "不支持的文件类型",
  "detail": { "filename": "notes.epub", "allowed": ["pdf", "docx", "doc", "txt", "md", "markdown"] }
}
```

常见错误码：

| HTTP | code                    | 含义                 | 处理建议    |
| ---- | ----------------------- | ------------------ | ------- |
| 400  | FILE\_TYPE\_UNSUPPORTED | 不支持的文件类型           | 检查扩展名   |
| 400  | FILE\_EMPTY             | 空文件                | 重新选择    |
| 409  | DOCUMENT\_EXISTS        | 重复上传（哈希命中）         | 去重或覆盖   |
| 413  | FILE\_TOO\_LARGE        | 超过大小限制             | 拆分或调高限制 |
| 415  | INVALID\_MIME           | MIME 与扩展名不符        | 确认真实格式  |
| 422  | PARSE\_FAILED           | 解析失败（损坏 / 加密 / 乱码） | 解密或换文件  |
| 500  | STORAGE\_ERROR          | 本地存储 / 磁盘异常        | 检查磁盘与权限 |
| 507  | DISK\_FULL              | 磁盘空间不足             | 清理空间    |

多文件上传采用 "部分成功"：每个文件独立返回状态，整体返回 207 Multi-Status，成功的入库、失败的给出原因。

#### 6.8.7 文件夹批量导入

* 前端：通过 webkitdirectory 选择整个文件夹（或拖拽文件夹），递归收集四类文件，相对路径作为章节 / 分类元数据。

* 后端：接口仍走 /api/documents（多文件），或新增 POST /api/documents/batch；按目录结构组织，逐个解析并汇总，按文件哈希去重。

* 限制：设文件总数与总大小上限，超限分批；返回每个文件的处理状态汇总。

#### 6.8.8 扫描件 / 图片型 PDF 的 OCR 兜底

部分 PDF 正文为整页图片（如本资料 108 页全为位图，仅页脚有文字），常规文本提取为空，需走 OCR。

**判定与处理流程：**

- 提取文本后若正文长度低于阈值（或页面含大图、文本极少），判定为图片型。
- 页面按 200–300 DPI 渲染为图片，逐页 OCR，版面恢复为 Markdown 后再切片。

```mermaid
flowchart TD
    A[PDF 解析] --> B{正文文本长度}
    B -->|充足| C[正常文本路径]
    B -->|为空/过少| D[判定图片型]
    D --> E[高 DPI 渲染页面]
    E --> F[OCR/视觉模型识别]
    F --> G{置信度}
    G -->|低| H[标记人工校对]
    G -->|高| I[版面恢复 Markdown]
    H --> I
    I --> J[切片入库]
    C --> J
```

**OCR 技术选型：**

| 方案 | 技术 | 优点 | 适用 |
|---|---|---|---|
| 本地 OCR | RapidOCR / PaddleOCR、Tesseract(chi_sim) | 离线、隐私、免费 | 常规中文文字 |
| 公式 OCR | pix2tex(LaTeX-OCR)、UniMERNet | 公式转 LaTeX | 数学公式 |
| 视觉大模型 | GPT-4o / Qwen-VL / Gemini 整页识别 | 排版、表格、公式结构好，直接出 Markdown | 复杂版面（本资料推荐） |

**工程与前端：**

- 多页 OCR 异步执行，复用可续任务与 WS 进度，结果缓存不重复识别；文本页直接提取、图片页 OCR 混合处理。
- 质量校验：按 OCR 平均置信度逐页打分，低于阈值的页面标记待校对，提供原文图与识别文本对照的人工校对界面，校对后写回。
- 前端检测到图片型 PDF 时提示"扫描件将进行 OCR，需几分钟"，显示进度与低置信页校对入口。

**同类开源方案与选型：**

端到端文档解析（扫描件 OCR + 版面/表格/公式 → Markdown）：

| 项目 | 维护方 | Star（约） | 协议 | 特点 |
|---|---|---|---|---|
| MinerU | OpenDataLab | 83k | 基于 Apache-2.0 | 中文/公式强，CPU/GPU 可跑 |
| Docling | IBM | 70k | MIT | 格式广、OCR 可插拔、CPU 友好、有 Rust 版 |
| Marker | Datalab | 40k | 权重有商业限制 | 准确率高、速度快 |
| Surya / Nougat | 社区 / Meta | — | 注意授权 | 多语言 OCR；学术文档 |

组件级 OCR / 公式：

| 项目 | 定位 | 协议 |
|---|---|---|
| PaddleOCR | 百度，中文 OCR 强、手写/公式 | Apache-2.0（模型版权归百度） |
| RapidOCR | PaddleOCR ONNX 轻量版，Windows 简单 | Apache-2.0 |
| pix2tex / UniMERNet | 公式图片转 LaTeX | 开源 |

最终选型（含后续上线个人网站）：**Docling**

- **协议可商用**：Docling 与 docling-serve 均为 MIT；官方镜像内置 RapidOCR（PP-OCR，Apache-2.0），官方确认随附模型无研究专用/非商用限制、非受限基座微调，整体上线无法律风险。
- **部署轻**：官方提供 CPU Docker 镜像（docling-serve-cpu，FastAPI，端口 5001），支持 RQ（Redis+worker）横向扩展，可部署云主机或 Railway 等平台，不强制 GPU。
- **能力全**：覆盖 PDF/Office/HTML/图片/扫描，OCR 可插拔（默认 RapidOCR，中文可用），版面、表格、公式结构化输出 Markdown/JSON，直接对接 RAG。
- **备选与排除**：MinerU 仅在公式要求极高且有 GPU 时作局部增强；Marker/Surya 因权重商业授权不用于上线。

### 6.9 模型与密钥管理

用户可输入自己的 API Key 接入并切换不同厂商模型，并设置思考强度（推理预算）。密钥仅本地加密存储，不上传。

#### 6.9.1 支持的 Provider

| Provider  | 接入方式               | 典型模型           |
| --------- | ------------------ | -------------- |
| OpenAI    | 官方 API / OpenAI 兼容 | GPT、o 系列       |
| Anthropic | 官方 API             | Claude 系列      |
| Google    | 官方 API             | Gemini 系列      |
| DeepSeek  | OpenAI 兼容          | DeepSeek-V3/R1 |
| 通义 / 智谱等  | OpenAI 兼容          | Qwen、GLM 等     |
| Ollama 本地 | OpenAI 兼容，无需 Key   | 本地开源模型         |

#### 6.9.2 API Key 安全存储

* 各 provider 的 key 独立保存，本地 AES 加密（密钥结合本机信息派生）。

* 同一 Provider 可配置多把 key；主对话与学习模块都按 `LLM_KEY_MAX_ATTEMPTS`（默认 3，范围 1–20）限制单次请求最多尝试的 key 数，失败 key 进入冷却。主对话同一会话正常路径固定一个 key（`server/src/chat/key-selection.ts`），只有失败才切换；切换时丢弃该角色在该会话下的旧 session，并用数据库历史重建，避免多 key 轮换造成上下文跳变。

* 前端密码框掩码输入、可切换显隐，回显仅显示掩码；支持更新与删除。

* 保存前做一次最小调用校验 key 有效性；切换 / 删除不影响已有学习数据。

#### 6.9.3 思考强度（Reasoning Effort）

| 档位    | 映射参数                                     | 适用           |
| ----- | ---------------------------------------- | ------------ |
| 低（节能） | reasoning\_effort=low / 小 budget\_tokens | 日常对话、快速问答    |
| 中（均衡） | medium / 中等预算                            | 一般讲解、出题      |
| 高（深度） | high / 大 budget\_tokens                  | 难题、多步推理、考试复盘 |

* 不同厂商参数名不同，由后端统一映射；非推理模型忽略该参数。

* 可设全局默认，也可单次对话临时调整；强度越高推理越充分，但延迟更长、消耗更多。

#### 6.9.4 接口

| 方法   | 路径                      | 用途                   |
| ---- | ----------------------- | -------------------- |
| GET  | /api/settings/providers | 可用 provider 与模型列表    |
| GET  | /api/settings/model     | 当前模型与思考强度            |
| PUT  | /api/settings/model     | 切换 provider / 模型     |
| PUT  | /api/settings/apikey    | 保存 / 更新 / 删除 API Key |
| PUT  | /api/settings/reasoning | 设置思考强度               |
| POST | /api/settings/test      | 测试连接、校验 Key          |

#### 6.9.5 前端设置页

* Provider 与模型下拉选择；API Key 密码输入（掩码、显隐切换）+ 测试连接状态提示。

* 思考强度分段控件，附各档说明；本地 Ollama 无需 key，仅配置 base\_url。

#### 6.9.6 生成参数配置

| 参数              | 含义                | 建议值             |
| --------------- | ----------------- | --------------- |
| temperature     | 采样温度，控制随机性        | 0.3–0.7（学习场景偏低） |
| top\_p          | 核采样比例             | 0.9–1           |
| max\_tokens     | 单次最大输出长度          | 按模型能力设置         |
| context\_length | 上下文窗口，超出触发压缩 / 截断 | 按模型上限配置         |

可按场景（答疑 / 出题 / 复盘）设默认值，前端可调整并保存。

#### 6.9.7 多 Key 与故障切换

* 同一 provider 支持配置多个 key，按轮询 / 随机负载分担。

* 出现 429 限流、401 失效、5xx、超时等自动切换下一个 key 或备用模型。

* 主对话按“会话固定 key”优先：同一 `agent + conversation` 成功后把 key 写入内存绑定；后续请求优先复用该 key，只有该 key 冷却或调用失败才切换。

* 切换 key 时删除该角色在该会话下的旧 AgentSession，并从 SQLite 历史完整回放，保证新 key 看到的上下文与旧 key 一致。

* 连续失败的 key 进入冷却熔断，健康检查通过后恢复；记录每次失败与切换原因。

### 6.10 模型用量统计

#### 6.10.1 记录字段（USAGE\_RECORD）

| 字段                                                  | 说明                |
| --------------------------------------------------- | ----------------- |
| usage\_id                                           | 主键                |
| provider / model                                    | 厂商、模型             |
| scenario / subject                                  | 场景（答疑 / 出题 / 复盘等）与学科 |
| prompt\_tokens / completion\_tokens / total\_tokens | token 用量          |
| reasoning\_tokens                                   | 思考 token          |
| latency\_ms                                         | 延迟                |
| cost                                                | 估算费用（本地模型为 0）     |
| success / error                                     | 是否成功、错误信息         |
| key\_id / trace\_id | 命中的密钥与链路 ID |
| created\_at                                         | 时间                |

#### 6.10.2 统计维度

* 按天 / 模型 / 场景 / 学科统计调用次数、token、成本、成功率、平均延迟。

* 支持累计与趋势；月度预算与接近阈值告警已实现（实例级预算、按账号统计用量，见 §6.10.4）；按账号独立配额【未实现，v0.31】。

* 数据取自模型响应的 usage 字段，本地模型按可用字段估算。

#### 6.10.3 接口

| 方法  | 路径                 | 用途           |
| --- | ------------------ | ------------ |
| GET | /api/usage/summary | 汇总（时间范围、维度）  |
| GET | /api/usage/daily   | 每日明细         |
| GET | /api/usage/cost    | 成本统计         |
| GET | /api/usage/export  | 导出（CSV/JSON）；管理员可导出跨账号明细，普通用户仅导出本人 |

#### 6.10.4 前端

* ECharts 展示 token 用量、成本趋势、调用次数、成功率与延迟。

* 预算进度条与超阈值告警提示。

### 6.11 回复完整性保障（防截断与自动续写）

针对回复在中途被截断（如句子未说完、括号未闭合、代码 / Mermaid 未结束）的问题，建立 "检测 — 自动续写 — 手动兜底" 机制。

#### 6.11.1 根因与信号

| 根因             | 检测信号                   |
| -------------- | ---------------------- |
| max\_tokens 不足 | finish\_reason=length  |
| 流式中断 / 网络异常    | SSE 断开、未收到结束事件         |
| 上下文超限          | 输入长度超过 context\_length |
| 结构未闭合          | 代码围栏数为奇数、括号 / 表格未闭合    |
| 模型 / 网关错误      | 5xx、多 key 切换失败         |

#### 6.11.2 截断检测

* 响应 finish\_reason 为 length 即判定截断。

* 文本末尾无句末标点，或括号、Markdown 围栏、Mermaid、表格未成对闭合。
* LaTeX 定界符或环境未闭合（`$...$`、`$$...$$`、`\begin{cases}`）同样判定为不完整。

* 流式未收到正常结束事件即按异常中断处理。

#### 6.11.3 自动续写流程

```mermaid
flowchart TD
    A[流式结束] --> B{finish_reason}
    B -->|stop 正常| C[结构完整性校验]
    B -->|length 截断| D[标记需续写]
    B -->|异常中断| E[重连/重试]
    C -->|全部闭合| F[完整返回]
    C -->|未闭合| D
    D --> G{续写次数<3}
    G -->|是| H[携带已生成内容续写]
    H --> A
    G -->|否| I[提示手动继续]
    E --> I
```

#### 6.11.4 续写与重试策略

* 自动续写：携带已生成内容，提示 "从断点继续，不要重复"，最多 3 次，防止死循环。

* 动态 max\_tokens：新装默认 8192（含思考 token），长输出（讲解 / 复盘）可在设置中继续提高；截断提示会显示当前上限。

* 异常中断先重连 / 重试再续写，续写片段去重后拼接。

#### 6.11.5 处理逻辑（伪代码）

```
流式结束(响应, 已生成文本):
    截断 = 响应.finish_reason == "length" 或 结构不完整(已生成文本)
    if 截断:
        if 续写次数 < 3:
            追加 = 调用模型("从断点继续，勿重复", 前缀=已生成文本)
            已生成文本 += 追加
            流式结束(追加, 已生成文本)
        else:
            显示"点击继续"按钮
    else:
        返回完整文本
```

#### 6.11.6 前端兜底

* 检测到截断显示 "输出被截断，点击继续" 按钮，支持手动续写与重新生成。
* 续写保留原有 Markdown/LaTeX 格式；断点在公式中时直接拼接，不在 `$...$` 内插入换行。
* MarkdownView 在生成 HTML 时直接渲染 KaTeX，不再依赖流式结束后的 DOM auto-render，避免公式以原始 `$...$` 残留。

* 展示加载 / 重试状态和异常提示，已生成内容不丢失。

### 6.12 会话管理与多模态输入

#### 6.12.1 历史会话缓存与继续

* 每个会话与消息持久化到本地 SQLite，开新对话后旧会话完整保留。

* 历史会话列表支持按时间分组、搜索、重命名、置顶、删除；标题取首条消息截断，不做自动摘要。

* 重新打开即加载历史消息，可在原上下文继续对话；消息分页加载，前端缓存最近会话。

* 同一会话同时只允许一个生成任务（`server/src/chat/lock.ts`）；并发请求返回 `409 CONVERSATION_BUSY`，且不会写入第二条用户消息。

* Pi `AgentSession` 使用 LRU + 空闲 TTL（`AGENT_SESSION_MAX=300`、`AGENT_SESSION_TTL_MIN=60`），不再无限增长；删除会话时同步清理其全部角色 session 与 key 绑定。

* 同一会话正常路径固定一个 provider key；只有失败才切换，并用数据库历史重建 session（见 §6.9.7）。

| 方法     | 路径                               | 用途            |
| ------ | -------------------------------- | ------------- |
| GET    | /api/conversations               | 会话列表（搜索 / 分页） |
| POST   | /api/conversations               | 新建会话          |
| GET    | /api/conversations/{id}          | 会话详情与消息       |
| PUT    | /api/conversations/{id}          | 重命名 / 置顶      |
| DELETE | /api/conversations/{id}          | 删除会话          |
| POST   | /api/conversations/{id}/messages | 在该会话继续对话      |

#### 6.12.2 拍照与图片发送

* 对话框支持拍照（调用摄像头）或选择本地图片，可多图、预览、压缩。

* 图片本地存储，以 base64/URL 传入视觉模型（GPT-4o、Gemini、Qwen-VL 等）。

* 非视觉模型先走 OCR 提取文字；用于拍照答疑、试卷识别、错题截图。

* 接口：POST /api/media/upload；对话接口支持 image 类型消息。

#### 6.12.3 语音输入与语音识别

* 麦克风录音，支持按住说话 / 点击录音，显示波形与时长。

* ASR 方案：本地 `sherpa-onnx Paraformer`（`sherpa-onnx-node`），只接受 16-bit PCM WAV；云端 ASR 未实现。

* 识别文字进入输入框，可编辑后再发送。

* 接口：GET /api/asr（能力探测）、POST /api/asr（音频转文字）。

#### 6.12.4 输入处理流程

```mermaid
flowchart LR
    U[用户输入] --> M{输入类型}
    M -->|文字| C[对话接口]
    M -->|图片| P[上传/压缩]
    P --> V{视觉模型?}
    V -->|是| C
    V -->|否| O[OCR 提取文字] --> C
    M -->|语音| R[录音 ASR] --> T[文字可编辑] --> C
    C --> D[(持久化 会话+消息)]
    D --> H[历史会话重新打开继续]
```

#### 6.12.5 语音播报（TTS）

* 模型回复支持一键朗读；自动播放、暂停 / 恢复与逐句跟读【未实现，v0.31】，当前只有停止。

| 方案 | 说明 |
| --- | --- |
| 浏览器 speechSynthesis | 默认；零配置、离线可用 |
| 服务端 OpenAI 兼容 `/audio/speech` | 配置 `TTS_BASE_URL` / `TTS_MODEL` 后启用；支持 `TTS_VOICE`、语速、音量参数 |

* 支持音色、语速、音量参数；播放控制当前只有停止。

* 接口：GET /api/tts（能力与默认参数）、POST /api/tts（文字转音频）。

#### 6.12.6 多媒体存储与清理

* 当前 `media` 目录只存储图片（上传与对话图片）；ASR 录音与 TTS 音频不落库、不持久化。

* 清理策略：删除会话连带删除关联媒体；定期检测孤儿文件（无引用）并清理；可配置保留周期与存储配额，超阈值告警；图片压缩。音频统一码率与统一入库未实现。

* 接口：GET /api/media/storage（用量）、POST /api/media/cleanup（清理）。

### 6.13 MCP 自选接入

**结论：可行。** 自研 @modelcontextprotocol/sdk 客户端：配置存 mcp_servers 表 → listTools 发现 → defineTool 生成 customTools 注入 createAgentSession，工具名前缀 mcp__<server>__<tool>，并同步 server/data/pi-agent/mcp.json，用户可像安装浏览器扩展一样自选接入 MCP server，其暴露的工具自动注册给智能体调用。

#### 6.13.1 配置结构

```
{
  "name": "web-search",
  "transport": "stdio",
  "command": "npx",
  "args": ["-y", "@modelcontextprotocol/server-xxx"],
  "env": { "API_KEY": "***" },
  "enabled": true
}
```

远程服务改用 transport=http/sse 并填写 url；env 中的密钥加密存储。`server/data/pi-agent/mcp.json` 只同步命令 / URL / 工具开关，不写解密后的 env/headers；数据库加密不等于所有落盘副本都加密。

#### 6.13.2 接入流程

```mermaid
flowchart TD
    A[添加 MCP 配置] --> B[连接测试]
    B -->|失败| C[提示错误]
    B -->|成功| D[listTools 发现工具]
    D --> E[命名空间防冲突并注册]
    E --> F[用户授权/启用]
    F --> G[智能体可调用]
    G --> H{运行}
    H -->|断线| I[当前需手动重新测试；自动重连未实现]
```

#### 6.13.3 工具发现与注册

* 连接后 listTools 自动发现工具，注册到 Pi 工具表，与内置 / 自定义工具统一管理。

* 以 server 名加前缀避免命名冲突，工具可单独启用 / 禁用。

* 传输支持 stdio 本地进程（npx/uvx）与远程 SSE/HTTP，含连接超时；断线重连与长期健康检查【未实现，v0.31】。

#### 6.13.4 安全与权限

* 安装前提示来源与权限风险（本地命令、远程服务）。

* 敏感 env/key 加密存储，不回传给模型；stdio 子进程只继承最小运行环境，不默认下传实例密钥。

* 配置期显式授权：无 readOnlyHint 即视为副作用，未确认返回 MCP_CONFIRMATION_REQUIRED；升级时用 server/scripts/migrate-mcp-confirmations.ts（默认 dry-run，--apply 写入）一次性回填存量已授权工具，支持白名单与最小权限；远程 URL 仅允许 http/https，可用 `MCP_ALLOWED_HOSTS` 收紧来源主机；`server/src/security/guard.ts` 仅用于对话输入注入拦截，未接入安全 SDK。

#### 6.13.5 接口

| 方法     | 路径                         | 用途            |
| ------ | -------------------------- | ------------- |
| GET    | /api/mcp/servers           | MCP server 列表 |
| POST   | /api/mcp/servers           | 添加配置          |
| PUT    | /api/mcp/servers/{id}      | 编辑 / 启停       |
| DELETE | /api/mcp/servers/{id}      | 删除并断开         |
| POST   | /api/mcp/servers/{id}/test | 连接测试          |
| GET    | /api/mcp/tools             | 已发现工具与授权状态    |

#### 6.13.6 前端与生态

* MCP 管理页：添加向导、连接状态、工具列表与授权开关；管理页日志【未实现，v0.31】。

* 内置常用 MCP 推荐清单与一键安装模板【未实现，v0.31】（本地维护，不做中心化商店）。

### 6.14 统一可视化引擎（交互课件 + 自动可视化合并）

将原 "交互课件" 与 "自动可视化" 两个入口合并为一个统一可视化模块，前端只保留一个入口，后端同一套 spec 与渲染组件。

* 统一入口：拍照 / 提问后自动判定，先做确定性建模；未命中具体结构时再匹配预置交互课件库（edulab）；两条路径输出统一可视化对象。

* 统一渲染：所有新记录使用 VizPlan v2 严格语义 scene；3D 用 Three.js、函数 2D/圆锥曲线用项目内 SVG（CartesianPlot）、分子用 3Dmol、物理/示意图用内联 SVG，预置课件与动态生成共用渲染器。

* 统一管理：课件与生成结果在同一面板展示，支持旋转缩放、标注、辅助线与截图；动画未实现。

后续 6.14.1–6.14.9 为该引擎的判定、规格、渲染、迁移与视觉回归细节。

#### 6.14.1 识别与判定

* 拍照后经多模态 / OCR 识别题目（复用 exam.recognize）。

* 后端按题目文本做确定性解析与建模：函数表达式、圆锥曲线方程、几何点与尺寸、分子式、物理场景等直接转成结构化 spec，不调用对话模型生成图形。

* 类型：geometry3d（立体几何）、function2d/function3d（函数）、conic（圆锥曲线）、molecule（化学分子）、terrain（地理地形）、biology（生物结构）、physics（受力 / 电路 / 光路）、diagram（通用示意）。

* 无法从题目解析出具体结构时不出图，不用通用示意图硬凑；纯主题问题才回退预置模板。

#### 6.14.1.1 确定性建模范围

| 类型 | 可解析内容 | 例子 |
|---|---|---|
| function2d | `y=`、`f(x)=`/`g(x)=` 定义与复合、多条函数、交点、不等式区域、区间、参数滑块、`\begin{cases}` 分段函数 | `y=x^2-4x+3`、`y=2x+1 与 y=x^2 的交点`、`x^2-3x+2>0`、`f(x)=g(x)g(|x|)`、三段分段函数 |
| conic | 椭圆、双曲线、抛物线的隐式方程 | `x^2/9+y^2/4=1`、`y^2=4x` |
| geometry3d | 正方体/棱锥的命名点、棱长、底面边长、高、中点、定比分点、截面与连线 | `正方体 ABCD-A1B1C1D1，E 为 BB1 中点，过 A、C、E 作截面，棱长 2` |
| molecule | 常见分子式与中文名，按真实键长/键角生成 XYZ | `H2O`、`CH4`、`NH3`、`CO2`、`C2H4`、`C6H6`、`NaCl` 晶体 |
| physics | 打印机进纸、斜面受力、串并联电路、透镜成像、水平面受力 | `滚轮压住第1张纸，摩擦片压住最下层纸`、`倾角 30°，质量 2kg，摩擦因数 0.2` |
| biology | 动物/植物细胞及题目提到的细胞器 | `动物细胞结构`、含叶绿体/液泡的植物细胞 |
| diagram | 直角三角形、正方形、矩形、圆的边长/半径 | `直角三角形两直角边 3 和 4`、`圆半径 2`、`矩形长 5 宽 3` |

解析失败时返回 422 / “未从题目中解析到可建模结构”，提示用户补充题目；智能体不再传 type+spec，手动新建走专用表单。

#### 6.14.2 可视化规格（spec）

```json
{
  "schema": "edupi.viz/v2",
  "kind": "solid-geometry",
  "title": "正方体与截面",
  "input": { "text": "正方体 ABCD-A1B1C1D1，过 A、C、E 作截面，棱长 2" },
  "provenance": { "generator": "modeler", "version": "modeler@2.0.0" },
  "scene": {
    "points": [
      { "id": "A", "coord": [0, 0, 0] },
      { "id": "B", "coord": [2, 0, 0] }
    ],
    "edges": [["A", "B"]],
    "faces": [["A", "B", "C", "D"]],
    "auxiliary": [{ "kind": "plane", "points": ["A", "C", "E"] }],
    "labels": true
  },
  "diagnostics": []
}
```

9 种类型都走严格 scene 校验：`function-graph`、`conic`、`solid-geometry`、`function-3d`、`molecule`、`terrain`、`biology`、`physics`、`diagram`。function-graph 禁止 `fill/stroke/attr/color/style/opacity/lineWidth`；其他类型只允许白名单内的领域样式字段（如辅助线 `style.color/opacity/dash`、物理箭头 `color`、生物结构 `color`），未知字段一律返回 `VIZ_SCENE_INVALID`。

函数场景使用语义定义、曲线引用、参数、视图、特征与区域：

```json
{
  "schema": "edupi.viz/v2",
  "kind": "function-graph",
  "title": "函数 f(x)=分段函数",
  "input": { "text": "画出分段函数 f(x)=..." },
  "provenance": { "generator": "modeler", "version": "modeler@2.0.0" },
  "scene": {
    "definitions": [{
      "name": "f",
      "params": ["x"],
      "display": "f(x)=分段函数",
      "piecewise": [
        { "when": "x<=-3", "then": "6" },
        { "when": "(-3<x)&&(x<3)", "then": "-2*x" },
        { "when": "x>=3", "then": "-6" }
      ]
    }],
    "curves": [{ "def": "f", "role": "primary", "visible": true }],
    "parameters": [],
    "view": { "x": [-8, 8], "mode": "auto" },
    "features": [{ "kind": "roots", "of": ["f"], "limit": 20 }],
    "regions": []
  },
  "diagnostics": []
}
```

条件支持 `x<=a`、`a<x<b`、`x>=b`；未命中任何分支时返回 `NaN`，前端不绘制该点。表达式在落库前会先编译，不可编译返回 `VIZ_EXPRESSION_UNSUPPORTED`，分段分支非法返回 `VIZ_PIECEWISE_INVALID`。`schema_version=2`、`input_text` 落库；旧 v1 记录由 `web/src/utils/vizPlan.ts` 降级或 `migrate:viz` 批量迁移。`visualize_generate` 只接受 `question/subject/hint`，不接受智能体手写 spec；`function-plot` 已移除，`FunctionChart.vue` 已删除。

#### 6.14.3 分学科渲染方案

| 类型    | 渲染技术                           | 能力                          |
| ----- | ------------------------------ | --------------------------- |
| 立体几何 | Three.js | 旋转 / 缩放、点线面标注、辅助线、截面；展开与动画未实现 |
| 函数 2D | 项目内 SVG（CartesianPlot）+ 自适应 marching squares（GeoGebra 未实现） | 显式 / 隐式、坐标轴、根/交点/极值/端点、x/y 双向条件区域、参数滑块、函数定义/复合、cases 分段；渐近线/切点/对称轴未实现 |
| 函数 3D | Three.js 曲面                    | 二元函数曲面、等高线                  |
| 化学分子  | 3Dmol.js                       | 分子 / 蛋白结构、球棍 / 空间填充模型       |
| 地理    | Three.js 地形 / 地图               | 地形、等高线、地球仪、洋流大气             |
| 生物 | Three.js 球体 + 标签近似 | 细胞结构示意；预置生物 3D 模型库未实现 |
| 物理    | SVG / Three.js                 | 受力、电路、光路、运动轨迹               |

#### 6.14.4 生成流程

```mermaid
flowchart TD
    A[拍照/输入题目] --> B[OCR/多模态识别]
    B --> C[规则解析：函数/方程/点/尺寸/场景]
    C --> D[确定性建模，生成 spec]
    D --> E{spec 校验}
    E -->|不合法| F[不出图并提示补充题目]
    E -->|合法| G[选择对应渲染器]
    G --> H[可交互可视化展示]
```

#### 6.14.5 前端交互

* 可视化内嵌对话，支持旋转、缩放、重置视角、全屏与截图。

* 标注 / 辅助线 / 截面开关与截图；动画播放与题目元素联动高亮【未实现，v0.31】。
* 表达式不可编译时显示红色错误提示与具体原因，不再只留空白坐标轴。
* v2 渲染器在曲线为空、区域过大、特征点数量不符时显示诊断；旧版 v1 记录显示“旧版图形已降级显示”提示。
* 预置模板直接保存 v2，打开时不再触发 legacy 降级提示。

#### 6.14.6 安全与兜底

* 函数表达式用安全求值器解析，禁用 eval，防注入。

* spec 做类型、数值与范围校验；解析不到具体结构时不出图并提示补充方程、点、尺寸或场景，不用无关预置图硬凑。

* 预置模板仅用于纯主题问题；旧版单文件 HTML 课件可查看与删除，不提供编辑。

#### 6.14.7 几何辅助元素增强

模型根据解题需要自动补全辅助元素，可逐条显示 / 隐藏。

| 辅助元素 | 状态 | 说明 |
| --- | --- | --- |
| 辅助平面 / 截面 | 已实现 | 半透明延展平面 |
| 辅助线段 | 已实现 | 连接关键点，可设虚线 |
| 棱锥高（垂线） | 已实现 | 顶点到底面中心的垂线 |
| 标注 | 已实现 | 点标签、长度 / 角度基础标注 |
| 垂线 / 垂足、角平分线、中线、平行线、投影、隐藏线、动点轨迹 | 规划 | 【未实现，v0.31】 |
| 旋转翻折动画、逐条出现理由 | 规划 | 【未实现，v0.31】 |

* 辅助线可带 `reason` 字段说明添加理由；按讲解步骤逐条出现【未实现，v0.31】。

* spec 用 auxiliary 数组，kind 区分类型，style 控制虚线 / 颜色 / 透明度。

#### 6.14.8 多函数数形结合

同一坐标系叠加多个函数并做关系分析。

```json
{
  "schema": "edupi.viz/v2",
  "kind": "function-graph",
  "title": "二次函数与直线的交点",
  "input": { "text": "y=x^2 与 y=x+2 的交点" },
  "provenance": { "generator": "preset", "version": "preset@2.0.0" },
  "scene": {
    "definitions": [
      { "name": "f", "params": ["x"], "body": "x^2", "display": "y=x²" },
      { "name": "g", "params": ["x"], "body": "x+2", "display": "y=x+2" }
    ],
    "curves": [
      { "def": "f", "role": "primary", "visible": true },
      { "def": "g", "role": "secondary", "visible": true }
    ],
    "parameters": [],
    "view": { "x": [-3, 4], "mode": "auto" },
    "features": [
      { "kind": "roots", "of": ["f"], "limit": 20 },
      { "kind": "intersections", "of": ["f", "g"], "limit": 20 }
    ],
    "regions": [
      { "kind": "between", "lower": { "kind": "function", "def": "f" }, "upper": { "kind": "function", "def": "g" }, "role": "solution" }
    ]
  },
  "diagnostics": []
}
```

* 多函数同图：不同颜色 / 线型 / 图例，可单独显隐。

* 自动标注：交点（解方程 f=g）、零点、不等式区域与参数滑块已实现；极值、渐近线、切点、对称轴【未实现，v0.31】。

* 数形结合：方程看交点、不等式看区域填充、cases 分段函数分段绘制已实现（支持 `x≤a`、`a<x<b`、`x≥b`）；区域 `condition` 可按 `axis='x'` 生成竖条或按 `axis='y'` 生成水平带；分段函数支持顶层复合 `f(x)=g(x)`，`f(x)=g(x)+1` 这类外层复合仍不支持。

* 动态：参数滑块驱动动直线 / 动曲线，观察根与交点变化；并与解析几何（直线与圆锥曲线）联动。

#### 6.14.9 校验、迁移与视觉回归

* 严格校验：`shared/viz/schema.ts` 对所有 kind 做未知字段拒绝、引用完整性、数量/长度/数值上限校验；function-graph 额外拒绝样式字段。
* 解析器拆分：`visualize-modeler.ts` 只做编排，规则解析拆到 `viz/modeler/{core,function-model,conic-model,geometry-model,molecule-model,physics-model,biology-model}.ts`。
* 批量迁移：`migrate:viz` 默认 dry-run，`--apply` 写库，支持 `--limit`、`--batch-size`、`--strict-input`；缺少 `input_text` 的记录用标题回填并写 `VIZ_INPUT_RECOVERED` 诊断。
* 像素基线：`server/scripts/check-viz-snapshots.ts` 用 `shared/viz/svg.ts` 输出确定性 SVG，再栅格化为 PNG，对比 `server/testdata/viz/snapshots/*.png`；`--update` 更新基线。
* CI：`.github/workflows/viz-ci.yml` 运行服务端类型检查、Web 构建与 `npm run check:viz`（契约 + 渲染 + 像素快照）。
* 保留限制：像素基线覆盖函数/圆锥曲线 SVG，不替代 WebGL/3D 浏览器截图；圆锥曲线自适应细分 `maxDepth=4`；生产库迁移需在备份后手工执行。

### 6.15 响应速度优化方案

针对回答过慢，从 "感知速度" 与 "实际速度" 两条线优化，按优先级落地。

#### 6.15.1 优化措施总表

| 类别   | 措施                                | 优先级 | 主要收益          |
| ---- | --------------------------------- | --- | ------------- |
| 流式体验 | 全程 SSE，首字优先返回（TTFT）               | P0  | 降低感知等待        |
| 模型路由 | 快模型仅 `routing` 场景且默认关闭；主对话用所选模型 | P1 | 降低轻量场景耗时 |
| 上下文  | 精简 RAG 片段、历史与提示词                  | P0  | 减少 prefill 耗时 |
| 缓存 | 检索结果缓存、精确指纹答案缓存、embedding 缓存 | P1 | 命中即秒回 |
| 检索链路 | 简化 Cross-Encoder、减少 agent 层数 | P1 | 减少串行等待 |
| 工程网络 | 就近节点、连接池、本地 GPU / 量化              | P1  | 降低网络与推理延迟     |

#### 6.15.2 关键措施说明

* **首字优先**：后端先建立 SSE 连接并推送起始事件，模型流式输出，用户无需等待完整结果。

* **模型分级路由**：`FAST_MODEL_ID` 仅用于 `routing` 等轻量场景且默认关闭；主对话未接入快模型分级，仍使用所选对话模型。

* **精简输入**：RAG 只传 Top 3–5 最相关片段；历史按条数回放 + 单条截断（`CHAT_HISTORY_LIMIT=16`、`HISTORY_ITEM_MAX_CHARS=6000`），不做摘要生成；画像 / 记忆按需注入。

* **缓存与预热**：检索结果缓存（相似度阈值）+ 精确指纹答案缓存 + embedding 缓存；答案语义缓存与常见知识点预生成未实现。

* **检索与链路**：简单查询跳过 Cross-Encoder；减少角色切换层数，简单问题单轮直出；工具并行调用未实现；限制 `max_tokens` 避免冗长。

* **工程网络**：选择就近低延迟 endpoint，连接池 keep-alive 复用；本地模型用 GPU 与量化加速，媒体 / 模型服务本地部署减少往返。

#### 6.15.3 效果度量

借助 6.10 用量统计的 latency\_ms，持续监控首字延迟与端到端 P50/P95，按数据验证每项优化的实际收益。

### 6.16 用户注册登录

#### 6.16.1 目标与边界

目标：提供简单的账号密码登录，让一个实例可以由多名学生使用。注册时填写手机号、邮箱作为联系信息，不做验证码、不做邮箱验证、不做第三方登录。登录后只看到自己的资料、对话、错题、复盘与用量；管理员能建号、停用账号和重置密码。

本期不做：邮箱/短信验证码、邮件找回密码、OAuth/SSO、管理员 2FA、CAPTCHA、邀请码、按账号配额。找回密码由管理员或本机 CLI 重置。共享资料库/题库不在本期。

#### 6.16.2 账号模型与部署模式

* 账号表 `users`，角色只有 `admin` 与 `user`。第一个创建的账号自动成为管理员。
* 一个账号对应一名学习者：`users.user_id` 与 `learners.learner_id` 一对一，个人数据继续使用现有 `learner_id` 字段归属，不新增第二套归属字段。
* 注册默认开放；设置 `REGISTRATION_OPEN=0` 可关闭，关闭后只能由管理员建号。
* 管理员建号使用 `npm run user:create`，首次登录必须修改临时密码；忘记密码用 `npm run auth:reset`。
* 首次管理员必须通过 `npm run auth:bootstrap` 在本机创建，或显式设置 `AUTH_BOOTSTRAP=1` 且仅允许本机访问注册页。禁止在公网默认开放“第一个注册的人成为管理员”。
* 手机号、邮箱仅作联系信息，不验证、不唯一、不作为登录凭据；登录只用用户名 + 密码。

#### 6.16.3 注册与登录

* 注册字段：用户名、密码、手机号（可选）、邮箱（可选）、显示名（可选）。不收集真实姓名和学校信息。
* 用户名 3–32 字符，只允许字母、数字、下划线和中划线，大小写不敏感唯一；显示名 1–32 字符。
* 密码 6–128 字符，允许长口令与空格，不强制大小写/符号组合；不得与用户名相同。前端提供强度提示。
* 密码使用 Node 内置 `crypto.scrypt` 派生（N=32768、r=8、p=1、16 字节随机盐、32 字节摘要，显式设置 `maxmem=64MB`），存储格式 `scrypt$N$r$p$salt$hash`，比较使用恒定时间函数；不引入原生加密依赖，Windows 与 Docker 均可直接运行。
* 登录失败统一返回“用户名或密码错误”，不区分账号是否存在；注册重名返回 409。
* 登录成功后轮换新会话；同一账号允许多个设备会话，默认最多 10 个，超出时撤销最旧会话。
* 管理员重置密码：生成临时密码、设置 `must_change_password=1`，不自动登录，审计记录操作人；这是本期唯一的找回密码方式。
* 注册与登录接口都做频率限制；密码、会话 token 明文不得写入日志、错误信息或审计详情。

#### 6.16.4 会话与登录态

* 会话 token 为 32 字节随机值；HTTPS 部署使用 `__Host-edu_session`（`HttpOnly; Secure; SameSite=Lax; Path=/`，无 Domain），本地 HTTP 使用 `edu_session`（不加 `Secure`）。
* 数据库只存 token 的 SHA-256 摘要，不存明文；服务端可随时撤销单个会话或全部会话。
* 默认空闲有效期 7 天、绝对有效期 30 天；`last_seen_at` 最多每 10 分钟更新一次，避免频繁写库。
* 退出登录删除当前会话并清 Cookie；“退出所有设备”删除该账号全部会话。
* CSRF 防护：SameSite=Lax + 对 POST/PUT/PATCH/DELETE 校验 `Origin`/`Referer` 与实例同源。默认不开放跨域前端。
* 未登录访问 API 返回 401 JSON；SPA 路由跳转登录页并保留 `redirect` 参数。SSE 与 WebSocket 同样校验会话，WebSocket 未授权以关闭码 4401 结束。

#### 6.16.5 权限与数据隔离

| 资源 | 归属 | 隔离方式 |
| --- | --- | --- |
| 对话、消息、记忆、错题、掌握度、测验、考试复盘、学习计划、每日练习 | 个人 | `learner_id = user_id` |
| 资料、题库、试卷、媒体、可视化、后台任务（切片等子资源随父资源） | 个人 | 新增 `learner_id` 字段，所有查询带当前账号 |
| 用量记录 | 个人明细 / 管理员聚合 | `learner_id` 归属；管理员只看汇总与成本，不看内容 |
| 模型设置、Provider 密钥、MCP 服务、存储配额 | 实例全局 | 仅管理员读写；普通用户不可见密钥 |
| 账号、会话、认证审计 | 账号体系 | 管理员管理账号；本人可管理自己的会话 |

* 管理员默认不能打开他人的对话、资料、错题与复盘；需要家长监护或教师查看时，另立功能并单独授权，不混入本期。
* 管理员重置密码等同于可接管账号，属于高权限操作，必须审计。
* 禁止停用或降级最后一个管理员，避免实例失去管理入口。
* 访问他人资源统一返回 404，避免通过状态码探测资源是否存在。
* 禁止业务代码继续使用全局常量 `DEFAULT_LEARNER`；改为从请求上下文取 `learnerId` 并显式传参。回归脚本增加静态检查，发现新增的 `DEFAULT_LEARNER` 直接失败。
* Milvus 按账号使用独立 collection（如 `edu_chunks_<user_id>`；首个账号沿用旧 `edu_chunks` 以兼容已有向量），从存储层避免漏加过滤条件导致跨账号检索。
* 媒体、OCR 原文图、资料原文件等下载接口必须先从数据库确认归属，再读磁盘；不能只凭路径或 id 直接返回文件。
* 后台任务与 WebSocket 事件按 `learner_id` 路由，只推送给任务所属账号；管理员不能订阅他人任务内容。

#### 6.16.6 接口设计

| 方法 | 路径 | 权限 | 用途 |
| --- | --- | --- | --- |
| GET | /api/auth/bootstrap | 公开 | 是否已完成初始化、是否开放注册 |
| POST | /api/auth/register | 公开（受注册开关控制） | 注册并建立会话 |
| POST | /api/auth/login | 公开 | 登录并建立会话 |
| POST | /api/auth/logout | 登录 | 退出当前会话 |
| GET | /api/auth/me | 登录 | 当前账号、角色、是否需改密 |
| PUT | /api/auth/password | 登录 | 修改自己的密码，撤销其他会话 |
| GET | /api/auth/sessions | 登录 | 活跃会话列表 |
| DELETE | /api/auth/sessions/{id} | 登录 | 撤销指定会话 |
| POST | /api/auth/sessions/revoke-all | 登录 | 退出所有设备 |
| GET | /api/admin/users | 管理员 | 账号列表、状态、最近登录 |
| POST | /api/admin/users | 管理员 | 创建账号并生成临时密码 |
| PUT | /api/admin/users/{id} | 管理员 | 启用/停用、调整角色、改显示名、改手机号/邮箱 |
| POST | /api/admin/users/{id}/reset-password | 管理员 | 生成临时密码并强制改密 |
| GET | /api/admin/audit | 管理员 | 登录与管理员操作审计 |

错误约定：401 未登录或会话过期；403 权限不足；409 用户名已存在或未完成初始化；422 密码策略不满足；429 频率限制（返回 `Retry-After`）。

#### 6.16.7 前端交互

* 新增 `/login`、`/register`、`/account` 页面；除登录/注册外，路由统一标记 `requiresAuth`。
* 注册页只收集用户名、密码、手机号、邮箱、显示名；手机号/邮箱明确提示“仅作联系方式，不验证”。
* 账号页提供修改密码、活跃设备、退出所有设备；管理员从侧栏进入 `/admin` 账号管理页。
* 应用启动先请求 `/api/auth/me` 再挂载受保护路由，避免先闪出页面再跳登录；401 拦截器清除本地账号状态并跳转 `/login?redirect=...`。
* 未登录时不要探测业务接口（首页的 `/api/model`、错题提醒、任务 WebSocket 等全部延后到登录成功后启动），避免登录页出现 401 报错与重连噪音。
* `/admin` 账号管理页提供账号列表、创建账号、启停、改角色/联系方式、重置密码、认证审计与上线检查；普通用户不显示该入口，直接访问会被重定向。
* 模型设置、MCP、存储治理页仅管理员可进入；用量页普通用户只看自己的记录，管理员可查看聚合与成本，但不能查看他人对话内容。
* SSE 请求与 WebSocket 使用同源 Cookie；收到 401/4401 时停止重连并跳转登录。

#### 6.16.8 安全要求

* 公网部署必须 HTTPS；反向代理传递 `X-Forwarded-Proto`，服务端据此设置 `Secure` Cookie。
* 登录失败默认 5 次/15 分钟锁定 15 分钟，按账号 + 来源 IP 计数；管理员或 CLI 可解锁。注册默认 10 次/小时/IP。
* 认证审计记录登录成功/失败、注册、改密、管理员操作、会话撤销；只记录账号 id、时间、IP、User-Agent 与结果，不记录密码或 token。
* 会话 Cookie 不参与前端 JS 读取；前端不把 token 写入 localStorage。
* 密码哈希、会话摘要不得通过任何接口回传；错误响应不包含堆栈与数据库细节。
* 本期不提供自助找回密码；管理员重置是唯一路径，必须在页面上说明。
* 仅测试环境允许 `AUTH_ENABLED=0` 绕过登录，且启动时打印醒目警告；生产环境检测到该值直接拒绝启动。
* 备份与迁移包含 `users/sessions` 表；恢复后建议撤销全部会话，防止旧 Cookie 继续可用。

#### 6.16.9 配置项

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| AUTH_ENABLED | 1 | 关闭仅用于隔离测试，生产禁止 |
| AUTH_BOOTSTRAP | 0 | 允许本机首次注册成为管理员 |
| REGISTRATION_OPEN | 1 | 开发默认开放；生产多用户建议 0，关闭后仅管理员建号 |
| SESSION_TTL_DAYS | 7 | 空闲有效期 |
| SESSION_ABSOLUTE_DAYS | 30 | 绝对有效期 |
| SESSION_MAX_PER_USER | 10 | 单账号最大会话数 |
| COOKIE_SECURE | auto | auto 按请求协议；也可强制 1/0 |
| LOGIN_MAX_FAILURES | 5 | 触发锁定的失败次数 |
| LOGIN_WINDOW_MIN | 15 | 失败计数窗口 |
| LOGIN_LOCK_MIN | 15 | 锁定时长 |
| TRUST_PROXY | 1 | 信任反向代理的转发头，仅在有可信代理时开启 |
| AGENT_SESSION_MAX | 300 | Pi AgentSession 缓存条数上限，0=不限制 |
| AGENT_SESSION_TTL_MIN | 60 | AgentSession 空闲过期分钟数，0=不过期 |
| AGENT_MAX_CONCURRENT | 6 | 聊天全局并发上限，0=不限制 |
| AGENT_MAX_CONCURRENT_PER_USER | 2 | 单用户聊天并发上限，0=不限制 |
| AGENT_QUEUE_WAIT_MS | 15000 | 全局并发满时最长排队时间，0=不排队 |
| MAINTENANCE_INTERVAL_HOURS | 6 | 运行时表清理周期，0=关闭 |
| IDEMPOTENCY_RETENTION_HOURS | 24 | chat_idempotency 保留小时数 |
| TASK_RETENTION_DAYS | 30 | 已结束 tasks 保留天数 |

#### 6.16.10 验收标准

1. 首次初始化后可用管理员登录；关闭注册后公开注册接口返回 403。
2. 注册只需用户名、密码、手机号/邮箱（可留空）；不发送验证码，注册后可直接登录。
3. 登录、刷新、退出、修改密码、退出所有设备均生效；Cookie 为 HttpOnly，前端读不到 token。
4. 用户 A 无法通过列表、详情、下载、SSE、WebSocket 获取用户 B 的任何个人数据；越权请求返回 404。
5. 连续错误密码达到阈值后返回 429/锁定，窗口结束或管理员解锁后可正常登录；错误信息不泄露账号是否存在。
6. 管理员可创建/停用/启用账号、修改联系信息、重置密码并强制改密；不能读取他人对话、资料与复盘内容。
7. 现有 `default` 学习者数据迁移后完整归属首个管理员，数量与内容不变；RAG 检索只返回本账号资料。
8. 认证开启后原有回归脚本与前端页面全部通过；SSE 对话、文件上传、OCR 校对、后台任务、WebSocket 推送均带登录态正常工作。
9. 公网部署通过 HTTPS、Secure Cookie 与每日备份检查；关闭注册时新用户无法注册。

10. 同一会话并发发送两条消息时，第二条返回 `409 CONVERSATION_BUSY`，且数据库只保留第一条用户消息；可通过 `check-conversation-lock.ts` 验证。

11. 单用户超过并发上限返回 `429 CHAT_BUSY`；全局并发满时按 `AGENT_QUEUE_WAIT_MS` 排队，超时返回 429；可通过 `check-chat-gate.ts` 验证。

12. 配置两个及以上 provider key 时，同一会话连续三轮固定同一 key；只有调用失败才切换，并通过数据库历史重建 session；可通过 `check-session-pinning.ts` 验证。

13. Session LRU/TTL、幂等表/答案缓存/已结束任务清理可通过 `check-multiuser.ts` 验证；SQLite `busy_timeout=5000` 生效。

### 6.17 上线最低要求

本期账号以“简单可用”为目标，不引入邮件验证、CAPTCHA、2FA 和按账号配额。做到以下几条即可上线；后续需要再逐项加。

* 绑定域名并使用 HTTPS（Caddy 自动证书或 Nginx + Let's Encrypt），只开放 80/443，应用端口不直接暴露。
* 反向代理与应用双层限流；开发默认开放注册，生产多用户建议设 `REGISTRATION_OPEN=0`，由管理员建号。
* 多用户运行护栏：只跑一个应用容器，不要让多个容器共享同一个 SQLite 卷；配置 `AGENT_MAX_CONCURRENT` / `AGENT_MAX_CONCURRENT_PER_USER` / `AGENT_QUEUE_WAIT_MS`；compose healthcheck 为 `healthy`；日志轮转开启；Nginx 上传上限与后端 200MB 单批限制对齐。
* `server/.env` 权限 600；`EDUPI_SETTINGS_SECRET` 必须单独异地备份，否则数据库内的加密模型密钥/MCP 配置无法解密。
* 每日备份 SQLite、uploads 与 `.env`：运行 `npm run backup`（可加 `-- --with-uploads`），备份写入 `data/backups/`；每月至少做一次恢复检查，恢复后撤销全部会话。
* 配置外部 uptime 与磁盘/内存告警；日志不记录密码、Cookie、token。
* 提供 `/privacy`、`/terms` 与联系方式；大陆节点需完成 ICP 备案。
* 管理员使用强口令，生产环境不存在默认密码；演示账号上线前删除。
* 本期不做：邮箱验证码、邮件找回、CAPTCHA、管理员 2FA、邀请码、按账号用量配额；需要时在后续迭代补齐。

### 6.18 专注与番茄钟（服务端权威计时）

番茄钟不是独立页面，而是全局壳层里的常驻入口：桌面顶栏胶囊 + 352px 浮层，手机顶栏胶囊 + 底部弹层。计时权威在服务端，客户端只负责渲染、触发结算与提醒。

#### 6.18.1 计时模型

* 一次专注或休息对应 `focus_sessions` 一行；`phase` 取 `focus / short_break / long_break`，`status` 取 `running / paused / completed / abandoned`。
* 开始写 `started_at`、`planned_seconds`、`ends_at = started_at + planned_seconds × 1000`；暂停写 `paused_at` 并把本段计入的秒数累加到 `elapsed_seconds`；继续时按 `now + (planned_seconds − elapsed_seconds)` 重算 `ends_at`。
* 前端保存 `serverOffsetMs`，用 `performance.now()` 单调时钟渲染剩余时间，不按 `setInterval` 次数累加，标签页节流不漂移。
* 到点由持有控制权的窗口调用 `POST /:id/complete`；服务端校验 `ends_at <= now` 才结算，否则返回 `409 FOCUS_NOT_DUE`。
* 同账号同一时刻只允许一个 `running/paused` 会话，由部分唯一索引 `idx_focus_active` 兜底；并发开始返回 `409 FOCUS_ACTIVE`。
* `local_date` 按 `Asia/Shanghai` 落库，统计不依赖客户端时区。

#### 6.18.2 休息循环与接管

| 场景 | 行为 |
| --- | --- |
| 专注到点 | 记 `completed`；`autoStartBreak=1` 立即创建休息会话，否则前端显示“待休息”，用户点击才创建（关闭页面不补开休息） |
| 休息到点 | 记 `completed`；`autoStartNext=1` 进入下一轮专注，否则停住等用户 |
| 第 4 轮专注结束 | 长休 `longBreakMinutes`（默认 15），其余短休 5 分钟；轮次按 `round_no` 递增 |
| 跳过 | 记 `abandoned` 并立即结束；专注跳过不计入统计 |
| 另一窗口接管 | `POST /:id/takeover` 改写 `controller_id`；旧窗口后续动作返回 `409 FOCUS_CONTROLLED_ELSEWHERE`，前端显示“其他窗口”而不是报错 |

#### 6.18.3 前端入口

* `web/src/components/FocusEntry.vue`：唯一调用 `focus.init()` 的组件。桌面渲染胶囊（阶段 + 剩余时间 + 直接开始/暂停），点击展开 `el-popover`；≤900px 换成顶栏胶囊 + `el-drawer` 底部弹层。窄桌面（≤1180px）隐藏顶栏日期给胶囊让位。
* `FocusSheet.vue`：面板主体，浮层与抽屉共用；`FocusPanel.vue` 提供设置与统计两个 tab。
* 设置项：15/25/45 分钟档、自动开始休息、全自动下一轮、提示音、系统通知。系统通知只在 `window.isSecureContext` 时出现开关，偏好存 `localStorage`（`edupi.focus.notify`），不进数据库。
* 提醒：到点提示音（首次用户手势解锁 `AudioContext`）、`document.title` 倒计时（如 `14:58 · 模拟考试`）、移动端 `navigator.vibrate([120, 60, 120])`；HTTP 环境系统通知降级为说明文字。

#### 6.18.4 学习计划联动

* 开始前可选今日未完成计划任务；服务端校验任务归属与当天状态，非法返回 `422 FOCUS_TASK_INVALID`。
* 专注完成后前端弹“标记完成 / 暂不”，用户确认后才调用计划勾选；自动下一轮不继承上一轮任务。
* 计划任务被删除或已完成时，确认卡片转为“任务不可用”，只提供“查看学习计划”。

#### 6.18.5 统计口径

* 维度：今日专注分钟、今日完成番茄数、连续天数、近 7 天柱状、最近记录；筛选支持 `planId + taskId` 或 `subject`。
* 当前实现：`phase='focus' AND status='completed' AND elapsed_seconds >= 30`，暂停时长不计；最近记录取 8 条。
* **已知差异（待拍板）**：#8 验收要求“已结束会话按实际秒数汇总、不足 30 秒才不计”，即跳过但 ≥30 秒的专注也应计入分钟。当前代码把 `abandoned` 整段排除，`elapsed_seconds >= 30` 在生产中实际不生效；`check-focus.ts` 的 40 分钟断言固化了现状。统一时需同时改代码、断言与本节。

#### 6.18.6 API 与错误码

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/focus/state?clientId=` | 当前会话、设置与今日摘要（只读） |
| GET | `/api/focus/stats?date=&subject=&planId=&taskId=` | 按日 / 任务 / 学科聚合 |
| POST | `/api/focus/start` | 开始专注（201） |
| PUT | `/api/focus/settings` | 更新设置（进行中会话不回溯改时长） |
| POST | `/api/focus/:id/pause`、`resume`、`takeover`、`complete`、`skip` | 会话动作 |

错误码：`FOCUS_ACTIVE`、`FOCUS_CONTROLLED_ELSEWHERE`、`FOCUS_NOT_RUNNING`、`FOCUS_NOT_DUE`、`FOCUS_NOT_PAUSED`、`FOCUS_NOT_ACTIVE`、`FOCUS_BREAK_NOT_PENDING`、`FOCUS_TASK_INVALID`、`FOCUS_MINUTES_INVALID`、`FOCUS_DATE_INVALID`、`FOCUS_CLIENT_REQUIRED`。

***

## 7. 数据设计

### 7.1 数据模型关系图（ER 图）

> 下图为当前 SQLite 实际 schema（`server/src/store.ts`），不含规划表；个人资源统一通过 `learner_id` 归属。

```mermaid
erDiagram
    USER ||--|| LEARNER : "learner_id = user_id"
    USER ||--o{ SESSION : owns
    LEARNER ||--o{ MEMORY : has
    LEARNER ||--o{ QUESTION : owns
    LEARNER ||--o{ WRONG_RECORD : owns
    LEARNER ||--o{ MASTERY : tracks
    QUESTION ||--o{ WRONG_RECORD : "referenced by"
    LEARNER ||--o{ QUIZ_SESSION : takes
    QUIZ_SESSION ||--o{ QUIZ_ANSWER : includes
    QUESTION ||--o{ QUIZ_ANSWER : "answered in"
    LEARNER ||--o{ EXAM_PAPER : takes
    EXAM_PAPER ||--o{ EXAM_QUESTION : contains
    EXAM_PAPER ||--o{ EXAM_REVIEW : has
    LEARNER ||--o{ CONVERSATION : owns
    CONVERSATION ||--o{ MESSAGE : contains
    LEARNER ||--o{ DOCUMENT : owns
    DOCUMENT ||--o{ CHUNK : contains
    DOCUMENT ||--o{ OCR_JOB : has
    OCR_JOB ||--o{ OCR_PAGE : contains
    LEARNER ||--o{ MEDIA : owns
    LEARNER ||--o{ VISUALIZATION : owns
    LEARNER ||--o{ USAGE_RECORD : generates
    MESSAGE }o--o| VISUALIZATION : references
    LEARNER ||--o{ FOCUS_SESSION : focuses
    LEARNER ||--o| FOCUS_SETTINGS : configures

    USER {
        string user_id PK
        string username
        string username_norm
        string phone
        string email
        string display_name
        string role
        string status
        string password_hash
        int must_change_password
        int failed_count
        int locked_until
        int last_login_at
        int created_at
        int updated_at
    }
    SESSION {
        string session_id PK
        string user_id FK
        string token_hash
        int created_at
        int last_seen_at
        int expires_at
        int absolute_expires_at
        int revoked_at
    }
    LEARNER {
        string learner_id PK
        string name
        string grade
        string subjects
        int created_at
    }
    MEMORY {
        string memory_id PK
        string learner_id FK
        string type
        text content
        int updated_at
    }
    QUESTION {
        string question_id PK
        string bank_id
        string learner_id FK
        string subject
        string knowledge_point
        string difficulty
        text content
        text options
        text answer
        text explanation
        string source
        int created_at
    }
    WRONG_RECORD {
        string record_id PK
        string learner_id FK
        string question_id
        text question_snapshot
        text student_answer
        string reason
        int review_count
        float ease
        int interval_days
        int next_review
        int created_at
        int last_review
    }
    MASTERY {
        string learner_id PK
        string knowledge_point PK
        float probability
        int correct_count
        int wrong_count
        int updated_at
    }
    QUIZ_SESSION {
        string session_id PK
        string learner_id FK
        string type
        string title
        string subject
        int total
        float score
        int duration_min
        string status
        int started_at
        int finished_at
        text question_ids
    }
    QUIZ_ANSWER {
        string answer_id PK
        string session_id FK
        string question_id
        text student_answer
        int is_correct
        int created_at
    }
    EXAM_PAPER {
        string exam_id PK
        string learner_id FK
        string name
        string subject
        string exam_date
        float total_score
        float my_score
        int duration
        string status
    }
    EXAM_QUESTION {
        string exam_question_id PK
        string exam_id FK
        int question_no
        string question_type
        float full_score
        float got_score
        int is_correct
        text student_answer
        text correct_answer
        string error_reason
        string knowledge_point
        text content
    }
    EXAM_REVIEW {
        string review_id PK
        string exam_id FK
        text summary
        text loss_analysis
        text suggestions
        text report
        int generated_at
    }
    CONVERSATION {
        string conversation_id PK
        string learner_id FK
        string title
        int pinned
        int title_auto
        int created_at
        int updated_at
    }
    MESSAGE {
        string message_id PK
        string conversation_id FK
        string role
        string msg_type
        text content
        text attachments
        string agent
        text citations
        string visualization_id FK
        int created_at
    }
    DOCUMENT {
        string document_id PK
        string learner_id FK
        string filename
        string file_type
        int size
        string hash
        string subject
        string tags
        string source_path
        string status
        int chunk_count
        string error
        int created_at
    }
    OCR_JOB {
        string document_id PK
        string learner_id FK
        string engine
        string status
        int total_pages
        int done_pages
        int low_confidence
        int failed_pages
    }
    OCR_PAGE {
        string document_id PK
        int page PK
        string status
        string engine
        text markdown
        float confidence
        string image_file
        int width
        int height
        int updated_at
    }
    MEDIA {
        string media_id PK
        string learner_id FK
        string filename
        string stored_name
        string mime
        int size
        string hash
        int created_at
    }
    VISUALIZATION {
        string visualization_id PK
        string learner_id FK
        string type
        string title
        text spec
        string source
        int created_at
    }
    USAGE_RECORD {
        string usage_id PK
        string learner_id FK
        string provider
        string model
        string scenario
        string subject
        int prompt_tokens
        int completion_tokens
        int total_tokens
        int reasoning_tokens
        int latency_ms
        float cost
        int success
        string error
        string key_id
        string trace_id
        int created_at
    }
    FOCUS_SESSION {
        string session_id PK
        string learner_id FK
        string controller_id
        string plan_id
        string task_id
        string task_title
        string subject
        string phase
        int round_no
        int planned_seconds
        int elapsed_seconds
        int started_at
        int ends_at
        int paused_at
        string status
        int completed_at
        string local_date
        int created_at
        int updated_at
    }
    FOCUS_SETTINGS {
        string learner_id PK
        int focus_minutes
        int short_break_minutes
        int long_break_minutes
        int rounds_before_long
        int auto_start_break
        int auto_start_next
        int sound_enabled
        int updated_at
    }
```
### 7.2 存储策略

* 结构化数据（画像、题库、错题、掌握度、测验）：本地 SQLite。

* 非结构化内容（长期记忆、笔记、生成的课件）：Markdown/JSON 文件，便于查看与迁移。

* 全部数据默认仅存本地，不上传；云端模型仅在调用时发送必要内容。

### 7.3 账号数据表与迁移

#### 7.3.1 认证相关表

| 表 | 关键字段 | 说明 |
| --- | --- | --- |
| users | user_id、username、username_norm、phone、email、display_name、role、status、password_hash、must_change_password、failed_count、locked_until、last_login_at、created_at、updated_at | 账号主表；username_norm 唯一；手机号/邮箱仅联系信息 |
| sessions | session_id、user_id、token_hash、created_at、last_seen_at、expires_at、absolute_expires_at、ip、user_agent、revoked_at | 服务端会话；token 只存摘要 |
| auth_events | event_id、user_id、type、ip、user_agent、result、detail、created_at | 登录与管理员操作审计，不含密码与 token |

索引：`users(username_norm)` 唯一；`sessions(token_hash)` 唯一、`sessions(user_id, expires_at)`；`auth_events(created_at)`。

#### 7.3.2 个人资源归属

现有已带 `learner_id` 的表直接复用，值改为当前 `user_id`：memories、wrong_records、mastery、quiz_sessions、usage_records、conversations、learning_plans、daily_practices。

需要新增 `learner_id NOT NULL` 的表：documents、questions、exam_papers、courseware、media、visualizations、tasks。以下表不单独加字段，通过父资源判断归属：chunks（document）、quiz_answers（quiz_session）、exam_questions / exam_reviews（exam_paper）、messages（conversation）、ocr_jobs / ocr_pages（document）。`questions`、`ocr_jobs` 等当前均已带 `learner_id`，以 7.1 的实际 schema 为准。

实例级表不加 `learner_id`，仅管理员可操作：model_settings、provider_keys、mcp_servers、storage_cleanups。

预置可视化保持全局只读：固定 id 为 `preset:<id>` 的记录归属用 `learner_id='__global__'` 标记，所有账号可读；用户生成的可视化写自己的 `learner_id`，生成、删除、列表均校验归属。

多账号前必须处理两个旧约束：

* `daily_practices.date` 原为主键，两个账号同一天会冲突；改为 `(learner_id, date)` 联合主键。
* `documents.hash` 原为全局唯一；实现按账号写入 `learner_id:sha256`，查询同时带账号，达到按账号去重，无需重建表。

#### 7.3.3 迁移步骤

1. 备份 `edu.db`、`uploads/`、Milvus 数据目录，记录各表行数。
2. 建 users / sessions / auth_events 表；如 users 已存在则补 phone、email、must_change_password、failed_count、locked_until 等列。
3. 用 `ALTER TABLE ... ADD COLUMN learner_id TEXT NOT NULL DEFAULT 'default'` 给需要归属的表加列并回填；旧 documents/media 的 hash 补上 `default:` 前缀。
4. 重建 `daily_practices`（联合主键 `learner_id, date`）：建新表、复制数据、校验行数、替换旧表；完成后执行 `PRAGMA foreign_key_check`。
5. 首个管理员 `user_id` 固定为 `default`，沿用现有数据；同时在 learners 表补一条 `learner_id='default'` 的记录。后续每创建一个账号，同步插入对应 learners 行。
6. Milvus：首个账号沿用旧 collection `edu_chunks`，新账号使用 `edu_chunks_<sanitized_user_id>`；`npm run auth:migrate -- --reindex` 可强制重建向量，正常迁移不需要重跑。
7. 媒体与 OCR 原文件继续放共享目录，数据库补归属；下载接口先查归属再读文件，禁止直接暴露路径。
8. 业务代码改用请求上下文取 `learnerId`，删除 `DEFAULT_LEARNER`；回归脚本增加静态检查。
9. 跑 `npm run auth:check` 与 `npm run auth:isolation`，验证 A/B 账号的资料、对话、媒体、RAG、任务互不可见。

#### 7.3.4 回滚与兼容

* 迁移前备份可整体恢复；新增列对旧代码无副作用。
* 紧急情况下本机可临时 `AUTH_ENABLED=0` 绕过登录排查问题，生产环境禁止，启动时检测到即拒绝。
* 旧版脚本若未带登录态，统一在测试环境使用 `AUTH_ENABLED=0` 或测试账号登录，不把绕过开关带进生产。

***

## 8. 开发阶段与当前状态

| 阶段 | 目标 | 当前状态 |
| --- | --- | --- |
| P0 MVP | 跑通最小学习闭环 | 已完成：Node 服务 + Vue3 前端、对话、资料上传与 RAG、错题/出题基础能力 |
| P1 | 完整学习与诊断 | 已完成：题库、模考、BKT 掌握度、四个角色、拍照答疑、考试复盘；Router/Worker 双层编排未实现 |
| P1.5 | 账号与多用户 | 已完成：注册登录、服务端会话、首个管理员、按账号隔离数据/文件/RAG collection、管理员建号与停用 |
| P2 | 体验增强与安全 | 已完成：VizPlan v2 统一可视化、存储治理、MCP 确认机制、质量门与治理台、专注与番茄钟（服务端权威计时 / 统计 / 计划联动）；解题视频、完整安全 SDK 未实现 |

***

## 9. 部署与运行环境

### 9.1 环境要求

* 操作系统：Windows /macOS/ Linux（本机为 Windows）。

* 运行时：Node.js（Pi 运行环境）。

* 向量库：Docker Desktop（运行 Milvus Standalone）；Python 路线在 WSL2/macOS 下可用 Milvus Lite。

* 可选本地模型：Ollama，提供 OpenAI 兼容接口（`http://localhost:11434/v1`）。

### 9.2 模型配置策略

| 模式        | 适用            | 特点                       |
| --------- | ------------- | ------------------------ |
| 云端模型      | 追求效果、有网络      | 能力强，按 token 计费，需 API Key |
| 本地 Ollama | 隐私优先、零 API 费用 | 数据不出本机，对硬件有一定要求          |

### 9.3 启动与运行方式

* 后端服务：`npm run dev:server` 启动 Node 本地服务（内嵌 Pi）。

* 前端开发：`npm run dev` 启动 Vite（默认 [http://localhost:5173](http://localhost:5173)）。

* 生产运行：`npm run build` 构建前端，Docker compose 构建 `edu-agent` 镜像；容器内应用监听 3000，宿主 `127.0.0.1:3001`，由 Nginx 对外。

* 首次初始化：`npm run auth:bootstrap` 创建管理员；未初始化时登录页提示先执行该命令。公网部署必须 HTTPS，并在反向代理层确认 `X-Forwarded-Proto`。

### 9.4 公网部署最低配置

```mermaid
flowchart TD
    U["互联网用户"] --> DNS["域名 / DNS"]
    DNS --> Proxy["Caddy 或 Nginx：HTTPS"]
    Proxy --> App["Node 应用（Hono + Pi）"]
    App --> DB[("SQLite + uploads 卷")]
    App --> Milvus[("Milvus Standalone")]
    App --> Docling["docling-serve（可选）"]
```

* 资源：仅对话/资料/出题用 2 vCPU / 4GB / 60GB；含扫描件 OCR 用 4 vCPU / 8GB / 80GB，并配置 2GB swap。
* 端口：只暴露 80/443；应用容器只绑定 `127.0.0.1:3001`，由宿主机 Nginx 对外；Milvus 19530、Docling 5001 只监听内网或 Docker 网络；SSH 用密钥登录。
* 配置：`.env` 权限 600，生产 `AUTH_ENABLED=1`、`COOKIE_SECURE=1`（HTTPS 就绪时）或 `auto`、`TRUST_PROXY=1`；多用户建议 `REGISTRATION_OPEN=0`；配置 `AGENT_MAX_CONCURRENT` / `AGENT_MAX_CONCURRENT_PER_USER` / `AGENT_QUEUE_WAIT_MS`。首次管理员用 `npm run auth:bootstrap` 创建，不设默认密码。

* 运行形态：只跑一个 `edu-agent` 容器，SQLite 放在命名卷 `app_data`；compose healthcheck 请求 `/health`，日志使用 json-file 10m×3 轮转；`deploy/deploy.sh` 同步时排除 `server/.env`、`server/data`、`server/uploads`、`server/models`。
* 发布：备份 SQLite/uploads/`.env` → 构建/拉镜像 → 迁移 → 启动 → 容器 `healthy` 且 `/health` 通过 → 冒烟（登录、对话、检索、上传、`check:multiuser:all`）；失败回滚上一版本镜像与数据库备份。

* 当前生产 `8.148.185.212` 为 HTTP + Nginx 3000 直连，尚无域名证书；HTTPS 未完成前仅适合邀请制小范围使用。
* 备份、监控与合规的最低要求见 §6.17；邮件验证、CAPTCHA、2FA、按账号配额本期不配置。

***

## 10. 安全与隐私

1. 本地优先：学习数据默认存储在本机，不主动外发。

2. 扩展安全：扩展拥有系统权限，仅加载可信来源，危险工具调用经 `tool_call` 拦截。

3. MCP 安全：服务端配置与工具授权；副作用工具需管理员确认；URL 仅允许 http/https，可按 `MCP_ALLOWED_HOSTS` 限制主机；未接入完整安全 SDK。

4. 最小上传：调用云端模型时仅发送必要上下文，敏感信息先脱敏。

5. 账号安全：密码用 scrypt 加盐哈希；登录失败限流与短期锁定；会话使用 HttpOnly Cookie 并支持随时撤销；不在前端保存 token。

6. 越权防护：所有个人数据查询带 `learner_id`；管理员不能读取他人学习内容；越权访问统一返回 404；文件下载先查归属再读盘。

7. 公网部署：必须 HTTPS 与 Secure Cookie；数据隔离完成后默认开放注册，可按需设置 `REGISTRATION_OPEN=0` 关闭；首次管理员只允许本机 CLI 创建，禁止公网抢占。

8. 审计与日志：记录登录、注册、改密、重置、会话撤销与管理员操作；日志不含密码、会话 token 与模型密钥。

9. 测试开关：`AUTH_ENABLED=0` 仅限隔离测试环境，生产启动检测到即拒绝；备份与恢复后撤销全部会话。

10. 传输与浏览器安全：强制 HTTPS；会话 Cookie 使用 `HttpOnly` 与 `__Host-` 前缀；反向代理与应用双层限流。

11. 成本与滥用：用注册开关、登录限流和现有月度预算控制；本期不引入邮箱验证、CAPTCHA、2FA 或按账号配额。

***

## 11. 风险与权衡

| 风险 / 问题     | 说明                         | 应对                          |
| ----------- | -------------------------- | --------------------------- |
| 代码不能直接搬运    | DeepTutor 为 Python，Pi 为 TS | 复用思路、Skill、MCP，有状态工具用 TS 重写 |
| 掌握度 / 题库需自研 | BKT、抽题、记忆为确定性逻辑            | 算法复杂度可控，分阶段实现并单测            |
| 解题视频工作量大    | 涉及 TTS 与渲染管线               | 优先接外部 MCP，不早期自研             |
| 本地模型能力受限    | 小模型在复杂推理上较弱                | 关键任务可切换云端模型，混合使用            |
| 框架演进风险      | 依赖 Pi 与 MCP 生态             | 关注官方仓库活跃度，核心逻辑与框架解耦         |
| 公网滥用与模型成本   | 公开注册可能被刷号、刷 token，直接消耗 API 额度 | 生产默认关闭注册 + 登录限流 + 单用户/全局并发门限 + 现有月预算；发现异常可停用账号 |
| 未成年人合规      | 目标用户含高中生，公开收集个人信息有监护人同意要求 | 最小化收集；隐私政策与协议；无法落实监护人同意时只做家庭部署 |
| 单机运维风险      | 磁盘、内存、Docling 峰值导致服务不可用或数据丢失 | 资源余量、swap、磁盘/内存告警、每日备份与恢复演练 |
| SQLite 并发上限   | 多账号同时长任务写入可能锁等待          | WAL、`busy_timeout=5000`、短事务、单 Worker、单实例；规模增长后再评估 PostgreSQL |
| 多 Key 会话漂移 | 同一会话轮换不同 key 会复用旧 session，导致上下文跳变 | 会话固定 key；失败切换时删除旧 session 并从 DB 历史重建；`check-session-pinning.ts` 回归 |
| 并发与内存增长 | 多用户同时聊天可能打满 provider 额度；会话缓存长期无界 | 全局/单用户并发门限 + 排队超时；AgentSession LRU/TTL；周期清理运行时表 |

***

## 12. 验收标准（P0 MVP + 公网上线）

1. 扩展可被 Pi 自动发现并加载，无报错。

2. 可上传一份资料并完成一次带引用的 RAG 问答。

3. 可针对指定知识点生成题目并记录作答。

4. 答错的题目可自动进入错题本并持久化，重启后仍存在。

5. 学习者画像可在新会话中被读取并注入上下文。

6. 可通过浏览器访问 Vue3 前端，完成一次流式对话并看到引用来源。

7. 可注册/登录并保持登录态；未登录访问受保护页面自动跳转登录，退出后旧会话立即失效。

8. 两个账号的数据、文件、对话与后台事件互相不可见；管理员可建号、停用账号、重置密码，但读不到他人学习内容。

9. 现有 `default` 数据迁移后完整归属首个管理员；RAG 检索、媒体下载与 WebSocket 推送均按账号隔离。

10. 注册只需用户名、密码和可选手机号/邮箱，不发送验证码；关闭注册后新用户无法注册。

11. 公网部署通过 HTTPS、Secure Cookie 与每日备份检查；隐私政策、用户协议与联系方式可访问。

12. CSRF、bootstrap 本机限定、MCP 配置期确认与存量回填可通过 npm run auth:check 与 check-mcp.ts 验证。

13. Agent 循环具备工具步数上限 / 墙钟上限 / token 预算与 incomplete 人工接管点，可通过 check-resilience.ts 验证。

14. 检索外部调用有显式超时、重试与降级；quiz 与 analysis 后台任务均可被 watchdog 中止。

15. SSE 断线重发按 (learner_id, clientRequestId) 去重，可通过 check-sse-idempotency.ts 与 check-config-keys.ts 验证。

16. 同一会话并发生成返回 409 `CONVERSATION_BUSY`，且只保留一条用户消息；可通过 `check-conversation-lock.ts` 验证。

17. 单用户超过并发上限返回 429 `CHAT_BUSY`；全局满时排队，超时返回 429；可通过 `check-chat-gate.ts` 验证。

18. 配置两个以上 provider key 时，同一会话连续三轮固定同一 key；失败切换用 DB 历史重建 session；可通过 `check-session-pinning.ts` 验证。

19. AgentSession LRU/TTL、幂等表/答案缓存/已结束任务清理、SQLite `busy_timeout` 可通过 `check-multiuser.ts` 验证；生产 compose healthcheck 为 `healthy`。

***

## 附录：参考项目与来源

* Pi 官方文档：[https://pi.dev/docs/latest/extensions](https://pi.dev/docs/latest/extensions)

* DeepTutor：[https://github.com/HKUDS/DeepTutor](https://github.com/HKUDS/DeepTutor)

* StudyAlpha：[https://github.com/ShubhamMahajan880/studyAlpha-Ai-Agent](https://github.com/ShubhamMahajan880/studyAlpha-Ai-Agent)

* Open TutorAI：[https://github.com/Open-TutorAi/open-tutor-ai-CE](https://github.com/Open-TutorAi/open-tutor-ai-CE)

* OATutor：[https://github.com/CAHLR/OATutor](https://github.com/CAHLR/OATutor)

* edulab：[https://github.com/wy51ai/edulab](https://github.com/wy51ai/edulab)

* SuperAgent（当前为安全 SDK）：[https://github.com/superagent-ai/superagent](https://github.com/superagent-ai/superagent)

* DSH（DeepSeek Harness）：[https://dshai.org/](https://dshai.org/) ；官方介绍：[https://www.deepseek.com/harness/en/](https://www.deepseek.com/harness/en/)

## 附录 B：实现对齐清单（v0.36）

| 维度 | 实现文件或模块 | 与规划态的差异 |
| --- | --- | --- |
| 分层架构 | `server/src/**` 扁平模块 + 按角色隔离的 `AgentSession` + `server/agent-workspace/roles/<role>/` 角色目录 | 规划态为 `~/.pi/agent/extensions/edu-agent/` 扩展 + 多子智能体分层；实现为扁平模块 + 单层路由 |
| 技术选型 | `typebox@1.3.27`、`node:sqlite`、自研 `@modelcontextprotocol/sdk` 客户端、`text-embedding-v4`、`gte-rerank-v2`、Node.js 24 | TypeBox / better-sqlite3 / pi-mcp-adapter / pi-subagents / BGE / E5 / Cohere 等替换为清单所列实现 |
| 扩展目录 | `server/src/**`（rag/、learning/、auth/、chat/、mcp/、documents/、config.ts、pi.ts、store.ts）、`server/agent-workspace/roles/<role>/.pi/skills/`、`server/data/pi-agent/mcp.json` | 规划态 `edu-agent/src/hooks/`、`skills/`、扩展根 `mcp.json`；实现无 `src/hooks/`，`mcp.json` 生成到 `server/data/pi-agent/`，Skills 按角色分发 |
| Hooks | `server/src/pi.ts`、`server/src/agents/roles.ts`、`server/src/chat/handler.ts`、`server/src/config.ts` | 未注册 Pi 自定义 hook 扩展；四个规划态 hook 由等价实现替代（见 §6.4） |
| MCP | `server/src/mcp/`、`mcp_servers` 表、`defineTool` customTools、`server/scripts/migrate-mcp-confirmations.ts`、`server/src/security/guard.ts` | 非 Pi 原生；自研 SDK 客户端，工具名前缀 `mcp__<server>__<tool>`；配置期显式授权，未接入安全 SDK |
| 角色路由 | `server/src/agents/roles.ts`（角色目录）、`server/src/agents/router.ts`（规则 + LLM 路由） | 规划态 pi-subagents spawn 多子智能体；实现按角色加载提示词与工具，同一会话下各角色独立 AgentSession，spawn 未实现 |
| Router-Worker | `server/src/agents/router.ts`（7 条带权正则 + LLM 分类）、`server/src/tasks/queue.ts`（单 Worker 队列） | 双层 Router/Worker 运行时、可续子会话、append-only 会话日志、外部 Watchdog 均未实现；watchdog 用 AbortController 真正中止 |
| 数据模型 | `server/src/store.ts`、`mcp_servers` 表 | 移除 `INVITE` 实体与关系、`email_verified_at` / `totp_enabled` / `terms_accepted_at` 三列 |
| 配置项 | `server/src/config.ts`、`server/src/tasks/queue.ts`、`server/tsconfig.json` | 新增 `CSRF_ENABLED`、`AGENT_*`、`RAG_*`、`TASK_*`、`EVAL_*` 等（见 §6.16.9），默认值以上述文件为准 |
| 接口 | `/api/reviews/recognize`、`/api/reviews/{id}`、`/api/reviews/{id}/analyze`、`/api/reviews/compare`、`/api/governance/*` | `/api/exam/recognize` 与 `/api/exam/{id}/review` 更名 / 拆分；完整清单见 README「主要 API」与 `server/src/routes/governance.ts` |
| 页面 | 前端路由：`/`、`/plan`、`/chat`、`/documents`、`/governance`、`/quiz`、`/wrongbook`、`/mastery`、`/exam`、`/tasks`、`/review`、`/visualize`、`/my-model`、`/settings`、`/usage`、`/storage`、`/mcp`、`/admin`、`/account` | 课件页合并（`/courseware` 重定向到 `/visualize`）；隐私 / 协议页仅占位视图，正文 / 备案 / 联系方式待提供，登记为上线阻断 |
| 评测 | 评测脚本 + `EVAL_ENABLE_ADVANCED`、`ROUTE_LLM_MIN_CHARS` | 已实现 Hit@1/3/5、Recall@5、MRR、P50/P95、Precision@5、nDCG@5、Citation Precision@5；引用正确率答案级不可计算；四方案离线对比未实现；8 题小样本，缺失输出「不可计算」且退出码 0 |
| 有界自主 | `AGENT_MAX_TOOL_STEPS`、`AGENT_WALL_CLOCK_MS`、`AGENT_TOKEN_BUDGET`、`incomplete` 人工接管点 | 规划态无工具步数 / 墙钟 / token 上限；实现加入上限与接管点，`check-resilience.ts` 验证 |
| 可观测 | `TRACE_LOG` | 规划态为健康检查 + 外部 uptime；实现新增 `TRACE_LOG` 追踪开关 |
| 幂等 | `check-sse-idempotency.ts`、SSE `(learner_id, clientRequestId)` 去重 | 规划态未定义断线重发去重；实现按二元组去重，`check-config-keys.ts` 验证 |
| 多用户运行护栏 | `server/src/chat/lock.ts`、`gate.ts`、`session-cache.ts`、`key-selection.ts`、`server/src/maintenance.ts`、compose healthcheck / logging | 规划态无会话锁、并发门限、session 上限；实现加入同会话 409、单用户/全局 429、固定 key、LRU/TTL、`busy_timeout=5000` 与周期清理 |
| 多用户回归 | `check-multiuser.ts`、`check-session-pinning.ts`、`check-conversation-lock.ts`、`check-chat-gate.ts`、`npm run check:multiuser:all` | 规划态无并发/多 key 回归；实现覆盖固定 key、409、429、缓存淘汰、维护清理与排队 |
| 错误响应 | `MCP_CONFIRMATION_REQUIRED`；统一错误响应（不含堆栈 / 数据库细节） | 规划态未定义 MCP 确认错误码；实现返回 `MCP_CONFIRMATION_REQUIRED` 且错误响应不泄露细节 |
| RAG 数据治理 | `server/src/documents/clean.ts`、`quality.ts`、`dedupe.ts`、`persist.ts`、`server/src/governance/conflicts.ts`、`server/src/routes/governance.ts`、`web/src/views/GovernanceView.vue` | 规划态无清洗/质量门/冲突/版本/发布态；实现 chunk 级治理、发布前质量与高危冲突门、版本链、检索过滤和冲突感知引用 |
| 治理台展示与元数据推断 | `server/src/routes/governance.ts`、`server/src/documents/service.ts`、`web/src/views/GovernanceView.vue` | 质量事件关联文件名并中文化展示；上传/重解析从文件名与来源路径保守推断 `edition/authority_tier`，显式字段优先；无法识别仍按 3 |
| Milvus v3 | `server/src/rag/milvus.ts`、`server/src/rag/service.ts` | v1/v2 无治理字段；v3 增加 `grade/authority_tier/doc_version/role/governance_status/conflict_group/start_ms/end_ms`，默认只检索 `published` 且排除答案角色 |
| 治理自检 | `server/scripts/check-governance.ts`、`server/scripts/migrate-governance.ts`、`npm run check:governance` / `migrate:governance` | 规划态无治理数据迁移与自检；实现回填旧文档/切片并验证清洗、质量门、SimHash、v3 开关与冲突上下文 |
| 专注与番茄钟 | `server/src/learning/focus.ts`、`server/src/routes/focus.ts`、`server/src/store.ts`、`web/src/stores/focus.ts`、`FocusEntry.vue`、`FocusSheet.vue`、`FocusPanel.vue`、`server/scripts/check-focus.ts` | 规划态无专注/番茄钟；实现服务端权威计时、`idx_focus_active` 保证单活跃会话、跨窗口接管、休息循环、计划任务校验与用户确认、统计聚合；统计口径与 #8 的差异见 §6.18.5 |
| 工程护栏 | `CODING_STANDARDS.md`、`docs/agents/deploy.md`、`.github/workflows/ci.yml`、`.gitattributes` | 规划态无 review 规则 / CI / 发布手册；实现 4 条判断类规则、`tsc + web build + check:focus` 的 CI、发布与回滚流程；eslint/prettier 暂缓 |

> 本附录与正文冲突时，以本附录与当前代码为准；代码为最终事实基线。
