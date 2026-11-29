/**
 * 实例设置 HTTP 路由：模型参数、场景参数、API Key 与连通性测试。
 */

import { Hono } from 'hono';
import { testConnection } from '../learning/llm.ts';
import { resetPiRuntime } from '../pi.ts';
import { findProvider, listProviders, REASONING_LABELS, type ReasoningLevel } from '../settings/providers.ts';
import {
  deleteApiKey,
  getAccountSettings,
  listApiKeys,
  resolveApiKeys,
  saveApiKey,
  SYSTEM_SCOPE,
  updateApiKey,
  updateGeneration,
  updateModel,
  updateReasoning,
} from '../settings/store.ts';
import { requireAdmin } from '../auth/middleware.ts';

const settings = new Hono();
settings.use('*', requireAdmin);

function reasoningValue(value: unknown): ReasoningLevel {
  return value === 'low' || value === 'high' ? value : 'medium';
}

// Provider/模型与生成参数。
settings.get('/providers', (c) => {
  const current = getAccountSettings(SYSTEM_SCOPE);
  return c.json({
    providers: listProviders().map((provider) => ({
      id: provider.id,
      name: provider.name,
      api: provider.api,
      baseUrl: provider.baseUrl,
      requiresKey: provider.requiresKey,
      note: provider.note ?? null,
      env: Boolean(provider.env),
      models: provider.models,
    })),
    reasoningOptions: REASONING_LABELS,
    current,
  });
});

settings.get('/model', (c) => {
  const current = getAccountSettings(SYSTEM_SCOPE);
  const provider = findProvider(current.provider);
  let keyCount = 0;
  try {
    keyCount = resolveApiKeys(current.provider, { userId: SYSTEM_SCOPE }).length;
  } catch {
    keyCount = 0;
  }
  return c.json({
    ...current,
    providerName: provider?.name ?? current.provider,
    requiresKey: provider?.requiresKey ?? true,
    configured: provider ? !provider.requiresKey || keyCount > 0 : false,
    keyCount,
    reasoningOptions: REASONING_LABELS,
  });
});

settings.put('/model', async (c) => {
  const body = await c.req
    .json<{ provider?: string; model?: string; baseUrl?: string; contextLength?: number }>()
    .catch(() => null);
  if (!body?.provider || !body.model) return c.json({ error: 'provider / model 必填' }, 400);
  try {
    const updated = updateModel({
      provider: body.provider,
      model: body.model,
      baseUrl: body.baseUrl,
      contextLength: body.contextLength,
    }, SYSTEM_SCOPE);
    resetPiRuntime(SYSTEM_SCOPE);
    return c.json(updated);
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
  }
});

settings.put('/reasoning', async (c) => {
  const body = await c.req.json<{ reasoning?: string }>().catch(() => null);
  if (!body?.reasoning) return c.json({ error: 'reasoning 必填' }, 400);
  try {
    const updated = updateReasoning(body.reasoning as ReasoningLevel, SYSTEM_SCOPE);
    resetPiRuntime(SYSTEM_SCOPE);
    return c.json(updated);
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
  }
});

settings.get('/generation', (c) => c.json(getAccountSettings(SYSTEM_SCOPE)));

settings.put('/generation', async (c) => {
  const body = await c.req
    .json<{
      temperature?: number;
      topP?: number;
      maxTokens?: number;
      contextLength?: number;
      scenarioParams?: Record<string, { temperature?: number; topP?: number; maxTokens?: number }>;
      monthlyBudget?: number;
    }>()
    .catch(() => null);
  if (!body) return c.json({ error: '请求体必须是 JSON' }, 400);
  try {
    const updated = updateGeneration(body, SYSTEM_SCOPE);
    resetPiRuntime(SYSTEM_SCOPE);
    return c.json(updated);
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
  }
});

// API Key 加密存储与冷却状态。
settings.get('/keys', (c) => {
  const providerId = c.req.query('provider') ?? getAccountSettings(SYSTEM_SCOPE).provider;
  try {
    return c.json({ provider: providerId, keys: listApiKeys(providerId, SYSTEM_SCOPE) });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
  }
});

settings.put('/apikey', async (c) => {
  const body = await c.req
    .json<{
      action?: 'save' | 'delete';
      provider?: string;
      label?: string;
      apiKey?: string;
      keyId?: string;
      model?: string;
      baseUrl?: string;
    }>()
    .catch(() => null);
  if (!body) return c.json({ error: '请求体必须是 JSON' }, 400);
  try {
    if (body.action === 'delete') {
      if (!body.keyId) return c.json({ error: 'keyId 必填' }, 400);
      deleteApiKey(body.keyId, SYSTEM_SCOPE);
      resetPiRuntime(SYSTEM_SCOPE);
      return c.json({ deleted: body.keyId });
    }
    if (!body.provider || !body.apiKey) return c.json({ error: 'provider / apiKey 必填' }, 400);
    const provider = findProvider(body.provider);
    if (!provider) return c.json({ error: 'Provider 不存在' }, 404);
    const current = getAccountSettings(SYSTEM_SCOPE);
    const modelId =
      body.model ??
      (current.provider === provider.id ? current.model : provider.models[0]?.id);
    if (!modelId) return c.json({ error: '请先选择模型' }, 400);
    const baseUrl =
      body.baseUrl ?? (current.provider === provider.id ? current.baseUrl : provider.baseUrl);
    // 保存前做一次最小调用，失败不入库
    await testConnection({
      provider: provider.id,
      model: modelId,
      baseUrl,
      apiKey: body.apiKey,
      scope: SYSTEM_SCOPE,
    });
    const key = body.keyId
      ? updateApiKey(body.keyId, { label: body.label ?? '默认密钥', apiKey: body.apiKey }, SYSTEM_SCOPE)
      : saveApiKey(provider.id, body.label ?? '默认密钥', body.apiKey, SYSTEM_SCOPE);
    resetPiRuntime(SYSTEM_SCOPE);
    return c.json({ key });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 422);
  }
});

// 模型连通性测试。
settings.post('/test', async (c) => {
  const body = await c.req
    .json<{
      provider?: string;
      model?: string;
      baseUrl?: string;
      apiKey?: string;
      keyId?: string;
    }>()
    .catch(() => null);
  const current = getAccountSettings(SYSTEM_SCOPE);
  const providerId = body?.provider ?? current.provider;
  const provider = findProvider(providerId);
  if (!provider) return c.json({ ok: false, error: 'Provider 不存在' }, 404);
  try {
    const result = await testConnection({
      provider: providerId,
      model: body?.model ?? (current.provider === providerId ? current.model : provider.models[0]?.id),
      baseUrl: body?.baseUrl ?? (current.provider === providerId ? current.baseUrl : provider.baseUrl),
      apiKey: body?.apiKey,
      keyId: body?.keyId,
      scope: SYSTEM_SCOPE,
    });
    return c.json(result);
  } catch (error) {
    return c.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      422,
    );
  }
});

export default settings;