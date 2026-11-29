/**
 * 环境配置入口：加载 .env，并解析、约束聊天、RAG、并发、安全、维护和任务相关参数。
 */

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 配置模块可能先于 index.ts 的 loadEnvFile 被导入，这里保证 .env 在读取常量前生效
const envPath = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '.env');
if (existsSync(envPath)) process.loadEnvFile(envPath);

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function envFlag(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  return raw.trim() === '1' || raw.trim().toLowerCase() === 'true';
}

function envText(name: string): string {
  return process.env[name]?.trim() ?? '';
}

function boundedInt(name: string, fallback: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(envNumber(name, fallback))));
}

export const CHAT_HISTORY_LIMIT = envNumber('CHAT_HISTORY_LIMIT', 16);
export const HISTORY_ITEM_MAX_CHARS = envNumber('HISTORY_ITEM_MAX_CHARS', 6000);
export const ROUTE_LLM_MIN_CHARS = envNumber('ROUTE_LLM_MIN_CHARS', 24);
export const RERANK_MIN_QUERY_CHARS = envNumber('RERANK_MIN_QUERY_CHARS', 16);
export const RAG_TOP_K = envNumber('RAG_TOP_K', 5);
export const RAG_CANDIDATE_K = envNumber('RAG_CANDIDATE_K', 30);
export const RAG_RECALL_LIMIT = envNumber('RAG_RECALL_LIMIT', 50);

/** RAG 治理：质量发布/复核阈值，冲突检测上限与检索加权。 */
export const GOVERNANCE_QUALITY_PUBLISH = boundedInt('GOVERNANCE_QUALITY_PUBLISH', 80, 0, 100);
export const GOVERNANCE_QUALITY_REVIEW = boundedInt('GOVERNANCE_QUALITY_REVIEW', 60, 0, 100);
export const GOVERNANCE_CONFLICT_MAX_PAIRS = boundedInt('GOVERNANCE_CONFLICT_MAX_PAIRS', 50, 1, 200);
export const GOVERNANCE_AUTHORITY_BOOST = envNumber('GOVERNANCE_AUTHORITY_BOOST', 0.1);
export const GOVERNANCE_RECENCY_BOOST = envNumber('GOVERNANCE_RECENCY_BOOST', 0.02);

/** 质量门和冲突检测都允许在脚本里临时关闭，便于回滚和对比评测。 */
export function governanceQualityGateEnabled(): boolean {
  return envFlag('GOVERNANCE_QUALITY_GATE', true);
}

export function governanceConflictEnabled(): boolean {
  return envFlag('GOVERNANCE_CONFLICT_ENABLED', true);
}

/** 历史回放条数：与配置同源，保留旧接口的 4–60 夹取 */
export function historyReplayLimit(): number {
  return Math.min(60, Math.max(4, Math.round(CHAT_HISTORY_LIMIT)));
}

export const RAG_TIMEOUT_MS = Math.max(1000, Math.round(envNumber('RAG_TIMEOUT_MS', 15_000)));
export const MILVUS_TIMEOUT_MS = Math.max(1000, Math.round(envNumber('MILVUS_TIMEOUT_MS', 15_000)));
export const RAG_RETRY_MAX = Math.max(0, Math.round(envNumber('RAG_RETRY_MAX', 2)));

export const AGENT_MAX_TOOL_STEPS = Math.max(0, Math.round(envNumber('AGENT_MAX_TOOL_STEPS', 10)));
export const AGENT_WALL_CLOCK_MS = Math.max(0, Math.round(envNumber('AGENT_WALL_CLOCK_MS', 180_000)));
export const AGENT_TOKEN_BUDGET = Math.max(0, Math.round(envNumber('AGENT_TOKEN_BUDGET', 0)));

/** Pi AgentSession 缓存：最大条数与空闲过期分钟数；0 表示不限制 */
export const AGENT_SESSION_MAX = Math.max(0, Math.round(envNumber('AGENT_SESSION_MAX', 300)));
export const AGENT_SESSION_TTL_MIN = Math.max(0, Math.round(envNumber('AGENT_SESSION_TTL_MIN', 60)));

/** 聊天并发门限：全局、单用户与排队等待；0 表示不限制/不排队 */
export const AGENT_MAX_CONCURRENT = Math.max(0, Math.round(envNumber('AGENT_MAX_CONCURRENT', 6)));
export const AGENT_MAX_CONCURRENT_PER_USER = Math.max(
  0,
  Math.round(envNumber('AGENT_MAX_CONCURRENT_PER_USER', 2)),
);
export const AGENT_QUEUE_WAIT_MS = Math.max(0, Math.round(envNumber('AGENT_QUEUE_WAIT_MS', 15_000)));

/** 运行时表清理：间隔小时、幂等记录保留小时、已结束任务保留天 */
export const MAINTENANCE_INTERVAL_HOURS = Math.max(
  0,
  Math.round(envNumber('MAINTENANCE_INTERVAL_HOURS', 6)),
);
export const IDEMPOTENCY_RETENTION_HOURS = Math.max(
  1,
  Math.round(envNumber('IDEMPOTENCY_RETENTION_HOURS', 24)),
);
export const TASK_RETENTION_DAYS = Math.max(1, Math.round(envNumber('TASK_RETENTION_DAYS', 30)));

export const TASK_RETRY_MAX = Math.max(0, Math.round(envNumber('TASK_RETRY_MAX', 3)));

export const FAST_MODEL_ID = envText('FAST_MODEL_ID');
export const EVAL_ENABLE_ADVANCED = envFlag('EVAL_ENABLE_ADVANCED', false);

export const CSRF_ENABLED = envFlag('CSRF_ENABLED', true);
export const CSRF_ALLOWED_ORIGINS = envText('CSRF_ALLOWED_ORIGINS')
  .split(',')
  .map((item) => item.trim().replace(/\/+$/, ''))
  .filter(Boolean);
export const BOOTSTRAP_LOCAL_ONLY = envFlag('BOOTSTRAP_LOCAL_ONLY', true);
export const MCP_CONFIRM_SIDE_EFFECTS = envFlag('MCP_CONFIRM_SIDE_EFFECTS', true);
/** 远程 MCP 允许的主机白名单（逗号分隔，支持 *.example.com）；为空表示不限制主机。 */
export const MCP_ALLOWED_HOSTS = envText('MCP_ALLOWED_HOSTS')
  .split(',')
  .map((item) => item.trim().toLowerCase().replace(/^\*?\./, ''))
  .filter(Boolean);
export const TRACE_LOG = envFlag('TRACE_LOG', false);

/** 切片脱敏在调用时读取开关，便于脚本在同一进程验证开/关两种行为 */
export function documentPiiRedactEnabled(): boolean {
  return envFlag('DOCUMENT_PII_REDACT', false);
}

export const TTS_DEFAULT_VOLUME = Math.min(1, Math.max(0, envNumber('TTS_DEFAULT_VOLUME', 1)));

export const LLM_KEY_MAX_ATTEMPTS = boundedInt('LLM_KEY_MAX_ATTEMPTS', 3, 1, 20);

/** 用户自带模型总开关：0 = 回滚到“管理员统一配置”的旧行为。 */
export function userModelAutonomyEnabled(): boolean {
  return envFlag('USER_MODEL_AUTONOMY', true);
}

/** 平台兜底 Key：用户未配置时是否允许借用平台账号的模型与 Key；默认关闭。 */
export function platformFallbackEnabled(): boolean {
  return envFlag('PLATFORM_LLM_FALLBACK', false);
}

/** 自定义 Base URL：默认关闭，避免用户把服务指向内网或元数据地址。 */
export function allowCustomBaseUrl(): boolean {
  return envFlag('ALLOW_CUSTOM_BASE_URL', false);
}

/** 自定义 Base URL 的主机白名单；为空表示允许所有通过 SSRF 校验的公网主机。 */
export const MODEL_BASE_URL_ALLOWED_HOSTS = (
  envText('ALLOWED_MODEL_HOSTS') || envText('MODEL_BASE_URL_ALLOWED_HOSTS')
)
  .split(',')
  .map((item) => item.trim().toLowerCase().replace(/^\*\./, ''))
  .filter(Boolean);

/** 仅测试环境可打开：允许 Base URL 指向本机，供本地 mock 模型使用。 */
export function allowLocalModel(): boolean {
  return envFlag('ALLOW_LOCAL_MODEL', false);
}

/** 用户侧配额与运行时上限。 */
export const USER_KEY_MAX_PER_PROVIDER = boundedInt('USER_KEY_MAX_PER_PROVIDER', 5, 1, 50);
export const USER_MODEL_TEST_PER_MIN = boundedInt('USER_MODEL_TEST_PER_MIN', 5, 1, 60);
export const AGENT_RUNTIME_MAX = boundedInt('AGENT_RUNTIME_MAX', 50, 1, 500);
export const AGENT_RUNTIME_TTL_MIN = boundedInt('AGENT_RUNTIME_TTL_MIN', 30, 1, 1440);
export const AGENT_SESSION_PER_USER = boundedInt('AGENT_SESSION_PER_USER', 20, 1, 200);
