/**
 * Pi Agent 运行时：按账号 + 配置指纹隔离模型注册表与 AgentSession，控制并发和对话锁，
 * 并输出流式事件与续写结果。
 */

import { createHash } from 'node:crypto';
import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AgentSession,
  ModelRegistry,
  ModelRuntime,
  SessionManager,
  createAgentSession,
} from '@earendil-works/pi-coding-agent';
import { createKnowledgeTool } from './rag/tool.ts';
import type { Citation } from './rag/service.ts';
import { createLearningTools } from './learning/tools.ts';
import { currentLearnerId, currentUserId } from './learning/context.ts';
import { createMcpTools } from './mcp/service.ts';
import { profileContext } from './learning/memory.ts';
import { redactPII } from './security/guard.ts';
import { AGENTS, type AgentId } from './agents/roles.ts';
import {
  MAX_CONTINUATIONS,
  continuationPrompt,
  looksIncomplete,
  mergeContinuation,
} from './chat/integrity.ts';
import { findProvider, modelOrDefault, modelSupportsVision, type ProviderDef, type ReasoningLevel } from './settings/providers.ts';
import {
  getAccountSettings,
  keyAvailabilityMessage,
  keyIsCooling,
  markKeyFailure,
  markKeySuccess,
  markKeyUsed,
  resolveApiKeys,
  SYSTEM_SCOPE,
  type ModelSettings,
  type ResolvedKey,
  type ResolvedSettings,
} from './settings/store.ts';
import { ModelNotConfiguredError } from './settings/errors.ts';
import { assertBaseUrlAllowed } from './settings/url-guard.ts';
import { recordUsage } from './usage/store.ts';
import {
  AGENT_MAX_TOOL_STEPS,
  AGENT_RUNTIME_MAX,
  AGENT_RUNTIME_TTL_MIN,
  AGENT_SESSION_MAX,
  AGENT_SESSION_PER_USER,
  AGENT_SESSION_TTL_MIN,
  AGENT_TOKEN_BUDGET,
  AGENT_WALL_CLOCK_MS,
  HISTORY_ITEM_MAX_CHARS,
  LLM_KEY_MAX_ATTEMPTS,
  allowCustomBaseUrl,
  historyReplayLimit,
  platformFallbackEnabled,
  userModelAutonomyEnabled,
} from './config.ts';
import { currentTraceId } from './trace.ts';
import { SessionCache } from './chat/session-cache.ts';
import { orderKeyCandidates } from './chat/key-selection.ts';
import { acquireConversationLock, ConversationBusyError } from './chat/lock.ts';
import { chatGate } from './chat/gate.ts';

const serverRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const dataRoot = process.env.EDU_DATA_DIR?.trim()
  ? resolve(process.env.EDU_DATA_DIR)
  : join(serverRoot, 'data');
const agentDir = join(dataRoot, 'pi-agent');
const workspaceRoot = join(serverRoot, 'agent-workspace');

export interface ChatEvent {
  type: 'delta' | 'done' | 'error' | 'citations' | 'continuation' | 'incomplete' | 'thinking';
  text?: string;
  message?: string;
  citations?: Citation[];
  attempt?: number;
  reasoning_tokens?: number;
}

export interface ChatImage {
  type: 'image';
  data: string;
  mimeType: string;
}

export interface ChatHistoryItem {
  role: 'user' | 'assistant';
  content: string;
  created_at: number;
  images?: ChatImage[];
}

interface Candidate {
  providerId: string;
  keyId: string;
  keyLabel: string;
}

interface RuntimeBundle {
  runtime: ModelRuntime;
  registry: ModelRegistry;
  candidates: Candidate[];
  scope: string;
  fingerprint: string;
}

export interface ConfigSnapshot {
  scope: string;
  settings: ResolvedSettings;
  provider: ProviderDef;
  keys: ResolvedKey[];
  fingerprint: string;
}

const runtimes = new Map<
  string,
  {
    bundle: Promise<RuntimeBundle>;
    lastUsedAt: number;
    scope: string;
    settingsScope: string;
    fingerprint: string;
  }
>();

const sessions = new SessionCache<AgentSession>({
  max: AGENT_SESSION_MAX,
  ttlMs: AGENT_SESSION_TTL_MIN * 60_000,
});
const citationSinks = new Map<string, (c: Citation[]) => void>();
/** 会话固定的 provider key：同一会话正常路径只使用一个 key */
const conversationKeys = new Map<string, string>();
/** 每个账号独立的轮询游标，避免 A 的请求影响 B 的选 Key 顺序 */
const candidateCursors = new Map<string, number>();

function paramsFor(settings: ModelSettings, scenario: string): Required<{
  temperature: number;
  topP: number;
  maxTokens: number;
}> & { contextLength: number } {
  const override = settings.scenarioParams[scenario] ?? {};
  return {
    temperature: override.temperature ?? settings.temperature,
    topP: override.topP ?? settings.topP,
    maxTokens: override.maxTokens ?? settings.maxTokens,
    contextLength: settings.contextLength,
  };
}

function buildModelEntry(modelId: string, settings: ModelSettings) {
  const provider = findProvider(settings.provider);
  if (!provider) throw new ModelNotConfiguredError(`Provider 不存在：${settings.provider}`);
  const model = modelOrDefault(provider.id, modelId);
  const params = paramsFor(settings, 'chat');
  return {
    provider,
    model,
    entry: {
      id: model.id,
      name: model.name,
      reasoning: model.reasoning,
      input: modelSupportsVision(model) ? ['text', 'image'] : ['text'],
      contextWindow: Math.min(settings.contextLength || model.contextWindow, model.contextWindow),
      maxTokens: Math.min(params.maxTokens, model.maxTokens),
      cost: {
        input: model.inputPrice,
        output: model.outputPrice,
        cacheRead: 0,
        cacheWrite: 0,
      },
      samplingParams: {
        temperature: params.temperature,
        top_p: params.topP,
      },
    },
  };
}

function configFingerprint(scope: string, settings: ResolvedSettings, keys: ResolvedKey[]): string {
  const material = [
    scope,
    settings.provider,
    settings.model,
    settings.baseUrl,
    String(settings.contextLength),
    String(settings.updatedAt),
    ...keys.map((key) => `${key.key_id}:${key.label}:${key.hint ?? ''}:${key.updatedAt ?? 0}`),
  ].join('|');
  return createHash('sha256').update(material).digest('hex').slice(0, 12);
}

/**
 * 一次取齐设置、Key 与指纹，保证一次回答内不会中途换模型。
 * @param scope 账号；不传则取当前请求账号。
 */
export function buildSnapshot(scope?: string): ConfigSnapshot {
  const settings = getAccountSettings(scope);
  if (settings.source === 'none' || !settings.configured) {
    throw new ModelNotConfiguredError();
  }
  const provider = findProvider(settings.provider);
  if (!provider) throw new ModelNotConfiguredError();
  const keys = resolveApiKeys(provider.id, { userId: settings.keyScope });
  if (provider.requiresKey && keys.length === 0) {
    throw new ModelNotConfiguredError(
      keyAvailabilityMessage(provider.id, settings.keyScope) || '尚未配置可用的模型密钥',
    );
  }
  return {
    scope: settings.scope,
    settings,
    provider,
    keys,
    fingerprint: configFingerprint(settings.scope, settings, keys),
  };
}

function sessionKeyOf(scope: string, fingerprint: string, agentId: AgentId, sessionId: string, providerId: string): string {
  return `${scope}:${fingerprint}:${agentId}:${sessionId}:${providerId}`;
}

function conversationKeyOf(scope: string, agentId: AgentId, sessionId: string): string {
  return `${scope}:${agentId}:${sessionId}`;
}

function removeRuntimeEnv(fingerprint: string): void {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith(`EDUPI_RT_${fingerprint}_KEY_`)) delete process.env[key];
  }
}

async function removeRuntimeFiles(fingerprint: string): Promise<void> {
  await Promise.all([
    unlink(join(agentDir, `models-${fingerprint}.json`)).catch(() => undefined),
    unlink(join(agentDir, `auth-${fingerprint}.json`)).catch(() => undefined),
  ]);
}

function cleanupRuntime(fingerprint: string): void {
  const entry = runtimes.get(fingerprint);
  if (!entry) return;
  runtimes.delete(fingerprint);
  removeRuntimeEnv(fingerprint);
  sessions.deleteWhere((key) => key.split(':')[1] === fingerprint);
  for (const key of [...citationSinks.keys()]) {
    if (key.split(':')[1] === fingerprint) citationSinks.delete(key);
  }
  for (const key of [...conversationKeys.keys()]) {
    if (key.startsWith(`${entry.scope}:`)) conversationKeys.delete(key);
  }
  void removeRuntimeFiles(fingerprint);
}

function evictRuntimes(): void {
  if (AGENT_RUNTIME_MAX <= 0 || runtimes.size <= AGENT_RUNTIME_MAX) return;
  const ordered = [...runtimes.entries()].sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
  for (const [fingerprint] of ordered.slice(0, runtimes.size - AGENT_RUNTIME_MAX)) {
    cleanupRuntime(fingerprint);
  }
}

async function cleanupStaleRuntimeFiles(): Promise<void> {
  try {
    const entries = await readdir(agentDir);
    const cutoff = Date.now() - 24 * 60 * 60_000;
    await Promise.all(
      entries
        .filter((name) => /^(models|auth)-[a-f0-9]{12}\.json$/.test(name))
        .map(async (name) => {
          const info = await stat(join(agentDir, name)).catch(() => null);
          if (info && info.mtimeMs < cutoff) await unlink(join(agentDir, name)).catch(() => undefined);
        }),
    );
  } catch {
    // 目录尚未创建或不可读时忽略
  }
}

void cleanupStaleRuntimeFiles();

const runtimeSweeper = setInterval(() => {
  const cutoff = Date.now() - AGENT_RUNTIME_TTL_MIN * 60_000;
  for (const [fingerprint, entry] of [...runtimes.entries()]) {
    if (entry.lastUsedAt < cutoff) cleanupRuntime(fingerprint);
  }
}, 5 * 60_000);
runtimeSweeper.unref?.();

async function createRuntime(snapshot: ConfigSnapshot): Promise<RuntimeBundle> {
  const { fingerprint, provider, settings, keys, scope } = snapshot;
  const modelsPath = join(agentDir, `models-${fingerprint}.json`);
  const authPath = join(agentDir, `auth-${fingerprint}.json`);
  const { entry } = buildModelEntry(settings.model, settings);
  const baseUrl = (settings.baseUrl || provider.baseUrl).replace(/\/+$/, '');
  await mkdir(agentDir, { recursive: true });

  const providers: Record<string, unknown> = {};
  const candidates: Candidate[] = [];
  keys.forEach((key, index) => {
    const providerId = `edupi_${index}`;
    const envName = `EDUPI_RT_${fingerprint}_KEY_${index}`;
    process.env[envName] = key.apiKey;
    providers[providerId] = {
      name: `${provider.name}${key.label ? ` · ${key.label}` : ''}`,
      baseUrl,
      apiKey: `$${envName}`,
      api: provider.api,
      models: [entry],
    };
    candidates.push({ providerId, keyId: key.key_id, keyLabel: key.label });
  });

  await writeFile(modelsPath, JSON.stringify({ providers }, null, 2), { mode: 0o600 });
  // 内置 provider 目录会访问境外 CDN，本地离线模式跳过
  process.env.PI_OFFLINE = '1';
  const runtime = await ModelRuntime.create({
    authPath,
    modelsPath,
    refreshOnCreate: false,
  });
  const registry = new ModelRegistry(runtime);
  for (const candidate of candidates) {
    if (!registry.find(candidate.providerId, entry.id)) {
      throw new Error(
        `models.json 中未找到 ${candidate.providerId}/${entry.id}: ${registry.getError() ?? ''}`,
      );
    }
  }
  return { runtime, registry, candidates, scope, fingerprint };
}

async function getRuntime(snapshot: ConfigSnapshot): Promise<RuntimeBundle> {
  const fingerprint = snapshot.fingerprint;
  const existing = runtimes.get(fingerprint);
  if (existing) {
    existing.lastUsedAt = Date.now();
    return existing.bundle;
  }
  const bundle = createRuntime(snapshot).catch((error) => {
    // 失败不能缓存 rejected Promise，也不能留下半成品文件
    runtimes.delete(fingerprint);
    removeRuntimeEnv(fingerprint);
    void removeRuntimeFiles(fingerprint);
    throw error;
  });
  runtimes.set(fingerprint, {
    bundle,
    lastUsedAt: Date.now(),
    scope: snapshot.scope,
    settingsScope: snapshot.settings.settingsScope,
    fingerprint,
  });
  evictRuntimes();
  return bundle;
}

/**
 * 清空模型运行时和会话缓存。
 * @param scope 只清理指定账号；不传则全量清理（仅测试/停机使用）。
 */
export function resetPiRuntime(scope?: string): void {
  if (scope) {
    for (const [fingerprint, entry] of [...runtimes.entries()]) {
      // 平台兜底账号的 runtime 也要随 __system__ 配置变更一起失效。
      if (entry.scope === scope || entry.settingsScope === scope) cleanupRuntime(fingerprint);
    }
    sessions.deleteWhere((key) => key.startsWith(`${scope}:`));
    for (const key of [...citationSinks.keys()]) {
      if (key.startsWith(`${scope}:`)) citationSinks.delete(key);
    }
    for (const key of [...conversationKeys.keys()]) {
      if (key.startsWith(`${scope}:`)) conversationKeys.delete(key);
    }
    candidateCursors.delete(scope);
    return;
  }
  for (const fingerprint of [...runtimes.keys()]) cleanupRuntime(fingerprint);
  sessions.clear();
  citationSinks.clear();
  conversationKeys.clear();
  candidateCursors.clear();
}

/**
 * 把数据库历史转换为 AgentSession，并注入此前对话；用于缓存未命中时恢复上下文。
 * @param agentId Agent 角色。
 * @param candidate 模型 Key 候选。
 * @param history 历史消息。
 * @param settings 本次快照设置。
 * @returns 已恢复的 SessionManager。
 */
function replaySession(
  agentId: AgentId,
  candidate: Candidate,
  history: ChatHistoryItem[],
  settings: ModelSettings,
): SessionManager {
  const cwd = join(workspaceRoot, 'roles', agentId);
  const manager = SessionManager.inMemory(cwd);
  if (history.length === 0) return manager;
  const provider = findProvider(settings.provider);
  const { model } = buildModelEntry(settings.model, settings);
  for (const item of history.slice(-historyReplayLimit())) {
    const clipped =
      item.content.length > HISTORY_ITEM_MAX_CHARS
        ? `${item.content.slice(0, HISTORY_ITEM_MAX_CHARS)}…`
        : item.content;
    const content = item.role === 'user' ? redactPII(clipped).text : clipped;
    if (!content.trim() && !item.images?.length) continue;
    if (item.role === 'user') {
      const parts: ({ type: 'text'; text: string } | ChatImage)[] = [];
      if (content.trim()) parts.push({ type: 'text', text: content });
      if (item.images?.length) parts.push(...item.images);
      manager.appendMessage({
        role: 'user',
        content: parts.length > 0 ? parts : content,
        timestamp: item.created_at,
      });
      continue;
    }
    manager.appendMessage({
      role: 'assistant',
      content: [{ type: 'text', text: content }],
      api: provider?.api ?? 'openai-completions',
      provider: candidate.providerId,
      model: model.id,
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'stop',
      timestamp: item.created_at,
    });
  }
  return manager;
}

/**
 * 按账号/指纹/会话/Agent/Key 获取缓存 Session；缺失或 Key 变化时重建。
 * @param snapshot 本次配置快照。
 * @param sessionId 运行会话 ID。
 * @param agentId Agent 角色。
 * @param candidate 模型 Key 候选。
 * @param reasoning 思考强度。
 * @param history 恢复用历史。
 * @returns 可执行对话的 AgentSession。
 */
async function getSession(
  snapshot: ConfigSnapshot,
  sessionId: string,
  agentId: AgentId,
  candidate: Candidate,
  reasoning: ReasoningLevel,
  history: ChatHistoryItem[] = [],
): Promise<AgentSession> {
  const key = sessionKeyOf(snapshot.scope, snapshot.fingerprint, agentId, sessionId, candidate.providerId);
  const existing = sessions.get(key);
  if (existing) return existing;
  const { runtime, registry } = await getRuntime(snapshot);
  const { model } = buildModelEntry(snapshot.settings.model, snapshot.settings);
  const selected = registry.find(candidate.providerId, model.id);
  if (!selected) throw new Error('模型未加载');
  const meta = AGENTS[agentId];
  const { session } = await createAgentSession({
    cwd: join(workspaceRoot, 'roles', agentId),
    agentDir,
    modelRuntime: runtime,
    model: selected,
    thinkingLevel: model.reasoning ? reasoning : 'off',
    tools: meta.tools,
    customTools: [
      createKnowledgeTool((citations) => citationSinks.get(key)?.(citations)),
      ...createLearningTools(),
      ...(await createMcpTools()),
    ],
    sessionManager: replaySession(agentId, candidate, history, snapshot.settings),
  });
  // 单账号会话上限：避免一个账号把全局 AgentSession 缓存占满。
  const ownSessions = sessions.keys().filter((item) => item.startsWith(`${snapshot.scope}:`));
  if (ownSessions.length >= AGENT_SESSION_PER_USER) {
    for (const oldest of ownSessions.slice(0, ownSessions.length - AGENT_SESSION_PER_USER + 1)) {
      sessions.delete(oldest);
    }
  }
  sessions.set(key, session);
  return session;
}

/**
 * 删除某会话在各 Agent 下的缓存 AgentSession，避免上下文串线。
 * 兼容旧调用：只传 conversationId 时使用当前请求账号。
 * @param scopeOrConversationId 账号或会话 ID。
 * @param conversationId 会话 ID（传了 scope 时必填）。
 */
export function dropConversationSessions(scopeOrConversationId: string, conversationId?: string): void {
  const scope = conversationId ? scopeOrConversationId : currentUserId();
  const target = conversationId ?? scopeOrConversationId;
  sessions.deleteWhere((key) => {
    const parts = key.split(':');
    return parts[0] === scope && parts[3] === target;
  });
  for (const key of [...conversationKeys.keys()]) {
    if (key.startsWith(`${scope}:`) && key.endsWith(`:${target}`)) conversationKeys.delete(key);
  }
}

/** 切换 provider key 时只丢弃该角色在该会话下的旧 session，确保从 DB 历史重建。 */
function dropAgentConversationSessions(scope: string, agentId: AgentId, conversationId: string): void {
  sessions.deleteWhere((key) => {
    const parts = key.split(':');
    return parts[0] === scope && parts[2] === agentId && parts[3] === conversationId;
  });
  conversationKeys.delete(conversationKeyOf(scope, agentId, conversationId));
}

/**
 * 返回当前账号的模型配置、可用性和展示信息，供前端状态栏读取。
 * @returns 模型信息与功能开关。
 */
export async function getModelInfo() {
  const settings = getAccountSettings();
  const provider = findProvider(settings.provider);
  const model = settings.model && provider ? modelOrDefault(settings.provider, settings.model) : provider?.models[0];
  const vision = model ? modelSupportsVision(model) : false;
  let keyCount = 0;
  let configured = settings.configured;
  try {
    if (settings.provider) {
      keyCount = resolveApiKeys(settings.provider, { userId: settings.keyScope }).length;
    }
  } catch {
    configured = false;
  }
  return {
    provider: settings.provider,
    providerName: provider?.name ?? settings.provider,
    model: settings.model,
    baseUrl: settings.baseUrl,
    reasoning: settings.reasoning,
    source: settings.source,
    scope: settings.scope,
    settingsScope: settings.settingsScope,
    configured,
    keyCount,
    env: Boolean(provider?.env),
    vision,
    image_mode: vision
      ? 'vision'
      : process.env.LLM_OCR_MODEL || provider?.models.some((item) => modelSupportsVision(item))
        ? 'ocr'
        : 'none',
    policy: {
      autonomy: userModelAutonomyEnabled(),
      platformFallback: platformFallbackEnabled(),
      allowCustomBaseUrl: allowCustomBaseUrl(),
    },
  };
}

function usageFromMessage(message: unknown): {
  input: number;
  output: number;
  total: number;
  reasoning: number;
  cost: number;
} | null {
  const usage = (message as { usage?: Record<string, unknown> } | null)?.usage;
  if (!usage) return null;
  const cost = usage.cost as { total?: number } | undefined;
  return {
    input: Number(usage.input ?? 0) || 0,
    output: Number(usage.output ?? 0) || 0,
    total: Number(usage.totalTokens ?? usage.total ?? 0) || 0,
    reasoning: Number(usage.reasoning ?? 0) || 0,
    cost: Number(cost?.total ?? 0) || 0,
  };
}

function inferStatus(message: string): number | null {
  const match = /\b(400|401|403|408|409|429|5\d{2})\b/.exec(message);
  return match ? Number(match[1]) : null;
}

function limitMessage(reason: 'wall_clock' | 'token_budget' | 'tool_steps'): string {
  if (reason === 'token_budget') {
    return `已达到 token 预算（${AGENT_TOKEN_BUDGET}），已停止生成，可人工接管继续`;
  }
  if (reason === 'tool_steps') {
    return `已达到工具调用步数上限（${AGENT_MAX_TOOL_STEPS}），已停止生成，可人工接管继续`;
  }
  return `已达到单次会话墙钟上限（${Math.round(AGENT_WALL_CLOCK_MS / 1000)}s），已停止生成，可人工接管继续`;
}

/**
 * 执行一次 Agent 对话：获取/恢复 Session、注入历史与图片、消费事件流、处理预算/工具步数截断和自动续写。
 * @param sessionId 会话运行标识。
 * @param message 用户消息。
 * @param onEvent 流式事件回调。
 * @param signal 取消信号。
 * @param agentId 目标 Agent。
 * @param options 思考强度、历史与图片。
 * @returns 最终完整回答。
 */
export async function chat(
  sessionId: string,
  message: string,
  onEvent: (event: ChatEvent) => void,
  signal?: AbortSignal,
  agentId: AgentId = 'tutor',
  options: { reasoning?: ReasoningLevel; history?: ChatHistoryItem[]; images?: ChatImage[] } = {},
): Promise<string> {
  const snapshot = buildSnapshot();
  const { settings, provider, fingerprint, scope } = snapshot;
  await assertBaseUrlAllowed(
    provider.id,
    settings.baseUrl || provider.baseUrl,
    settings.source === 'platform' ? SYSTEM_SCOPE : settings.scope,
  );
  const { candidates } = await getRuntime(snapshot);
  const available = candidates.filter((candidate) => !keyIsCooling(candidate.keyId));
  if (available.length === 0) {
    throw new ModelNotConfiguredError(
      keyAvailabilityMessage(settings.provider, settings.keyScope) || '全部密钥处于冷却中，请稍后再试',
    );
  }
  const conversationKey = conversationKeyOf(scope, agentId, sessionId);
  const pinnedKeyId = conversationKeys.get(conversationKey);
  const cursor = candidateCursors.get(scope) ?? 0;
  const { ordered, nextCursor } = orderKeyCandidates(
    available,
    pinnedKeyId,
    cursor,
    LLM_KEY_MAX_ATTEMPTS,
  );
  candidateCursors.set(scope, nextCursor);
  const reasoning = options.reasoning ?? settings.reasoning;
  const profile = profileContext();
  const promptText = profile ? `【学习者画像】\n${profile}\n\n【学生输入】\n${message}` : message;
  const failures: string[] = [];
  let lastError: Error | null = null;
  const traceId = currentTraceId();
  const timeoutSignal = AGENT_WALL_CLOCK_MS > 0 ? AbortSignal.timeout(AGENT_WALL_CLOCK_MS) : null;
  const effectiveSignal = timeoutSignal
    ? signal
      ? AbortSignal.any([signal, timeoutSignal])
      : timeoutSignal
    : signal;

  const lockOwner = traceId || `${process.pid}-${Date.now()}`;
  const releaseConversation = acquireConversationLock(sessionId, lockOwner);
  if (!releaseConversation) {
    throw new ConversationBusyError();
  }
  let releaseSlot: (() => void) | null = null;
  try {
    releaseSlot = await chatGate.acquire(currentLearnerId());
  } catch (error) {
    releaseConversation();
    throw error;
  }

  try {
    for (const candidate of ordered) {
      if (effectiveSignal?.aborted) throw new DOMException('已取消', 'AbortError');
      if (pinnedKeyId && pinnedKeyId !== candidate.keyId) {
        // 固定 key 失效后才切换；丢弃旧 session，确保从数据库历史完整回放
        dropAgentConversationSessions(scope, agentId, sessionId);
      }
      const sessionKey = sessionKeyOf(scope, fingerprint, agentId, sessionId, candidate.providerId);
      const started = Date.now();
      let fullText = '';
      let errorMessage = '';
      let usageTotals = { input: 0, output: 0, total: 0, reasoning: 0, cost: 0 };
      let emitted = false;
      let stopReason = '';
      let continuing = false;
      let continuationText = '';
      let lastThinkingAt = 0;
      let limitHit: 'wall_clock' | 'token_budget' | 'tool_steps' | null = null;
      let toolSteps = 0;

      try {
        const session = await getSession(snapshot, sessionId, agentId, candidate, reasoning, options.history);
        const sink = (citations: Citation[]) => onEvent({ type: 'citations', citations });
        citationSinks.set(sessionKey, sink);
        markKeyUsed(candidate.keyId);

        const unsubscribe = session.subscribe((event) => {
          if (event.type === 'tool_execution_start') {
            toolSteps += 1;
            if (AGENT_MAX_TOOL_STEPS > 0 && toolSteps >= AGENT_MAX_TOOL_STEPS && !limitHit) {
              limitHit = 'tool_steps';
              session.abort();
            }
            return;
          }
          if (event.type === 'message_update' && event.assistantMessageEvent.type === 'thinking_delta') {
            const now = Date.now();
            if (now - lastThinkingAt > 800) {
              lastThinkingAt = now;
              onEvent({ type: 'thinking' });
            }
            return;
          }
          if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
            const delta = event.assistantMessageEvent.delta;
            if (continuing) {
              continuationText += delta;
            } else {
              fullText += delta;
              emitted = true;
              onEvent({ type: 'delta', text: delta });
            }
          } else if (event.type === 'message_end') {
            const msg = event.message as { role?: string; stopReason?: string; errorMessage?: string };
            if (msg.role === 'assistant') {
              stopReason = msg.stopReason ?? '';
              const usage = usageFromMessage(event.message);
              if (usage) {
                usageTotals = {
                  input: usageTotals.input + usage.input,
                  output: usageTotals.output + usage.output,
                  total: usageTotals.total + usage.total,
                  reasoning: usageTotals.reasoning + usage.reasoning,
                  cost: usageTotals.cost + usage.cost,
                };
                if (AGENT_TOKEN_BUDGET > 0 && usageTotals.total >= AGENT_TOKEN_BUDGET && !limitHit) {
                  limitHit = 'token_budget';
                  session.abort();
                }
              }
              if (msg.stopReason === 'error') {
                errorMessage = msg.errorMessage ?? '模型调用失败';
              }
            }
          }
        });

        const abortHandler = () => session.abort();
        effectiveSignal?.addEventListener('abort', abortHandler);
        let attempts = 0;
        try {
          try {
            await session.prompt(promptText, options.images?.length ? { images: options.images } : undefined);
            // 等 session 完全空闲，避免续写提示与尾部分片并发
            await session.waitForIdle();
          } catch (error) {
            const capped = limitHit !== null || (timeoutSignal?.aborted === true && signal?.aborted !== true);
            if (!capped) throw error;
          }

          while (
            !effectiveSignal?.aborted &&
            attempts < MAX_CONTINUATIONS &&
            (stopReason === 'length' || (fullText.length > 400 && looksIncomplete(fullText)))
          ) {
            attempts += 1;
            onEvent({ type: 'continuation', attempt: attempts });
            continuing = true;
            continuationText = '';
            stopReason = '';
            let continuationFailed = false;
            for (let retry = 0; retry < 2 && !effectiveSignal?.aborted; retry += 1) {
              try {
                await session.prompt(continuationPrompt(fullText, attempts));
                continuationFailed = false;
                break;
              } catch {
                continuationFailed = true;
                await new Promise((resolve) => setTimeout(resolve, 200));
              }
            }
            continuing = false;
            await session.waitForIdle();
            const merged = mergeContinuation(fullText, continuationText);
            const addition = merged.slice(fullText.length);
            if (addition) {
              fullText = merged;
              emitted = true;
              onEvent({ type: 'delta', text: addition });
            }
            if (continuationFailed || !addition) break;
          }
          if (!limitHit && timeoutSignal?.aborted && signal?.aborted !== true) {
            limitHit = 'wall_clock';
          }
          if (limitHit) {
            onEvent({ type: 'incomplete', message: limitMessage(limitHit), attempt: attempts });
          } else if (stopReason === 'length') {
            onEvent({
              type: 'incomplete',
              message: `已达到模型最大输出（当前设置 ${paramsFor(settings, 'chat').maxTokens} tokens，含思考 token），可点击“继续生成”或“重新生成”`,
              attempt: attempts,
            });
          } else if (fullText.length > 400 && looksIncomplete(fullText)) {
            onEvent({
              type: 'incomplete',
              message: '输出结构可能不完整，可点击“继续生成”或“重新生成”',
              attempt: attempts,
            });
          }
        } finally {
          unsubscribe();
          citationSinks.delete(sessionKey);
          effectiveSignal?.removeEventListener('abort', abortHandler);
        }

        if (errorMessage) throw new Error(errorMessage);
        if (limitHit && !fullText.trim()) {
          // 带上限标记的空回复视为中止，避免把预算/步数上限误记为密钥故障
          throw new DOMException(limitMessage(limitHit), 'AbortError');
        }

        const latencyMs = Date.now() - started;
        recordUsage({
          provider: settings.provider,
          model: settings.model,
          scenario: 'chat',
          promptTokens: usageTotals.input,
          completionTokens: usageTotals.output,
          totalTokens: usageTotals.total,
          reasoningTokens: usageTotals.reasoning,
          latencyMs,
          cost: usageTotals.cost,
          success: true,
          keyId: candidate.keyId,
          traceId: traceId || undefined,
        });
        markKeySuccess(candidate.keyId);
        conversationKeys.set(conversationKey, candidate.keyId);
        onEvent({ type: 'done', text: fullText });
        return fullText;
      } catch (error) {
        const messageText = error instanceof Error ? error.message : String(error);
        const aborted = error instanceof DOMException && error.name === 'AbortError';
        const latencyMs = Date.now() - started;
        recordUsage({
          provider: settings.provider,
          model: settings.model,
          scenario: 'chat',
          promptTokens: usageTotals.input,
          completionTokens: usageTotals.output,
          totalTokens: usageTotals.total,
          reasoningTokens: usageTotals.reasoning,
          latencyMs,
          cost: usageTotals.cost,
          success: false,
          error: messageText,
          keyId: candidate.keyId,
          traceId: traceId || undefined,
        });
        const status = inferStatus(messageText);
        if (
          !aborted &&
          (status === null || status === 401 || status === 403 || status === 408 || status === 409 || status === 429 || status >= 500)
        ) {
          markKeyFailure(candidate.keyId, status, messageText);
        }
        sessions.delete(sessionKey);
        failures.push(`${candidate.keyLabel || candidate.keyId}: ${messageText}`);
        lastError = error instanceof Error ? error : new Error(messageText);
        if (aborted || emitted) {
          onEvent({ type: 'error', message: messageText });
          throw lastError;
        }
      }
    }

    const detail = failures.length > 1 ? `（已尝试 ${failures.length} 个密钥）` : '';
    const finalError = new Error((lastError?.message ?? '模型调用失败') + detail);
    onEvent({ type: 'error', message: finalError.message });
    throw finalError;
  } finally {
    releaseSlot?.();
    releaseConversation();
  }
}
