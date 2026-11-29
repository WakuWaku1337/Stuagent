/**
 * 用户自助模型 API：/api/me/model、/api/me/keys、/api/me/model/test。
 */

import type { ApiKeyInfo, ProviderOption, ReasoningLevel, ScenarioParams } from './data';

export interface MyModelInfo {
  provider: string;
  providerName: string;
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
  scope: string;
  settingsScope: string;
  source: 'user' | 'platform' | 'none';
  configured: boolean;
  keyCount: number;
  providers: ProviderOption[];
  reasoningOptions: Record<ReasoningLevel, string>;
  policy: {
    autonomy: boolean;
    platformFallback: boolean;
    allowCustomBaseUrl: boolean;
    allowedHosts: string[];
  };
}

export interface MyModelKeyInfo extends ApiKeyInfo {}

export interface OnboardingInfo {
  configured: boolean;
  hasKey: boolean;
  effective_configured: boolean;
  source: 'user' | 'platform' | 'none';
  provider: string;
  model: string;
  recommended_provider: string | null;
  policy: { autonomy: boolean; platformFallback: boolean; allowCustomBaseUrl: boolean };
}

interface ApiError {
  code?: string;
  error?: string;
  message?: string;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => null)) as T | ApiError | null;
  if (!response.ok) {
    const error = (data ?? {}) as ApiError;
    throw Object.assign(new Error(error.message ?? error.error ?? `请求失败（${response.status}）`), {
      code: error.code,
      status: response.status,
    });
  }
  return data as T;
}

const json = { 'Content-Type': 'application/json' };

export const meApi = {
  model: () => request<MyModelInfo>('/api/me/model'),
  updateModel: (body: { provider: string; model: string; baseUrl?: string; contextLength?: number }) =>
    request<MyModelInfo>('/api/me/model', { method: 'PUT', headers: json, body: JSON.stringify(body) }),
  updateReasoning: (reasoning: ReasoningLevel) =>
    request<MyModelInfo>('/api/me/reasoning', { method: 'PUT', headers: json, body: JSON.stringify({ reasoning }) }),
  updateGeneration: (body: {
    temperature: number;
    topP: number;
    maxTokens: number;
    contextLength: number;
    monthlyBudget: number;
    scenarioParams: Record<string, { temperature?: number; topP?: number; maxTokens?: number }>;
  }) =>
    request<MyModelInfo>('/api/me/generation', { method: 'PUT', headers: json, body: JSON.stringify(body) }),
  keys: (provider: string) =>
    request<{ provider: string; keys: MyModelKeyInfo[] }>(
      `/api/me/keys?provider=${encodeURIComponent(provider)}`,
    ),
  saveKey: (body: { provider: string; label?: string; apiKey: string; model?: string; baseUrl?: string }) =>
    request<{ key: MyModelKeyInfo }>('/api/me/keys', {
      method: 'PUT',
      headers: json,
      body: JSON.stringify({ action: 'save', ...body }),
    }),
  updateKey: (body: { keyId: string; label?: string; apiKey?: string; model?: string; baseUrl?: string }) =>
    request<{ key: MyModelKeyInfo }>('/api/me/keys', {
      method: 'PUT',
      headers: json,
      body: JSON.stringify({ action: 'update', ...body }),
    }),
  deleteKey: (keyId: string) =>
    request<{ deleted: string }>('/api/me/keys', {
      method: 'PUT',
      headers: json,
      body: JSON.stringify({ action: 'delete', keyId }),
    }),
  test: (body: { provider?: string; model?: string; baseUrl?: string; apiKey?: string }) =>
    request<{ ok: boolean; latencyMs: number; provider: string; model: string; message: string }>(
      '/api/me/model/test',
      { method: 'POST', headers: json, body: JSON.stringify(body) },
    ),
  onboarding: () => request<OnboardingInfo>('/api/me/onboarding'),
};
