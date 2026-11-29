/**
 * 番茄钟核心接口自检：单轮闭环、跨窗口接管、休息循环、设置与关闭页面提示。
 *
 * 默认在系统临时目录新建数据库；设置 EDU_DATA_DIR 可复用指定目录。
 */

import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.EDU_DATA_DIR?.trim()) {
  process.env.EDU_DATA_DIR = await mkdtemp(join(tmpdir(), 'edupi-focus-check-'));
}

const { db } = await import('../src/store.ts');
const { runWithLearner } = await import('../src/learning/context.ts');
const focusRoutes = (await import('../src/routes/focus.ts')).default;

const learner = {
  learnerId: 'check-focus',
  userId: 'check-focus',
  role: 'user' as const,
};

const CLIENT_HEADER = 'x-focus-client';

/**
 * 在指定学习者与浏览器实例上下文中请求番茄钟路由。
 */
function request(path: string, init?: RequestInit, clientId = 'client-a'): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set(CLIENT_HEADER, clientId);
  return runWithLearner(learner, () => focusRoutes.request(path, { ...init, headers }));
}

/**
 * 发送带浏览器实例头的 JSON 请求。
 */
function json(path: string, body: unknown, clientId = 'client-a'): Promise<Response> {
  return request(
    path,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
    clientId,
  );
}

/**
 * 发送设置更新。
 */
function put(path: string, body: unknown, clientId = 'client-a'): Promise<Response> {
  return request(
    path,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
    clientId,
  );
}

interface StateBody {
  settings: { focusMinutes: number; autoStartBreak: boolean; autoStartNext: boolean };
  active: {
    sessionId: string;
    phase: string;
    roundNo: number;
    controllerId: string | null;
    plannedSeconds: number;
    taskTitle?: string | null;
  } | null;
  controlledElsewhere: boolean;
  pendingBreak: { phase: 'short_break' | 'long_break'; minutes: number; roundNo: number } | null;
  serverNow: number;
}

/**
 * 读取状态。
 */
async function state(clientId = 'client-a'): Promise<StateBody> {
  const response = await request(`/state?clientId=${clientId}`, undefined, clientId);
  assert.equal(response.status, 200);
  return (await response.json()) as StateBody;
}

/**
 * 将某会话的结束时间改到过去，模拟到点。
 */
function expire(sessionId: string): void {
  db.prepare('UPDATE focus_sessions SET ends_at = ? WHERE session_id = ?').run(Date.now() - 1000, sessionId);
}

/**
 * 清空番茄钟数据。
 */
function reset(): void {
  db.exec('DELETE FROM focus_sessions');
  db.exec('DELETE FROM focus_settings');
  db.exec('DELETE FROM learning_plans');
}

/**
 * 写入一份测试计划，任务日期用今天或昨天。
 */
function seedPlan(planId: string, status: 'active' | 'archived', taskId: string, dayOffset = 0): void {
  const today = new Date(Date.now() + dayOffset * 86400000).toLocaleDateString('en-CA', {
    timeZone: 'Asia/Shanghai',
  });
  const content = {
    summary: '测试计划',
    focus_points: [],
    days: [
      {
        date: today,
        weekday: '',
        focus: '函数',
        minutes: 30,
        subject: '数学',
        tasks: [
          {
            task_id: taskId,
            type: 'practice',
            title: '函数单调性',
            detail: '完成例题',
            done: false,
            subject: '数学',
            minutes: 25,
          },
          {
            task_id: `${taskId}-done`,
            type: 'review',
            title: '已完成任务',
            detail: '',
            done: true,
            subject: '数学',
            minutes: 10,
          },
        ],
      },
    ],
    source: { weak_points: [], due_wrong: 0, documents: [], generated_at: 0 },
  };
  const now = Date.now();
  db.prepare(
    `INSERT INTO learning_plans
       (plan_id, learner_id, goal, subjects, start_date, days, daily_minutes, status, progress, content, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 2, 30, ?, 0, ?, ?, ?)`,
  ).run(
    planId,
    learner.learnerId,
    '测试目标',
    JSON.stringify(['数学']),
    today,
    status,
    JSON.stringify(content),
    now,
    now,
  );
}

/**
 * 今日计划任务选择、服务端校验与专注记录关联。
 */
async function testPlanTasks(): Promise<void> {
  reset();
  const planId = 'plan-task-test';
  seedPlan(planId, 'active', 'task-open');
  const started = await json(
    '/start',
    { minutes: 25, clientId: 'plan', localDate: '2026-11-29', planId, taskId: 'task-open' },
    'plan',
  );
  assert.equal(started.status, 201);
  const body = (await started.json()) as {
    session: {
      sessionId: string;
      planId: string | null;
      taskId: string | null;
      taskTitle: string | null;
      subject: string | null;
    };
  };
  assert.equal(body.session.planId, planId);
  assert.equal(body.session.taskId, 'task-open');
  assert.equal(body.session.taskTitle, '函数单调性');
  assert.equal(body.session.subject, '数学');
  const activeState = await state('plan');
  assert.equal(activeState.active?.taskTitle, '函数单调性');
  console.log('PASS plan task linked to focus session');

  const breakResult = await completeFocusAndRead(body.session.sessionId, 'plan');
  assert.equal(breakResult.session.phase, 'short_break');
  const breakRow = db
    .prepare('SELECT plan_id, task_id, task_title, subject FROM focus_sessions WHERE session_id = ?')
    .get(breakResult.session.sessionId) as unknown as {
    plan_id: string | null;
    task_id: string | null;
    task_title: string | null;
    subject: string | null;
  };
  assert.equal(breakRow.plan_id, planId);
  assert.equal(breakRow.task_id, 'task-open');
  assert.equal(breakRow.task_title, '函数单调性');
  assert.equal(breakRow.subject, '数学');
  await request(`/${breakResult.session.sessionId}/skip`, { method: 'POST' }, 'plan');
  console.log('PASS focus record keeps plan/task metadata');

  const doneTask = await json(
    '/start',
    { minutes: 15, clientId: 'plan', localDate: '2026-11-29', planId, taskId: 'task-open-done' },
    'plan',
  );
  assert.equal(doneTask.status, 422);
  assert.equal(((await doneTask.json()) as { code: string }).code, 'FOCUS_TASK_INVALID');
  console.log('PASS completed task rejected');

  const oldTaskPlan = 'plan-task-old';
  seedPlan(oldTaskPlan, 'active', 'task-old', -1);
  const oldTask = await json(
    '/start',
    { minutes: 15, clientId: 'plan', localDate: '2026-11-29', planId: oldTaskPlan, taskId: 'task-old' },
    'plan',
  );
  assert.equal(oldTask.status, 422);
  console.log('PASS non-today task rejected');

  const archivedPlan = 'plan-task-archived';
  seedPlan(archivedPlan, 'archived', 'task-archived');
  const archived = await json(
    '/start',
    { minutes: 15, clientId: 'plan', localDate: '2026-11-29', planId: archivedPlan, taskId: 'task-archived' },
    'plan',
  );
  assert.equal(archived.status, 422);
  console.log('PASS archived plan rejected');

  const halfTask = await json(
    '/start',
    { minutes: 15, clientId: 'plan', localDate: '2026-11-29', planId },
    'plan',
  );
  assert.equal(halfTask.status, 422);
  assert.equal(((await halfTask.json()) as { code: string }).code, 'FOCUS_TASK_INVALID');
  console.log('PASS incomplete task reference rejected');

  const free = await json('/start', { minutes: 15, clientId: 'plan', localDate: '2026-11-29' }, 'plan');
  assert.equal(free.status, 201);
  const freeBody = (await free.json()) as { session: { sessionId: string; taskId: string | null } };
  assert.equal(freeBody.session.taskId, null);
  await request(`/${freeBody.session.sessionId}/skip`, { method: 'POST' }, 'plan');
  console.log('PASS free focus without task still works');
}

/**
 * 完成一次专注并返回产出的休息会话。
 */
async function completeFocusAndRead(sessionId: string, clientId = 'client-a'): Promise<{
  session: { sessionId: string; phase: string; status: string; roundNo: number; plannedSeconds: number };
}> {
  expire(sessionId);
  const response = await request(`/${sessionId}/complete`, { method: 'POST' }, clientId);
  assert.equal(response.status, 200);
  return (await response.json()) as {
    session: { sessionId: string; phase: string; status: string; roundNo: number; plannedSeconds: number };
  };
}

/**
 * 单轮闭环与跨窗口接管。
 */
async function testSingleAndTakeover(): Promise<void> {
  reset();
  const initial = await state();
  assert.equal(initial.settings.focusMinutes, 25);
  assert.equal(initial.active, null);
  assert.equal(initial.pendingBreak, null);
  console.log('PASS state starts idle');

  const started = await json('/start', { minutes: 25, clientId: 'client-a', localDate: '2026-11-29' });
  assert.equal(started.status, 201);
  const startedBody = (await started.json()) as {
    session: { sessionId: string; status: string; endsAt: number; controllerId: string | null; roundNo: number };
  };
  assert.equal(startedBody.session.status, 'running');
  assert.equal(startedBody.session.controllerId, 'client-a');
  assert.equal(startedBody.session.roundNo, 1);
  assert.ok(startedBody.session.endsAt > Date.now());
  console.log('PASS start focus');

  const duplicate = await json('/start', { minutes: 15, clientId: 'client-b', localDate: '2026-11-29' }, 'client-b');
  assert.equal(duplicate.status, 409);
  assert.equal(((await duplicate.json()) as { code: string }).code, 'FOCUS_ACTIVE');
  console.log('PASS duplicate start rejected');

  const secondWindow = await state('client-b');
  assert.equal(secondWindow.active?.sessionId, startedBody.session.sessionId);
  assert.equal(secondWindow.controlledElsewhere, true);
  console.log('PASS second window sees takeover state');

  const stolenPause = await request(`/${startedBody.session.sessionId}/pause`, { method: 'POST' }, 'client-b');
  assert.equal(stolenPause.status, 409);
  assert.equal(((await stolenPause.json()) as { code: string }).code, 'FOCUS_CONTROLLED_ELSEWHERE');
  console.log('PASS non-controller pause rejected');

  const takeover = await request(`/${startedBody.session.sessionId}/takeover`, { method: 'POST' }, 'client-b');
  assert.equal(takeover.status, 200);
  assert.equal(
    ((await takeover.json()) as { session: { controllerId: string | null } }).session.controllerId,
    'client-b',
  );
  assert.equal((await state('client-b')).controlledElsewhere, false);
  assert.equal((await state('client-a')).controlledElsewhere, true);
  console.log('PASS takeover moves control');

  const oldPause = await request(`/${startedBody.session.sessionId}/pause`, { method: 'POST' }, 'client-a');
  assert.equal(oldPause.status, 409);
  assert.equal(((await oldPause.json()) as { code: string }).code, 'FOCUS_CONTROLLED_ELSEWHERE');
  console.log('PASS old window operations rejected after takeover');

  const paused = await request(`/${startedBody.session.sessionId}/pause`, { method: 'POST' }, 'client-b');
  assert.equal(paused.status, 200);
  const pausedBody = (await paused.json()) as { session: { status: string; remainingSeconds: number } };
  assert.equal(pausedBody.session.status, 'paused');
  assert.ok(pausedBody.session.remainingSeconds > 0);
  console.log('PASS pause');

  const resumed = await request(`/${startedBody.session.sessionId}/resume`, { method: 'POST' }, 'client-b');
  assert.equal(resumed.status, 200);
  const resumedBody = (await resumed.json()) as { session: { status: string; endsAt: number } };
  assert.equal(resumedBody.session.status, 'running');
  assert.ok(resumedBody.session.endsAt > Date.now());
  console.log('PASS resume');

  const refreshed = await state('client-a');
  assert.equal(refreshed.active?.sessionId, startedBody.session.sessionId);
  console.log('PASS refresh restores active session');

  expire(startedBody.session.sessionId);
  const afterDue = await state('client-a');
  assert.equal(afterDue.active, null);
  assert.equal(afterDue.pendingBreak?.phase, 'short_break');
  assert.equal(afterDue.pendingBreak?.minutes, 5);
  const completedRow = db
    .prepare('SELECT status, elapsed_seconds FROM focus_sessions WHERE session_id = ?')
    .get(startedBody.session.sessionId) as unknown as { status: string; elapsed_seconds: number };
  assert.equal(completedRow.status, 'completed');
  assert.equal(completedRow.elapsed_seconds, 25 * 60);
  const totalRows = db.prepare('SELECT COUNT(*) AS n FROM focus_sessions').get() as unknown as { n: number };
  assert.equal(totalRows.n, 1);
  console.log('PASS expired focus settles completed without creating break');

  const skippedStart = await json('/start', { minutes: 15, clientId: 'client-a', localDate: '2026-11-29' });
  assert.equal(skippedStart.status, 201);
  const skippedId = ((await skippedStart.json()) as { session: { sessionId: string } }).session.sessionId;
  const skipped = await request(`/${skippedId}/skip`, { method: 'POST' }, 'client-a');
  assert.equal(skipped.status, 200);
  assert.equal(((await skipped.json()) as { session: { status: string } }).session.status, 'abandoned');
  console.log('PASS skip marks abandoned');

  const dueStart = await json('/start', { minutes: 45, clientId: 'client-a', localDate: '2026-11-29' });
  assert.equal(dueStart.status, 201);
  const dueId = ((await dueStart.json()) as { session: { sessionId: string } }).session.sessionId;
  const autoBreak = await completeFocusAndRead(dueId);
  assert.equal(autoBreak.session.phase, 'short_break');
  assert.equal(autoBreak.session.roundNo, 2);
  assert.equal(autoBreak.session.plannedSeconds, 5 * 60);
  console.log('PASS focus completion auto starts short break');
  const breakSkip = await request(`/${autoBreak.session.sessionId}/skip`, { method: 'POST' }, 'client-a');
  assert.equal(breakSkip.status, 200);

  const invalid = await json('/start', { minutes: 20, clientId: 'client-a', localDate: '2026-11-29' });
  assert.equal(invalid.status, 422);
  assert.equal(((await invalid.json()) as { code: string }).code, 'FOCUS_MINUTES_INVALID');
  console.log('PASS invalid duration rejected');

  const missingClient = await request('/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ minutes: 25, localDate: '2026-11-29' }),
  }, '');
  assert.equal(missingClient.status, 400);
  assert.equal(((await missingClient.json()) as { code: string }).code, 'FOCUS_CLIENT_REQUIRED');
  console.log('PASS missing client id rejected');
}

/**
 * 第 4 轮长休、休息暂停/继续与设置不回溯。
 */
async function testBreakCycle(): Promise<void> {
  reset();
  const settings = await put('/settings', { focusMinutes: 15 });
  assert.equal(settings.status, 200);
  assert.equal(((await settings.json()) as { settings: { focusMinutes: number } }).settings.focusMinutes, 15);
  console.log('PASS focus duration saved');

  const started = await json('/start', { minutes: 25, clientId: 'cycle', localDate: '2026-11-29' }, 'cycle');
  assert.equal(started.status, 201);
  const session = ((await started.json()) as { session: { sessionId: string; plannedSeconds: number } }).session;
  assert.equal(session.plannedSeconds, 25 * 60);
  await put('/settings', { focusMinutes: 45 });
  assert.equal((await state('cycle')).active?.plannedSeconds, 25 * 60);
  assert.equal((await state('cycle')).settings.focusMinutes, 45);
  await request(`/${session.sessionId}/skip`, { method: 'POST' }, 'cycle');
  console.log('PASS duration change does not rewrite active session');

  reset();
  await put('/settings', { focusMinutes: 15, autoStartBreak: true, autoStartNext: false });
  for (let round = 1; round <= 4; round += 1) {
    const startedRound = await json('/start', { minutes: 15, clientId: 'cycle', localDate: '2026-11-29' }, 'cycle');
    assert.equal(startedRound.status, 201);
    const body = (await startedRound.json()) as { session: { sessionId: string; roundNo: number } };
    assert.equal(body.session.roundNo, round);
    const breakResult = await completeFocusAndRead(body.session.sessionId, 'cycle');
    if (round < 4) {
      assert.equal(breakResult.session.phase, 'short_break');
      assert.equal(breakResult.session.roundNo, round);
      assert.equal(breakResult.session.plannedSeconds, 5 * 60);
    } else {
      assert.equal(breakResult.session.phase, 'long_break');
      assert.equal(breakResult.session.roundNo, 4);
      assert.equal(breakResult.session.plannedSeconds, 15 * 60);
    }
    if (round === 1) {
      const pausedBreak = await request(`/${breakResult.session.sessionId}/pause`, { method: 'POST' }, 'cycle');
      assert.equal(pausedBreak.status, 200);
      assert.equal(((await pausedBreak.json()) as { session: { status: string } }).session.status, 'paused');
      const resumedBreak = await request(`/${breakResult.session.sessionId}/resume`, { method: 'POST' }, 'cycle');
      assert.equal(resumedBreak.status, 200);
      assert.equal(((await resumedBreak.json()) as { session: { status: string } }).session.status, 'running');
    }
    const skippedBreak = await request(`/${breakResult.session.sessionId}/skip`, { method: 'POST' }, 'cycle');
    assert.equal(skippedBreak.status, 200);
  }
  console.log('PASS four focus rounds produce short×3 and long×1');

  const nextStart = await json('/start', { minutes: 15, clientId: 'cycle', localDate: '2026-11-29' }, 'cycle');
  assert.equal(nextStart.status, 201);
  const nextStartBody = (await nextStart.json()) as { session: { sessionId: string; roundNo: number } };
  assert.equal(nextStartBody.session.roundNo, 1);
  const resetSkip = await request(`/${nextStartBody.session.sessionId}/skip`, { method: 'POST' }, 'cycle');
  assert.equal(resetSkip.status, 200);
  console.log('PASS long break resets round to 1');
}

/**
 * 全自动下一轮、关闭自动休息与关闭页面提示。
 */
async function testAutomationAndPending(): Promise<void> {
  reset();
  await put('/settings', { focusMinutes: 15, autoStartBreak: true, autoStartNext: true });
  const focusStart = await json('/start', { minutes: 15, clientId: 'auto', localDate: '2026-11-29' }, 'auto');
  assert.equal(focusStart.status, 201);
  const focusId = ((await focusStart.json()) as { session: { sessionId: string } }).session.sessionId;
  const shortBreak = await completeFocusAndRead(focusId, 'auto');
  assert.equal(shortBreak.session.phase, 'short_break');
  expire(shortBreak.session.sessionId);
  const nextFocusResponse = await request(`/${shortBreak.session.sessionId}/complete`, { method: 'POST' }, 'auto');
  assert.equal(nextFocusResponse.status, 200);
  const nextFocus = (await nextFocusResponse.json()) as {
    session: { sessionId: string; phase: string; roundNo: number; plannedSeconds: number };
  };
  assert.equal(nextFocus.session.phase, 'focus');
  assert.equal(nextFocus.session.roundNo, 2);
  assert.equal(nextFocus.session.plannedSeconds, 15 * 60);
  await request(`/${nextFocus.session.sessionId}/skip`, { method: 'POST' }, 'auto');
  console.log('PASS auto start next focus after break');

  reset();
  await put('/settings', { focusMinutes: 15, autoStartBreak: false, autoStartNext: false });
  const noBreakStart = await json('/start', { minutes: 15, clientId: 'manual', localDate: '2026-11-29' }, 'manual');
  const noBreakId = ((await noBreakStart.json()) as { session: { sessionId: string } }).session.sessionId;
  expire(noBreakId);
  const noBreak = await request(`/${noBreakId}/complete`, { method: 'POST' }, 'manual');
  assert.equal(noBreak.status, 200);
  assert.equal(((await noBreak.json()) as { session: { phase: string; status: string } }).session.phase, 'focus');
  assert.equal((await state('manual')).pendingBreak, null);
  console.log('PASS auto break can be disabled');

  reset();
  await put('/settings', { focusMinutes: 15, autoStartBreak: true, autoStartNext: false });
  const closedStart = await json('/start', { minutes: 15, clientId: 'closed', localDate: '2026-11-29' }, 'closed');
  const closedId = ((await closedStart.json()) as { session: { sessionId: string } }).session.sessionId;
  expire(closedId);
  const closedState = await state('closed');
  assert.equal(closedState.active, null);
  assert.equal(closedState.pendingBreak?.phase, 'short_break');
  const closedSessions = db.prepare('SELECT COUNT(*) AS n FROM focus_sessions').get() as unknown as { n: number };
  assert.equal(closedSessions.n, 1);
  const pendingStart = await json('/start', {
    phase: 'short_break',
    clientId: 'closed',
    localDate: '2026-11-29',
  }, 'closed');
  assert.equal(pendingStart.status, 201);
  const pendingSession = (await pendingStart.json()) as {
    session: { sessionId: string; phase: string; plannedSeconds: number };
  };
  assert.equal(pendingSession.session.phase, 'short_break');
  assert.equal(pendingSession.session.plannedSeconds, 5 * 60);
  await request(`/${pendingSession.session.sessionId}/skip`, { method: 'POST' }, 'closed');
  console.log('PASS closed page prompts and only creates break on demand');
}

/**
 * 写入一条已完成专注，用于统计口径验证。
 */
function seedCompletedFocus(options: {
  id: string;
  localDate: string;
  seconds: number;
  subject: string | null;
  planId?: string | null;
  taskId?: string | null;
  taskTitle?: string | null;
  status?: 'completed' | 'abandoned';
}): void {
  const now = Date.now();
  db.prepare(
    `INSERT INTO focus_sessions
       (session_id, learner_id, controller_id, plan_id, task_id, task_title, subject, phase, round_no,
        planned_seconds, elapsed_seconds, started_at, ends_at, paused_at, status, completed_at, local_date, created_at, updated_at)
     VALUES (?, ?, 'stats', ?, ?, ?, ?, 'focus', 1, 1500, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
  ).run(
    options.id,
    learner.learnerId,
    options.planId ?? null,
    options.taskId ?? null,
    options.taskTitle ?? null,
    options.subject,
    options.seconds,
    now - options.seconds * 1000,
    now,
    options.status ?? 'completed',
    now,
    options.localDate,
    now,
    now,
  );
}

/**
 * 今日专注分钟、完成番茄数、近 7 天、连续天数和筛选。
 */
async function testStats(): Promise<void> {
  reset();
  const day = (offset: number): string =>
    new Date(Date.now() + offset * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
  const today = day(0);
  seedCompletedFocus({
    id: 'stats-today-math',
    localDate: today,
    seconds: 1500,
    subject: '数学',
    planId: 'plan-stats',
    taskId: 'task-stats-math',
    taskTitle: '函数单调性',
  });
  seedCompletedFocus({
    id: 'stats-today-chinese',
    localDate: today,
    seconds: 900,
    subject: '语文',
    planId: 'plan-stats',
    taskId: 'task-stats-chinese',
    taskTitle: '文言实词',
  });
  seedCompletedFocus({
    id: 'stats-yesterday-math',
    localDate: day(-1),
    seconds: 1500,
    subject: '数学',
    planId: 'plan-stats',
    taskId: 'task-stats-math',
    taskTitle: '函数单调性',
  });
  seedCompletedFocus({
    id: 'stats-two-math',
    localDate: day(-2),
    seconds: 600,
    subject: '数学',
    planId: 'plan-stats',
    taskId: 'task-stats-math',
    taskTitle: '函数单调性',
  });
  seedCompletedFocus({
    id: 'stats-six-chinese',
    localDate: day(-6),
    seconds: 1800,
    subject: '语文',
    planId: 'plan-stats',
    taskId: 'task-stats-chinese',
    taskTitle: '文言实词',
  });
  seedCompletedFocus({
    id: 'stats-seven-math',
    localDate: day(-7),
    seconds: 2400,
    subject: '数学',
    planId: 'plan-stats',
    taskId: 'task-stats-math',
    taskTitle: '函数单调性',
  });
  seedCompletedFocus({
    id: 'stats-skipped',
    localDate: today,
    seconds: 300,
    subject: '数学',
    status: 'abandoned',
  });
  seedCompletedFocus({
    id: 'stats-short',
    localDate: today,
    seconds: 20,
    subject: '数学',
  });

  const all = (await (await request('/stats')).json()) as {
    today: { minutes: number; pomodoros: number };
    streakDays: number;
    days: Array<{ date: string; minutes: number; pomodoros: number }>;
    recent: Array<{ sessionId: string; taskTitle: string | null; minutes: number }>;
    filters: { tasks: Array<{ taskId: string }>; subjects: string[] };
  };
  assert.equal(all.today.minutes, 40);
  assert.equal(all.today.pomodoros, 2);
  assert.equal(all.streakDays, 3);
  assert.equal(all.days.length, 7);
  assert.equal(all.days[6].date, today);
  assert.equal(all.days[6].minutes, 40);
  assert.equal(all.days[6].pomodoros, 2);
  assert.equal(all.days[5].minutes, 25);
  assert.equal(all.days[4].minutes, 10);
  assert.equal(all.days[0].minutes, 30);
  assert.equal(all.recent.length, 6);
  assert.equal(all.recent.some((item) => item.sessionId === 'stats-skipped'), false);
  assert.equal(all.recent.some((item) => item.sessionId === 'stats-short'), false);
  assert.deepEqual(all.filters.subjects, ['数学', '语文']);
  console.log('PASS stats aggregate today, seven days and streak');

  const math = (await (await request('/stats?subject=%E6%95%B0%E5%AD%A6')).json()) as {
    today: { minutes: number; pomodoros: number };
    streakDays: number;
    recent: Array<{ sessionId: string }>;
  };
  assert.equal(math.today.minutes, 25);
  assert.equal(math.today.pomodoros, 1);
  assert.equal(math.streakDays, 3);
  assert.equal(math.recent.some((item) => item.sessionId === 'stats-today-chinese'), false);
  console.log('PASS stats filter by subject');

  const task = (await (await request(
    '/stats?planId=plan-stats&taskId=task-stats-chinese',
  )).json()) as {
    today: { minutes: number; pomodoros: number };
    streakDays: number;
    recent: Array<{ sessionId: string }>;
  };
  assert.equal(task.today.minutes, 15);
  assert.equal(task.today.pomodoros, 1);
  assert.equal(task.streakDays, 1);
  assert.deepEqual(
    task.recent.map((item) => item.sessionId).sort(),
    ['stats-six-chinese', 'stats-today-chinese'],
  );
  console.log('PASS stats filter by task');
}

async function main(): Promise<void> {
  await testSingleAndTakeover();
  await testBreakCycle();
  await testAutomationAndPending();
  await testPlanTasks();
  await testStats();
  reset();
  console.log('ALL FOCUS CHECKS PASSED');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
