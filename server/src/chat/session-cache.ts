/**
 * 通用会话缓存：以 Map 保存活跃条目，提供 LRU 淘汰和空闲过期能力。
 */

export interface SessionCacheOptions {
  /** 最大条目数；<= 0 表示不限制 */
  max: number;
  /** 空闲过期时间（毫秒）；<= 0 表示不按时间过期 */
  ttlMs: number;
}

interface Entry<T> {
  value: T;
  lastUsed: number;
}

/** 带 LRU 与空闲 TTL 的轻量缓存，用于 Pi AgentSession。 */
export class SessionCache<T> {
  private readonly entries = new Map<string, Entry<T>>();

  constructor(private readonly options: SessionCacheOptions) {}

  get size(): number {
    return this.entries.size;
  }

  /**
   * 读取缓存并刷新 LRU 顺序；过期条目会被删除。
   * @param key 缓存键。
   * @param now 当前时间，便于测试。
   * @returns 缓存值或 undefined。
   */
  get(key: string, now = Date.now()): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (this.expired(entry, now)) {
      this.entries.delete(key);
      return undefined;
    }
    // 命中后移到队尾，保证 Map 的插入顺序就是 LRU 顺序
    this.entries.delete(key);
    this.entries.set(key, { value: entry.value, lastUsed: now });
    return entry.value;
  }

  /**
   * 写入或覆盖缓存值，并按 TTL/容量执行淘汰。
   * @param key 缓存键。
   * @param value 缓存值。
   * @param now 当前时间。
   */
  set(key: string, value: T, now = Date.now()): void {
    this.entries.delete(key);
    this.entries.set(key, { value, lastUsed: now });
    this.prune(now);
  }

  delete(key: string): boolean {
    return this.entries.delete(key);
  }

  /** 返回当前缓存键，按 LRU 顺序（最旧在前）。 */
  keys(): string[] {
    return [...this.entries.keys()];
  }

  deleteWhere(predicate: (key: string) => boolean): number {
    let removed = 0;
    for (const key of [...this.entries.keys()]) {
      if (predicate(key)) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  clear(): void {
    this.entries.clear();
  }

  prune(now = Date.now()): void {
    if (this.options.ttlMs > 0) {
      for (const [key, entry] of this.entries) {
        if (this.expired(entry, now)) this.entries.delete(key);
      }
    }
    if (this.options.max > 0) {
      while (this.entries.size > this.options.max) {
        const oldest = this.entries.keys().next().value;
        if (oldest === undefined) break;
        this.entries.delete(oldest);
      }
    }
  }

  private expired(entry: Entry<T>, now: number): boolean {
    return this.options.ttlMs > 0 && now - entry.lastUsed > this.options.ttlMs;
  }
}