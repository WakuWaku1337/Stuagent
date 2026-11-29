/**
 * 番茄钟专注会话：服务端权威计时、暂停/继续、到点结算、休息循环与单账号互斥。
 */

import { randomUUID } from 'node:crypto';
import { db } from '../store.ts';
import { currentLearnerId } from './context.ts';
import { getPlan } from './plan.ts';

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

export interface PendingBreak {
  phase: 'short_break' | 'long_break';
  minutes: number;
  roundNo: number;
  focusSessionId: string;
  localDate: string;
  completedAt: number;
}

export interface FocusState {
  settings: FocusSettings;
  active: FocusSession | null;
  serverNow: number;
  controlledElsewhere: boolean;
  pendingBreak: PendingBreak | null;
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
  today: {
    minutes: number;
    pomodoros: number;
  };
  streakDays: number;
  days: FocusStatsDay[];
  recent: FocusStatsRecord[];
  filters: {
    tasks: FocusStatsTaskFilter[];
    subjects: string[];
  };
}

export interface StartFocusInput {
  phase?: FocusPhase;
  minutes?: number;
  clientId?: string;
  localDate?: string;
  planId?: string;
  taskId?: string;
}

interface FocusSettingsRow {
  focus_minutes: number;
  short_break_minutes: number;
  long_break_minutes: number;
  rounds_before_long: number;
  auto_start_break: number;
  auto_start_next: number;
  sound_enabled: number;
}

interface FocusSessionRow {
  session_id: string;
  learner_id: string;
  controller_id: string | null;
  plan_id: string | null;
  task_id: string | null;
  task_title: string | null;
  subject: string | null;
  phase: FocusPhase;
  round_no: number;
  planned_seconds: number;
  elapsed_seconds: number;
  started_at: number;
  ends_at: number | null;
  paused_at: number | null;
  status: FocusStatus;
  completed_at: number | null;
  local_date: string;
  created_at: number;
  updated_at: number;
}

interface CreateSessionInput {
  learnerId: string;
  phase: FocusPhase;
  roundNo: number;
  plannedSeconds: number;
  controllerId: string;
  localDate: string;
  planId?: string | null;
  taskId?: string | null;
  taskTitle?: string | null;
  subject?: string | null;
}

const DEFAULT_SETTINGS: FocusSettings = {
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  roundsBeforeLong: 4,
  autoStartBreak: true,
  autoStartNext: false,
  soundEnabled: true,
};

const FOCUS_MINUTES = new Set([15, 25, 45]);
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const PHASES = new Set<FocusPhase>(['focus', 'short_break', 'long_break']);
const PENDING_BREAK_WINDOW_MS = 2 * 60 * 60 * 1000;
const EDUPI_TIMEZONE = 'Asia/Shanghai';

export class FocusError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/**
 * 当前服务端毫秒时间。
 */
function nowMs(): number {
  return Date.now();
}

/**
 * 按中国时区生成默认记账日期。
 */
function defaultLocalDate(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: EDUPI_TIMEZONE });
}

/**
 * 校验客户端传入的本地日期；缺省时回退中国时区当天。
 */
function normalizeLocalDate(value?: string): string {
  const text = value?.trim();
  if (!text) return defaultLocalDate();
  if (!DATE_PATTERN.test(text)) throw new FocusError('FOCUS_DATE_INVALID', 'localDate 必须是 YYYY-MM-DD', 400);
  return text;
}

/**
 * 校验浏览器实例 ID；所有会改变会话状态的操作都必须带它。
 */
function normalizeClientId(value?: string): string {
  const text = value?.trim();
  if (!text) throw new FocusError('FOCUS_CLIENT_REQUIRED', '缺少浏览器实例 ID', 400);
  return text.slice(0, 100);
}

/**
 * 校验阶段；未传时默认专注。
 */
function normalizePhase(value?: FocusPhase): FocusPhase {
  if (value === undefined) return 'focus';
  if (!PHASES.has(value)) throw new FocusError('FOCUS_STATE_INVALID', '阶段不合法', 422);
  return value;
}

/**
 * 解析今日未完成的计划任务；未传任务时返回 null，只传一半视为非法。
 */
function resolvePlanTask(planId?: string, taskId?: string): {
  planId: string;
  taskId: string;
  taskTitle: string;
  subject: string | null;
} | null {
  const planKey = planId?.trim();
  const taskKey = taskId?.trim();
  if (!planKey && !taskKey) return null;
  if (!planKey || !taskKey) {
    throw new FocusError('FOCUS_TASK_INVALID', '计划和任务必须同时提供', 422);
  }
  const plan = getPlan(planKey);
  if (!plan) throw new FocusError('FOCUS_TASK_INVALID', '计划不存在或不属于当前账号', 422);
  if (plan.status === 'archived') {
    throw new FocusError('FOCUS_TASK_INVALID', '计划已归档，不能关联任务', 422);
  }
  const task = plan.content.days.flatMap((day) => day.tasks).find((item) => item.task_id === taskKey);
  if (!task) throw new FocusError('FOCUS_TASK_INVALID', '计划任务不存在', 422);
  if (task.done) throw new FocusError('FOCUS_TASK_INVALID', '计划任务已完成', 422);
  const day = plan.content.days.find((item) => item.tasks.some((taskItem) => taskItem.task_id === taskKey));
  if (!day || day.date !== defaultLocalDate()) {
    throw new FocusError('FOCUS_TASK_INVALID', '计划任务不是今天的', 422);
  }
  return {
    planId: plan.plan_id,
    taskId: task.task_id,
    taskTitle: task.title,
    subject: task.subject ?? day.subject ?? plan.subjects[0] ?? null,
  };
}

/**
 * 确认当前浏览器拥有会话控制权；旧窗口操作在此被拒绝。
 * 旧数据没有 controller_id 时，由第一个操作的窗口认领。
 */
function assertController(row: FocusSessionRow, clientId?: string): string {
  const id = normalizeClientId(clientId);
  if (row.controller_id && row.controller_id !== id) {
    throw new FocusError('FOCUS_CONTROLLED_ELSEWHERE', '该专注会话已在其他窗口继续', 409);
  }
  if (!row.controller_id) {
    const now = nowMs();
    db.prepare(
      'UPDATE focus_sessions SET controller_id = ?, updated_at = ? WHERE session_id = ? AND controller_id IS NULL',
    ).run(id, now, row.session_id);
    row.controller_id = id;
  }
  return id;
}

/**
 * 计算剩余秒数：运行中按服务端 ends_at 推算，暂停会话保留暂停时的剩余值。
 */
function remainingSeconds(row: FocusSessionRow, now: number): number {
  if (row.status === 'completed' || row.status === 'abandoned') return 0;
  if (row.status === 'paused') {
    return Math.max(0, row.planned_seconds - row.elapsed_seconds);
  }
  if (row.ends_at === null) return Math.max(0, row.planned_seconds - row.elapsed_seconds);
  return Math.max(0, Math.floor((row.ends_at - now) / 1000));
}

/**
 * 把数据库行转换成前端会话结构。
 */
function toSession(row: FocusSessionRow, now: number): FocusSession {
  return {
    sessionId: row.session_id,
    phase: row.phase,
    status: row.status,
    roundNo: row.round_no,
    plannedSeconds: row.planned_seconds,
    elapsedSeconds: row.elapsed_seconds,
    remainingSeconds: remainingSeconds(row, now),
    startedAt: row.started_at,
    endsAt: row.ends_at,
    pausedAt: row.paused_at,
    completedAt: row.completed_at,
    taskTitle: row.task_title,
    subject: row.subject,
    planId: row.plan_id,
    taskId: row.task_id,
    controllerId: row.controller_id,
    localDate: row.local_date,
  };
}

/**
 * 查找当前账号的进行中或暂停会话。
 */
function activeRow(learnerId: string): FocusSessionRow | undefined {
  return db
    .prepare(
      `SELECT * FROM focus_sessions
       WHERE learner_id = ? AND status IN ('running', 'paused')
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(learnerId) as FocusSessionRow | undefined;
}

/**
 * 按会话 ID 与账号读取会话；不存在时抛出 404。
 */
function requireSession(sessionId: string, learnerId: string): FocusSessionRow {
  const row = db
    .prepare('SELECT * FROM focus_sessions WHERE session_id = ? AND learner_id = ?')
    .get(sessionId, learnerId) as FocusSessionRow | undefined;
  if (!row) throw new FocusError('FOCUS_NOT_FOUND', '专注会话不存在', 404);
  return row;
}

/**
 * 查找账号最近一次会话。
 */
function latestSession(learnerId: string): FocusSessionRow | undefined {
  return db
    .prepare(
      `SELECT * FROM focus_sessions WHERE learner_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(learnerId) as FocusSessionRow | undefined;
}

/**
 * 结算已经到点但浏览器未上报的会话。只在读取状态时调用，不自动创建休息或下一轮。
 */
function settleExpired(learnerId: string): void {
  const now = nowMs();
  const expired = db
    .prepare(
      `SELECT * FROM focus_sessions
       WHERE learner_id = ? AND status = 'running' AND ends_at IS NOT NULL AND ends_at <= ?`,
    )
    .all(learnerId, now) as unknown as FocusSessionRow[];
  for (const row of expired) {
    const endedAt = row.ends_at ?? now;
    db.prepare(
      `UPDATE focus_sessions
       SET status = 'completed', elapsed_seconds = planned_seconds, completed_at = ?, updated_at = ?
       WHERE session_id = ? AND status = 'running'`,
    ).run(endedAt, now, row.session_id);
  }
}

/**
 * 创建会话并返回前端结构。
 */
function createSession(input: CreateSessionInput): FocusSession {
  const now = nowMs();
  const sessionId = randomUUID();
  db.prepare(
    `INSERT INTO focus_sessions
      (session_id, learner_id, controller_id, plan_id, task_id, task_title, subject, phase, round_no,
       planned_seconds, elapsed_seconds, started_at, ends_at, status, local_date, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'running', ?, ?, ?)`,
  ).run(
    sessionId,
    input.learnerId,
    input.controllerId,
    input.planId ?? null,
    input.taskId ?? null,
    input.taskTitle ?? null,
    input.subject ?? null,
    input.phase,
    input.roundNo,
    input.plannedSeconds,
    now,
    now + input.plannedSeconds * 1000,
    input.localDate,
    now,
    now,
  );
  return toSession(requireSession(sessionId, input.learnerId), now);
}

/**
 * 计算当天下一轮专注编号；跳过/放弃的会话不计入。
 */
function nextFocusRound(learnerId: string, localDate: string, roundsBeforeLong: number): number {
  const last = db
    .prepare(
      `SELECT * FROM focus_sessions
       WHERE learner_id = ? AND local_date = ? AND status = 'completed'
       ORDER BY completed_at DESC, rowid DESC LIMIT 1`,
    )
    .get(learnerId, localDate) as FocusSessionRow | undefined;
  if (!last) return 1;
  if (last.phase === 'long_break') return 1;
  if (last.phase === 'short_break') {
    return last.round_no >= roundsBeforeLong ? 1 : last.round_no + 1;
  }
  if (last.phase === 'focus') {
    return last.round_no >= roundsBeforeLong ? 1 : last.round_no + 1;
  }
  return 1;
}

/**
 * 计算如果现在休息，应该短休还是长休。
 */
function breakPhaseFor(roundNo: number, roundsBeforeLong: number): 'short_break' | 'long_break' {
  return roundsBeforeLong > 0 && roundNo % roundsBeforeLong === 0 ? 'long_break' : 'short_break';
}

/**
 * 读取最近一次已完成的专注，用于关闭页面后的“开始休息”提示。
 */
function pendingBreakFor(learnerId: string, settings: FocusSettings): PendingBreak | null {
  if (!settings.autoStartBreak) return null;
  const last = latestSession(learnerId);
  if (!last || last.phase !== 'focus' || last.status !== 'completed' || last.completed_at === null) {
    return null;
  }
  if (nowMs() - last.completed_at > PENDING_BREAK_WINDOW_MS) return null;
  const phase = breakPhaseFor(last.round_no, settings.roundsBeforeLong);
  return {
    phase,
    minutes: phase === 'long_break' ? settings.longBreakMinutes : settings.shortBreakMinutes,
    roundNo: last.round_no,
    focusSessionId: last.session_id,
    localDate: last.local_date,
    completedAt: last.completed_at,
  };
}

/**
 * 生成并保存默认设置，返回当前账号的设置。
 */
export function getFocusSettings(learnerId = currentLearnerId()): FocusSettings {
  const now = nowMs();
  db.prepare(
    `INSERT OR IGNORE INTO focus_settings
      (learner_id, focus_minutes, short_break_minutes, long_break_minutes, rounds_before_long,
       auto_start_break, auto_start_next, sound_enabled, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    learnerId,
    DEFAULT_SETTINGS.focusMinutes,
    DEFAULT_SETTINGS.shortBreakMinutes,
    DEFAULT_SETTINGS.longBreakMinutes,
    DEFAULT_SETTINGS.roundsBeforeLong,
    DEFAULT_SETTINGS.autoStartBreak ? 1 : 0,
    DEFAULT_SETTINGS.autoStartNext ? 1 : 0,
    DEFAULT_SETTINGS.soundEnabled ? 1 : 0,
    now,
  );
  const row = db.prepare('SELECT * FROM focus_settings WHERE learner_id = ?').get(learnerId) as
    | FocusSettingsRow
    | undefined;
  if (!row) return { ...DEFAULT_SETTINGS };
  return {
    focusMinutes: row.focus_minutes,
    shortBreakMinutes: row.short_break_minutes,
    longBreakMinutes: row.long_break_minutes,
    roundsBeforeLong: row.rounds_before_long,
    autoStartBreak: row.auto_start_break === 1,
    autoStartNext: row.auto_start_next === 1,
    soundEnabled: row.sound_enabled === 1,
  };
}

/**
 * 更新设置；专注时长只接受 15 / 25 / 45，短休与长休保持固定。
 */
export function updateFocusSettings(input: {
  focusMinutes?: number;
  autoStartBreak?: boolean;
  autoStartNext?: boolean;
  soundEnabled?: boolean;
}): FocusSettings {
  const learnerId = currentLearnerId();
  const current = getFocusSettings(learnerId);
  const next = { ...current };
  if (input.focusMinutes !== undefined) {
    if (!FOCUS_MINUTES.has(input.focusMinutes)) {
      throw new FocusError('FOCUS_MINUTES_INVALID', '专注时长只支持 15 / 25 / 45 分钟', 422);
    }
    next.focusMinutes = input.focusMinutes;
  }
  if (input.autoStartBreak !== undefined) next.autoStartBreak = Boolean(input.autoStartBreak);
  if (input.autoStartNext !== undefined) next.autoStartNext = Boolean(input.autoStartNext);
  if (input.soundEnabled !== undefined) next.soundEnabled = Boolean(input.soundEnabled);
  db.prepare(
    `UPDATE focus_settings
     SET focus_minutes = ?, auto_start_break = ?, auto_start_next = ?, sound_enabled = ?, updated_at = ?
     WHERE learner_id = ?`,
  ).run(
    next.focusMinutes,
    next.autoStartBreak ? 1 : 0,
    next.autoStartNext ? 1 : 0,
    next.soundEnabled ? 1 : 0,
    nowMs(),
    learnerId,
  );
  return next;
}

/**
 * 读取当前账号的番茄钟状态。
 * @param clientId 浏览器实例 ID，用于识别被其他窗口控制。
 * @returns 设置、当前会话、待休息提示与服务端时间。
 */
export function getFocusState(clientId?: string): FocusState {
  const learnerId = currentLearnerId();
  settleExpired(learnerId);
  const now = nowMs();
  const row = activeRow(learnerId);
  const settings = getFocusSettings(learnerId);
  const active = row ? toSession(row, now) : null;
  return {
    settings,
    active,
    serverNow: now,
    controlledElsewhere: Boolean(active?.controllerId && clientId && active.controllerId !== clientId),
    pendingBreak: active ? null : pendingBreakFor(learnerId, settings),
  };
}

/**
 * 开始专注或待休息阶段。专注时长只接受 15 / 25 / 45 分钟；同一账号已有活动会话时返回 409。
 * @param input 阶段、分钟数、客户端 ID 与本地日期。
 * @returns 新会话。
 */
export function startFocus(input: StartFocusInput): FocusSession {
  const learnerId = currentLearnerId();
  settleExpired(learnerId);
  const clientId = normalizeClientId(input.clientId);
  const phase = normalizePhase(input.phase);
  if (activeRow(learnerId)) {
    throw new FocusError('FOCUS_ACTIVE', '当前账号已有进行中的专注会话', 409);
  }
  const settings = getFocusSettings(learnerId);

  if (phase === 'focus') {
    const minutes = input.minutes ?? settings.focusMinutes;
    if (!FOCUS_MINUTES.has(minutes)) {
      throw new FocusError('FOCUS_MINUTES_INVALID', '专注时长只支持 15 / 25 / 45 分钟', 422);
    }
    const localDate = normalizeLocalDate(input.localDate);
    const task = resolvePlanTask(input.planId, input.taskId);
    return createSession({
      learnerId,
      phase: 'focus',
      roundNo: nextFocusRound(learnerId, localDate, settings.roundsBeforeLong),
      plannedSeconds: minutes * 60,
      controllerId: clientId,
      localDate,
      planId: task?.planId ?? null,
      taskId: task?.taskId ?? null,
      taskTitle: task?.taskTitle ?? null,
      subject: task?.subject ?? null,
    });
  }

  const pending = pendingBreakFor(learnerId, settings);
  if (!pending || pending.phase !== phase) {
    throw new FocusError('FOCUS_BREAK_NOT_PENDING', '当前没有待开始的休息', 409);
  }
  return createSession({
    learnerId,
    phase,
    roundNo: pending.roundNo,
    plannedSeconds: pending.minutes * 60,
    controllerId: clientId,
    localDate: pending.localDate,
    planId: null,
    taskId: null,
    taskTitle: null,
    subject: null,
  });
}

/**
 * 暂停会话：按服务端当前时间扣除已过去的专注秒数。
 */
export function pauseFocus(sessionId: string, clientId?: string): FocusSession {
  const learnerId = currentLearnerId();
  settleExpired(learnerId);
  const row = requireSession(sessionId, learnerId);
  if (row.status !== 'running') {
    throw new FocusError('FOCUS_NOT_RUNNING', '只有进行中的会话可以暂停', 409);
  }
  assertController(row, clientId);
  const now = nowMs();
  const left = remainingSeconds(row, now);
  const elapsed = Math.min(row.planned_seconds, row.planned_seconds - left);
  db.prepare(
    `UPDATE focus_sessions
     SET status = 'paused', elapsed_seconds = ?, paused_at = ?, updated_at = ?
     WHERE session_id = ? AND status = 'running'`,
  ).run(elapsed, now, now, sessionId);
  return toSession(requireSession(sessionId, learnerId), now);
}

/**
 * 继续暂停中的会话：以剩余秒数重新计算 ends_at。
 */
export function resumeFocus(sessionId: string, clientId?: string): FocusSession {
  const learnerId = currentLearnerId();
  const row = requireSession(sessionId, learnerId);
  if (row.status !== 'paused') {
    throw new FocusError('FOCUS_NOT_PAUSED', '只有暂停中的会话可以继续', 409);
  }
  assertController(row, clientId);
  const now = nowMs();
  const left = Math.max(0, row.planned_seconds - row.elapsed_seconds);
  if (left === 0) {
    db.prepare(
      `UPDATE focus_sessions
       SET status = 'completed', elapsed_seconds = planned_seconds, completed_at = ?, updated_at = ?
       WHERE session_id = ?`,
    ).run(now, now, sessionId);
    return toSession(requireSession(sessionId, learnerId), now);
  }
  db.prepare(
    `UPDATE focus_sessions
     SET status = 'running', paused_at = NULL, ends_at = ?, updated_at = ?
     WHERE session_id = ? AND status = 'paused'`,
  ).run(now + left * 1000, now, sessionId);
  return toSession(requireSession(sessionId, learnerId), now);
}

/**
 * 接管其他窗口正在运行的会话；旧窗口之后的暂停/继续/跳过会被服务端拒绝。
 */
export function takeoverFocus(sessionId: string, clientId?: string): FocusSession {
  const learnerId = currentLearnerId();
  settleExpired(learnerId);
  const row = requireSession(sessionId, learnerId);
  if (row.status !== 'running' && row.status !== 'paused') {
    throw new FocusError('FOCUS_NOT_ACTIVE', '会话已经结束，无法接管', 409);
  }
  const id = normalizeClientId(clientId);
  if (row.controller_id !== id) {
    const now = nowMs();
    db.prepare('UPDATE focus_sessions SET controller_id = ?, updated_at = ? WHERE session_id = ?').run(
      id,
      now,
      sessionId,
    );
    row.controller_id = id;
  }
  return toSession(requireSession(sessionId, learnerId), nowMs());
}

/**
 * 创建专注后的休息。仅在页面打开、客户端主动 complete 时调用。
 */
function createBreakAfterFocus(
  focus: FocusSessionRow,
  settings: FocusSettings,
  clientId: string,
): FocusSession {
  const phase = breakPhaseFor(focus.round_no, settings.roundsBeforeLong);
  const minutes = phase === 'long_break' ? settings.longBreakMinutes : settings.shortBreakMinutes;
  return createSession({
    learnerId: focus.learner_id,
    phase,
    roundNo: focus.round_no,
    plannedSeconds: minutes * 60,
    controllerId: clientId,
    localDate: focus.local_date,
    planId: focus.plan_id,
    taskId: focus.task_id,
    taskTitle: focus.task_title,
    subject: focus.subject,
  });
}

/**
 * 长休/短休结束后自动开始下一轮专注。
 */
function createFocusAfterBreak(
  breakRow: FocusSessionRow,
  settings: FocusSettings,
  clientId: string,
): FocusSession {
  const localDate = defaultLocalDate();
  return createSession({
    learnerId: breakRow.learner_id,
    phase: 'focus',
    roundNo: nextFocusRound(breakRow.learner_id, localDate, settings.roundsBeforeLong),
    plannedSeconds: settings.focusMinutes * 60,
    controllerId: clientId,
    localDate,
    planId: null,
    taskId: null,
    taskTitle: null,
    subject: null,
  });
}

/**
 * 到点结算。未到点时拒绝，避免用户提前刷完成数。
 * 专注结算后自动开休息；休息结算后按“全自动”设置决定是否开下一轮。
 */
export function completeFocus(sessionId: string, clientId?: string): FocusSession {
  const learnerId = currentLearnerId();
  const row = requireSession(sessionId, learnerId);
  if (row.status !== 'running' || row.ends_at === null) {
    throw new FocusError('FOCUS_NOT_RUNNING', '只有进行中的会话可以结算', 409);
  }
  const controller = assertController(row, clientId);
  const now = nowMs();
  if (row.ends_at > now) {
    throw new FocusError('FOCUS_NOT_DUE', '专注尚未到点', 409);
  }
  db.prepare(
    `UPDATE focus_sessions
     SET status = 'completed', elapsed_seconds = planned_seconds, completed_at = ends_at, updated_at = ?
     WHERE session_id = ? AND status = 'running'`,
  ).run(now, sessionId);
  const completed = requireSession(sessionId, learnerId);
  const settings = getFocusSettings(learnerId);
  if (completed.phase === 'focus' && settings.autoStartBreak) {
    return createBreakAfterFocus(completed, settings, controller);
  }
  if (completed.phase !== 'focus' && settings.autoStartNext) {
    return createFocusAfterBreak(completed, settings, controller);
  }
  return toSession(completed, now);
}

/**
 * 跳过当前会话；保留实际专注秒数，但不算完成番茄与轮次。
 */
export function skipFocus(sessionId: string, clientId?: string): FocusSession {
  const learnerId = currentLearnerId();
  settleExpired(learnerId);
  const row = requireSession(sessionId, learnerId);
  if (row.status !== 'running' && row.status !== 'paused') {
    throw new FocusError('FOCUS_NOT_ACTIVE', '会话已经结束', 409);
  }
  assertController(row, clientId);
  const now = nowMs();
  const elapsed = row.status === 'running'
    ? Math.min(row.planned_seconds, Math.max(0, row.planned_seconds - remainingSeconds(row, now)))
    : Math.min(row.planned_seconds, row.elapsed_seconds);
  db.prepare(
    `UPDATE focus_sessions
     SET status = 'abandoned', elapsed_seconds = ?, completed_at = ?, updated_at = ?
     WHERE session_id = ?`,
  ).run(elapsed, now, now, sessionId);
  return toSession(requireSession(sessionId, learnerId), now);
}

const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六'];

/**
 * 在 YYYY-MM-DD 上加减天数，使用 UTC 避免夏令时影响。
 */
function shiftDate(date: string, delta: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + delta);
  return value.toISOString().slice(0, 10);
}

/**
 * 日期展示用的短标签，如 11/29。
 */
function shortDate(date: string): string {
  return date.slice(5).replace('-', '/');
}

/**
 * 日期对应的中文星期。
 */
function weekdayLabel(date: string): string {
  return `周${WEEKDAY_LABELS[new Date(`${date}T00:00:00Z`).getUTCDay()]}`;
}

/**
 * 读取专注统计：今日分钟/番茄数、连续天数、近 7 天与最近记录，并返回筛选选项。
 */
export function getFocusStats(filter: FocusStatsFilter = {}): FocusStats {
  const learnerId = currentLearnerId();
  const taskKey = filter.taskId?.trim();
  const planKey = filter.planId?.trim();
  const subjectKey = filter.subject?.trim();
  const rows = db
    .prepare(
      `SELECT * FROM focus_sessions
       WHERE learner_id = ? AND phase = 'focus' AND status = 'completed' AND elapsed_seconds >= 30
       ORDER BY completed_at DESC, created_at DESC`,
    )
    .all(learnerId) as unknown as FocusSessionRow[];

  const filtered = rows.filter(
    (row) =>
      (!taskKey || row.task_id === taskKey) &&
      (!planKey || row.plan_id === planKey) &&
      (!subjectKey || row.subject === subjectKey),
  );

  const secondsByDate = new Map<string, number>();
  const countByDate = new Map<string, number>();
  for (const row of filtered) {
    secondsByDate.set(row.local_date, (secondsByDate.get(row.local_date) ?? 0) + row.elapsed_seconds);
    countByDate.set(row.local_date, (countByDate.get(row.local_date) ?? 0) + 1);
  }

  const today = defaultLocalDate();
  const days: FocusStatsDay[] = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const date = shiftDate(today, -offset);
    const seconds = secondsByDate.get(date) ?? 0;
    days.push({
      date,
      label: shortDate(date),
      weekday: weekdayLabel(date),
      minutes: Math.round(seconds / 60),
      pomodoros: countByDate.get(date) ?? 0,
    });
  }

  const daySet = new Set(secondsByDate.keys());
  let streakDays = 0;
  let cursor = today;
  while (daySet.has(cursor)) {
    streakDays += 1;
    cursor = shiftDate(cursor, -1);
  }

  const todaySeconds = secondsByDate.get(today) ?? 0;
  const recent: FocusStatsRecord[] = filtered.slice(0, 8).map((row) => ({
    sessionId: row.session_id,
    planId: row.plan_id,
    taskId: row.task_id,
    taskTitle: row.task_title,
    subject: row.subject,
    completedAt: row.completed_at ?? row.updated_at,
    elapsedSeconds: row.elapsed_seconds,
    minutes: Math.round(row.elapsed_seconds / 60),
  }));

  const taskMap = new Map<string, FocusStatsTaskFilter>();
  for (const row of rows) {
    if (!row.task_id || !row.task_title) continue;
    const key = `${row.plan_id ?? ''}|${row.task_id}`;
    if (taskMap.has(key)) continue;
    taskMap.set(key, {
      planId: row.plan_id,
      taskId: row.task_id,
      title: row.task_title,
      subject: row.subject,
    });
  }
  const subjects = [...new Set(rows.map((row) => row.subject).filter((item): item is string => Boolean(item)))]
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));

  return {
    today: {
      minutes: Math.round(todaySeconds / 60),
      pomodoros: countByDate.get(today) ?? 0,
    },
    streakDays,
    days,
    recent,
    filters: {
      tasks: [...taskMap.values()],
      subjects,
    },
  };
}
