/**
 * 账号级模型设置与 Key 隔离验收。
 * 必须在临时数据目录运行：EDU_DATA_DIR=/tmp/xxx node --import jiti/register scripts/check-account-model.ts
 */

import assert from 'node:assert/strict';
import { db } from '../src/store.ts';
import {
  SYSTEM_SCOPE,
  deleteApiKey,
  getAccountSettings,
  getKeySecret,
  listApiKeys,
  saveApiKey,
  updateApiKey,
  updateModel,
} from '../src/settings/store.ts';

if (!process.env.EDU_DATA_DIR?.trim()) {
  throw new Error('拒绝在真实数据库上运行：请设置 EDU_DATA_DIR 到临时目录');
}

const u1 = 'check-user-1';
const u2 = 'check-user-2';

db.exec('DELETE FROM account_model_settings');
db.exec('DELETE FROM provider_keys');

// 1) 老库单行迁移到 __system__
db.prepare(
  `INSERT OR REPLACE INTO model_settings
    (id, provider, model, base_url, reasoning, temperature, top_p, max_tokens, context_length, scenario_params, monthly_budget, updated_at)
   VALUES (1, 'deepseek', 'deepseek-chat', 'https://api.deepseek.com', 'medium', 0.5, 0.95, 8192, 131072, '{}', 0, 1)`,
).run();
const system = getAccountSettings(SYSTEM_SCOPE);
assert.equal(system.source, 'platform');
assert.equal(system.provider, 'deepseek');
assert.equal(system.settingsScope, SYSTEM_SCOPE);

// 2) 新用户默认未配置，不生成自己的设置行
const before = getAccountSettings(u1);
assert.equal(before.source, 'none');
assert.equal(before.configured, false);

// 3) 用户配置自己的模型与 Key
const own = updateModel({ provider: 'deepseek', model: 'deepseek-chat' }, u1);
assert.equal(own.provider, 'deepseek');
const key = saveApiKey('deepseek', 'check key', 'sk-check-12345678', u1);
assert.equal(listApiKeys('deepseek', u1).length, 1);
assert.equal(listApiKeys('deepseek', u2).length, 0);

// 4) 其他账号不可读、不可改、不可删
assert.throws(() => getKeySecret(key.key_id, u2), /密钥不存在/);
assert.throws(() => updateApiKey(key.key_id, { label: 'stolen' }, u2), /密钥不存在/);
assert.throws(() => deleteApiKey(key.key_id, u2), /密钥不存在/);

// 5) 密文绑定 AAD：把行归属改到 u2 也无法解密
db.prepare('UPDATE provider_keys SET user_id = ? WHERE key_id = ?').run(u2, key.key_id);
assert.throws(() => getKeySecret(key.key_id, u2));
db.prepare('UPDATE provider_keys SET user_id = ? WHERE key_id = ?').run(u1, key.key_id);
assert.equal(getKeySecret(key.key_id, u1).apiKey, 'sk-check-12345678');

// 6) 自己更新标签不会误删 Key；删除后计数归零
const renamed = updateApiKey(key.key_id, { label: 'renamed' }, u1);
assert.equal(renamed.label, 'renamed');
assert.equal(listApiKeys('deepseek', u1).length, 1);
deleteApiKey(key.key_id, u1);
assert.equal(listApiKeys('deepseek', u1).length, 0);
assert.equal(getAccountSettings(u1).configured, false);

// 7) 平台兜底开关
process.env.PLATFORM_LLM_FALLBACK = '1';
const fallback = getAccountSettings('check-user-3');
assert.equal(fallback.source, 'platform');
assert.equal(fallback.settingsScope, SYSTEM_SCOPE);
process.env.PLATFORM_LLM_FALLBACK = '0';

// 8) 总开关回滚：所有账号读平台配置
process.env.USER_MODEL_AUTONOMY = '0';
const rolledBack = getAccountSettings(u1);
assert.equal(rolledBack.source, 'platform');
assert.equal(rolledBack.settingsScope, SYSTEM_SCOPE);
process.env.USER_MODEL_AUTONOMY = '1';

// 9) 平台账号不能被普通用户冒用
assert.throws(() => saveApiKey('env', 'platform', 'sk-env', u1), /仅供平台使用/);

console.log('[check-account-model] PASS');
