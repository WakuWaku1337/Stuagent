/**
 * 迁移脚本：把实例级模型设置与 API Key 迁移到账号级。
 *
 * 1. model_settings 单行复制到 account_model_settings.__system__
 * 2. provider_keys 回填 user_id=__system__ / crypto_version=1 / updated_at
 * 3. 所有 v1 密文按 owner|provider|keyId 重新加密为 v2
 *
 * 用法：npm run migrate:account-model -- [--dry-run]
 */

import { db } from '../src/store.ts';
import { decryptSecret, encryptSecret } from '../src/settings/crypto.ts';

const DRY_RUN = process.argv.includes('--dry-run');
const SYSTEM_SCOPE = '__system__';

interface LegacyRow {
  id: number;
  provider: string;
  model: string;
  base_url: string;
  reasoning: string;
  temperature: number;
  top_p: number;
  max_tokens: number;
  context_length: number;
  scenario_params: string;
  monthly_budget: number;
  updated_at: number;
}

interface KeyRow {
  key_id: string;
  user_id: string | null;
  provider: string;
  label: string;
  encrypted_key: string;
  crypto_version: number | null;
  created_at: number;
}

function count(sql: string): number {
  const row = db.prepare(sql).get() as { n: number } | undefined;
  return Number(row?.n ?? 0);
}

function main(): void {
  const legacy = db.prepare('SELECT * FROM model_settings WHERE id = 1').get() as LegacyRow | undefined;
  const systemRows = count(`SELECT COUNT(*) AS n FROM account_model_settings WHERE user_id = '${SYSTEM_SCOPE}'`);
  const keyRows = db
    .prepare('SELECT key_id, user_id, provider, label, encrypted_key, crypto_version, created_at FROM provider_keys')
    .all() as unknown as KeyRow[];
  const legacyKeys = keyRows.filter((row) => row.crypto_version !== 2 || !row.encrypted_key.startsWith('v2.'));

  console.log(`[account-model] legacy settings: ${legacy ? 1 : 0}, system rows: ${systemRows}, keys: ${keyRows.length}, v1 keys: ${legacyKeys.length}`);
  if (DRY_RUN) {
    console.log('[account-model] dry-run, no changes written');
    return;
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    let insertedSettings = false;
    if (!systemRows && legacy) {
      db.prepare(
        `INSERT INTO account_model_settings
          (user_id, provider, model, base_url, reasoning, temperature, top_p, max_tokens, context_length, scenario_params, monthly_budget, updated_at)
         VALUES ('${SYSTEM_SCOPE}', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        legacy.provider,
        legacy.model,
        legacy.base_url,
        legacy.reasoning,
        legacy.temperature,
        legacy.top_p,
        legacy.max_tokens,
        legacy.context_length,
        legacy.scenario_params,
        legacy.monthly_budget,
        legacy.updated_at,
      );
      insertedSettings = true;
    }

    let upgraded = 0;
    for (const row of keyRows) {
      const owner = row.user_id?.trim() || SYSTEM_SCOPE;
      db.prepare(
        "UPDATE provider_keys SET user_id = ?, crypto_version = COALESCE(crypto_version, 1), updated_at = COALESCE(updated_at, created_at) WHERE key_id = ?",
      ).run(owner, row.key_id);

      if (row.crypto_version === 2 && row.encrypted_key.startsWith('v2.')) continue;
      const plain = decryptSecret(row.encrypted_key);
      const aad = `${owner}\u0000${row.provider}\u0000${row.key_id}`;
      db.prepare(
        'UPDATE provider_keys SET encrypted_key = ?, crypto_version = 2, updated_at = ? WHERE key_id = ?',
      ).run(encryptSecret(plain, aad), Date.now(), row.key_id);
      upgraded += 1;
    }
    db.exec('COMMIT');
    console.log(`[account-model] committed: settings copied=${insertedSettings}, keys upgraded=${upgraded}`);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  if (!process.env.EDUPI_SETTINGS_SECRET?.trim()) {
    console.warn('[account-model] 警告：未配置 EDUPI_SETTINGS_SECRET，v2 密文仍依赖当前机器指纹；生产环境请先配置再迁移。');
  }
}

main();
