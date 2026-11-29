/**
 * 认证 API 客户端：登录、注册、会话、改密和账号初始化状态。
 */

import { http } from './http';

export interface AuthUser {
  user_id: string;
  username: string;
  display_name: string | null;
  phone: string | null;
  email: string | null;
  role: 'admin' | 'user';
  status: 'active' | 'disabled';
  must_change_password: boolean;
  last_login_at: number | null;
  created_at: number;
}

export interface AuthBootstrap {
  authEnabled: boolean;
  initialized: boolean;
  registrationOpen: boolean;
  bootstrapAllowed: boolean;
}

export interface AuthSession {
  session_id: string;
  created_at: number;
  last_seen_at: number;
  expires_at: number;
  ip: string | null;
  user_agent: string | null;
  current: boolean;
}

/**
 * 读取系统是否已初始化、是否开放注册及是否允许 bootstrap。
 * @returns 登录页初始化所需的公开状态。
 */
export async function fetchBootstrap(): Promise<AuthBootstrap> {
  const { data } = await http.get<AuthBootstrap>('/api/auth/bootstrap');
  return data;
}

/**
 * 读取当前会话用户。
 * @returns 认证开关与用户；未登录时 user 为 null。
 */
export async function fetchMe(): Promise<{ authEnabled: boolean; user: AuthUser | null }> {
  const { data } = await http.get<{ authEnabled: boolean; user: AuthUser | null }>('/api/auth/me');
  return data;
}

/**
 * 用账号密码登录。
 * @param username 用户名。
 * @param password 明文密码。
 * @returns 登录用户信息。
 */
export async function login(username: string, password: string): Promise<AuthUser> {
  const { data } = await http.post<{ user: AuthUser }>('/api/auth/login', { username, password });
  return data.user;
}

/**
 * 公开注册新账号。
 * @param input 用户名、密码和可选联系方式。
 * @returns 新用户信息。
 */
export async function register(input: {
  username: string;
  password: string;
  phone?: string;
  email?: string;
  displayName?: string;
}): Promise<AuthUser> {
  const { data } = await http.post<{ user: AuthUser }>('/api/auth/register', input);
  return data.user;
}

/**
 * 注销当前会话。
 */
export async function logout(): Promise<void> {
  await http.post('/api/auth/logout');
}

/**
 * 修改当前账号密码。
 * @param currentPassword 当前密码。
 * @param newPassword 新密码。
 */
export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  await http.put('/api/auth/password', { currentPassword, newPassword });
}

/**
 * 列出当前用户的活跃会话。
 * @returns 会话列表，并标记当前会话。
 */
export async function fetchSessions(): Promise<AuthSession[]> {
  const { data } = await http.get<{ sessions: AuthSession[] }>('/api/auth/sessions');
  return data.sessions;
}

/**
 * 撤销指定会话。
 * @param sessionId 会话 ID。
 */
export async function revokeSession(sessionId: string): Promise<void> {
  await http.delete(`/api/auth/sessions/${encodeURIComponent(sessionId)}`);
}

/**
 * 撤销当前用户除本会话外的全部会话。
 */
export async function revokeAllSessions(): Promise<void> {
  await http.post('/api/auth/sessions/revoke-all');
}
