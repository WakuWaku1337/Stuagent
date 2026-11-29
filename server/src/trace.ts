/**
 * 请求追踪：生成和传播 trace id，并按开关输出结构化日志。
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { TRACE_LOG } from './config.ts';
import { filterOutput } from './security/guard.ts';

const storage = new AsyncLocalStorage<string>();

/**
 * 生成新的请求 trace id。
 * @returns UUID。
 */
export function newTraceId(): string {
  return randomUUID();
}

/**
 * 把 trace id 写入当前异步上下文并返回。
 * @param traceId 请求 ID。
 * @returns 同一 trace id。
 */
export function enterTrace(traceId: string): string {
  storage.enterWith(traceId);
  return traceId;
}

/**
 * 读取当前异步上下文的 trace id。
 * @returns trace id；未设置时为空串。
 */
export function currentTraceId(): string {
  return storage.getStore() ?? '';
}

function safeString(value: string): string {
  return filterOutput(value).text.slice(0, 2000);
}

function safePayload(payload: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    output[key] = typeof value === 'string' ? safeString(value) : value;
  }
  return output;
}

/** 链路日志默认关闭；开启后入参出参先脱敏再落日志 */
export function traceLog(event: string, payload: Record<string, unknown> = {}): void {
  if (!TRACE_LOG) return;
  try {
    console.log(
      JSON.stringify({
        level: 'trace',
        trace_id: currentTraceId(),
        event,
        ...safePayload(payload),
        at: Date.now(),
      }),
    );
  } catch {
    // 日志失败不影响主流程
  }
}
