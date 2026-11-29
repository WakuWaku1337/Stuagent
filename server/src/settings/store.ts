/**
 * 账号级模型设置与 API Key 存储。
 *
 * - account_model_settings：每个账号一行；__system__ 是平台兜底账号。
 * - provider_keys：按 user_id 归属；普通账号之间、普通账号与平台账号之间互不可见。
 * - 加解密使用 settings/crypto.ts 的 v2 密文，AAD 绑定 owner|provider|keyId。
 */

import { randomUUID } from 'node:crypto';
import { db } from '../store.ts';
import { currentRole, currentUserId } from '../learning/context.ts';
import { maskSecret, decryptSecret, encryptSecret } from './crypto.ts';
import {
  envProvider,
  findProvider,
  modelOrDefault,
  type ProviderDef,
  type ReasoningLevel,
} from './providers.ts';
import { platformFallbackEnabled, userModelAutonomyEnabled, USER_KEY_MAX_PER_PROVIDER } from '../config.ts';
import { ModelKeyNotFoundError } from './errors.ts';

export const SYSTEM_SCOPE = '__system__';

export interface ScenarioParams {
  temperature?: number;
  topP?: number;
  maxTokens?: number;
}

export interface ModelSettings {
  provider: string;
  model: string;
  baseUrl: string;
  reasoning: ReasoningLevel;
  temperature: number;
  topP: number;
  maxTokens: number;
  contextLength: number;
  scenarioParams: Record<string, ScenarioParams>;
  monthlyBudget: number;
  updatedAt: number;
}

export type SettingsSource = 'user' | 'platform' | 'none';

export interface ResolvedSettings extends ModelSettings {
  /** 当前请求所属账号；管理员显式操作平台时是 __system__。 */
  scope: string;
  /** 实际读取配置的账号（用户未配置并开启兜底时为 __system__）。 */
  settingsScope: string;
  /** 实际解析 API Key 的账号。 */
  keyScope: string;
  source: SettingsSource;
  configured: boolean;
}

export interface ApiKeyInfo {
  key_id: string;
  provider: string;
  label: string;
  masked: string;
  source: 'db' | 'env' | 'none';
  status: 'active' | 'cooling' | 'missing';
  fail_count: number;
  cooldown_until: number | null;
  last_error: string | null;
  last_used_at: number | null;
  created_at: number;
}

export interface ResolvedKey {
  key_id: string;
  label: string;
  apiKey: string;
  source: 'db' | 'env' | 'none';
  cooldownUntil: number | null;
  /** 最近一次配置/更新，用于运行时指纹。 */
  updatedAt?: number;
  hint?: string;
}

interface SettingsRow {
  user_id: string;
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

interface LegacySettingsRow {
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
  user_id: string;
  provider: string;
  label: string;
  encrypted_key: string;
  hint: string;
  fail_count: number;
  cooldown_until: number | null;
  last_error: string | null;
  last_used_at: number | null;
  created_at: number;
  crypto_version: number;
  updated_at: number | null;
}

const SCENARIOS = new Set(['chat', 'quiz', 'review', 'courseware', 'vision', 'routing']);
const REASONING = new Set<ReasoningLevel>(['low', 'medium', 'high']);

function normalizeScope(userId?: string): string {
  if (userId !== undefined && userId !== '') return userId;
  return currentUserId() ?? SYSTEM_SCOPE;
}

function keyAad(scope: string, provider: string, keyId: string): string {
  return `${scope}\u0000${provider}\u0000${keyId}`;
}

function rowToSettings(row: SettingsRow): ModelSettings {
  let scenarios: Record<string, ScenarioParams> = {};
  try {
    scenarios = JSON.parse(row.scenario_params || '{}') as Record<string, ScenarioParams>;
  } catch {
    scenarios = {};
  }
  return {
    provider: row.provider,
    model: row.model,
    baseUrl: row.base_url,
    reasoning: (REASONING.has(row.reasoning as ReasoningLevel) ? row.reasoning : 'medium') as ReasoningLevel,
    temperature: row.temperature,
    topP: row.top_p,
    maxTokens: row.max_tokens,
    contextLength: row.context_length,
    scenarioParams: scenarios,
    monthlyBudget: row.monthly_budget,
    updatedAt: row.updated_at,
  };
}

function readSettingsRow(scope: string): SettingsRow | undefined {
  return db.prepare('SELECT * FROM account_model_settings WHERE user_id = ?').get(scope) as
    | SettingsRow
    | undefined;
}

function readLegacySettingsRow(): LegacySettingsRow | undefined {
  return db.prepare('SELECT * FROM model_settings WHERE id = 1').get() as LegacySettingsRow | undefined;
}

function insertSettingsRow(
  scope: string,
  input: {
    provider: string;
    model: string;
    baseUrl: string;
    contextLength: number;
    reasoning?: string;
    temperature?: number;
    topP?: number;
    maxTokens?: number;
    monthlyBudget?: number;
  },
): void {
  const now = Date.now();
  db.prepare(
    `INSERT INTO account_model_settings
      (user_id, provider, model, base_url, reasoning, temperature, top_p, max_tokens, context_length, scenario_params, monthly_budget, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?)`,
  ).run(
    scope,
    input.provider,
    input.model,
    input.baseUrl,
    input.reasoning ?? 'medium',
    input.temperature ?? 0.5,
    input.topP ?? 0.95,
    input.maxTokens ?? 8192,
    input.contextLength,
    input.monthlyBudget ?? 0,
    now,
  );
}

/**
 * 确保平台兜底账号有一行配置；老库首次升级时从 model_settings 单行复制。
 * @returns 平台设置行。
 */
function ensureSystemRow(): SettingsRow {
  const existing = readSettingsRow(SYSTEM_SCOPE);
  if (existing) return existing;

  const legacy = readLegacySettingsRow();
  if (legacy) {
    insertSettingsRow(SYSTEM_SCOPE, {
      provider: legacy.provider,
      model: legacy.model,
      baseUrl: legacy.base_url,
      contextLength: legacy.context_length,
      reasoning: legacy.reasoning,
      temperature: legacy.temperature,
      topP: legacy.top_p,
      maxTokens: legacy.max_tokens,
      monthlyBudget: legacy.monthly_budget,
    });
    const row = readSettingsRow(SYSTEM_SCOPE)!;
    if (legacy.scenario_params && legacy.scenario_params !== '{}') {
      db.prepare('UPDATE account_model_settings SET scenario_params = ? WHERE user_id = ?')
        .run(legacy.scenario_params, SYSTEM_SCOPE);
    }
    return row;
  }

  const env = envProvider();
  const provider = env ?? findProvider('openai')!;
  const firstModel = provider.models[0];
  insertSettingsRow(SYSTEM_SCOPE, {
    provider: provider.id,
    model: firstModel.id,
    baseUrl: provider.baseUrl,
    contextLength: firstModel.contextWindow,
  });
  return readSettingsRow(SYSTEM_SCOPE)!;
}

export function hasAccountSettings(scope: string): boolean {
  return Boolean(readSettingsRow(scope));
}

export function isModelSettingsConfigured(settings: ModelSettings, keyScope: string): boolean {
  const provider = findProvider(settings.provider);
  if (!provider || !settings.model || !settings.baseUrl) return false;
  if (!provider.requiresKey) return true;
  return countApiKeys(provider.id, keyScope) > 0;
}

function emptySettings(scope: string): ResolvedSettings {
  return {
    provider: '',
    model: '',
    baseUrl: '',
    reasoning: 'medium',
    temperature: 0.5,
    topP: 0.95,
    maxTokens: 8192,
    contextLength: 131072,
    scenarioParams: {},
    monthlyBudget: 0,
    updatedAt: 0,
    scope,
    settingsScope: scope,
    keyScope: scope,
    source: 'none',
    configured: false,
  };
}

function buildResolved(
  row: SettingsRow,
  scope: string,
  settingsScope: string,
  source: SettingsSource,
  keyScope: string,
): ResolvedSettings {
  const base = rowToSettings(row);
  return {
    ...base,
    scope,
    settingsScope,
    keyScope,
    source,
    configured: isModelSettingsConfigured(base, keyScope),
  };
}

/**
 * 解析当前账号实际生效的模型设置。
 * 默认只读自己的行；开启平台兜底时才回退到 __system__。管理员管理平台时显式传 SYSTEM_SCOPE。
 * @param userId 可选账号；不传则取请求上下文。
 */
export function getAccountSettings(userId?: string): ResolvedSettings {
  const explicitScope = userId !== undefined && userId !== '';
  const scope = normalizeScope(userId);

  if (!userModelAutonomyEnabled()) {
    const system = ensureSystemRow();
    return buildResolved(system, scope, SYSTEM_SCOPE, 'platform', SYSTEM_SCOPE);
  }

  if (scope === SYSTEM_SCOPE) {
    return buildResolved(ensureSystemRow(), scope, SYSTEM_SCOPE, 'platform', SYSTEM_SCOPE);
  }

  const own = readSettingsRow(scope);
  if (own) {
    return buildResolved(own, scope, scope, 'user', scope);
  }

  if (platformFallbackEnabled() || (!explicitScope && currentRole() === 'admin')) {
    const system = ensureSystemRow();
    return buildResolved(system, scope, SYSTEM_SCOPE, 'platform', SYSTEM_SCOPE);
  }

  return emptySettings(scope);
}

/**
 * 兼容旧调用：返回当前账号生效设置（不含来源字段）。
 * @returns 已规范化的设置。
 */
export function getSettings(): ModelSettings {
  return getAccountSettings();
}

/**
 * 读取场景参数并补齐默认值。
 * @param scenario 场景名。
 * @param userId 可选账号；不传则取请求上下文。
 * @returns 含 contextLength 的参数对象。
 */
export function getScenarioParams(
  scenario: string,
  userId?: string,
): Required<ScenarioParams> & { contextLength: number } {
  const settings = getAccountSettings(userId);
  const override = settings.scenarioParams[scenario] ?? {};
  return {
    temperature: override.temperature ?? settings.temperature,
    topP: override.topP ?? settings.topP,
    maxTokens: override.maxTokens ?? settings.maxTokens,
    contextLength: settings.contextLength,
  };
}

/**
 * 返回当前账号设置对应的 Provider。
 * @param userId 可选账号；不传则取请求上下文。
 * @returns Provider 定义。
 */
export function getProvider(userId?: string): ProviderDef {
  const settings = getAccountSettings(userId);
  return findProvider(settings.provider) ?? findProvider('openai')!;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(value, min), max);
}

function requireProvider(providerId: string): ProviderDef {
  const provider = findProvider(providerId);
  if (!provider) throw new Error('Provider 不存在');
  return provider;
}

function assertProviderAllowed(provider: ProviderDef, scope: string): void {
  if (scope !== SYSTEM_SCOPE && provider.id === 'env') {
    throw new Error('该 Provider 仅供平台使用');
  }
}

/**
 * 切换当前账号的 Provider/模型/Base URL/上下文长度并持久化。
 * @param input 新模型配置。
 * @param userId 可选账号；不传则取请求上下文。
 * @returns 更新后的设置。
 */
export function updateModel(
  input: { provider: string; model: string; baseUrl?: string; contextLength?: number },
  userId?: string,
): ModelSettings {
  const scope = normalizeScope(userId);
  const provider = requireProvider(input.provider);
  assertProviderAllowed(provider, scope);
  const model = modelOrDefault(input.provider, input.model);
  const current = readSettingsRow(scope);
  const baseUrl = (
    input.baseUrl?.trim() ||
    (current && current.provider === input.provider ? current.base_url : provider.baseUrl) ||
    provider.baseUrl
  ).replace(/\/+$/, '');
  const contextLength =
    input.contextLength && input.contextLength > 0 ? input.contextLength : model.contextWindow;
  const now = Date.now();

  if (current) {
    db.prepare(
      `UPDATE account_model_settings
       SET provider = ?, model = ?, base_url = ?, context_length = ?, updated_at = ?
       WHERE user_id = ?`,
    ).run(input.provider, input.model, baseUrl, contextLength, now, scope);
  } else {
    insertSettingsRow(scope, {
      provider: input.provider,
      model: input.model,
      baseUrl,
      contextLength,
    });
  }
  return rowToSettings(readSettingsRow(scope)!);
}

/**
 * 更新当前账号的默认思考强度。
 * @param reasoning low/medium/high。
 * @param userId 可选账号；不传则取请求上下文。
 * @returns 更新后的设置。
 */
export function updateReasoning(reasoning: ReasoningLevel, userId?: string): ModelSettings {
  if (!REASONING.has(reasoning)) throw new Error('思考强度必须是 low / medium / high');
  const scope = normalizeScope(userId);
  if (!readSettingsRow(scope)) {
    const template = readSettingsRow(SYSTEM_SCOPE) ?? ensureSystemRow();
    insertSettingsRow(scope, {
      provider: template.provider,
      model: template.model,
      baseUrl: template.base_url,
      contextLength: template.context_length,
      reasoning,
      temperature: template.temperature,
      topP: template.top_p,
      maxTokens: template.max_tokens,
      monthlyBudget: template.monthly_budget,
    });
  } else {
    db.prepare('UPDATE account_model_settings SET reasoning = ?, updated_at = ? WHERE user_id = ?')
      .run(reasoning, Date.now(), scope);
  }
  return rowToSettings(readSettingsRow(scope)!);
}

/**
 * 更新当前账号的温度、Top P、最大 token、上下文、场景参数和月预算。
 * @param input 可选生成参数。
 * @param userId 可选账号；不传则取请求上下文。
 * @returns 更新并规范化后的设置。
 */
export function updateGeneration(
  input: {
    temperature?: number;
    topP?: number;
    maxTokens?: number;
    contextLength?: number;
    scenarioParams?: Record<string, ScenarioParams>;
    monthlyBudget?: number;
  },
  userId?: string,
): ModelSettings {
  const scope = normalizeScope(userId);
  let current = readSettingsRow(scope);
  if (!current) {
    const template = readSettingsRow(SYSTEM_SCOPE) ?? ensureSystemRow();
    insertSettingsRow(scope, {
      provider: template.provider,
      model: template.model,
      baseUrl: template.base_url,
      contextLength: template.context_length,
      reasoning: template.reasoning,
      temperature: template.temperature,
      topP: template.top_p,
      maxTokens: template.max_tokens,
      monthlyBudget: template.monthly_budget,
    });
    current = readSettingsRow(scope)!;
  }
  const temperature = clamp(input.temperature ?? current.temperature, 0, 2);
  const topP = clamp(input.topP ?? current.top_p, 0, 1);
  const maxTokens = Math.round(clamp(input.maxTokens ?? current.max_tokens, 1, 200_000));
  const contextLength = Math.round(clamp(input.contextLength ?? current.context_length, 512, 2_000_000));
  const monthlyBudget = Math.max(0, input.monthlyBudget ?? current.monthly_budget);
  let scenarioParams = JSON.parse(current.scenario_params || '{}') as Record<string, ScenarioParams>;
  if (input.scenarioParams) {
    scenarioParams = {};
    for (const [scenario, raw] of Object.entries(input.scenarioParams)) {
      if (!SCENARIOS.has(scenario)) continue;
      const cleaned: ScenarioParams = {};
      if (Number.isFinite(raw.temperature)) cleaned.temperature = clamp(raw.temperature!, 0, 2);
      if (Number.isFinite(raw.topP)) cleaned.topP = clamp(raw.topP!, 0, 1);
      if (Number.isFinite(raw.maxTokens)) cleaned.maxTokens = Math.round(clamp(raw.maxTokens!, 1, 200_000));
      if (Object.keys(cleaned).length > 0) scenarioParams[scenario] = cleaned;
    }
  }
  db.prepare(
    `UPDATE account_model_settings
     SET temperature = ?, top_p = ?, max_tokens = ?, context_length = ?, scenario_params = ?, monthly_budget = ?, updated_at = ?
     WHERE user_id = ?`,
  ).run(
    temperature,
    topP,
    maxTokens,
    contextLength,
    JSON.stringify(scenarioParams),
    monthlyBudget,
    Date.now(),
    scope,
  );
  return rowToSettings(readSettingsRow(scope)!);
}

function keyInfo(row: KeyRow): ApiKeyInfo {
  const now = Date.now();
  const cooling = Boolean(row.cooldown_until && row.cooldown_until > now);
  return {
    key_id: row.key_id,
    provider: row.provider,
    label: row.label,
    masked: row.hint,
    source: 'db',
    status: cooling ? 'cooling' : 'active',
    fail_count: row.fail_count,
    cooldown_until: row.cooldown_until,
    last_error: row.last_error,
    last_used_at: row.last_used_at,
    created_at: row.created_at,
  };
}

function envKeyInfo(provider: ProviderDef): ApiKeyInfo {
  const secret = process.env.LLM_API_KEY ?? '';
  return {
    key_id: 'env',
    provider: provider.id,
    label: '环境变量 LLM_API_KEY',
    masked: secret ? maskSecret(secret) : '未配置',
    source: 'env',
    status: secret ? 'active' : 'missing',
    fail_count: 0,
    cooldown_until: null,
    last_error: null,
    last_used_at: null,
    created_at: 0,
  };
}

function noneKeyInfo(provider: ProviderDef): ApiKeyInfo {
  return {
    key_id: 'none',
    provider: provider.id,
    label: '本地模型（无需 Key）',
    masked: '—',
    source: 'none',
    status: 'active',
    fail_count: 0,
    cooldown_until: null,
    last_error: null,
    last_used_at: null,
    created_at: 0,
  };
}

function listKeyRows(providerId: string, scope: string): KeyRow[] {
  return db
    .prepare('SELECT * FROM provider_keys WHERE provider = ? AND user_id = ? ORDER BY created_at DESC')
    .all(providerId, scope) as unknown as KeyRow[];
}

/**
 * 列出当前账号指定 Provider 的密钥元信息，绝不返回明文，也绝不跨账号。
 * @param providerId Provider ID。
 * @param userId 可选账号；不传则取请求上下文。
 */
export function listApiKeys(providerId: string, userId?: string): ApiKeyInfo[] {
  const scope = normalizeScope(userId);
  const provider = requireProvider(providerId);
  assertProviderAllowed(provider, scope);
  if (!provider.requiresKey) return [noneKeyInfo(provider)];
  const rows = listKeyRows(provider.id, scope);
  if (provider.id === 'env' && scope === SYSTEM_SCOPE) {
    return [envKeyInfo(provider), ...rows.map(keyInfo)];
  }
  return rows.map(keyInfo);
}

/**
 * 统计当前账号某 Provider 的可用 Key 数量（含平台环境变量 Key）。
 * @param providerId Provider ID。
 * @param userId 可选账号；不传则取请求上下文。
 */
export function countApiKeys(providerId: string, userId?: string): number {
  const scope = normalizeScope(userId);
  const provider = findProvider(providerId);
  if (!provider) return 0;
  if (!provider.requiresKey) return 1;
  if (provider.id === 'env' && scope !== SYSTEM_SCOPE) return 0;
  const rows = db
    .prepare('SELECT COUNT(*) AS n FROM provider_keys WHERE provider = ? AND user_id = ?')
    .get(provider.id, scope) as { n: number };
  const env = provider.id === 'env' && scope === SYSTEM_SCOPE && process.env.LLM_API_KEY ? 1 : 0;
  return Number(rows.n ?? 0) + env;
}

/**
 * 加密并保存新密钥到当前账号。
 * @param providerId Provider ID。
 * @param label 展示标签。
 * @param apiKey 明文密钥。
 * @param userId 可选账号；不传则取请求上下文。
 * @returns 新密钥元信息。
 */
export function saveApiKey(
  providerId: string,
  label: string,
  apiKey: string,
  userId?: string,
): ApiKeyInfo {
  const scope = normalizeScope(userId);
  const provider = requireProvider(providerId);
  assertProviderAllowed(provider, scope);
  if (!provider.requiresKey) throw new Error('该 Provider 无需 API Key');
  const secret = apiKey.trim();
  if (!secret) throw new Error('API Key 不能为空');
  const existingCount = db
    .prepare('SELECT COUNT(*) AS n FROM provider_keys WHERE provider = ? AND user_id = ?')
    .get(provider.id, scope) as { n: number };
  if (Number(existingCount.n ?? 0) >= USER_KEY_MAX_PER_PROVIDER) {
    throw new Error(`每个 Provider 最多保存 ${USER_KEY_MAX_PER_PROVIDER} 个 API Key`);
  }
  const created = Date.now();
  const id = randomUUID();
  db.prepare(
    `INSERT INTO provider_keys
      (key_id, user_id, provider, label, encrypted_key, hint, fail_count, cooldown_until, last_error, last_used_at, created_at, crypto_version, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, ?, 2, ?)`,
  ).run(
    id,
    scope,
    provider.id,
    label.trim() || '未命名密钥',
    encryptSecret(secret, keyAad(scope, provider.id, id)),
    maskSecret(secret),
    created,
    created,
  );
  return keyInfo(db.prepare('SELECT * FROM provider_keys WHERE key_id = ?').get(id) as unknown as KeyRow);
}

/**
 * 读取当前账号指定密钥的元信息（不含明文）。
 * @param keyId 密钥 ID。
 * @param userId 可选账号；不传则取请求上下文。
 */
export function getApiKeyInfo(keyId: string, userId?: string): ApiKeyInfo {
  const scope = normalizeScope(userId);
  if (keyId === 'env' || keyId === 'none') throw new Error('该密钥不可查看');
  return keyInfo(requireOwnedKeyRow(keyId, scope));
}

/**
 * 运营排查用：只看账号自己的配置与 Key，不受平台兜底影响。
 * @param userId 账号。
 */
export function getUserModelState(userId: string): { configured: boolean; hasKey: boolean } {
  const row = readSettingsRow(userId);
  if (!row) return { configured: false, hasKey: false };
  const provider = findProvider(row.provider);
  if (!provider) return { configured: false, hasKey: false };
  if (!provider.requiresKey) return { configured: true, hasKey: false };
  const hasKey = countApiKeys(provider.id, userId) > 0;
  return { configured: hasKey, hasKey };
}

function requireOwnedKeyRow(keyId: string, scope: string): KeyRow {
  const row = db.prepare('SELECT * FROM provider_keys WHERE key_id = ?').get(keyId) as KeyRow | undefined;
  if (!row || row.user_id !== scope) throw new ModelKeyNotFoundError('密钥不存在或不属于当前账号');
  return row;
}

/**
 * 更新当前账号密钥的标签或密钥值。空 apiKey 表示只改标签。
 * @param keyId 密钥 ID。
 * @param input 新标签与新密钥。
 * @param userId 可选账号；不传则取请求上下文。
 * @returns 更新后的元信息。
 */
export function updateApiKey(
  keyId: string,
  input: { label?: string; apiKey?: string },
  userId?: string,
): ApiKeyInfo {
  const scope = normalizeScope(userId);
  if (keyId === 'env' || keyId === 'none') throw new Error('该密钥不可更新');
  const existing = requireOwnedKeyRow(keyId, scope);
  const label = input.label?.trim() || existing.label;
  const secret = input.apiKey?.trim() ?? '';
  const now = Date.now();

  if (secret) {
    db.prepare(
      `UPDATE provider_keys
       SET label = ?, encrypted_key = ?, hint = ?, crypto_version = 2, fail_count = 0, cooldown_until = NULL, last_error = NULL, updated_at = ?
       WHERE key_id = ? AND user_id = ?`,
    ).run(label, encryptSecret(secret, keyAad(scope, existing.provider, keyId)), maskSecret(secret), now, keyId, scope);
  } else {
    db.prepare('UPDATE provider_keys SET label = ?, updated_at = ? WHERE key_id = ? AND user_id = ?')
      .run(label, now, keyId, scope);
  }
  return keyInfo(db.prepare('SELECT * FROM provider_keys WHERE key_id = ?').get(keyId) as unknown as KeyRow);
}

/**
 * 删除当前账号的指定密钥；不能删除其他账号或平台环境变量密钥。
 * @param keyId 密钥 ID。
 * @param userId 可选账号；不传则取请求上下文。
 */
export function deleteApiKey(keyId: string, userId?: string): void {
  const scope = normalizeScope(userId);
  if (keyId === 'env' || keyId === 'none') throw new Error('该密钥不可删除');
  const row = requireOwnedKeyRow(keyId, scope);
  db.prepare('DELETE FROM provider_keys WHERE key_id = ? AND user_id = ?').run(row.key_id, scope);
}

function decryptRow(row: KeyRow): string {
  const aad = keyAad(row.user_id, row.provider, row.key_id);
  const secret = decryptSecret(row.encrypted_key, aad);
  if (row.crypto_version !== 2 || !row.encrypted_key.startsWith('v2.')) {
    const now = Date.now();
    db.prepare(
      'UPDATE provider_keys SET encrypted_key = ?, crypto_version = 2, updated_at = ? WHERE key_id = ? AND user_id = ?',
    ).run(encryptSecret(secret, aad), now, row.key_id, row.user_id);
  }
  return secret;
}

/**
 * 读取并解密当前账号的单个密钥。
 * @param keyId 密钥 ID。
 * @param userId 可选账号；不传则取请求上下文。
 * @returns 密钥 ID、标签和明文。
 */
export function getKeySecret(
  keyId: string,
  userId?: string,
): { keyId: string; label: string; apiKey: string; updatedAt: number; hint: string } {
  const scope = normalizeScope(userId);
  if (keyId === 'env') {
    if (scope !== SYSTEM_SCOPE) throw new Error('该密钥仅供平台使用');
    const secret = process.env.LLM_API_KEY;
    if (!secret) throw new Error('环境变量 LLM_API_KEY 未配置');
    return { keyId: 'env', label: '环境变量', apiKey: secret, updatedAt: 0, hint: maskSecret(secret) };
  }
  if (keyId === 'none') return { keyId: 'none', label: '本地模型', apiKey: '', updatedAt: 0, hint: '' };
  const row = requireOwnedKeyRow(keyId, scope);
  return {
    keyId: row.key_id,
    label: row.label,
    apiKey: decryptRow(row),
    updatedAt: row.updated_at ?? row.created_at,
    hint: row.hint,
  };
}

/**
 * 解析当前账号某 Provider 的可用密钥列表；可优先指定单个 keyId。
 * @param providerId Provider ID。
 * @param options 可选的优先密钥与账号。
 * @returns 解密后的候选密钥。
 */
export function resolveApiKeys(
  providerId: string,
  options: { keyId?: string; userId?: string } = {},
): ResolvedKey[] {
  const scope = normalizeScope(options.userId);
  const provider = requireProvider(providerId);
  assertProviderAllowed(provider, scope);
  if (!provider.requiresKey) {
    return [{ key_id: 'none', label: '本地模型', apiKey: '', source: 'none', cooldownUntil: null }];
  }
  if (options.keyId) {
    const picked = getKeySecret(options.keyId, scope);
    return [{
      key_id: picked.keyId,
      label: picked.label,
      apiKey: picked.apiKey,
      source: options.keyId === 'env' ? 'env' : 'db',
      cooldownUntil: null,
      updatedAt: picked.updatedAt,
      hint: picked.hint,
    }];
  }

  const now = Date.now();
  const rows = db
    .prepare(
      `SELECT * FROM provider_keys
       WHERE provider = ? AND user_id = ?
       ORDER BY CASE WHEN last_used_at IS NULL THEN 0 ELSE last_used_at END ASC, created_at ASC`,
    )
    .all(provider.id, scope) as unknown as KeyRow[];
  const keys: ResolvedKey[] = rows.map((row) => ({
    key_id: row.key_id,
    label: row.label,
    apiKey: decryptRow(row),
    source: 'db' as const,
    cooldownUntil: row.cooldown_until && row.cooldown_until > now ? row.cooldown_until : null,
    updatedAt: row.updated_at ?? row.created_at,
    hint: row.hint,
  }));

  if (provider.id === 'env' && scope === SYSTEM_SCOPE) {
    const secret = process.env.LLM_API_KEY;
    if (secret) {
      keys.push({
        key_id: 'env',
        label: '环境变量',
        apiKey: secret,
        source: 'env',
        cooldownUntil: null,
        updatedAt: 0,
        hint: maskSecret(secret),
      });
    }
  }
  return keys;
}

/**
 * 记录密钥最近使用时间。
 * @param keyId 密钥 ID。
 */
export function markKeyUsed(keyId: string): void {
  if (keyId === 'env' || keyId === 'none') return;
  db.prepare('UPDATE provider_keys SET last_used_at = ? WHERE key_id = ?').run(Date.now(), keyId);
}

/**
 * 判断密钥是否仍在失败冷却窗口。
 * @param keyId 密钥 ID。
 * @returns 冷却中为 true。
 */
export function keyIsCooling(keyId: string): boolean {
  if (keyId === 'env' || keyId === 'none') return false;
  const row = db.prepare('SELECT cooldown_until FROM provider_keys WHERE key_id = ?').get(keyId) as
    | { cooldown_until: number | null }
    | undefined;
  return Boolean(row?.cooldown_until && row.cooldown_until > Date.now());
}

/**
 * 成功后清理失败计数和冷却状态。
 * @param keyId 密钥 ID。
 */
export function markKeySuccess(keyId: string): void {
  if (keyId === 'env' || keyId === 'none') return;
  db.prepare(
    'UPDATE provider_keys SET fail_count = 0, cooldown_until = NULL, last_error = NULL, last_used_at = ? WHERE key_id = ?',
  ).run(Date.now(), keyId);
}

/**
 * 累计失败次数并按错误类型设置冷却；认证错误冷却更久。
 * @param keyId 密钥 ID。
 * @param statusCode HTTP 状态；网络错误可为 null。
 * @param message 最近错误。
 */
export function markKeyFailure(keyId: string, statusCode: number | null, message: string): void {
  if (keyId === 'env' || keyId === 'none') return;
  const row = db.prepare('SELECT * FROM provider_keys WHERE key_id = ?').get(keyId) as KeyRow | undefined;
  if (!row) return;
  const failCount = row.fail_count + 1;
  const cooldownMs =
    statusCode === 401 || statusCode === 403
      ? 15 * 60_000
      : statusCode === 429
        ? Math.min(10 * 60_000, 60_000 * failCount)
        : statusCode && statusCode >= 500
          ? Math.min(5 * 60_000, 30_000 * failCount)
          : 60_000;
  db.prepare(
    'UPDATE provider_keys SET fail_count = ?, cooldown_until = ?, last_error = ? WHERE key_id = ?',
  ).run(failCount, Date.now() + cooldownMs, message.slice(0, 500), keyId);
}

/**
 * 生成当前账号某 Provider 无可用密钥时的可操作提示。
 * @param providerId Provider ID。
 * @param userId 可选账号；不传则取请求上下文。
 * @returns 提示文本。
 */
export function keyAvailabilityMessage(providerId: string, userId?: string): string {
  const scope = normalizeScope(userId);
  const provider = findProvider(providerId);
  if (!provider?.requiresKey) return '';
  const keys = resolveApiKeys(providerId, { userId: scope });
  if (keys.length > 0) return '';
  if (provider.id === 'env') {
    return scope === SYSTEM_SCOPE ? '环境变量 LLM_API_KEY 未配置' : '尚未配置 API Key';
  }
  const rows = db
    .prepare('SELECT cooldown_until FROM provider_keys WHERE provider = ? AND user_id = ?')
    .all(providerId, scope) as unknown as { cooldown_until: number | null }[];
  if (rows.length === 0) return '尚未配置 API Key';
  const next = rows
    .map((row) => row.cooldown_until ?? 0)
    .filter((value) => value > Date.now())
    .sort((a, b) => a - b)[0];
  return next
    ? `全部密钥处于冷却，最早 ${new Date(next).toLocaleTimeString('zh-CN')} 恢复`
    : '没有可用密钥';
}

/**
 * 仅用于兼容旧代码：刷新当前账号设置行的 updated_at。
 * @param userId 可选账号。
 */
export function touchSettings(userId?: string): void {
  const scope = normalizeScope(userId);
  db.prepare('UPDATE account_model_settings SET updated_at = ? WHERE user_id = ?').run(Date.now(), scope);
}
