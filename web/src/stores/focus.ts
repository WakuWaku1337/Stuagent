/**
 * 番茄钟全局状态：服务端状态同步、本地倒计时、暂停/继续与到点结算。
 */

import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import {
  completeFocus as apiComplete,
  fetchFocusState,
  fetchFocusStats,
  pauseFocus as apiPause,
  resumeFocus as apiResume,
  saveFocusSettings,
  skipFocus as apiSkip,
  startFocus as apiStart,
  takeoverFocus as apiTakeover,
  type FocusSettings,
  type FocusSession,
  type FocusStats,
  type FocusStatsFilter,
  type PendingBreak,
} from '../api/focus';
import { fetchPlan, togglePlanTask } from '../api/plan';

export interface FocusPlanTask {
  planId: string;
  taskId: string;
  title: string;
  subject?: string;
  minutes?: number;
}

export interface PendingTaskConfirm {
  planId: string;
  taskId: string;
  title: string;
  status: 'checking' | 'confirm' | 'invalid';
  message: string;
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

const CLIENT_KEY = 'edupi.focus.client';
const NOTIFY_KEY = 'edupi.focus.notify';

/**
 * 生成浏览器实例 ID；HTTP 环境下 crypto.randomUUID 不可用时回退随机串。
 */
function createClientId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // 继续走回退分支
  }
  return `focus-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 读取或写入当前标签页的实例 ID；用 sessionStorage 保证同一标签刷新不变、不同标签互相独立。
 */
function readClientId(): string {
  try {
    const existing = sessionStorage.getItem(CLIENT_KEY);
    if (existing) return existing;
    const next = createClientId();
    sessionStorage.setItem(CLIENT_KEY, next);
    return next;
  } catch {
    return createClientId();
  }
}

/**
 * 把秒数格式化为 mm:ss。
 */
function formatSeconds(seconds: number): string {
  const value = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(value / 60);
  const rest = value % 60;
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

/**
 * 按中国时区取今天，用于筛选计划任务。
 */
function todayKey(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
}

export const useFocusStore = defineStore('focus', () => {
  const settings = ref<FocusSettings>({ ...DEFAULT_SETTINGS });
  const session = ref<FocusSession | null>(null);
  const controlledElsewhere = ref(false);
  const pendingBreak = ref<PendingBreak | null>(null);
  const planTasks = ref<FocusPlanTask[]>([]);
  const selectedTask = ref<FocusPlanTask | null>(null);
  const pendingTask = ref<PendingTaskConfirm | null>(null);
  const stats = ref<FocusStats | null>(null);
  const statsLoading = ref(false);
  const statsError = ref('');
  const statsFilter = ref<FocusStatsFilter>({});
  const notifySupported = ref(
    typeof window !== 'undefined' && window.isSecureContext && 'Notification' in window,
  );
  const notifyEnabled = ref(false);
  const now = ref(Date.now());
  const loading = ref(false);
  const error = ref('');
  const initialized = ref(false);
  const clientId = ref(readClientId());

  let ticker: ReturnType<typeof setInterval> | undefined;
  let settling = false;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let listenersBound = false;
  let anchorServerMs = 0;
  let anchorPerfMs = 0;
  let audioContext: AudioContext | null = null;
  let audioPrimed = false;
  let audioUnlockBound = false;

  try {
    notifyEnabled.value =
      notifySupported.value &&
      localStorage.getItem(NOTIFY_KEY) === '1' &&
      Notification.permission === 'granted';
  } catch {
    notifyEnabled.value = false;
  }

  const isRunning = computed(() => session.value?.status === 'running');
  const isPaused = computed(() => session.value?.status === 'paused');
  const isActive = computed(() => isRunning.value || isPaused.value);
  const phase = computed(() => session.value?.phase ?? pendingBreak.value?.phase ?? 'focus');
  const remainingSeconds = computed(() => {
    if (!session.value) {
      return pendingBreak.value
        ? pendingBreak.value.minutes * 60
        : settings.value.focusMinutes * 60;
    }
    if (session.value.status !== 'running' && session.value.status !== 'paused') return 0;
    if (session.value.status === 'paused') {
      return Math.max(0, session.value.plannedSeconds - session.value.elapsedSeconds);
    }
    if (session.value.endsAt === null) {
      return Math.max(0, session.value.plannedSeconds - session.value.elapsedSeconds);
    }
    return Math.max(0, Math.floor((session.value.endsAt - now.value) / 1000));
  });
  const displayTime = computed(() => formatSeconds(remainingSeconds.value));

  /**
   * 使用 performance.now 做本地推进，避免用户修改系统时间导致倒计时跳变。
   */
  function monotonicNow(): number {
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  /**
   * 从服务端锚点推算当前时间；同步后只依赖单调时钟增量。
   */
  function projectedServerNow(): number {
    if (anchorServerMs === 0) return Date.now();
    return anchorServerMs + (monotonicNow() - anchorPerfMs);
  }

  /**
   * 以服务端时间为锚点重置本地单调时钟。
   */
  function syncClock(serverNow: number): void {
    anchorServerMs = serverNow;
    anchorPerfMs = monotonicNow();
    now.value = serverNow;
  }

  /**
   * 开始本地 1 秒渲染；到点时只触发一次结算。
   */
  function startTicker(): void {
    if (ticker !== undefined) return;
    ticker = setInterval(() => {
      now.value = projectedServerNow();
      if (isRunning.value && remainingSeconds.value <= 0) void settleDue();
    }, 1000);
  }

  /**
   * 页面重新可见或获得焦点时主动同步，处理休眠、换窗口与后台节流。
   */
  function bindWakeSync(): void {
    if (listenersBound || typeof document === 'undefined') return;
    listenersBound = true;
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        void sync();
        void loadPlanTasks();
      }
    });
    window.addEventListener('focus', () => {
      void sync();
      void loadPlanTasks();
    });
    window.addEventListener('pageshow', () => {
      void sync();
      void loadPlanTasks();
    });
  }

  /**
   * 从服务端同步状态；首次同步设置初始化标记。
   * @param preserveError 操作失败后的同步保留错误消息，避免瞬间被清空。
   */
  async function sync(preserveError = false): Promise<void> {
    loading.value = !initialized.value;
    try {
      const state = await fetchFocusState(clientId.value);
      settings.value = state.settings;
      session.value = state.active;
      controlledElsewhere.value = state.controlledElsewhere;
      pendingBreak.value = state.pendingBreak;
      syncClock(state.serverNow);
      if (!preserveError) error.value = '';
      initialized.value = true;
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
    } finally {
      loading.value = false;
    }
  }

  /**
   * 在用户手势里预热音频上下文，避免到点提示音被浏览器静音策略拦截。
   */
  function primeAudio(): void {
    if (typeof window === 'undefined') return;
    try {
      const AudioCtor =
        window.AudioContext ??
        (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      if (!audioContext) audioContext = new AudioCtor();
      if (audioContext.state === 'suspended') void audioContext.resume().catch(() => undefined);
      audioPrimed = true;
    } catch {
      // 音频不可用时只影响提示音，不影响计时。
    }
  }

  /**
   * 首次点击或按键后解锁音频，兼顾页面刷新后仍在计时的场景。
   */
  function bindAudioUnlock(): void {
    if (audioUnlockBound || typeof window === 'undefined') return;
    audioUnlockBound = true;
    const unlock = () => primeAudio();
    window.addEventListener('pointerdown', unlock, { once: true, passive: true });
    window.addEventListener('keydown', unlock, { once: true });
  }

  /**
   * 播放两声短提示音；提示音关闭或音频未解锁时直接返回。
   */
  function playChime(): void {
    if (!settings.value.soundEnabled || !audioPrimed) return;
    if (!audioContext) return;
    try {
      const ctx = audioContext;
      const start = ctx.currentTime;
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(880, start);
      oscillator.frequency.exponentialRampToValueAtTime(660, start + 0.34);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.14, start + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.4);
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.42);
    } catch {
      // 部分浏览器不支持 WebAudio 时静默降级。
    }
  }

  /**
   * 支持振动的设备到点短振；不支持时忽略。
   */
  function vibrate(): void {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([120, 60, 120]);
      }
    } catch {
      // 忽略不支持或权限受限的振动。
    }
  }

  /**
   * 发送系统通知；非安全上下文或未授权时不做任何事。
   */
  function sendNotification(title: string, body: string): void {
    if (!notifySupported.value || !notifyEnabled.value || typeof Notification === 'undefined') return;
    if (Notification.permission !== 'granted') {
      notifyEnabled.value = false;
      return;
    }
    try {
      const notice = new Notification(title, { body, tag: 'edupi-focus', silent: true });
      notice.onclick = () => {
        window.focus();
        notice.close();
      };
    } catch {
      // 通知失败不影响页面内提醒。
    }
  }

  /**
   * 到点提醒：提示音、振动与可用时的系统通知。
   */
  function announceFinished(finished: FocusSession): void {
    playChime();
    vibrate();
    if (finished.phase === 'focus') {
      sendNotification(
        '专注完成',
        finished.taskTitle ? `「${finished.taskTitle}」这一轮完成，休息一下。` : '这一轮专注完成，休息一下。',
      );
    } else {
      sendNotification('休息结束', '可以开始下一轮专注了。');
    }
  }

  /**
   * 开启/关闭系统通知；浏览器拒绝权限时给出错误提示。
   */
  async function toggleNotifications(): Promise<void> {
    if (!notifySupported.value || typeof Notification === 'undefined') return;
    if (notifyEnabled.value) {
      notifyEnabled.value = false;
      try {
        localStorage.setItem(NOTIFY_KEY, '0');
      } catch {
        // 忽略存储失败。
      }
      return;
    }
    try {
      const permission =
        Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      if (permission !== 'granted') {
        error.value = '浏览器已拒绝系统通知权限';
        return;
      }
      notifyEnabled.value = true;
      try {
        localStorage.setItem(NOTIFY_KEY, '1');
      } catch {
        // 忽略存储失败。
      }
    } catch (e) {
      error.value = e instanceof Error ? e.message : '无法开启系统通知';
    }
  }

  /**
   * 面板或侧栏挂载时初始化；重复调用不会重复启动定时器。
   */
  async function init(): Promise<void> {
    startTicker();
    bindWakeSync();
    bindAudioUnlock();
    await sync();
    void loadPlanTasks();
  }

  /**
   * 读取今天未完成的计划任务；失败时静默退回自由专注。
   */
  async function loadPlanTasks(): Promise<void> {
    try {
      const overview = await fetchPlan();
      const plan = overview.plan;
      if (!plan || plan.status === 'archived') {
        planTasks.value = [];
        selectedTask.value = null;
        return;
      }
      const today = todayKey();
      const day = plan.content.days.find((item) => item.date === today);
      const items = (day?.tasks ?? [])
        .filter((task) => !task.done)
        .map((task) => ({
          planId: plan.plan_id,
          taskId: task.task_id,
          title: task.title,
          subject: task.subject,
          minutes: task.minutes,
        }));
      planTasks.value = items;
      if (
        selectedTask.value &&
        !items.some(
          (item) =>
            item.planId === selectedTask.value?.planId && item.taskId === selectedTask.value?.taskId,
        )
      ) {
        selectedTask.value = null;
      }
    } catch {
      planTasks.value = [];
    }
  }

  /**
   * 选择或取消今日任务；null 表示自由专注。
   */
  function selectTask(task: FocusPlanTask | null): void {
    selectedTask.value = task;
  }

  /**
   * 读取专注统计；传入筛选条件时替换当前筛选。
   */
  async function loadStats(filter?: FocusStatsFilter): Promise<void> {
    if (filter) statsFilter.value = { ...filter };
    statsLoading.value = true;
    statsError.value = '';
    try {
      stats.value = await fetchFocusStats(statsFilter.value);
    } catch (e) {
      statsError.value = e instanceof Error ? e.message : String(e);
    } finally {
      statsLoading.value = false;
    }
  }

  /**
   * 专注完成后核对任务是否仍有效、是否已被勾选，再决定是否弹确认。
   */
  async function inspectFinishedTask(planId: string, taskId: string, title: string): Promise<void> {
    pendingTask.value = { planId, taskId, title, status: 'checking', message: '' };
    try {
      const overview = await fetchPlan();
      const plan = overview.plan;
      if (!plan || plan.plan_id !== planId || plan.status === 'archived') {
        pendingTask.value = {
          planId,
          taskId,
          title,
          status: 'invalid',
          message: '关联计划已归档或不可用，专注记录已保留。',
        };
        await loadPlanTasks();
        return;
      }
      const task = plan.content.days
        .flatMap((day) => day.tasks)
        .find((item) => item.task_id === taskId);
      if (!task) {
        pendingTask.value = {
          planId,
          taskId,
          title,
          status: 'invalid',
          message: '关联任务已不可用，专注记录已保留。',
        };
        await loadPlanTasks();
        return;
      }
      if (task.done) {
        pendingTask.value = null;
        await loadPlanTasks();
        return;
      }
      pendingTask.value = { planId, taskId, title, status: 'confirm', message: '' };
    } catch {
      pendingTask.value = {
        planId,
        taskId,
        title,
        status: 'invalid',
        message: '无法读取学习计划，专注记录已保留。',
      };
    }
  }

  /**
   * 用户确认后勾选计划任务。
   */
  async function confirmTask(): Promise<void> {
    const task = pendingTask.value;
    if (!task || task.status !== 'confirm') return;
    try {
      await togglePlanTask(task.planId, task.taskId, true);
      pendingTask.value = null;
      await loadPlanTasks();
      if (stats.value) void loadStats();
    } catch (e) {
      pendingTask.value = {
        ...task,
        status: 'invalid',
        message: e instanceof Error ? e.message : '任务已不可用，专注记录已保留。',
      };
    }
  }

  /**
   * 暂不勾选任务。
   */
  function dismissTask(): void {
    pendingTask.value = null;
  }

  /**
   * 到点结算；服务端未到点时保留会话并等待下一秒。
   */
  async function settleDue(): Promise<void> {
    if (settling || !session.value || session.value.status !== 'running') return;
    settling = true;
    const finished = session.value;
    try {
      const result = await apiComplete(finished.sessionId, clientId.value);
      session.value = result.session;
      pendingBreak.value = null;
      controlledElsewhere.value = false;
      syncClock(result.serverNow);
      announceFinished(finished);
      if (finished.phase === 'focus' && finished.planId && finished.taskId) {
        void inspectFinishedTask(finished.planId, finished.taskId, finished.taskTitle ?? '计划任务');
      }
      if (finished.phase === 'focus' && stats.value) void loadStats();
      if (refreshTimer !== undefined) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => void sync(), 1200);
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
      await sync(true);
    } finally {
      settling = false;
    }
  }

  /**
   * 开始一轮默认时长专注。
   */
  async function start(): Promise<void> {
    if (loading.value || isActive.value) return;
    error.value = '';
    primeAudio();
    const task = selectedTask.value
      ? { planId: selectedTask.value.planId, taskId: selectedTask.value.taskId }
      : undefined;
    try {
      const result = await apiStart(settings.value.focusMinutes, clientId.value, 'focus', task);
      session.value = result.session;
      pendingBreak.value = null;
      pendingTask.value = null;
      controlledElsewhere.value = false;
      syncClock(result.serverNow);
      startTicker();
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
      await sync(true);
      void loadPlanTasks();
    }
  }

  /**
   * 关闭页面期间到点后的待休息提示，点击后才创建休息。
   */
  async function startBreak(): Promise<void> {
    if (!pendingBreak.value || loading.value) return;
    error.value = '';
    primeAudio();
    try {
      const result = await apiStart(
        pendingBreak.value.minutes,
        clientId.value,
        pendingBreak.value.phase,
      );
      session.value = result.session;
      pendingBreak.value = null;
      controlledElsewhere.value = false;
      syncClock(result.serverNow);
      startTicker();
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
      await sync(true);
    }
  }

  /**
   * 保存设置；失败时回滚并重新同步。
   */
  async function updateSettings(
    patch: Partial<Pick<FocusSettings, 'focusMinutes' | 'autoStartBreak' | 'autoStartNext' | 'soundEnabled'>>,
  ): Promise<void> {
    const previous = { ...settings.value };
    settings.value = { ...settings.value, ...patch };
    error.value = '';
    try {
      const result = await saveFocusSettings(patch);
      settings.value = result.settings;
      syncClock(result.serverNow);
    } catch (e) {
      settings.value = previous;
      error.value = e instanceof Error ? e.message : String(e);
      await sync(true);
    }
  }

  /**
   * 暂停当前会话。
   */
  async function pause(): Promise<void> {
    if (!session.value || session.value.status !== 'running') return;
    error.value = '';
    try {
      const result = await apiPause(session.value.sessionId, clientId.value);
      session.value = result.session;
      controlledElsewhere.value = false;
      syncClock(result.serverNow);
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
      await sync(true);
    }
  }

  /**
   * 继续暂停中的会话。
   */
  async function resume(): Promise<void> {
    if (!session.value || session.value.status !== 'paused') return;
    error.value = '';
    primeAudio();
    try {
      const result = await apiResume(session.value.sessionId, clientId.value);
      session.value = result.session;
      controlledElsewhere.value = false;
      syncClock(result.serverNow);
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
      await sync(true);
    }
  }

  /**
   * 从其他窗口接管当前会话。
   */
  async function takeover(): Promise<void> {
    if (!session.value) return;
    error.value = '';
    try {
      const result = await apiTakeover(session.value.sessionId, clientId.value);
      session.value = result.session;
      controlledElsewhere.value = false;
      syncClock(result.serverNow);
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
      await sync(true);
    }
  }

  /**
   * 跳过当前会话并回到空闲。
   */
  async function skip(): Promise<void> {
    if (!session.value) return;
    error.value = '';
    try {
      await apiSkip(session.value.sessionId, clientId.value);
      session.value = null;
      await sync();
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
      await sync(true);
    }
  }

  /**
   * 清空可展示错误。
   */
  function clearError(): void {
    error.value = '';
  }

  return {
    settings,
    session,
    controlledElsewhere,
    pendingBreak,
    planTasks,
    selectedTask,
    pendingTask,
    stats,
    statsLoading,
    statsError,
    statsFilter,
    notifySupported,
    notifyEnabled,
    now,
    loading,
    error,
    initialized,
    clientId,
    isRunning,
    isPaused,
    isActive,
    phase,
    remainingSeconds,
    displayTime,
    init,
    sync,
    loadPlanTasks,
    loadStats,
    selectTask,
    toggleNotifications,
    confirmTask,
    dismissTask,
    start,
    startBreak,
    pause,
    resume,
    takeover,
    skip,
    updateSettings,
    clearError,
  };
});
