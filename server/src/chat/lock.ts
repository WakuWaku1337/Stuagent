/**
 * 会话级互斥锁：保证同一对话同一时刻只有一个生成任务，并通过超时判断自动清理陈旧锁。
 */

import { AGENT_WALL_CLOCK_MS } from '../config.ts';

interface LockEntry {
  ownerId: string;
  startedAt: number;
}

/**
 * 同一会话已有生成任务时返回的业务错误，HTTP 层映射为 409。
 */
export class ConversationBusyError extends Error {
  readonly code = 'CONVERSATION_BUSY';

  constructor(message = '该会话正在生成回复，请稍后再试') {
    super(message);
    this.name = 'ConversationBusyError';
  }
}

const locks = new Map<string, LockEntry>();
const STALE_MS = Math.max(60_000, AGENT_WALL_CLOCK_MS + 60_000);

function isStale(entry: LockEntry, now: number): boolean {
  return now - entry.startedAt >= STALE_MS;
}

/**
 * 会话级互斥锁：同一会话同时只允许一个生成任务。
 *
 * 成功返回 release；已被占用时返回 null。锁带过期时间，避免异常路径永久锁死会话。
 */
export function acquireConversationLock(
  conversationId: string,
  ownerId: string,
): (() => void) | null {
  const now = Date.now();
  const existing = locks.get(conversationId);
  if (existing && !isStale(existing, now)) return null;

  locks.set(conversationId, { ownerId, startedAt: now });
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = locks.get(conversationId);
    if (current?.ownerId === ownerId) locks.delete(conversationId);
  };
}

/**
 * 只读检查会话是否仍被有效锁占用，并顺手清除陈旧锁。
 * @param conversationId 会话 ID。
 * @returns 正在生成时为 true。
 */
export function isConversationBusy(conversationId: string): boolean {
  const existing = locks.get(conversationId);
  if (!existing) return false;
  if (isStale(existing, Date.now())) {
    locks.delete(conversationId);
    return false;
  }
  return true;
}

/**
 * 返回当前进程内的有效锁数量，供健康检查和测试使用。
 */
export function conversationLockCount(): number {
  return locks.size;
}