/**
 * 认证中间件：解析请求会话、注入当前用户、保护 API/WebSocket，并提供 Cookie 与会话辅助函数。
 */

import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { getConnInfo } from '@hono/node-server/conninfo';
import {
  authEnabled,
  bootstrapLocalOnly,
  cookieName,
  parseCookieToken,
  sessionUser,
  type AuthUser,
} from './service.ts';
import { LEGACY_LEARNER, runWithLearner } from '../learning/context.ts';

export type AuthContext = AuthUser & { session_id: string };

const requestUsers = new WeakMap<Context, AuthContext>();

/**
 * 提取可信的请求来源 IP，优先使用反向代理写入的转发头。
 * @param c Hono 请求上下文。
 * @returns IP 字符串；无法获取时返回空串。
 */
export function requestIp(c: Context): string {
  if (process.env.TRUST_PROXY !== '0') {
    const forwarded = c.req.header('x-forwarded-for');
    if (forwarded) return forwarded.split(',')[0].trim();
  }
  return c.req.header('x-real-ip')?.trim() || 'local';
}

export function requestUserAgent(c: Context): string {
  return c.req.header('user-agent')?.slice(0, 300) || 'unknown';
}

const FORWARDING_HEADERS = [
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'forwarded',
];

function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  const value = address.trim().toLowerCase();
  return (
    value === '127.0.0.1' ||
    value === '::1' ||
    value === '::ffff:127.0.0.1' ||
    value.startsWith('127.')
  );
}

/**
 * 首个管理员只能从本机连接创建。
 * 不复用 requestIp()：它会信任可伪造的 x-forwarded-for；这里只看连接层地址，
 * 且任何携带转发头的请求一律拒绝。
 */
export function bootstrapSourceAllowed(c: Context): { allowed: boolean; reason?: string } {
  if (!bootstrapLocalOnly()) return { allowed: true };
  if (FORWARDING_HEADERS.some((name) => Boolean(c.req.header(name)))) {
    return { allowed: false, reason: 'bootstrap 请求不得经过反向代理转发' };
  }
  try {
    const info = getConnInfo(c);
    if (isLoopback(info.remote.address)) return { allowed: true };
    return { allowed: false, reason: '首个管理员只能在本机创建' };
  } catch {
    return { allowed: false, reason: '无法确认请求来源，已拒绝 bootstrap' };
  }
}

/**
 * 根据请求协议和转发协议判断是否应使用 Secure Cookie。
 * @param c Hono 请求上下文。
 * @returns HTTPS 部署下为 true。
 */
export function secureCookie(c: Context): boolean {
  const setting = (process.env.COOKIE_SECURE ?? 'auto').toLowerCase();
  if (setting === '1' || setting === 'true') return true;
  if (setting === '0' || setting === 'false') return false;
  const forwarded = c.req.header('x-forwarded-proto');
  if (forwarded) return forwarded.split(',')[0].trim() === 'https';
  return new URL(c.req.url).protocol === 'https:';
}

/**
 * 读取当前请求 Cookie 中的会话令牌。
 * @param c Hono 请求上下文。
 * @returns 明文令牌或 null。
 */
export function requestSessionToken(c: Context): string | null {
  return parseCookieToken(c.req.header('cookie') ?? null);
}

export function currentSession(c: Context): AuthContext | null {
  return sessionUser(requestSessionToken(c));
}

export function currentUser(c: Context): AuthContext | null {
  return requestUsers.get(c) ?? null;
}

export function setCurrentUser(c: Context, user: AuthContext): void {
  requestUsers.set(c, user);
}

/**
 * 写入 HttpOnly、SameSite=Lax 的会话 Cookie；HTTPS 下自动加 Secure。
 * @param c Hono 请求上下文。
 * @param token 新建会话令牌。
 */
export function setSessionCookie(c: Context, token: string): void {
  const absoluteDays = Number(process.env.SESSION_ABSOLUTE_DAYS ?? 30);
  const secure = secureCookie(c);
  setCookie(c, cookieName(secure), token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure,
    path: '/',
    maxAge: absoluteDays * 86400,
  });
}

/**
 * 同时清除安全与非安全两种 Cookie 名，处理协议切换后的残留会话。
 * @param c Hono 请求上下文。
 */
export function clearSessionCookie(c: Context): void {
  deleteCookie(c, cookieName(true), { path: '/', secure: true, httpOnly: true, sameSite: 'Lax' });
  deleteCookie(c, cookieName(false), { path: '/', httpOnly: true, sameSite: 'Lax' });
}

/** 保护 /api/*：公开认证路由放行，其余请求必须命中有效会话；随后把账号上下文注入异步链路。 */
export const requireAuth: MiddlewareHandler = async (c, next) => {
  if (!authEnabled()) {
    return runWithLearner({ learnerId: LEGACY_LEARNER, userId: LEGACY_LEARNER, role: 'admin' }, next);
  }
  if (c.req.path.startsWith('/api/auth/')) {
    await next();
    return;
  }
  const user = currentSession(c);
  if (!user) {
    return c.json({ code: 'UNAUTHORIZED', error: '未登录或登录已过期', message: '未登录或登录已过期' }, 401);
  }
  setCurrentUser(c, user);
  return runWithLearner({ learnerId: user.user_id, userId: user.user_id, role: user.role }, next);
};

/** 在 requireAuth 之后使用，要求当前账号具备 admin 角色；关闭认证的兼容模式直接放行。 */
export const requireAdmin: MiddlewareHandler = async (c, next) => {
  if (!authEnabled()) {
    await next();
    return;
  }
  const user = currentUser(c);
  if (!user) {
    return c.json({ code: 'UNAUTHORIZED', error: '未登录或登录已过期', message: '未登录或登录已过期' }, 401);
  }
  if (user.role !== 'admin') {
    return c.json({ code: 'FORBIDDEN', error: '需要管理员权限', message: '需要管理员权限' }, 403);
  }
  await next();
};

/**
 * 在 WebSocket 升级阶段从 Cookie 恢复登录用户。
 * @param cookieHeader 升级请求的 Cookie 头。
 * @returns 登录上下文；无效会话返回 null。
 */
export function websocketUser(cookieHeader: string | null): AuthContext | null {
  return sessionUser(parseCookieToken(cookieHeader));
}
