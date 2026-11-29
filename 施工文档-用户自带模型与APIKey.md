# 施工文档：用户自带 API Key 与自助选模型（2026-11-27）

## 0. 结论与范围

一句话：把现在的“实例级单例模型配置”改成“账号级模型配置”。每个账号用自己的 API Key、选自己的模型和参数，在「我的模型」页自助管理；管理员不再统一配 Key，也看不到别人的 Key。平台只保留部署级安全策略，以及一个默认关闭的兜底模型。

管理员职责边界：管理员只保留部署级开关（是否允许自带 Key、是否允许自定义端点、是否开兜底），不再代任何用户配 Key 或选模型；账号管理里只能看到“已配置/未配置”，看不到密钥内容。

本次做：

- 数据：新增 `account_model_settings`；`provider_keys` 增加 `user_id`、`crypto_version`、`updated_at`。
- 解析：`getSettings()` 改为按当前账号解析，新增 `getAccountSettings()`，优先级写死。
- 调用：`callLlm`、`testConnection`、Pi `ModelRuntime`、`AgentSession` 缓存全部按账号隔离。
- 接口：新增 `/api/me/model`、`/api/me/keys`、`/api/me/model/test`；`/api/model` 返回当前账号的生效模型。
- 前端：新增「我的模型」页、未配置引导、导航与用量页跳转改造。
- 安全：密钥加密绑定账号、自定义 Base URL 的 SSRF 防护、错误脱敏、审计与限流。
- 迁移：旧全局配置降级为平台兜底；旧 Key 归入 `__system__`；提供一键回滚开关。

本次不做：

- 不做团队/组织共享 Key 池，Key 永不跨账号复用。
- 不做按场景多模型路由（保留现有 `FAST_MODEL_ID` 机制）。
- 不做充值计费；预算只是本人估算上限与阻断。
- 不把 Embedding / Rerank / OCR 兜底 / TTS 切到用户 Key（这些是平台基础设施，见 4.9）。
- 不改认证体系（不引入 OAuth/LDAP）。
- 不做多实例运行时共享；仍假设单进程（现状 `pi.ts` 就是进程单例）。

## 1. 现状证据

| 编号 | 现状 | 证据 | 多账号后会怎样 |
| --- | --- | --- | --- |
| S1 | 模型设置只允许一行，所有账号共用一份 provider/model/baseUrl | `server/src/store.ts:202-215`（`id INTEGER PRIMARY KEY CHECK (id = 1)`）；`server/src/settings/store.ts:116` 固定 `WHERE id = 1` | 一个人改模型，所有人跟着变 |
| S2 | `provider_keys` 没有归属字段，列表/解析都是全库 | `store.ts:217-229`；`settings/store.ts:297-327`、`410-457` | A 保存的 Key 会被 B 的调用命中，等于替别人付费 |
| S3 | 设置路由全部要求 admin | `server/src/routes/settings.ts:23` `settings.use('*', requireAdmin)` | 普通用户无法自助配置 |
| S4 | 前端设置页仅管理员可见 | `web/src/components/SideNav.vue:73`；`web/src/router/index.ts:142-146` | 学生没有入口 |
| S5 | Pi 运行时是进程级单例 `runtimePromise` | `server/src/pi.ts:99`、`140-193` | 只能存在一种模型配置 |
| S6 | 所有 Key 写进同一个 `models.json`，环境变量名只有序号 | `pi.ts:156-170`（`EDUPI_RUNTIME_KEY_${index}`） | 后创建的运行时会覆盖别人的 `EDUPI_RUNTIME_KEY_0`，**跨账号用错 Key** |
| S7 | AgentSession 缓存键不含账号与配置 | `pi.ts:274` `${agentId}:${sessionId}:${candidate.providerId}` | 不同账号/不同模型共用同一缓存槽，上下文串线 |
| S8 | `resetPiRuntime()` 清空所有人的 runtime 与 session | `pi.ts:198-203` | 一个人改设置，全站会话被重置 |
| S9 | `callLlm` 每次读全局设置和全局 Key 池 | `server/src/learning/llm.ts:319-337` | 出题、复盘、路由、视觉全部串号 |
| S10 | 视觉能力判定与 OCR 兜底读全局设置 | `server/src/chat/handler.ts:256`、`532`；`server/src/media/service.ts:257-269` | A 没有视觉模型时，可能拿 B 的模型判定 |
| S11 | 月预算挂在全局设置上 | `server/src/usage/store.ts:175-186` | 一个人超预算影响全员统计 |
| S12 | 后台任务已带账号上下文（可复用） | `server/src/tasks/queue.ts:205-208` `runWithLearner({ learnerId, userId })` | 不需要额外改造，按账号解析即可生效 |
| S13 | 请求层已注入 learnerId/userId（可复用） | `server/src/auth/middleware.ts:147-152` | 作用域信息已经有了，只差消费方 |
| S14 | 密钥加密主密钥不绑定账号 | `server/src/settings/crypto.ts:8-23` | 密文被挪到别的账号仍可解，缺一层归属校验 |
| S15 | 首个管理员 `userId` 固定为 `default` | `server/src/auth/service.ts:298` | `default` 与“无请求上下文”重名，作用域会混淆 |

**结论**：S5–S8 是本次最大风险。现在只有一份配置，所以 `models.json`、`EDUPI_RUNTIME_KEY_0`、session key 都不会冲突；一旦多账号各配各的，这三处会直接串号。**必须先完成运行时隔离，再放开前端入口**，顺序不能反。

## 2. 目标与验收口径

### 2.1 必须达成

1. 用户 A 保存的 Key 只出现在 A 的解析结果里；所有 `FROM provider_keys` 查询都带 `user_id` 条件。
2. A 切换 provider/model/baseUrl/参数，只影响 A；B 的 AgentSession 不失效、不串线。
3. 未配置用户发起聊天返回 `409 MODEL_NOT_CONFIGURED`，且**不消耗平台 Key**（除非显式开启兜底）。
4. 管理员在账号管理里只能看到“已配置/未配置”，看不到任何用户 Key 的明文或掩码。
5. 同一进程内 A、B 并发聊天，上游收到的模型与 Authorization 各自正确（覆盖 S6 的环境变量覆盖问题）。
6. 预算超限只阻断本人（`402 BUDGET_EXCEEDED`），不影响他人。
7. 删除 Key 后下一次调用立即不再使用；冷却状态随之清理。
8. 兼容：`AUTH_ENABLED=0`、`default` 作用域、现有 `check-*.ts` 脚本保持旧行为。

### 2.2 非目标

- 不做组织/团队共享 Key、不做 Key 池轮询（现有单账号多 Key 轮询保留）。
- 不做按场景选不同模型（chat/quiz/review 仍用同一套设置 + 场景参数）。
- 不做计费账单、发票、充值；预算只是估算与上限。
- 不做用户级 Embedding 模型（向量库全局共享，维度/端点不一致会毁索引）。
- 不做前端国际化与移动端专项适配。

### 2.3 验收口径

- 自动：`npm run check:user-model` 全绿（12 条用例，见 7.1）。
- 手工：按 7.2 的 8 步走完，且管理员页面无用户 Key 痕迹。
- 静态：附录 C 的三条 grep 全部符合预期。

## 3. 总体设计

### 3.1 作用域模型

引入唯一哨兵 `SYSTEM_SCOPE = '__system__'`，表示“平台作用域”（管理员、脚本、兼容模式、兜底）。

```ts
// server/src/settings/store.ts
export const SYSTEM_SCOPE = '__system__';

function normalizeScope(userId?: string): string {
  if (!userModelAutonomyEnabled()) return SYSTEM_SCOPE;      // 一键回滚
  const id = (userId ?? currentUserId()).trim();
  if (!id || id === LEGACY_LEARNER) return SYSTEM_SCOPE;     // 无请求上下文 / 兼容模式
  return id;                                                  // 真实账号
}
```

解析优先级（写死，不允许隐式回退）：

| 账号状态 | 设置行 | Key 作用域 | `source` | 行为 |
| --- | --- | --- | --- | --- |
| 用户已保存过个人设置 | `account_model_settings/user_id` | 同一 `user_id` | `user` | 正常调用 |
| 管理员账号且未保存个人设置 | `__system__` | `__system__` | `platform` | 管理员始终可用；不受 `FALLBACK` 限制 |
| 未保存 + `PLATFORM_LLM_FALLBACK=1` + 平台行存在 | `__system__` | `__system__` | `platform` | 正常调用，页面提示“正在使用平台兜底” |
| 未保存 + 兜底关闭 | 无 | 无 | `none` | `409 MODEL_NOT_CONFIGURED`，引导配置 |
| `default` / 脚本 / `AUTH_ENABLED=0` | `__system__` | `__system__` | `platform` | 与改造前完全一致 |

说明：管理员那一行只解决“运维账号自己还能不能聊天”，不构成替普通用户兜底；普通用户是否能用平台 Key 只由 `PLATFORM_LLM_FALLBACK` 决定。

### 3.2 五条不变量

1. **Key 不跨作用域**：任何函数都不允许“当前用户没 Key 就借平台 Key”，除非 `PLATFORM_LLM_FALLBACK=1` 且走显式兜底路径。
2. **运行时与快照绑定**：一次对话内 provider/model/baseUrl/Key 取自同一份快照，中途改设置不影响进行中的请求。
3. **写只影响本人**：`update*` / `saveApiKey` / `deleteApiKey` 必须带作用域，跨作用域一律 404。
4. **未配置不静默**：没有可用配置时返回明确错误码，不降级到 env 的 `LLM_*` 做聊天。
5. **密钥三不入**：不入日志、不入错误消息、不入 API 响应；`last_error` 落库前必须脱敏。

### 3.3 数据流

```mermaid
flowchart TD
  A[浏览器 /api/chat] --> B[requireAuth<br/>ALS: userId / learnerId]
  B --> C[getAccountSettings userId]
  C -->|有个人行| D[user 设置 + user Key]
  C -->|无行 且 FALLBACK=1| E[__system__ 设置 + 平台 Key]
  C -->|无行 且 FALLBACK=0| F[409 MODEL_NOT_CONFIGURED]
  D --> G[Pi Runtime<br/>fp = hash(user + 配置 + Key 指纹)]
  E --> G
  G --> H[上游 LLM]
  H --> I[usage_records<br/>learner_id = userId]
```

## 4. 详细设计

### 4.1 数据模型

新表承担“一人一行”，旧 `model_settings` 保留为回滚备份，不再被运行时读取。

```sql
-- 账号级模型设置：一人一行
CREATE TABLE IF NOT EXISTS account_model_settings (
  user_id         TEXT PRIMARY KEY,
  provider        TEXT NOT NULL,
  model           TEXT NOT NULL,
  base_url        TEXT NOT NULL,
  reasoning       TEXT NOT NULL DEFAULT 'medium',
  temperature     REAL NOT NULL DEFAULT 0.5,
  top_p           REAL NOT NULL DEFAULT 0.95,
  max_tokens      INTEGER NOT NULL DEFAULT 8192,
  context_length  INTEGER NOT NULL DEFAULT 131072,
  scenario_params TEXT NOT NULL DEFAULT '{}',
  monthly_budget  REAL NOT NULL DEFAULT 0,
  updated_at      INTEGER NOT NULL
);

-- 密钥归属：旧库全部视为平台 Key
ALTER TABLE provider_keys ADD COLUMN user_id TEXT NOT NULL DEFAULT '__system__';
ALTER TABLE provider_keys ADD COLUMN crypto_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE provider_keys ADD COLUMN updated_at INTEGER;  -- 用于配置指纹与轮换
CREATE INDEX IF NOT EXISTS idx_provider_keys_owner
  ON provider_keys(user_id, provider, created_at);

-- 旧表保留：迁移时拷贝一份到 __system__，不删除
```

迁移脚本 `server/scripts/migrate-account-model.ts` 的行为：

1. `PRAGMA table_info` 判重，全部操作幂等。
2. `BEGIN IMMEDIATE`。
3. 建 `account_model_settings`。
4. 若表为空且 `model_settings` 存在，则插入 `__system__` 行（原样拷贝）。
5. 补 `provider_keys.user_id` / `crypto_version` / `updated_at`，`UPDATE ... SET user_id='__system__' WHERE user_id IS NULL OR user_id=''`，`UPDATE ... SET updated_at=created_at WHERE updated_at IS NULL`。
6. **重加密**：遍历所有 `crypto_version=1` 的 Key，解密后用 AAD `__system__|provider|key_id` 重新加密为 v2，避免旧密文被挪到其他账号仍可解。脚本必须能读到 `EDUPI_SETTINGS_SECRET` 且与运行环境一致。
7. 输出统计：平台设置 1 行、平台 Key N 条、账号 Key 0 条、重加密 M 条。
7. `COMMIT`。

`store.ts` 启动时也做一次轻量兜底（与仓库现有 `hasColumn` 风格一致）：建表、补列、表为空则拷贝 `__system__`。这样开发环境和测试脚本无需先跑迁移。

### 4.2 设置解析层

`server/src/settings/store.ts` 的职责从“读唯一一行”改为“按作用域读一行”。

```ts
export type SettingsSource = 'user' | 'platform' | 'none';

export interface ResolvedSettings extends ModelSettings {
  scope: string;        // 本次请求的账号作用域
  settingsScope: string; // 设置行实际归属（user 或 __system__）
  keyScope: string;      // 密钥来源作用域（通常等于 settingsScope）
  source: SettingsSource;
  configured: boolean;   // provider 不需要 Key，或该作用域存在可用 Key
}

export function getAccountSettings(userId?: string): ResolvedSettings;
export function getSettings(): ModelSettings; // 兼容签名，内部 = getAccountSettings()
export function getScenarioParams(scenario: string, userId?: string): ...;
export function updateModel(input: ModelInput, userId?: string): ModelSettings;
export function updateReasoning(reasoning: ReasoningLevel, userId?: string): ModelSettings;
export function updateGeneration(input: GenerationInput, userId?: string): ModelSettings;
```

实现要点：

- `getAccountSettings` 查 `account_model_settings WHERE user_id = ?`；命中则 `source='user'`（`__system__` 行为 `'platform'`）。
- 未命中且作用域不是 `__system__`、且（`PLATFORM_LLM_FALLBACK=1` **或当前登录账号是 admin**）时，读 `__system__` 行，返回 `source='platform'`、`settingsScope='__system__'`、`keyScope='__system__'`。管理员兜底不受开关限制，保证平台运维账号永远能进聊天；普通用户仍受开关控制。
- 仍未命中返回 `source='none'`、`configured=false`。
- 系统作用域保留旧行为：`account_model_settings['__system__']` 不存在时，按 `envProvider()` 或 OpenAI 默认模型自动建一行（等价旧 `getSettings()` 首次访问建行，`settings/store.ts:115-129`）；**只自动建系统行，用户行必须由本人保存时创建**。
- `configured` 在返回前算好：`findProvider(provider)?.requiresKey === false`，或 `countApiKeys(provider, keyScope) > 0`。这里只数行、不解密，避免一条损坏密文把整个设置读取拖成 500。冷却中的 Key 也算“已配置”，由 `callLlm` 的可用性检查给出“全部冷却”提示，不要误报成“未配置”。
- 第一版**不加缓存**：一次请求里 `getSettings()` 调用 4–5 次，SQLite 单行查询成本可忽略；避免写后失效的坑。性能不够再加 5 秒 TTL。
- 设置行里的 Provider 已下线或改名时，`getAccountSettings` 按 `source='none'`、`configured=false` 处理并打一条 warn，不能让聊天直接抛 500；前端引导重新选择。
- admin 兜底只在“省略 userId”的请求链路里生效（看 `currentRole()`）；显式传 `userId` 的内部调用不应用，避免把管理员身份带进别人的作用域。
- `updateModel` 写 `ON CONFLICT(user_id) DO UPDATE`；用户首次保存时，若 `__system__` 行存在则以其为模板补齐默认值，否则用 `store.ts` 的静态默认。
- `update*` 末尾调用 `resetPiRuntime(targetScope)`（按作用域，不再全量）。

**改动面**：`getSettings()` 语义变化后，`llm.ts`、`pi.ts`、`chat/handler.ts`、`media/service.ts`、`voice.ts` 无需改调用签名即可拿到当前账号设置；但所有**管理端**调用必须显式传 `SYSTEM_SCOPE`，否则会读到管理员个人配置。

策略开关放在 `server/src/config.ts`，统一导出 `userModelAutonomyEnabled()`、`platformFallbackEnabled()`、`allowCustomBaseUrl()`、`allowedModelHosts()`、`allowLocalModel()`，避免各模块直接读 `process.env` 造成口径漂移。

### 4.3 密钥归属与加密

函数签名统一加作用域，默认取当前账号：

```ts
export function listApiKeys(providerId: string, scope?: string): ApiKeyInfo[];
export function saveApiKey(input: {
  scope?: string; provider: string; label: string; apiKey: string;
  model?: string; baseUrl?: string; // 首次接入时用于连通性测试
}): ApiKeyInfo;
export function updateApiKey(
  keyId: string,
  patch: { label: string; apiKey?: string; model?: string; baseUrl?: string },
  scope?: string,
): ApiKeyInfo;
export function deleteApiKey(keyId: string, scope?: string): void;
export function resolveApiKeys(
  providerId: string,
  options: { scope?: string; keyId?: string } = {},
): ResolvedKey[];
export function keyAvailabilityMessage(providerId: string, scope?: string): string;
export function countApiKeys(providerId: string, scope?: string): number; // 只数行，不解密
```

`ResolvedKey` 需增加 `updatedAt: number` 与 `hint: string`（来自 `provider_keys.updated_at` / `hint`，旧行回退 `created_at`），供 4.5 的运行时指纹使用。`countApiKeys('env', '__system__')` 要把进程 env 的 `LLM_API_KEY` 也算 1 条；用户作用域永远不把 env Key 计入。

内部调用 `keyAvailabilityMessage(provider, scope)` 必须显式传 `settings.keyScope`，不能依赖“默认当前账号”；否则平台兜底时会误报“尚未配置 Key”。

规则：

1. 所有 SQL 必须 `WHERE user_id = ? AND provider = ?`；`options.keyId` 也要校验归属，不属于本作用域按 404 处理（不要 403，避免枚举）。
2. `__system__` 作用域可展示 `env` 占位（`LLM_API_KEY`）；用户作用域永远不出现 `env` 行。
3. 保存流程：校验 Base URL → 用待保存 Key 做一次最小 `testConnection` → 成功才加密入库；失败返回 422，不落库。先 `randomUUID()` 生成 `key_id`，再以 `scope|provider|key_id` 作为 AAD 加密。更新密钥值时同理，先测试再写。
4. 每个用户每 Provider 最多 5 条 Key，总数最多 20 条（`USER_KEY_MAX_PER_PROVIDER` 可调）；超出 400。
5. 插库/更新时写 `crypto_version=2`、`updated_at=Date.now()`；更新时若 `apiKey` 为空则只改标签，不动密文与 `updated_at`。
6. 删除 Key 后必须 `resetPiRuntime(scope)`，否则运行中的 runtime 仍持有旧 Key 的环境变量。
7. `last_error` 落库前过 `sanitizeSecret()`：把 `sk-***`、`Bearer ***`、`api_key=***` 形态统一替换成 `***`。
8. 删除用户的维护任务同时清理其 `provider_keys` 与 `account_model_settings`，避免孤儿行。

**加密升级（v2）**：

```
v2.<iv b64url>.<tag b64url>.<cipher b64url>
AAD = `${scope}\0${provider}\0${keyId}`
```

```ts
export function encryptSecret(plain: string, aad: string): string;
export function decryptSecret(payload: string, aad?: string): string;
```

- 新写入一律 v2；`crypto_version=2`。
- 读取兼容 v1（无 AAD 的三段式），成功使用后顺手重新加密升级（懒迁移）。
- AAD 不匹配时解密失败 → 提示“密钥归属校验失败，请重新保存”，不泄露细节。
- **派生材料修正**：现在 `deriveKey()` 把 `hostname()` 和 `userInfo().username` 混进主密钥（`crypto.ts:8-11`）。容器重建后 hostname 变化，所有 Key 直接解不开。v2 起改为“只从 `EDUPI_SETTINGS_SECRET` 派生（固定 salt）”；仅当该变量为空（本地开发）才回退机器组合并打印一次警告。生产部署必须显式配置该变量。
- 迁移脚本必须在**当前运行实例同一环境**里执行（同一容器/同一 hostname），否则旧 v1 密文无法解密；无法满足时接受“用户重新填 Key”，不要伪造迁移成功。
- `EDUPI_SETTINGS_SECRET` 机制不变；文档注明“更换密钥需重新保存”（沿用现有行为）。

### 4.4 LLM 调用层

`server/src/learning/llm.ts`：

```ts
export interface LlmCallOptions {
  // ...现有字段
  scope?: string; // 新增：默认当前账号
}
```

`callLlm` 执行顺序改为：

1. `const settings = getAccountSettings(options.scope)`。
2. `settings.configured === false` → 抛 `ModelNotConfiguredError`（409）。
3. `assertWithinBudget(settings.scope)` → 超限抛 `BudgetExceededError`（402）。
4. provider/model/baseUrl/参数全部取自 `settings`（`options` 的显式覆盖仍允许，但必须落在同一作用域内）；自定义 `baseUrl` 在这里再 `await assertSafeBaseUrl()` 一次。
5. `resolveApiKeys(providerId, { scope: settings.keyScope, keyId: options.keyId })`。
6. 其余重试、冷却、用量记录逻辑不变；`recordUsage` 已按 ALS 的 `learner_id` 入库（`usage/store.ts:60-89`）。

`testConnection` 增加 `scope?` 参数，默认当前账号；`apiKey` 显式传入时视作“待保存密钥”，不查库。**当 `provider` + `model` + `apiKey` 都显式给出时，不要求该账号已有设置行**（首次接入的人一定还没有设置），只用传入值 + Provider 目录默认值完成测试。

错误类型集中到 `server/src/settings/errors.ts`，避免各路由自己拼字符串：

| 类 | HTTP | code | 触发 |
| --- | --- | --- | --- |
| `ModelNotConfiguredError` | 409 | `MODEL_NOT_CONFIGURED` | 作用域无设置/无 Key |
| `BudgetExceededError` | 402 | `BUDGET_EXCEEDED` | 本月估算费用 ≥ 预算 |
| `ModelKeyNotFoundError` | 404 | `KEY_NOT_FOUND` | Key 不存在或不属于本作用域 |
| `FeatureDisabledError` | 409 | `FEATURE_DISABLED` | `USER_MODEL_AUTONOMY=0` 时访问 `/api/me/*` |
| `UnsafeBaseUrlError` | 400 | `UNSAFE_BASE_URL` | 自定义端点不合规 |
| `ModelTestFailedError` | 422 | `MODEL_TEST_FAILED` | 连通性测试失败 |

预算校验放在 `usage/store.ts`（避免 `settings -> usage -> settings` 循环依赖）：

```ts
export function assertWithinBudget(scope: string): void {
  if (scope === SYSTEM_SCOPE) return;              // 平台不自我阻断
  const settings = getAccountSettings(scope);
  if (settings.monthlyBudget <= 0) return;
  const monthStart = startOfMonth();
  const cost = db.prepare(
    'SELECT COALESCE(SUM(cost),0) AS c FROM usage_records WHERE learner_id = ? AND created_at >= ?'
  ).get(scope, monthStart) as { c: number };
  if (cost.c >= settings.monthlyBudget) throw new BudgetExceededError(settings.monthlyBudget, cost.c);
}
```

`usageSummary` 的预算展示改为按传入的 `learnerId` 取对应账号设置；管理员看全量（`learnerId=undefined`）时预算字段返回 `null`，不拿管理员自己的预算冒充平台预算。注意 `source='platform'` 时预算来自平台行，含义是“平台兜底的总额度”，前端要标注成平台限额，不要写成“你的预算”。

### 4.5 Pi 运行时隔离（核心）

`server/src/pi.ts` 从“一个 Promise”改为“按配置指纹缓存的一组 Runtime”。

#### 4.5.1 快照与指纹

```ts
interface ConfigSnapshot {
  scope: string;          // 账号作用域
  settings: ResolvedSettings;
  provider: ProviderDef;
  keys: ResolvedKey[];    // 已过滤冷却
  fingerprint: string;    // 12 位 hex
}

function configFingerprint(scope: string, s: ResolvedSettings, keys: ResolvedKey[]): string {
  const material = [
    scope,
    s.provider, s.model, s.baseUrl,
    String(s.contextLength), String(s.updatedAt),
    ...keys.map((k) => `${k.key_id}:${k.label}:${k.hint}:${k.updatedAt}`),
  ].join('|');
  return createHash('sha256').update(material).digest('hex').slice(0, 12);
}
```

注意：指纹材料里**不放明文 Key**，用 `key_id + label + masked hint + updated_at` 就足够在“换 Key/改 Key/改标签”时触发轮换；任何一次 Key 写入都更新 `updated_at`。`settings.updatedAt` 覆盖模型/参数变更。

#### 4.5.2 每个指纹独立文件

```ts
const modelsPath = join(agentDir, `models-${fp}.json`);
const authPath   = join(agentDir, `auth-${fp}.json`);
await writeFile(modelsPath, JSON.stringify({ providers }, null, 2), { mode: 0o600 });
```

环境变量名必须带指纹，**禁止再出现 `EDUPI_RUNTIME_KEY_0` 这种序号命名**：

```ts
const envName = `EDUPI_RT_${fp}_KEY_${index}`;
process.env[envName] = key.apiKey;
providers[`edupi_${index}`] = { ..., apiKey: `$${envName}` };
```

这是 S6 的直接修复：两个用户各自持有 `EDUPI_RT_<fpA>_KEY_0` 与 `EDUPI_RT_<fpB>_KEY_0`，互不覆盖。

#### 4.5.3 缓存与失效

```ts
const runtimes = new Map<string, { bundle: Promise<RuntimeBundle>; lastUsedAt: number }>();
const RUNTIME_MAX = 50;        // AGENT_RUNTIME_MAX
const RUNTIME_TTL_MIN = 30;    // AGENT_RUNTIME_TTL_MIN
```

- 同一 `fp` 并发首次创建用 Promise 去重，避免同时写同一个 `models-*.json`；创建失败必须删除该 map 条目并清理半成品文件，避免缓存一个 rejected Promise。
- 超过 `RUNTIME_MAX` 按 LRU 淘汰：删除该 fp 的 env 变量、`models-*.json`、`auth-*.json`，并清掉该 fp 的 AgentSession。
- 每 5 分钟扫一次空闲超 TTL 的 runtime，同上清理。
- 进程启动时清理 `data/pi-agent/` 下 24 小时未访问的 `models-*.json` / `auth-*.json`。
- `resetPiRuntime(scope?: string)`：
  - 传 scope：只删该作用域的 runtime、session、`conversationKeys`、env；写设置后调用。
  - 不传：全量清空，仅用于测试/停机。

#### 4.5.4 Session 与对话固定 Key

`getSession` / `replaySession` 的签名也要加 `snapshot`，内部不再调用 `getSettings()` 或 `getRuntime()`；`registry.find(candidate.providerId, snapshot.settings.model)` 用快照模型，避免缓存命中时用了错误的模型 ID。

缓存键改为四段，缺一不可：

```ts
const sessionKey = `${scope}:${fp}:${agentId}:${sessionId}:${candidate.providerId}`;
const conversationKey = `${scope}:${agentId}:${sessionId}`;
```

`citationSinks` 沿用 `sessionKey`。`candidateCursor` 从全局变量改为 `Map<scope, number>`，否则 A 的轮询游标会影响 B。

`dropConversationSessions(scope, conversationId)` 同步按前缀删；调用点有两处，都要补 scope：`chat/handler.ts:277`（重新生成）与 `routes/conversations.ts:100`（删除会话）。`resetPiRuntime` 的 5 个管理端调用点（`routes/settings.ts:79/91/114/148/171`）全部传 `SYSTEM_SCOPE`。

#### 4.5.5 `chat()` 主流程

```ts
const snapshot = buildSnapshot(currentUserId());   // 一次取设置 + Key + 指纹
const { candidates } = await getRuntime(snapshot);
const available = candidates.filter((c) => !keyIsCooling(c.keyId));
```

后续所有 `buildModelEntry`、`replaySession`、`recordUsage` 都用 `snapshot.settings`，不再二次读全局。这样一次回答里模型不会“说换就换”。`buildSnapshot` 里对用户自填的 `baseUrl` 再跑一次 `assertSafeBaseUrl`（DNS 可能变化），失败直接 400，不进入上游调用。

`getModelInfo()` 改为返回当前账号的生效信息：

```ts
{
  provider, providerName, model, baseUrl, reasoning,
  source: 'user' | 'platform' | 'none',
  configured, keyCount, vision, image_mode,
  policy: { allowCustomBaseUrl, platformFallback, autonomy }
}
```

### 4.6 路由与权限

全局已挂 `requireAuth` 与 `csrfGuard`（`server/src/index.ts:53-54`），新路由不需要也不能再挂 `requireAdmin`。

新增 `server/src/routes/me.ts`，挂载 `app.route('/api/me', meRoutes)`：

| 方法 | 路径 | 作用 | 主要错误 |
| --- | --- | --- | --- |
| GET | `/api/me/model` | 当前账号生效设置 + provider 目录 + 策略 | — |
| PUT | `/api/me/model` | 保存 provider/model/baseUrl/contextLength | 400 / 422 |
| PUT | `/api/me/reasoning` | 思考强度 | 400 |
| PUT | `/api/me/generation` | 温度、Top P、maxTokens、上下文、场景参数、月预算 | 400 |
| GET | `/api/me/keys?provider=` | 本人该 Provider 的 Key 列表（仅掩码） | 400 |
| PUT | `/api/me/keys` | `action=save/update/delete` | 400/404/422/429 |
| POST | `/api/me/model/test` | 连通性测试 | 422/429 |
| GET | `/api/me/onboarding` | 是否已配置、是否有 Key、推荐 Provider | — |

两条前置规则：

1. `USER_MODEL_AUTONOMY=0` 时，`/api/me/*` 的写接口一律返回 `409 FEATURE_DISABLED`，避免“功能关了但用户写入被映射到平台作用域”这种静默串写；前端同时隐藏入口。
2. 用户作用域禁止选择 `provider=env`（环境变量虚拟 Provider）。`listProvidersForUser()` 过滤 `provider.env`；`updateModel` / `saveApiKey` / `test` 在非 `SYSTEM_SCOPE` 下收到 `env` 直接 400。否则用户 Key 会被发到平台 env 的端点。

`server/src/routes/settings.ts` 保留给管理员，但全部显式传 `SYSTEM_SCOPE`：

- 页面标题改为「平台兜底（可选）」，说明“仅当 `PLATFORM_LLM_FALLBACK=1` 时供未配置用户使用”。
- `listApiKeys` 固定 `__system__`，管理员看不到任何用户 Key。
- `save/update/delete` 同理，只能操作平台 Key。
- `/api/settings/test` 传 `SYSTEM_SCOPE`。

`/api/model`（`index.ts:119-125`）改为返回当前账号信息；前端启动探测不再显示别人的模型。

`/api/admin/users` 增加两个布尔字段（只读）：`model_configured`、`has_key`，用于运营排查“谁还没配”，不下发掩码。

### 4.7 未配置态与首启引导

后端：

- `handleChat` 在建立 SSE 之前做前置检查：

```ts
const resolved = getAccountSettings();
if (!resolved.configured) {
  return c.json({
    code: 'MODEL_NOT_CONFIGURED',
    error: '尚未配置模型',
    message: '请先在「我的模型」添加自己的 API Key 并选择模型',
    action: '/my-model',
  }, 409);
}
```

前置检查必须早于 `routeMessage`（路由也要调模型），否则会先报 502。`handleChat` 尾部 catch（`chat/handler.ts:413-417`）也要把 `ModelNotConfiguredError` / `BudgetExceededError` 映射成 409/402，防止“前置检查通过后用户刚好删了 Key”变成 502。

- 后台任务遇到 `MODEL_NOT_CONFIGURED` / `BUDGET_EXCEEDED` 标记为不可重试，直接 `failed`，避免 3 次退避白跑。
- OCR / 视觉：当前账号没有视觉模型时返回 422，文案指向「我的模型」，不静默借平台。

前端：

- `ChatView.vue` 捕获 409（`error.response.data.code`），弹出“去配置模型”对话框并跳 `/my-model?from=chat`；输入框置灰。
- `HomeView.vue` 在 `configured=false` 时把首屏卡片换成“三步接入自己的模型”。
- `App.vue` 顶栏模型标签：未配置显示“未配置模型”，点击进 `/my-model`。
- 注册成功后跳 `/my-model?onboarding=1`。

### 4.8 自定义 Base URL 的安全边界

用户能填 Base URL，服务端就等于一个可被驱动的出站请求器，必须默认关闭、开启后强校验。

策略开关（env）：

| 变量 | 默认 | 含义 |
| --- | --- | --- |
| `USER_MODEL_AUTONOMY` | `1` | 总开关；`0` 时全部回落到平台作用域（旧行为） |
| `PLATFORM_LLM_FALLBACK` | `0` | 未配置用户是否可用平台 Key |
| `ALLOW_CUSTOM_BASE_URL` | `0` | 是否允许用户填自定义端点 |
| `ALLOWED_MODEL_HOSTS` | 空 | 允许的域名白名单，逗号分隔，支持 `*.example.com` |
| `ALLOW_LOCAL_MODEL` | `0` | 仅测试/单机允许 `localhost` 与私网 |
| `AGENT_RUNTIME_MAX` | `50` | 进程内最多缓存多少个配置指纹的 runtime |
| `AGENT_RUNTIME_TTL_MIN` | `30` | 空闲 runtime 的回收分钟数 |

`server/src/settings/url-guard.ts`：

1. 只允许 `https:`；`http:` 仅当 `ALLOW_LOCAL_MODEL=1` 且 host 为 loopback。
2. 拒绝 userinfo（`user:pass@`）、非 443 端口（白名单除外）、IP 直连字面量。
3. `dns.lookup(host, { all: true })` 解析全部 A/AAAA，拒绝：`127/8`、`10/8`、`172.16/12`、`192.168/16`、`169.254/16`（含云元数据 `169.254.169.254`）、`::1`、`fc00::/7`、`fe80::/10`、组播。
4. 若配置 `ALLOWED_MODEL_HOSTS`，host 必须命中。
5. `safeFetch`：`redirect: 'manual'`（3xx 直接失败）、15s 超时、响应体上限 4MB、只接受 JSON。
6. DNS rebinding：优先用 undici `Agent({ connect: { lookup } })` 在连接时二次校验；若类型层不支持，退化为“每次请求前重新解析”，并在代码注释标注残余风险。
7. 保存时校验一次，**每次调用前再校验一次**（DNS 可能变）。
8. `ALLOW_CUSTOM_BASE_URL=0` 时，只允许内置 Provider 的官方 `baseUrl`：`updateModel` 收到与目录不一致的地址直接 400；**读取已有自定义地址时也要校验**，开关关掉后旧的自定义端点立即不可用（提示重新选择），不能靠“之前存过”绕过策略。
9. 内置 Provider 的官方地址视为可信，不做 DNS 私网拦截；只有用户自填地址走完整校验。

限流（`server/src/settings/rate-limit.ts`，进程内滑窗）：

| 动作 | 限制 |
| --- | --- |
| 连通性测试 | 10 次/分钟/账号 |
| Key 保存/更新 | 20 次/小时/账号 |
| 模型设置写入 | 30 次/小时/账号 |

审计（复用 `auth_events`，`detail` 不含密钥）：

- `model_key_saved` / `model_key_deleted` / `model_changed` / `model_test_failed`
- 记录 `provider`、`key_id`（非密钥）、`model`、`source`

### 4.9 平台基础设施密钥边界

| 能力 | 现在 | 改造后 | 原因 |
| --- | --- | --- | --- |
| 聊天 / 出题 / 复盘 / 课件 / 路由 | 全局设置 | 用户作用域 | 本次目标 |
| 视觉问答 / OCR 兜底 | 全局设置 | 用户作用域（无视觉模型则 422） | 与聊天一致 |
| Embedding（`rag/embedding.ts:45-48`） | env `LLM_*` | **不变** | 向量库全局共享，换模型/维度会毁索引 |
| Rerank（`rag/rerank.ts:14-16`） | env `LLM_*` | **不变** | 同上，且属于检索基础设施 |
| TTS（`TTS_*`） | env | **不变** | 平台能力，不向用户计费 |
| MCP | 全局 | **不变** | 本次不涉及 |

文档与前端文案要明确写：**“资料库检索使用的向量模型由平台统一提供，不消耗你的 Key。”** 避免用户误解。OCR 兜底调用 `callLlm` 时要显式传 `scope: settings.scope`，否则平台兜底场景会又回到错误的默认作用域。

### 4.10 前端改造

| 文件 | 改动 |
| --- | --- |
| `web/src/api/data.ts` | 新增 `meModel / updateMeModel / updateMeReasoning / updateMeGeneration / meKeys / saveMeKey / deleteMeKey / testMeConnection`；类型 `AccountModelInfo`、`ModelPolicy` |
| `web/src/views/MyModelView.vue`（新增） | 状态卡（当前模型/来源/已配置）、Provider 与模型、Base URL、Key 表、生成参数、预算、测试按钮、保存 |
| `web/src/components/settings/ModelPanel.vue` 等（新增） | 从 `SettingsView.vue` 抽出模型、Key、参数三块，props 接收 `scope`（`'user'` 或 `'system'`）与 API 适配器 |
| `web/src/views/SettingsView.vue` | 改为「平台兜底」页，复用抽出组件，`scope='system'`，顶部加说明条 |
| `web/src/router/index.ts` | 新增 `/my-model`（无 `adminOnly`）；`/settings` 元信息改为平台兜底 |
| `web/src/components/SideNav.vue` | 系统组新增「我的模型」；「模型设置」改名「平台兜底」保留 `adminOnly`；`policy.autonomy=false` 时隐藏「我的模型」 |
| `web/src/views/AccountView.vue` | 增加“模型与密钥”状态行，链接到 `/my-model` |
| `web/src/views/UsageView.vue` | 预算链接 `/settings` 改 `/my-model`（第 283 行） |
| `web/src/App.vue` | 模型标签按 `configured` 展示；未配置时**清空旧标签**并显示“未配置模型”，可点击进 `/my-model`。否则切换账号后会残留上一个账号的模型名 |
| `web/src/views/ChatView.vue` | 409 处理与输入禁用（第 386-391 行附近已有 `api.model()` 探测） |

「我的模型」页信息架构（从上到下）：

1. **状态条**：当前模型 / 来源（我的配置、平台兜底、未配置）/ 本月估算费用。
2. **Provider 与模型**：内置卡片 + 自定义端点（仅策略允许时显示）；模型下拉，自定义端点时允许手填模型 ID。
3. **API Key**：表格（标签、掩码、状态、最近使用、冷却剩余）+ 新增/更新/删除；保存前强制测试。
4. **生成参数**：思考强度、温度、Top P、max_tokens、上下文、场景参数（默认折叠）。
5. **预算**：月上限（USD，0=不限），旁边注明“按公开单价估算，不是账单”。
6. **底部**：保存、恢复平台模板（若有）。

交互约束：

- Key 输入框永远不回填明文；编辑时留空表示只改标签。
- 保存成功 `ElMessage` 提示“已保存，下一次对话生效”。
- 402/409/422 分别给出可操作文案，不显示上游原始报错里的 Key。

### 4.11 后台任务、并发与配额

- `tasks/queue.ts` 已用 `runWithLearner` 注入 `learnerId/userId`（205-208），无需改；只需把 `MODEL_NOT_CONFIGURED`、`BUDGET_EXCEEDED` 归为不可重试。
- `chatGate` 单用户并发（`AGENT_MAX_CONCURRENT_PER_USER`）不变。
- 新增 `AGENT_SESSION_PER_USER`（默认 20）：`SessionCache` 在 `set` 时按 `scope` 计数，超限淘汰该账号最旧会话，避免一个用户挤掉全站缓存。
- `AGENT_RUNTIME_MAX`（默认 50）保护内存；每个 runtime 只对应一份 `models-*.json`。
- 长任务运行期间用户改设置：任务用的是运行时快照，允许跑完；下一次任务用新配置。`resetPiRuntime(scope)` 也不打断进行中的回答，只让下一次请求重建。

### 4.12 兼容与旧数据

| 旧对象 | 处理 | 结果 |
| --- | --- | --- |
| `model_settings` 唯一行 | 迁移拷贝到 `account_model_settings['__system__']` | 管理员/脚本/兜底继续可用 |
| `provider_keys` 旧行 | `user_id='__system__'` | 成为平台 Key，普通用户不可见 |
| `default` 账号 | 映射到 `SYSTEM_SCOPE` | 单机模式、`check-*.ts` 行为不变 |
| `/api/settings/*` | 保留，仅管理员，操作平台作用域 | 旧管理页可继续用 |
| 旧前端（未更新） | 普通用户看不到设置入口，调用返回 403 | 上线顺序见 6.3 |
| 已登录会话 | 重启后内存缓存自然清空 | 无需迁移 |

`bootstrapAdmin` 的 `userId: 'default'`（`auth/service.ts:298`）建议改为 `randomUUID()`，让 `default` 只代表“无账号上下文”。旧实例已创建的 `default` 管理员不迁移，继续按平台作用域使用；需要个人配置时新建普通账号即可。

## 5. 施工任务表

> **施工进度（2026-11-27）**：T1–T10 代码、文档与环境模板已完成。已验证：后端 `tsc --noEmit`、前端 `vue-tsc`/`npm run build`；`check-account-model`、`check-user-model`、`check-user-model:http`、`check-multiuser`、`check-session-pinning`、`check-chat-gate` 全绿。HTTP 级联调已覆盖真实认证、A/B 各自 Authorization、未配置 409、Key 掩码与隔离、管理端不泄漏、SSRF 400、11 次测试 429；`/my-model` 与 `/chat` 在 375px CSS 宽度下无横向溢出，未配置门禁与键盘发送拦截已修复。待人工完成：真实手机/桌面浏览器视觉复核、生产库迁移 dry-run 与灰度观察。T6 的 `bootstrapAdmin` UUID 改造未做（新实例可后续处理，旧 `default` 继续按平台作用域）。
>
> **生产部署记录（2026-11-27 00:04）**：`8.148.185.212:3000` 已更新，容器 `healthy`；迁移前 SQLite 已备份，`migrate:account-model` 已执行（settings copied=true）。当前 `.env` 暂设 `PLATFORM_LLM_FALLBACK=1`，先保证存量账号聊天不中断；验证后再切 0。
>
> **生产部署记录（2026-11-28 01:00）**：按“预设太旧”的反馈，「我的模型」改为模型 ID 自由输入（`el-autocomplete`，内置列表仅作快捷建议），接口地址改为始终展示、可直接编辑，并新增 `.field-hint` 说明；`allowCustomBaseUrl=false` 时保存/测试强制回退官方地址。后端任意模型 ID + 自定义 Base URL 保存已用 HTTP 实测通过。生产 `.env` 追加 `ALLOW_CUSTOM_BASE_URL=1`，重建镜像并 `up -d` 重建容器；`/health`、首页、公开站点均 200，容器 `healthy`。前端 `vue-tsc` 与 `npm run build` 通过。
> **UI 修复（2026-11-28 01:15）**：移除「当前生效」卡片左侧黄色状态边；接入 `.page narrow` 统一页面边距；修正面板标题继承全局 `.panel-head` 的 `space-between` 与内边距导致图标/标题错位；窄屏状态区改为换行；生成参数输入框撑满网格，760px 下场景行改两列。1200/760/375 复测无横向溢出，长 Provider 名称不挤掉状态区。最新资源 `assets/index-C_JEtatT.js`、`assets/MyModelView-CM1cCAYg.js`。
> 生产 `.env` 备份：`/opt/edu-agent/server/.env.bak.20261128-005445`。

> 顺序：T1 → T2 → T3 → T4 → T5 → T6 →（T9 可与 T6 并行）→ T7 → T8 → T10。T5 未完成前不得合并前端入口。

### T1 数据层与迁移（0.5 人日）

- 文件：`server/src/store.ts`、`server/scripts/migrate-account-model.ts`、`package.json`。
- 步骤：
  1. 建 `account_model_settings`，补 `provider_keys` 三列（`user_id` / `crypto_version` / `updated_at`）与索引。
  2. 启动兜底：表空则从 `model_settings` 拷贝 `__system__`。
  3. 写幂等迁移脚本，支持 `--dry-run` 打印统计，并把 v1 密文重加密为 v2。
  4. 清理孤儿：维护任务删除无对应用户的账号设置与 Key。
- 验收：
  - 旧库（含 `model_settings` 一行、3 条 Key）迁移后：`__system__` 1 行、Key 全部 `__system__`、无 NULL。
  - 新库启动不报错；重复执行脚本行数不变。

### T2 设置解析层（1 人日）

- 文件：`server/src/settings/store.ts`、`server/src/settings/providers.ts`、`server/src/config.ts`。
- 步骤：
  1. 加 `SYSTEM_SCOPE`、`normalizeScope`、`ResolvedSettings`。
  2. 在 `config.ts` 加 5 个策略读取函数，统一口径。
  3. 改写 `getSettings/updateModel/updateReasoning/updateGeneration/getScenarioParams`。
  4. 所有管理端调用补 `SYSTEM_SCOPE`。
  5. `update*` 按作用域 `resetPiRuntime`（T5 完成后生效）。
- 验收：
  - `runWithLearner({learnerId:'A'})` 与 `'B'` 各自读到自己的行；`default` 读 `__system__`。
  - 用户未配置且兜底关闭时 `configured=false`。

### T3 密钥归属与加密（1 人日）

- 文件：`server/src/settings/store.ts`、`server/src/settings/crypto.ts`、`server/src/settings/errors.ts`。
- 步骤：
  1. 所有 Key 函数加 scope 与归属校验。
  2. 加密 v2 + AAD；v1 兼容与懒升级；迁移脚本全量重加密。
  3. 派生材料改为仅依赖 `EDUPI_SETTINGS_SECRET`（缺失才回退机器组合）。
  4. 写入时更新 `updated_at`（供运行时指纹轮换），删除时重置该作用域运行时。
  5. 脱敏、条数上限、错误类。
- 验收：
  - A 的 `keyId` 在 B 作用域下 `getKeySecret` 抛 404。
  - DB 中 `encrypted_key` 以 `v2.` 开头；换 user 解密失败。
  - `last_error` 中不出现 `sk-` 原文。

### T4 LLM 调用与预算（0.5 人日）

- 文件：`server/src/learning/llm.ts`、`server/src/usage/store.ts`。
- 步骤：
  1. `callLlm` 走 `getAccountSettings` + `assertWithinBudget`。
  2. `testConnection` 加 scope。
  3. 用量统计预算按账号取。
- 验收：
  - 未配置调用抛 409；预算 1 USD、已花 1.2 USD 时抛 402；B 不受影响。

### T5 Pi 运行时隔离（2 人日，关键路径）

- 文件：`server/src/pi.ts`、`server/src/config.ts`、`server/src/chat/session-cache.ts`、`server/src/chat/key-selection.ts`。
- 步骤：
  1. 快照 + 指纹 + 每指纹 `models-*.json` / `auth-*.json`。
  2. 环境变量名带指纹。
  3. session/conversation/citation 键加 scope + fp。
  4. 按 scope 的 `resetPiRuntime`、LRU、TTL、启动清理。
  5. `getModelInfo` 返回 source/configured/policy。
- 验收：
  - 并发 A/B 聊天，mock 上游看到的 Authorization 与模型各自正确（重点防 S6）。
  - A 改模型后 B 的 session 仍在；A 的旧 session 已失效。
  - 环境变量中不存在 `EDUPI_RUNTIME_KEY_0` 这类旧名。
- 风险点：同一 fp 并发写文件；用 Promise 去重 + 临时文件 `rename` 原子替换。

### T6 路由与权限（1 人日）

- 文件：`server/src/routes/me.ts`（新增）、`server/src/routes/settings.ts`、`server/src/index.ts`、`server/src/routes/admin.ts`、`server/src/auth/service.ts`、`server/src/settings/providers.ts`。
- 步骤：
  1. 实现 8 个 `/api/me/*` 接口；`USER_MODEL_AUTONOMY=0` 时全部返回 `FEATURE_DISABLED`。
  2. 管理端全部传 `SYSTEM_SCOPE`，页面文案改“平台兜底”。
  3. `listProvidersForUser()` 过滤 `env`；非系统作用域拒绝 `provider=env`。
  4. `/api/model` 按当前账号；`/api/admin/users` 加只读布尔。
  5. `bootstrapAdmin` 改 UUID（新实例）。
- 验收：
  - 普通用户能读写自己的设置，返回 200；调用 `/api/settings/*` 仍 403。
  - 管理员 `/api/settings/keys` 只返回 `__system__`。

### T7 前端我的模型页（2 人日）

- 文件：`web/src/views/MyModelView.vue`、`web/src/components/settings/*`、`SettingsView.vue`、`api/data.ts`、`router/index.ts`、`SideNav.vue`、`AccountView.vue`。
- 步骤：抽组件 → 新增页面 → 导航/路由 → 旧页改平台兜底。
- 验收：
  - 学生账号与管理员账号都能看到「我的模型」；管理员入口不隐藏。
  - 保存 Key 前必须测试通过；列表只显示掩码。
  - 移动端宽度 375px 无横向滚动。

### T8 未配置态与错误处理（0.5 人日）

- 文件：`server/src/chat/handler.ts`、`server/src/tasks/queue.ts`、`web/src/views/ChatView.vue`、`HomeView.vue`、`App.vue`、`UsageView.vue`。
- 步骤：前置 409 → 前端引导 → 任务不可重试分类 → 预算链接 → `App.vue` 未配置时清空旧模型标签。
- 验收：新注册账号首屏出现引导；点“去配置”落到 `/my-model`；未配置时无法发送；切换账号后顶栏不残留上一个账号的模型名。

### T9 安全加固（1 人日）

- 文件：`server/src/settings/url-guard.ts`（新增）、`rate-limit.ts`（新增）、`settings/store.ts`、`routes/me.ts`。
- 步骤：SSRF 校验、保存/调用双检、限流、审计、错误脱敏、日志排查。
- 验收：
  - `http://127.0.0.1:6379`、`http://169.254.169.254/latest/meta-data`、`file:///etc/passwd`、`https://user:pass@host` 全部 400。
  - 1 分钟发 11 次测试 → 第 11 次 429。
  - `traceLog` / `console` 中 grep 不到测试 Key。

### T10 校验脚本、文档与环境模板（1 人日）

- 文件：`server/scripts/check-user-model.ts`、`package.json`、`deploy/env.prod.example`、`README.md`、本文件。
- 步骤：写 12 条用例；加 `check:user-model` 与 `migrate:account-model` 脚本；补 env 注释与运维说明；回归现有 `check-session-pinning.ts`、`check-chat-gate.ts` 等脚本中依赖 session key 格式的断言。
- 验收：CI/本地一条命令跑完，输出 PASS/FAIL 汇总；旧自检脚本全绿。

## 6. 迁移与上线

### 6.1 前置备份

```bash
cp "$EDU_DATA_DIR/edu.db" "$EDU_DATA_DIR/edu.db.bak-$(date +%Y%m%d%H%M)"
cp server/.env "server/.env.bak-$(date +%Y%m%d%H%M)"
```

### 6.2 迁移执行

```bash
npm run migrate:account-model -- --dry-run
npm run migrate:account-model
```

脚本必须幂等；失败自动 `ROLLBACK`，不 half-write。

### 6.3 灰度上线顺序

用户级自治会改变“谁付费”，不能一步切死：

1. **备份**（6.1）。
2. **部署后端**：`USER_MODEL_AUTONOMY=0`、`PLATFORM_LLM_FALLBACK=1`。此时所有账号仍走平台作用域，行为与今天一致。
3. **跑迁移**，确认 `account_model_settings['__system__']` 存在、旧 Key 全部归属 `__system__`。
4. **打开总开关**：`USER_MODEL_AUTONOMY=1`，仍保持 `PLATFORM_LLM_FALLBACK=1`。老用户无感（用平台兜底），新用户开始自助配置。
5. **发布前端**：「我的模型」+ 引导 + 平台兜底页。
6. 观察 7 天配置率；超过 90% 账号已配置后，把 `PLATFORM_LLM_FALLBACK=0`。
7. 可选：清理 `data/pi-agent/` 下旧的无指纹 `models.json` / `auth.json`。

### 6.4 回滚

- **一键回滚（推荐）**：`USER_MODEL_AUTONOMY=0`，重启。所有作用域立即回到平台单例，前端多出来的入口不影响旧逻辑。
- **代码回滚**：回退到改造前版本；`account_model_settings`、`provider_keys.user_id` 留着不读，无副作用。
- **数据回滚**：`model_settings` 未被删除或改写，可直接继续用；平台 Key 仍在 `provider_keys`，只是多了 `user_id` 列。

### 6.5 数据回填策略

- 旧实例只有一个真实使用者时：迁移后该使用者（若 user_id 不是 `default`）仍是“未配置”，需要重新接入；若想无缝，可在迁移脚本加 `--copy-to <userId>` 把 `__system__` 行复制给指定账号。
- 多账号实例：**不回填**，让每个人自己配。运营侧通过 `model_configured=false` 名单发通知。
- 不建议把平台 Key 复制给每个用户：那等于把管理员 Key 分发出去，违背本次目标。

## 7. 验收与回归

### 7.1 自动脚本 `server/scripts/check-user-model.ts`

启动方式参考现有 `check-chat-gate.ts`：临时 `EDU_DATA_DIR` + 本地 mock 上游 + spawn 服务端。

测试环境变量：

```
AUTH_ENABLED=1
USER_MODEL_AUTONOMY=1
PLATFORM_LLM_FALLBACK=0
ALLOW_CUSTOM_BASE_URL=1
ALLOW_LOCAL_MODEL=1     # mock 在 127.0.0.1
CSRF_ENABLED=1
```

执行：`npm run check:user-model:http`（脚本自建临时 `EDU_DATA_DIR` 和 mock 上游，不会碰真实库）。

| # | 用例 | 断言 |
| --- | --- | --- |
| 1 | 新账号未配置直接聊天 | 409 `MODEL_NOT_CONFIGURED`，mock 上游 0 次请求 |
| 2 | A 保存 Key（`sk-AAAA1234`）与 model-A | 200；`/api/me/keys` 只返回 1 条，掩码只露首尾、不回显完整 Key |
| 3 | B 保存 `sk-BBBB5678` 与 model-B | B 的列表不含 A 的 key_id |
| 4 | A/B 并发聊天 | mock 收到两次请求，Authorization 分别为 `sk-AAAA1234`/`sk-BBBB5678`，body.model 正确 |
| 5 | A 改模型 | A 旧 session 失效；B 的 `/api/me/model` 与 session 不受影响 |
| 6 | A 删除 Key 后再聊天 | 409；mock 无新请求；`provider_keys` 中该行已删除 |
| 7 | A 预算 0.01 USD，跑两次 | 第二次 402；B 同时调用正常 |
| 8 | DB 密文检查 | `encrypted_key` 以 `v2.` 开头；同密文换 user 解密失败 |
| 9 | 跨账号 keyId 删除 | 404，且 A 的 Key 仍在 |
| 10 | SSRF 四例（**单元级**直接调 `assertSafeBaseUrl`，`ALLOW_LOCAL_MODEL=0`） | 400 `UNSAFE_BASE_URL`，无出站请求 |
| 11 | 测试限流 | 第 11 次 429 |
| 12 | `USER_MODEL_AUTONOMY=0` 重启（先用管理员保存平台 Key 或注入 `LLM_API_KEY`） | 所有账号回到平台模型，聊天 200 |

说明：

- 用例 2–9 的 mock 上游跑在 `127.0.0.1`，因此 e2e 阶段必须 `ALLOW_LOCAL_MODEL=1`；用例 10 不能在这个进程里做，改为导入 `url-guard.ts` 直接断言（否则“允许 localhost”会把 SSRF 用例也放行）。
- 用例 7 必须使用目录内有单价的模型（如 `deepseek-chat`），否则 `estimateCost` 为 0，预算永远不触发。
- 脚本里的写请求要带 `Origin: http://127.0.0.1:<port>`，否则会被 `csrfGuard` 拦（`auth/csrf.ts:53-80`）。

### 7.2 手工验收

1. 管理员登录：账号管理页看不到任何 Key 掩码，只能看到“已配置/未配置”。
2. 新建学生账号：首屏提示配置；未配置时发送消息被拦。
3. 学生填 DeepSeek Key → 测试 → 保存 → 聊天成功；顶栏显示其模型。
4. 学生换模型 → 只影响自己；另开管理员会话聊天不受影响。
5. 学生上传图片，模型无视觉能力 → 422 且文案指向配置页。
6. 用量页显示本人模型与预算；预算调低后触发 402 文案。
7. 退出登录再登录：Key 仍在、仍只显示掩码。
8. 用 `sqlite3 edu.db "select user_id,count(*) from provider_keys group by user_id"` 核对归属。

### 7.3 观测

- 日志：`[settings] scope=... source=user|platform`，禁止打印 Key。
- 指标：`model_configured` 比例、`MODEL_NOT_CONFIGURED` 次数、`BUDGET_EXCEEDED` 次数、每账号运行 runtime 数。
- 告警：runtime 数接近 `AGENT_RUNTIME_MAX`、Key 解密失败率突增。

## 8. 风险与对策

| 风险 | 触发 | 对策 |
| --- | --- | --- |
| 环境变量串号（S6） | 多账号各建 runtime | 变量名带指纹；用用例 4 专门覆盖；代码评审禁止序号命名 |
| `models.json` 并发覆盖 | 两账号同时首聊 | 每指纹独立文件 + Promise 去重 + 临时文件 rename |
| session 串线 | 键少账号/配置 | 键含 `scope + fp + agent + conversation + provider` |
| 内存膨胀 | 大量用户不同配置 | `AGENT_RUNTIME_MAX` + TTL + 每账号 session 上限 |
| 管理员仍能看到用户 Key | 旧代码默认作用域 | 管理端全部显式 `SYSTEM_SCOPE`；grep 校验 |
| 用户填内网地址打服务器 | 自定义 Base URL | 默认关闭；开启后 DNS 校验 + 私网拒绝 + 限流 |
| 密钥进日志/报错 | 上游 401 回显 | 统一 `sanitizeSecret`；日志评审 |
| 容器重建后 Key 全失效 | `hostname` 参与派生 | v2 改为仅 `EDUPI_SETTINGS_SECRET`；迁移同环境执行 |
| 迁移失败 | 旧库结构差异 | 事务 + dry-run + 备份；`model_settings` 不删 |
| 新用户无法用 | 兜底关闭过早 | 灰度：先 `FALLBACK=1`，配置率达标再关 |
| 旧前端 403 | 前后端不同步 | 先后端（AUTONOMY=0）→ 迁移 → 前端 → 开总开关 |
| 误用平台 Key | 兜底路径被滥用 | `source=platform` 在 UI 明示；审计记录；可随时关 |

## 9. 工作量

| 任务 | 人日 | 可并行 |
| --- | --- | --- |
| T1 数据与迁移 | 0.5 | 否 |
| T2 设置解析 | 1 | 否 |
| T3 密钥与加密 | 1 | 与 T2 部分并行 |
| T4 LLM 与预算 | 0.5 | 是 |
| T5 Pi 隔离 | 2 | 否（关键路径） |
| T6 路由 | 1 | 依赖 T2/T3 |
| T7 前端 | 2 | 依赖 T6 |
| T8 未配置态 | 0.5 | 依赖 T6 |
| T9 安全 | 1 | 与 T6 并行 |
| T10 校验与文档 | 1 | 最后 |
| **合计** | **约 10.5 人日** | 单人约 2.5 周 |

## 附录 A 接口契约

### A.1 `GET /api/me/model`

```json
{
  "provider": "deepseek",
  "providerName": "DeepSeek",
  "model": "deepseek-chat",
  "baseUrl": "https://api.deepseek.com/v1",
  "reasoning": "medium",
  "temperature": 0.5,
  "topP": 0.95,
  "maxTokens": 8192,
  "contextLength": 131072,
  "scenarioParams": {},
  "monthlyBudget": 5,
  "source": "user",
  "configured": true,
  "keyCount": 1,
  "providers": [{ "id": "deepseek", "name": "DeepSeek", "requiresKey": true, "models": [] }],
  "policy": {
    "autonomy": true,
    "platformFallback": false,
    "allowCustomBaseUrl": false,
    "allowedHosts": []
  }
}
```

### A.2 `PUT /api/me/model`

```json
{ "provider": "deepseek", "model": "deepseek-chat", "baseUrl": "", "contextLength": 131072 }
```

- 200：更新后的完整模型设置（同 A.1 结构，`provider` 等字段为最新值）。
- 400：Provider 不存在。
- 422：Base URL 不合规。

### A.3 `PUT /api/me/keys`

```json
{ "action": "save", "provider": "deepseek", "label": "我的主 Key", "apiKey": "sk-...", "model": "deepseek-chat", "baseUrl": "" }
```

`model` / `baseUrl` 可选；缺省用当前账号设置，账号尚无设置则用该 Provider 的第一个模型与官方地址。

```json
{ "action": "delete", "keyId": "..." }
```

- 200：`{ "key": { "key_id": "...", "masked": "sk-••••••abcd", "status": "active" } }`
- 404：`KEY_NOT_FOUND`（含跨账号）。
- 422：`MODEL_TEST_FAILED`。
- 429：`RATE_LIMITED`。

### A.4 `POST /api/me/model/test`

```json
{ "provider": "deepseek", "model": "deepseek-chat", "baseUrl": "", "apiKey": "sk-..." }
```

返回 `{ "ok": true, "latencyMs": 320, "provider": "DeepSeek", "model": "deepseek-chat", "message": "OK" }`。

### A.5 错误统一形态

```json
{ "code": "MODEL_NOT_CONFIGURED", "error": "尚未配置模型", "message": "请先在「我的模型」添加自己的 API Key 并选择模型", "action": "/my-model" }
```

## 附录 B 关键代码骨架

### B.1 `settings/store.ts`

```ts
export const SYSTEM_SCOPE = '__system__';

function normalizeScope(userId?: string): string {
  if (!userModelAutonomyEnabled()) return SYSTEM_SCOPE;
  const id = (userId ?? currentUserId()).trim();
  if (!id || id === LEGACY_LEARNER) return SYSTEM_SCOPE;
  return id;
}

export function getAccountSettings(userId?: string): ResolvedSettings {
  const explicit = userId !== undefined;
  const scope = normalizeScope(userId);
  const own = readRow(scope) ?? (scope === SYSTEM_SCOPE ? ensureSystemRow() : undefined);
  if (own) return build(own, scope, scope, scope === SYSTEM_SCOPE ? 'platform' : 'user');
  const allowFallback = explicit ? platformFallbackEnabled() : platformFallbackEnabled() || currentRole() === 'admin';
  if (scope !== SYSTEM_SCOPE && allowFallback) {
    const sys = readRow(SYSTEM_SCOPE) ?? ensureSystemRow();
    if (sys) return build(sys, scope, SYSTEM_SCOPE, 'platform');
  }
  return empty(scope);
}

function build(row: SettingsRow, scope: string, settingsScope: string, source: SettingsSource): ResolvedSettings {
  const settings = rowToSettings(row);
  const provider = findProvider(settings.provider);
  if (!provider) return empty(scope); // Provider 已下线，按未配置处理
  const keyCount = provider.requiresKey ? countApiKeys(settings.provider, settingsScope) : 0;
  return {
    ...settings,
    scope, settingsScope,
    keyScope: settingsScope,
    source,
    configured: !provider.requiresKey || keyCount > 0,
  };
}
```

### B.2 `pi.ts` 多运行时

```ts
const runtimes = new Map<string, { bundle: Promise<RuntimeBundle>; lastUsedAt: number }>();

async function getRuntime(snapshot: ConfigSnapshot): Promise<RuntimeBundle> {
  const fp = snapshot.fingerprint;
  const entry = runtimes.get(fp);
  if (entry) { entry.lastUsedAt = Date.now(); return entry.bundle; }
  const bundle = createRuntime(snapshot).catch((error) => {
    runtimes.delete(fp); // 失败不能缓存 rejected Promise
    throw error;
  });
  runtimes.set(fp, { bundle, lastUsedAt: Date.now() });
  evictRuntimes();
  return bundle;
}

async function createRuntime(snapshot: ConfigSnapshot): Promise<RuntimeBundle> {
  const { fingerprint: fp, provider, settings, keys } = snapshot;
  const modelsPath = join(agentDir, `models-${fp}.json`);
  const authPath = join(agentDir, `auth-${fp}.json`);
  const providers: Record<string, unknown> = {};
  const candidates: Candidate[] = [];
  const { entry } = buildModelEntry(settings);
  keys.forEach((key, index) => {
    const envName = `EDUPI_RT_${fp}_KEY_${index}`;
    process.env[envName] = key.apiKey;
    providers[`edupi_${index}`] = {
      name: `${provider.name} · ${key.label}`,
      baseUrl: settings.baseUrl || provider.baseUrl,
      apiKey: `$${envName}`,
      api: provider.api,
      models: [entry],
    };
    candidates.push({ providerId: `edupi_${index}`, keyId: key.key_id, keyLabel: key.label });
  });
  await writeFile(modelsPath, JSON.stringify({ providers }, null, 2), { mode: 0o600 });
  process.env.PI_OFFLINE = '1';
  const runtime = await ModelRuntime.create({ authPath, modelsPath, refreshOnCreate: false });
  const registry = new ModelRegistry(runtime);
  return { runtime, registry, candidates, scope: snapshot.scope, fingerprint: fp };
}
```

### B.3 `settings/url-guard.ts`

```ts
export async function assertSafeBaseUrl(raw: string): Promise<URL> {
  const url = new URL(raw);
  if (url.username || url.password) throw new UnsafeBaseUrlError('不允许带用户名密码');
  if (url.protocol !== 'https:') {
    const local = allowLocalModel() && ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
    if (url.protocol !== 'http:' || !local) throw new UnsafeBaseUrlError('只允许 HTTPS 端点');
  }
  const addrs = await lookup(url.hostname, { all: true });
  if (addrs.some((a) => isPrivateAddress(a.address))) throw new UnsafeBaseUrlError('不允许内网地址');
  if (allowedHosts().length && !allowedHosts().some((h) => matchHost(h, url.hostname))) {
    throw new UnsafeBaseUrlError('域名不在白名单');
  }
  return url;
}
```

### B.4 `routes/me.ts`

```ts
const me = new Hono();

me.get('/model', (c) => {
  const current = getAccountSettings();
  return c.json({ ...current, providers: listProviders(), policy: modelPolicy() });
});

me.put('/model', async (c) => {
  const body = await c.req.json<ModelInput>().catch(() => null);
  if (!body?.provider || !body.model) return c.json({ error: 'provider / model 必填' }, 400);
  try {
    await assertSafeBaseUrl(body.baseUrl || findProvider(body.provider)!.baseUrl);
    const updated = updateModel(body, currentUserId());
    return c.json(updated);
  } catch (e) { return errorResponse(c, e); }
});
```

## 附录 C 自检命令

```bash
# 1. 所有 provider_keys 查询必须带 user_id
rg -n "FROM provider_keys" server/src | rg -v "user_id"

# 2. 不允许再出现旧的无指纹环境变量名
rg -n "EDUPI_RUNTIME_KEY" server/src

# 3. 管理端设置路由必须显式 SYSTEM_SCOPE
rg -n "listApiKeys|resolveApiKeys|saveApiKey|updateApiKey|deleteApiKey" server/src/routes/settings.ts

# 4. 密钥不得进入日志
rg -n "apiKey|encrypted_key" server/src | rg -i "console|traceLog"
```

预期：1 与 2 无输出；3 每行都带 `SYSTEM_SCOPE`；4 无输出。
