/**
 * 学习上下文：通过 AsyncLocalStorage 在请求和异步任务链路中传播学习者、用户与角色。
 */

import { AsyncLocalStorage } from 'node:async_hooks';

export const LEGACY_LEARNER = 'default';

export interface LearnerContext {
  learnerId: string;
  userId: string;
  role: 'admin' | 'user';
}

const storage = new AsyncLocalStorage<LearnerContext>();

/**
 * 在指定学习者上下文中同步或异步执行回调，供请求中间件和后台任务复用。
 * @param context 学习者、用户和角色。
 * @param fn 在上下文中执行的回调。
 * @returns 回调返回值。
 */
export function runWithLearner<T>(context: LearnerContext, fn: () => T): T {
  return storage.run(context, fn);
}

/**
 * 读取当前异步调用链的学习者上下文。
 * @returns 当前上下文；未设置时回退到单用户兼容身份 default/admin。
 */
export function currentLearner(): LearnerContext {
  return (
    storage.getStore() ?? {
      learnerId: LEGACY_LEARNER,
      userId: LEGACY_LEARNER,
      role: 'admin',
    }
  );
}

/**
 * 读取当前学习者 ID，是所有按账号隔离查询的默认作用域。
 * @returns learner_id。
 */
export function currentLearnerId(): string {
  return currentLearner().learnerId;
}

/**
 * 读取当前登录用户 ID。
 * @returns user_id；兼容模式下为 default。
 */
export function currentUserId(): string {
  return currentLearner().userId;
}

/**
 * 读取当前账号角色。
 * @returns admin 或 user。
 */
export function currentRole(): 'admin' | 'user' {
  return currentLearner().role;
}
