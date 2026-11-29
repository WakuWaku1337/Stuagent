/**
 * 认证状态仓库：保存当前用户、初始化状态，并封装登录/登出后的状态同步。
 */

import { defineStore } from 'pinia';
import { ref } from 'vue';
import {
  changePassword as apiChangePassword,
  fetchBootstrap,
  fetchMe,
  fetchSessions,
  login as apiLogin,
  logout as apiLogout,
  register as apiRegister,
  revokeAllSessions as apiRevokeAllSessions,
  revokeSession as apiRevokeSession,
  type AuthSession,
  type AuthUser,
} from '../api/auth';

function errorText(error: unknown): string {
  const detail = error as {
    response?: { data?: { error?: string; message?: string } };
    message?: string;
  };
  return (
    detail.response?.data?.error ??
    detail.response?.data?.message ??
    (error instanceof Error ? error.message : String(error))
  );
}

export const useAuthStore = defineStore('auth', () => {
  const user = ref<AuthUser | null>(null);
  const enabled = ref(true);
  const initialized = ref(true);
  const registrationOpen = ref(true);
  const bootstrapAllowed = ref(false);
  const ready = ref(false);
  const loading = ref(false);
  const error = ref('');
  const sessions = ref<AuthSession[]>([]);

  /**
   * 初始化认证状态：读取公开开关和当前用户；后端不可用时仍允许进入登录页。
   */
  async function bootstrap(): Promise<void> {
    try {
      const info = await fetchBootstrap();
      enabled.value = info.authEnabled;
      initialized.value = info.initialized;
      registrationOpen.value = info.registrationOpen;
      bootstrapAllowed.value = info.bootstrapAllowed;
      if (enabled.value) {
        try {
          const me = await fetchMe();
          user.value = me.user;
        } catch {
          user.value = null;
        }
      } else {
        user.value = null;
      }
    } catch {
      // 服务未启动时仍允许进入界面，登录页会显示后端不可用
      user.value = null;
    } finally {
      ready.value = true;
    }
  }

  /**
   * 登录并保存用户；失败时写入可展示错误。
   * @param username 用户名。
   * @param password 密码。
   * @returns 是否成功。
   */
  async function login(username: string, password: string): Promise<boolean> {
    loading.value = true;
    error.value = '';
    try {
      user.value = await apiLogin(username, password);
      return true;
    } catch (e) {
      error.value = errorText(e);
      return false;
    } finally {
      loading.value = false;
    }
  }

  /**
   * 注册并直接建立登录态。
   * @param input 注册信息。
   * @returns 是否成功。
   */
  async function register(input: {
    username: string;
    password: string;
    phone?: string;
    email?: string;
    displayName?: string;
  }): Promise<boolean> {
    loading.value = true;
    error.value = '';
    try {
      user.value = await apiRegister(input);
      initialized.value = true;
      return true;
    } catch (e) {
      error.value = errorText(e);
      return false;
    } finally {
      loading.value = false;
    }
  }

  /**
   * 注销服务端会话并清空本地用户与会话列表。
   */
  async function logout(): Promise<void> {
    try {
      await apiLogout();
    } finally {
      user.value = null;
      sessions.value = [];
    }
  }

  /**
   * 重新读取当前用户。
   */
  async function refresh(): Promise<void> {
    try {
      const me = await fetchMe();
      user.value = me.user;
    } catch {
      user.value = null;
    }
  }

  /**
   * 修改密码并清除 must_change_password 标记。
   * @param currentPassword 当前密码。
   * @param newPassword 新密码。
   * @returns 是否成功。
   */
  async function changePassword(currentPassword: string, newPassword: string): Promise<boolean> {
    loading.value = true;
    error.value = '';
    try {
      await apiChangePassword(currentPassword, newPassword);
      if (user.value) user.value = { ...user.value, must_change_password: false };
      return true;
    } catch (e) {
      error.value = errorText(e);
      return false;
    } finally {
      loading.value = false;
    }
  }

  /**
   * 加载当前账号的会话列表。
   */
  async function loadSessions(): Promise<void> {
    try {
      sessions.value = await fetchSessions();
    } catch {
      sessions.value = [];
    }
  }

  /**
   * 撤销指定会话并刷新列表。
   * @param sessionId 会话 ID。
   */
  async function revokeSession(sessionId: string): Promise<void> {
    await apiRevokeSession(sessionId);
    await loadSessions();
  }

  /**
   * 撤销其他会话并清空本地登录态。
   */
  async function revokeAllSessions(): Promise<void> {
    await apiRevokeAllSessions();
    user.value = null;
    sessions.value = [];
  }

  return {
    user,
    enabled,
    initialized,
    registrationOpen,
    bootstrapAllowed,
    ready,
    loading,
    error,
    sessions,
    bootstrap,
    login,
    register,
    logout,
    refresh,
    changePassword,
    loadSessions,
    revokeSession,
    revokeAllSessions,
  };
});
