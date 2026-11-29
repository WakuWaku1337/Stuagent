/**
 * 管理端 API 客户端：账号 CRUD、密码重置、审计日志与系统检查。
 */

import { http } from './http';
import type { AuthUser } from './auth';

export interface AdminUser extends AuthUser {
  session_count: number;
}

export interface AuditEvent {
  event_id: string;
  user_id: string | null;
  type: string;
  ip: string | null;
  result: string;
  detail: string | null;
  created_at: number;
}

export interface SystemCheck {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  message: string;
}

export interface SystemCheckResult {
  generated_at: number;
  auth_enabled: boolean;
  registration_open: boolean;
  secure_cookie: boolean;
  users: { total: number; active: number; admins: number; sessions: number };
  backup: { file: string; created_at: number; age_hours: number } | null;
  checks: SystemCheck[];
}

/**
 * 列出全部账号及会话数。
 * @returns 管理员用户视图。
 */
export async function listUsers(): Promise<AdminUser[]> {
  const { data } = await http.get<{ users: AdminUser[] }>('/api/admin/users');
  return data.users;
}

/**
 * 管理员创建账号。
 * @param input 账号信息。
 * @returns 新用户和可选的临时密码。
 */
export async function createUser(input: {
  username: string;
  password?: string;
  displayName?: string;
  phone?: string;
  email?: string;
  role?: 'admin' | 'user';
}): Promise<{ user: AdminUser; tempPassword: string | null }> {
  const { data } = await http.post<{ user: AdminUser; tempPassword: string | null }>('/api/admin/users', input);
  return data;
}

/**
 * 管理员更新账号状态、角色或联系方式。
 * @param userId 用户 ID。
 * @param input 需要修改的字段。
 * @returns 更新后的用户。
 */
export async function updateUser(
  userId: string,
  input: {
    status?: 'active' | 'disabled';
    role?: 'admin' | 'user';
    displayName?: string | null;
    phone?: string | null;
    email?: string | null;
  },
): Promise<AdminUser> {
  const { data } = await http.put<{ user: AdminUser }>(`/api/admin/users/${encodeURIComponent(userId)}`, input);
  return data.user;
}

/**
 * 管理员重置用户密码。
 * @param userId 用户 ID。
 * @param password 可选指定密码。
 * @returns 实际生效的临时密码。
 */
export async function resetUserPassword(userId: string, password?: string): Promise<string> {
  const { data } = await http.post<{ tempPassword: string }>(
    `/api/admin/users/${encodeURIComponent(userId)}/reset-password`,
    password ? { password } : {},
  );
  return data.tempPassword;
}

/**
 * 读取认证/管理审计事件。
 * @param limit 最大条数。
 * @returns 审计事件列表。
 */
export async function listAudit(limit = 100): Promise<AuditEvent[]> {
  const { data } = await http.get<{ events: AuditEvent[] }>('/api/admin/audit', { params: { limit } });
  return data.events;
}

/**
 * 运行上线前系统自检。
 * @returns 账号、Cookie、备份和逐项检查结果。
 */
export async function fetchSystemCheck(): Promise<SystemCheckResult> {
  const { data } = await http.get<SystemCheckResult>('/api/admin/system-check');
  return data;
}
