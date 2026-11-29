/**
 * 用户自助模型路由：当前账号的模型设置、API Key、连通性测试与首启状态。
 * 认证与 CSRF 已在 /api/* 全局挂载，这里不再挂 requireAdmin。
 */

import { Hono, type Context } from 'hono';
import { currentUserId } from '../learning/context.ts';
import { recordAuthEvent } from '../auth/service.ts';
import { testConnection } from '../learning/llm.ts';
import { resetPiRuntime } from '../pi.ts';
import {
  findProvider,
  listProviders,
  REASONING_LABELS,
  type ReasoningLevel,
} from '../settings/providers.ts';
import {
  deleteApiKey,
  getAccountSettings,
  getApiKeyInfo,
  getUserModelState,
  listApiKeys,
  saveApiKey,
  SYSTEM_SCOPE,
  updateApiKey,
  updateGeneration,
  updateModel,
  updateReasoning,
} from '../settings/store.ts';
import {
  FeatureDisabledError,
  ModelTestFailedError,
  UnsafeBaseUrlError,
  UserModelError,
} from '../settings/errors.ts';
import { assertBaseUrlAllowed } from '../settings/url-guard.ts';
import { consumeRateLimit } from '../settings/rate-limit.ts';
import {
  MODEL_BASE_URL_ALLOWED_HOSTS,
  USER_MODEL_TEST_PER_MIN,
  allowCustomBaseUrl,
  platformFallbackEnabled,
  userModelAutonomyEnabled,
} from '../config.ts';

const me = new Hono();

function errorResponse(c: Context, error: unknown): Response {
  if (error instanceof UserModelError) {
    return c.json({ code: error.code, error: error.message, message: error.message }, error.status as 400);
  }
  return c.json(
    {
      code: 'MODEL_ERROR',
      error: error instanceof Error ? error.message : String(error),
      message: '模型设置操作失败',
    },
    400,
  );
}

function requireAutonomy(): void {
  if (!userModelAutonomyEnabled()) throw new FeatureDisabledError();
}

function assertUserProvider(providerId: string) {
  const provider = findProvider(providerId);
  if (!provider) throw new UserModelError('Provider 不存在', 400, 'PROVIDER_NOT_FOUND');
  if (provider.env) throw new UserModelError('该 Provider 仅供平台使用', 400, 'PROVIDER_NOT_ALLOWED');
  return provider;
}

function providerListForUser() {
  return listProviders()
    .filter((provider) => !provider.env)
    .map((provider) => ({
      id: provider.id,
      name: provider.name,
      api: provider.api,
      baseUrl: provider.baseUrl,
      requiresKey: provider.requiresKey,
      note: provider.note ?? null,
      models: provider.models,
    }));
}

function effectiveBaseUrl(providerId: string, input: string | undefined): string {
  const provider = assertUserProvider(providerId);
  const current = getAccountSettings();
  return (
    input?.trim() ||
    (current.provider === provider.id ? current.baseUrl : provider.baseUrl) ||
    provider.baseUrl
  ).replace(/\/+$/, '');
}

function modelPayload() {
  const settings = getAccountSettings();
  const provider = findProvider(settings.provider);
  let keyCount = 0;
  try {
    if (settings.provider) keyCount = resolveKeyCount(settings.provider, settings.keyScope);
  } catch {
    keyCount = 0;
  }
  return {
    ...settings,
    providerName: provider?.name ?? settings.provider,
    providers: providerListForUser(),
    policy: {
      autonomy: userModelAutonomyEnabled(),
      platformFallback: platformFallbackEnabled(),
      allowCustomBaseUrl: allowCustomBaseUrl(),
      allowedHosts: MODEL_BASE_URL_ALLOWED_HOSTS,
    },
    keyCount,
    reasoningOptions: REASONING_LABELS,
  };
}

function resolveKeyCount(providerId: string, scope: string): number {
  try {
    return listApiKeys(providerId, scope).filter((key) => key.status !== 'missing').length;
  } catch {
    return 0;
  }
}

async function testOrFail(
  userId: string,
  input: { provider: string; model: string; baseUrl: string; apiKey?: string },
) {
  try {
    return await testConnection({ ...input, scope: userId });
  } catch (error) {
    recordAuthEvent(userId, 'model_test_failed', 'failed', { provider: input.provider });
    throw new ModelTestFailedError(error instanceof Error ? error.message : String(error));
  }
}

me.get('/model', (c) => {
  try {
    return c.json(modelPayload());
  } catch (error) {
    return errorResponse(c, error);
  }
});

me.put('/model', async (c) => {
  try {
    requireAutonomy();
    const userId = currentUserId();
    consumeRateLimit(`${userId}:model-settings`, 30, 60 * 60_000);
    const body = await c.req
      .json<{ provider?: string; model?: string; baseUrl?: string; contextLength?: number }>()
      .catch(() => null);
    if (!body?.provider || !body.model) {
      throw new UserModelError('provider / model 必填', 400, 'INVALID_BODY');
    }
    const provider = assertUserProvider(body.provider);
    const baseUrl = await assertBaseUrlAllowed(
      provider.id,
      effectiveBaseUrl(provider.id, body.baseUrl),
      userId,
    );
    updateModel(
      {
        provider: provider.id,
        model: body.model,
        baseUrl,
        contextLength: body.contextLength,
      },
      userId,
    );
    resetPiRuntime(userId);
    recordAuthEvent(userId, 'model_changed', 'success', { provider: provider.id, model: body.model });
    return c.json(modelPayload());
  } catch (error) {
    return errorResponse(c, error);
  }
});

me.put('/reasoning', async (c) => {
  try {
    requireAutonomy();
    const userId = currentUserId();
    consumeRateLimit(`${userId}:model-settings`, 30, 60 * 60_000);
    const body = await c.req.json<{ reasoning?: string }>().catch(() => null);
    if (!body?.reasoning) throw new UserModelError('reasoning 必填', 400, 'INVALID_BODY');
    updateReasoning(body.reasoning as ReasoningLevel, userId);
    resetPiRuntime(userId);
    return c.json(modelPayload());
  } catch (error) {
    return errorResponse(c, error);
  }
});

me.put('/generation', async (c) => {
  try {
    requireAutonomy();
    const userId = currentUserId();
    consumeRateLimit(`${userId}:model-settings`, 30, 60 * 60_000);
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
    if (!body) throw new UserModelError('请求体必须是 JSON', 400, 'INVALID_BODY');
    updateGeneration(body, userId);
    resetPiRuntime(userId);
    return c.json(modelPayload());
  } catch (error) {
    return errorResponse(c, error);
  }
});

me.get('/keys', (c) => {
  try {
    const settings = getAccountSettings();
    const providerId = c.req.query('provider') ?? settings.provider;
    if (!providerId) return c.json({ provider: '', keys: [] });
    if (providerId === 'env') return c.json({ provider: 'env', keys: [] });
    const provider = assertUserProvider(providerId);
    return c.json({ provider: provider.id, keys: listApiKeys(provider.id, currentUserId()) });
  } catch (error) {
    return errorResponse(c, error);
  }
});

me.put('/keys', async (c) => {
  try {
    requireAutonomy();
    const userId = currentUserId();
    consumeRateLimit(`${userId}:model-key`, 20, 60 * 60_000);
    const body = await c.req
      .json<{
        action?: 'save' | 'update' | 'delete';
        provider?: string;
        label?: string;
        apiKey?: string;
        keyId?: string;
        model?: string;
        baseUrl?: string;
      }>()
      .catch(() => null);
    if (!body?.action) throw new UserModelError('action 必填', 400, 'INVALID_BODY');

    if (body.action === 'delete') {
      if (!body.keyId) throw new UserModelError('keyId 必填', 400, 'INVALID_BODY');
      deleteApiKey(body.keyId, userId);
      resetPiRuntime(userId);
      recordAuthEvent(userId, 'model_key_deleted', 'success', { key_id: body.keyId });
      return c.json({ deleted: body.keyId });
    }

    if (body.action === 'update') {
      if (!body.keyId) throw new UserModelError('keyId 必填', 400, 'INVALID_BODY');
      const existing = getApiKeyInfo(body.keyId, userId);
      const provider = assertUserProvider(existing.provider);
      const apiKey = body.apiKey?.trim() ?? '';
      if (apiKey) {
        const current = getAccountSettings();
        const modelId =
          body.model ?? (current.provider === provider.id ? current.model : provider.models[0]?.id);
        if (!modelId) throw new UserModelError('请先选择模型', 400, 'MODEL_REQUIRED');
        const baseUrl = await assertBaseUrlAllowed(
          provider.id,
          effectiveBaseUrl(provider.id, body.baseUrl),
          userId,
        );
        await testOrFail(userId, {
          provider: provider.id,
          model: modelId,
          baseUrl,
          apiKey,
        });
      }
      const key = updateApiKey(body.keyId, { label: body.label, apiKey }, userId);
      resetPiRuntime(userId);
      recordAuthEvent(userId, 'model_key_saved', 'success', {
        provider: provider.id,
        key_id: key.key_id,
        action: 'update',
      });
      return c.json({ key });
    }

    if (!body.provider || !body.apiKey?.trim()) {
      throw new UserModelError('provider / apiKey 必填', 400, 'INVALID_BODY');
    }
    const provider = assertUserProvider(body.provider);
    const current = getAccountSettings();
    const modelId =
      body.model ?? (current.provider === provider.id ? current.model : provider.models[0]?.id);
    if (!modelId) throw new UserModelError('请先选择模型', 400, 'MODEL_REQUIRED');
    const baseUrl = await assertBaseUrlAllowed(
      provider.id,
      effectiveBaseUrl(provider.id, body.baseUrl),
      userId,
    );
    await testOrFail(userId, {
      provider: provider.id,
      model: modelId,
      baseUrl,
      apiKey: body.apiKey,
    });
    const key = saveApiKey(provider.id, body.label ?? '默认密钥', body.apiKey, userId);
    resetPiRuntime(userId);
    recordAuthEvent(userId, 'model_key_saved', 'success', {
      provider: provider.id,
      key_id: key.key_id,
      action: 'save',
    });
    return c.json({ key });
  } catch (error) {
    return errorResponse(c, error);
  }
});

me.post('/model/test', async (c) => {
  try {
    const userId = currentUserId();
    consumeRateLimit(`${userId}:model-test`, USER_MODEL_TEST_PER_MIN, 60_000);
    const body = await c.req
      .json<{ provider?: string; model?: string; baseUrl?: string; apiKey?: string }>()
      .catch(() => null);
    const current = getAccountSettings();
    const providerId = body?.provider ?? current.provider;
    if (!providerId) throw new UserModelError('请先选择 Provider', 400, 'PROVIDER_REQUIRED');
    const provider = assertUserProvider(providerId);
    const modelId = body?.model ?? (current.provider === provider.id ? current.model : provider.models[0]?.id);
    if (!modelId) throw new UserModelError('请先选择模型', 400, 'MODEL_REQUIRED');
    const baseUrl = await assertBaseUrlAllowed(
      provider.id,
      body?.baseUrl?.trim() || (current.provider === provider.id ? current.baseUrl : provider.baseUrl),
      userId,
    );
    const result = await testOrFail(userId, {
      provider: provider.id,
      model: modelId,
      baseUrl,
      apiKey: body?.apiKey,
    });
    return c.json(result);
  } catch (error) {
    return errorResponse(c, error);
  }
});

me.get('/onboarding', (c) => {
  const settings = getAccountSettings();
  const own = getUserModelState(currentUserId());
  const recommended = listProviders().find((provider) => !provider.env && provider.requiresKey);
  return c.json({
    configured: own.configured,
    hasKey: own.hasKey,
    effective_configured: settings.configured,
    source: settings.source,
    provider: settings.provider,
    model: settings.model,
    recommended_provider: recommended?.id ?? null,
    policy: {
      autonomy: userModelAutonomyEnabled(),
      platformFallback: platformFallbackEnabled(),
      allowCustomBaseUrl: allowCustomBaseUrl(),
    },
  });
});

me.get('/providers', (c) => c.json({ providers: providerListForUser(), reasoningOptions: REASONING_LABELS }));

export default me;
