/**
 * 用户自带模型端到端验收（数据层 + LLM 入口 + Pi 配置指纹）。
 * 必须在临时数据目录运行：EDU_DATA_DIR=/tmp/xxx node --import jiti/register scripts/check-user-model.ts
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { db } from '../src/store.ts';
import { runWithLearner } from '../src/learning/context.ts';
import {
  SYSTEM_SCOPE,
  getAccountSettings,
  saveApiKey,
  updateModel,
  updateGeneration,
} from '../src/settings/store.ts';
import { BudgetExceededError, ModelNotConfiguredError, RateLimitError } from '../src/settings/errors.ts';
import { assertWithinBudget } from '../src/usage/store.ts';
import { callLlm } from '../src/learning/llm.ts';
import { assertBaseUrlAllowed, assertSafeBaseUrl } from '../src/settings/url-guard.ts';
import { consumeRateLimit, resetRateLimits } from '../src/settings/rate-limit.ts';
import { UnsafeBaseUrlError } from '../src/settings/errors.ts';
import { findProvider } from '../src/settings/providers.ts';
import { buildSnapshot, getModelInfo, resetPiRuntime } from '../src/pi.ts';
import meRoutes from '../src/routes/me.ts';

if (!process.env.EDU_DATA_DIR?.trim()) {
  throw new Error('拒绝在真实数据库上运行：请设置 EDU_DATA_DIR 到临时目录');
}

db.exec('DELETE FROM account_model_settings');
db.exec('DELETE FROM provider_keys');
db.exec('DELETE FROM usage_records');

for (const user of ['check-a', 'check-b']) {
  updateModel({ provider: 'deepseek', model: 'deepseek-chat' }, user);
}

saveApiKey('deepseek', 'a-key', 'sk-check-a-12345678', 'check-a');
saveApiKey('deepseek', 'b-key', 'sk-check-b-87654321', 'check-b');

// 1) 两个账号的配置快照与指纹必须不同
const a = buildSnapshot('check-a');
const b = buildSnapshot('check-b');
assert.equal(a.scope, 'check-a');
assert.equal(a.settings.source, 'user');
assert.notEqual(a.fingerprint, b.fingerprint);
assert.equal(a.keys[0].apiKey, 'sk-check-a-12345678');
assert.equal(b.keys[0].apiKey, 'sk-check-b-87654321');

// 2) 未配置账号在进入 Pi 前就抛 409，不发起上游请求
assert.throws(() => buildSnapshot('check-none'), ModelNotConfiguredError);
await assert.rejects(
  () => callLlm({ messages: [{ role: 'user', content: 'hi' }], scope: 'check-none' }),
  (error: unknown) => error instanceof ModelNotConfiguredError && error.status === 409,
);

// 3) getModelInfo 按当前 ALS 账号返回，不串号
const infoA = await runWithLearner(
  { learnerId: 'check-a', userId: 'check-a', role: 'user' },
  () => getModelInfo(),
);
const infoB = await runWithLearner(
  { learnerId: 'check-b', userId: 'check-b', role: 'user' },
  () => getModelInfo(),
);
assert.equal(infoA.scope, 'check-a');
assert.equal(infoB.scope, 'check-b');
assert.equal(infoA.configured, true);
assert.equal(infoA.source, 'user');

// 3.1) /api/me 路由按 ALS 账号返回，不暴露其他账号 Key
const meModel = await runWithLearner(
  { learnerId: 'check-a', userId: 'check-a', role: 'user' },
  () => meRoutes.request('/model'),
);
assert.equal(meModel.status, 200);
const meBody = (await meModel.json()) as { scope: string; provider: string; keys?: unknown };
assert.equal(meBody.scope, 'check-a');
assert.equal(meBody.provider, 'deepseek');
assert.equal(Array.isArray(meBody.keys), false);
const meKeys = await runWithLearner(
  { learnerId: 'check-a', userId: 'check-a', role: 'user' },
  () => meRoutes.request('/keys?provider=deepseek'),
);
assert.equal(meKeys.status, 200);
const meKeysBody = (await meKeys.json()) as { keys: { masked: string }[] };
assert.equal(meKeysBody.keys.length, 1);
assert.equal(meKeysBody.keys[0].masked.includes('sk-check-a-12345678'), false);

// 3.1.1) 自助写接口按当前账号生效，不要求管理员权限
const mePutModel = await runWithLearner(
  { learnerId: 'check-a', userId: 'check-a', role: 'user' },
  () =>
    meRoutes.request('/model', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: 'deepseek',
        model: 'deepseek-chat',
        baseUrl: findProvider('deepseek')!.baseUrl,
        contextLength: 131072,
      }),
    }),
);
assert.equal(mePutModel.status, 200);
const mePutGeneration = await runWithLearner(
  { learnerId: 'check-a', userId: 'check-a', role: 'user' },
  () =>
    meRoutes.request('/generation', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ temperature: 0.4, maxTokens: 4096, monthlyBudget: 1 }),
    }),
);
assert.equal(mePutGeneration.status, 200);
const meOnboarding = await runWithLearner(
  { learnerId: 'check-a', userId: 'check-a', role: 'user' },
  () => meRoutes.request('/onboarding'),
);
assert.equal(meOnboarding.status, 200);

// 3.1.2) 总开关回滚时自助写接口 409，读接口仍可用
process.env.USER_MODEL_AUTONOMY = '0';
const disabledWrite = await runWithLearner(
  { learnerId: 'check-a', userId: 'check-a', role: 'user' },
  () =>
    meRoutes.request('/model', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'deepseek', model: 'deepseek-chat' }),
    }),
);
assert.equal(disabledWrite.status, 409);
const disabledBody = (await disabledWrite.json()) as { code?: string };
assert.equal(disabledBody.code, 'FEATURE_DISABLED');
process.env.USER_MODEL_AUTONOMY = '1';

// 3.2) 未配置账号在调用层直接 409，且不会触达上游
await assert.rejects(
  () =>
    callLlm({
      messages: [{ role: 'user', content: 'hello' }],
      scope: 'check-未配置',
    }),
  (error: unknown) => error instanceof ModelNotConfiguredError && error.status === 409,
);

// 4) 预算按账号，超限抛 402
updateGeneration({ monthlyBudget: 0.01 }, 'check-a');
db.prepare(
  `INSERT INTO usage_records
    (usage_id, learner_id, provider, model, scenario, prompt_tokens, completion_tokens, total_tokens, cost, success, created_at)
   VALUES ('check-usage', 'check-a', 'deepseek', 'deepseek-chat', 'chat', 1, 1, 2, 0.02, 1, ?)`,
).run(Date.now());
assert.throws(
  () => assertWithinBudget('check-a'),
  (error: unknown) => error instanceof BudgetExceededError && error.status === 402,
);
assert.doesNotThrow(() => assertWithinBudget('check-b'));

// 5) 平台账号不自我阻断；用户未配置且未开兜底仍为 none
assert.doesNotThrow(() => assertWithinBudget(SYSTEM_SCOPE));
assert.equal(getAccountSettings('check-none').source, 'none');

// 6) Pi 不再使用全局序号环境变量，按指纹隔离
resetPiRuntime('check-a');
resetPiRuntime('check-b');
const piSource = await readFile(fileURLToPath(new URL('../src/pi.ts', import.meta.url)), 'utf8');
assert.equal(piSource.includes('EDUPI_RUNTIME_KEY_'), false);
assert.equal(piSource.includes('EDUPI_RT_${fingerprint}_KEY_'), true);

// 7) 自定义端点默认关闭，且拒绝内网/IP 直连
const deepseek = findProvider('deepseek')!;
await assert.doesNotThrow(() =>
  assertBaseUrlAllowed('deepseek', deepseek.baseUrl, 'check-a'),
);
process.env.ALLOW_CUSTOM_BASE_URL = '0';
await assert.rejects(
  () => assertBaseUrlAllowed('deepseek', 'https://example.com/v1', 'check-a'),
  (error: unknown) => error instanceof UnsafeBaseUrlError,
);
await assert.rejects(
  () => assertSafeBaseUrl('http://169.254.169.254/latest/meta-data'),
  (error: unknown) => error instanceof UnsafeBaseUrlError,
);
await assert.rejects(
  () => assertSafeBaseUrl('https://user:pass@example.com/v1'),
  (error: unknown) => error instanceof UnsafeBaseUrlError,
);
await assert.rejects(
  () => assertSafeBaseUrl('http://127.0.0.1:6379/v1'),
  (error: unknown) => error instanceof UnsafeBaseUrlError,
);
await assert.rejects(
  () => assertSafeBaseUrl('file:///etc/passwd'),
  (error: unknown) => error instanceof UnsafeBaseUrlError,
);

// 8) 测试连接限流：同账号 1 分钟第 N+1 次拒绝
resetRateLimits();
for (let i = 0; i < 10; i += 1) {
  assert.doesNotThrow(() => consumeRateLimit('check-rate-limit', 10, 60_000));
}
assert.throws(
  () => consumeRateLimit('check-rate-limit', 10, 60_000),
  (error: unknown) => error instanceof RateLimitError && error.status === 429,
);
resetRateLimits();

console.log('[check-user-model] PASS');
