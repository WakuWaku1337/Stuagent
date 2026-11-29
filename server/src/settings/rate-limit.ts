/**
 * 用户模型设置的进程内滑动窗口限流。
 * 单机部署足够；多实例部署时应替换为 Redis/网关限流。
 */

import { RateLimitError } from './errors.ts';

const buckets = new Map<string, number[]>();

/**
 * 消费一次额度，超限抛 429。
 * @param key 限流键（账号 + 动作）。
 * @param limit 窗口内最大次数。
 * @param windowMs 窗口长度（毫秒）。
 */
export function consumeRateLimit(key: string, limit: number, windowMs: number): void {
  const now = Date.now();
  const cutoff = now - windowMs;
  const history = (buckets.get(key) ?? []).filter((time) => time > cutoff);
  if (history.length >= limit) {
    buckets.set(key, history);
    throw new RateLimitError();
  }
  history.push(now);
  buckets.set(key, history);
}

/**
 * 测试用：清空限流窗口。
 */
export function resetRateLimits(): void {
  buckets.clear();
}
