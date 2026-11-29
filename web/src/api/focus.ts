/**
 * 番茄钟 API：状态、开始、暂停、继续、到点结算与跳过。
 */

import { http } from './http';

export type FocusPhase = 'focus' | 'short_break' | 'long_break';
export type FocusStatus = 'running' | 'paused' | 'completed' | 'abandoned';

export interface FocusSettings {
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  roundsBeforeLong: number;
  autoStartBreak: boolean;
  autoStartNext: boolean;
  soundEnabled: boolean;
}

export interface FocusSession {
  sessionId: string;
  phase: FocusPhase;
  status: FocusStatus;
  roundNo: number;
  plannedSeconds: number;
  elapsedSeconds: number;
  remainingSeconds: number;
  startedAt: number;
  endsAt: number | null;
  pausedAt: number | null;
  completedAt: number | null;
  taskTitle: string | null;
  subject: string | null;
  planId: string | null;
  taskId: string | null;
  controllerId: string | null;
  localDate: string;
}

export interface FocusState {
  settings: FocusSettings;
  active: FocusSession | null;
  serverNow: number;
  controlledElsewhere: boolean;
  pendingBreak: PendingBreak | null;
}

export interface PendingBreak {
  phase: 'short_break' | 'long_break';
  minutes: number;
  roundNo: number;
  focusSessionId: string;
  localDate: string;
  completedAt: number;
}

export interface FocusAction {
  session: FocusSession;
  serverNow: number;
}

export interface SettingsAction {
  settings: FocusSettings;
  serverNow: number;
}

export interface FocusTaskLink {
  planId: string;
  taskId: string;
}

export interface FocusStatsFilter {
  planId?: string;
  taskId?: string;
  subject?: string;
}

export interface FocusStatsDay {
  date: string;
  label: string;
  weekday: string;
  minutes: number;
  pomodoros: number;
}

export interface FocusStatsRecord {
  sessionId: string;
  planId: string | null;
  taskId: string | null;
  taskTitle: string | null;
  subject: string | null;
  completedAt: number;
  elapsedSeconds: number;
  minutes: number;
}

export interface FocusStatsTaskFilter {
  planId: string | null;
  taskId: string;
  title: string;
  subject: string | null;
}

export interface FocusStats {
  today: { minutes: number; pomodoros: number };
  streakDays: number;
  days: FocusStatsDay[];
  recent: FocusStatsRecord[];
  filters: {
    tasks: FocusStatsTaskFilter[];
    subjects: string[];
  };
}

const CLIENT_HEADER = 'x-focus-client';

function errorText(error: unknown): string {
  const detail = error as {
    response?: { data?: { message?: string; error?: string } };
    message?: string;
  };
  return (
    detail.response?.data?.message ??
    detail.response?.data?.error ??
    (error instanceof Error ? error.message : String(error))
  );
}

/**
 * 读取当前账号的番茄钟状态。
 * @param clientId 浏览器实例 ID。
 */
export async function fetchFocusState(clientId: string): Promise<FocusState> {
  try {
    const { data } = await http.get<FocusState>('/api/focus/state', { params: { clientId } });
    return data;
  } catch (error) {
    throw new Error(errorText(error));
  }
}

/**
 * 开始一轮专注。
 * @param minutes 专注时长。
 * @param clientId 浏览器实例 ID。
 */
export async function startFocus(
  minutes: number,
  clientId: string,
  phase: FocusPhase = 'focus',
  task?: FocusTaskLink,
): Promise<FocusAction> {
  try {
    const { data } = await http.post<FocusAction>(
      '/api/focus/start',
      {
        phase,
        minutes,
        clientId,
        localDate: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' }),
        ...(task ? { planId: task.planId, taskId: task.taskId } : {}),
      },
      { headers: { [CLIENT_HEADER]: clientId } },
    );
    return data;
  } catch (error) {
    throw new Error(errorText(error));
  }
}

/**
 * 读取专注统计，可按计划任务或学科筛选。
 */
export async function fetchFocusStats(filter: FocusStatsFilter = {}): Promise<FocusStats> {
    try {
      const params: Record<string, string> = {};
      if (filter.planId) params.planId = filter.planId;
      if (filter.taskId) params.taskId = filter.taskId;
      if (filter.subject) params.subject = filter.subject;
      const { data } = await http.get<FocusStats>('/api/focus/stats', { params });
      return data;
    } catch (error) {
      throw new Error(errorText(error));
    }
}

/**
 * 更新番茄钟设置；已有会话不回溯修改。
 */
export async function saveFocusSettings(
  patch: Partial<Pick<FocusSettings, 'focusMinutes' | 'autoStartBreak' | 'autoStartNext' | 'soundEnabled'>>,
): Promise<SettingsAction> {
  try {
    const { data } = await http.put<SettingsAction>('/api/focus/settings', patch);
    return data;
  } catch (error) {
    throw new Error(errorText(error));
  }
}

async function action(path: string, clientId: string): Promise<FocusAction> {
  try {
    const { data } = await http.post<FocusAction>(path, null, {
      headers: { [CLIENT_HEADER]: clientId },
    });
    return data;
  } catch (error) {
    throw new Error(errorText(error));
  }
}

export function pauseFocus(sessionId: string, clientId: string): Promise<FocusAction> {
  return action(`/api/focus/${encodeURIComponent(sessionId)}/pause`, clientId);
}

export function resumeFocus(sessionId: string, clientId: string): Promise<FocusAction> {
  return action(`/api/focus/${encodeURIComponent(sessionId)}/resume`, clientId);
}

export function takeoverFocus(sessionId: string, clientId: string): Promise<FocusAction> {
  return action(`/api/focus/${encodeURIComponent(sessionId)}/takeover`, clientId);
}

export function completeFocus(sessionId: string, clientId: string): Promise<FocusAction> {
  return action(`/api/focus/${encodeURIComponent(sessionId)}/complete`, clientId);
}

export function skipFocus(sessionId: string, clientId: string): Promise<FocusAction> {
  return action(`/api/focus/${encodeURIComponent(sessionId)}/skip`, clientId);
}
