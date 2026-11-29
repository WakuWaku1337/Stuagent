/**
 * 学习计划：创建、更新、任务勾选、归档、删除以及完成度统计。
 *
 * 生成顺序固定为：目标解析 -> 学科协调 -> 证据作用域 -> 学科策略 -> 范围/预算校验 -> 落库。
 * goal/subjects 不允许只作为展示字段；任何跨学科任务都会在落库前被拒绝。
 */

import { randomUUID } from 'node:crypto';
import { db } from '../store.ts';
import { currentLearnerId } from './context.ts';
import { ALL_SUBJECTS } from '../../../shared/subjects.ts';
import {
  normalizeSubject,
  parseGoalSpec,
  reconcileSubjects,
  type GoalSpec,
  type SubjectSource,
} from './subject-goal.ts';
import { buildScope, type ScopedEvidence } from './plan-scope.ts';
import { baselineFocusPoints, buildDayTasks, examPrefix } from './plan-strategies.ts';

export type PlanStatus = 'active' | 'completed' | 'archived';
export type PlanTaskType = 'review' | 'wrongbook' | 'practice' | 'reading' | 'summary';

export interface PlanTask {
  task_id: string;
  type: PlanTaskType;
  title: string;
  detail: string;
  done: boolean;
  knowledge_point?: string;
  subject?: string;
  minutes?: number;
}

export interface PlanDay {
  date: string;
  weekday: string;
  focus: string;
  minutes: number;
  planned_minutes?: number;
  subject?: string;
  tasks: PlanTask[];
}

export interface PlanScopeMeta {
  subjects: string[];
  subject_source: SubjectSource;
  matched: { points: number; wrong: number; documents: number };
  excluded: { points: number; wrong: number; documents: number };
  fallback_subjects: string[];
}

export interface PlanSourcePoint {
  knowledge_point: string;
  probability: number;
  subject?: string;
}

export interface PlanContent {
  summary: string;
  focus_points: string[];
  focus_details?: { point: string; subject: string }[];
  goal_spec?: GoalSpec;
  days: PlanDay[];
  source: {
    weak_points: PlanSourcePoint[];
    due_wrong: number;
    documents: string[];
    generated_at: number;
    scope?: PlanScopeMeta;
  };
}

export interface LearningPlan {
  plan_id: string;
  learner_id: string;
  goal: string;
  subjects: string[];
  start_date: string;
  days: number;
  daily_minutes: number;
  status: PlanStatus;
  progress: number;
  content: PlanContent;
  created_at: number;
  updated_at: number;
}

export interface PlanHistoryItem {
  plan_id: string;
  goal: string;
  status: PlanStatus;
  progress: number;
  days: number;
  start_date: string;
  updated_at: number;
}

export interface PlanOverview {
  plan: LearningPlan | null;
  history: PlanHistoryItem[];
}

export interface CreatePlanInput {
  goal: string;
  days?: number;
  dailyMinutes?: number;
  subjects?: string[];
}

export interface PlanPreview {
  goal: string;
  subjects: string[];
  days: number;
  daily_minutes: number;
  content: PlanContent;
}

export class PlanError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = 'PlanError';
    this.code = code;
    this.status = status;
  }
}

interface PlanDbRow {
  plan_id: string;
  learner_id: string;
  goal: string;
  subjects: string | null;
  start_date: string;
  days: number;
  daily_minutes: number;
  status: PlanStatus;
  progress: number;
  content: string;
  created_at: number;
  updated_at: number;
}

interface PreparedPlan {
  goal: string;
  subjects: string[];
  days: number;
  dailyMinutes: number;
  goalSpec: GoalSpec;
  scope: ScopedEvidence;
  content: PlanContent;
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function isoDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function normalizeGoal(value: unknown): string {
  const goal = typeof value === 'string' ? value.trim() : '';
  if (goal.length < 2) throw new PlanError('PLAN_GOAL_REQUIRED', '请填写至少 2 个字的学习目标');
  if (goal.length > 200) throw new PlanError('PLAN_GOAL_TOO_LONG', '学习目标不能超过 200 字');
  return goal;
}

function normalizeDays(value: unknown, fallback = 7): number {
  const days = value === undefined || value === null || value === '' ? fallback : Number(value);
  if (!Number.isFinite(days) || days < 1 || days > 60) {
    throw new PlanError('PLAN_DAYS_RANGE', '计划天数必须在 1~60 天之间');
  }
  return Math.round(days);
}

function normalizeMinutes(value: unknown, fallback = 30): number {
  const minutes = value === undefined || value === null || value === '' ? fallback : Number(value);
  if (!Number.isFinite(minutes) || minutes < 10 || minutes > 180) {
    throw new PlanError('PLAN_MINUTES_RANGE', '每日学习时长必须在 10~180 分钟之间');
  }
  return Math.round(minutes);
}

function normalizeSubjects(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new PlanError('PLAN_SUBJECTS_INVALID', 'subjects 必须是字符串数组');
  const items = value
    .flatMap((item) => (typeof item === 'string' ? item.split(/[、,，\s]+/) : []))
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => normalizeSubject(item))
    .filter((item): item is string => Boolean(item));
  return [...new Set(items)].slice(0, 6);
}

function topicScore(point: string, spec: GoalSpec): number {
  const index = spec.topics.findIndex((topic) => point.includes(topic) || topic.includes(point));
  return index >= 0 ? 10 - index : 0;
}

function buildFocusDetails(scope: ScopedEvidence, spec: GoalSpec): { point: string; subject: string }[] {
  const details: { point: string; subject: string }[] = [];
  const subjects = scope.subjects.length > 0 ? scope.subjects : [ALL_SUBJECTS];
  const cap = subjects.length > 1 ? Math.max(2, Math.floor(8 / subjects.length)) : 8;
  const keys = new Set<string>();
  const add = (point: string, subject: string) => {
    const key = `${subject}::${point}`;
    if (!point.trim() || keys.has(key) || details.length >= 8) return;
    keys.add(key);
    details.push({ point, subject });
  };

  for (const subject of subjects) {
    const points = scope.points
      .filter((point) => point.subject === subject)
      .sort((a, b) => topicScore(b.knowledge_point, spec) - topicScore(a.knowledge_point, spec) || a.probability - b.probability);
    let added = 0;
    for (const point of points) {
      if (added >= cap) break;
      add(point.knowledge_point, subject);
      added += 1;
    }
    for (const baseline of baselineFocusPoints(subject, spec)) {
      if (added >= cap) break;
      add(baseline, subject);
      added += 1;
    }
  }

  if (details.length === 0) add(spec.raw, subjects[0]);
  return details;
}

function daySubject(subjects: string[], index: number): string {
  if (subjects.length === 0) return ALL_SUBJECTS;
  return subjects[index % subjects.length];
}

function routeLabel(scope: ScopedEvidence, spec: GoalSpec): string {
  if (scope.subjects.length === 1 && scope.subjects[0] === ALL_SUBJECTS) return '综合';
  if (scope.subjects.includes('英语')) return examPrefix(spec);
  return scope.primary_subject ?? scope.subjects[0] ?? ALL_SUBJECTS;
}

function buildContent(input: {
  goal: string;
  days: number;
  dailyMinutes: number;
  subjects: string[];
  subjectSource: SubjectSource;
  goalSpec: GoalSpec;
  scope: ScopedEvidence;
}): PlanContent {
  const focusDetails = buildFocusDetails(input.scope, input.goalSpec);
  const focusPoints = focusDetails.map((item) => item.point);
  const subjects = input.scope.subjects.length > 0 ? input.scope.subjects : [ALL_SUBJECTS];
  const counters = new Map<string, number>();

  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const days: PlanDay[] = [];
  for (let index = 0; index < input.days; index += 1) {
    const date = new Date(start);
    date.setDate(start.getDate() + index);
    const subject = daySubject(subjects, index);
    const subjectDetails = focusDetails.filter((item) => item.subject === subject);
    const counter = counters.get(subject) ?? 0;
    const focus =
      subjectDetails[counter % Math.max(1, subjectDetails.length)]?.point ??
      baselineFocusPoints(subject, input.goalSpec)[0] ??
      input.goalSpec.raw;
    counters.set(subject, counter + 1);

    const seeds = buildDayTasks({
      subject,
      focus,
      budget: input.dailyMinutes,
      hasWrong: input.scope.wrong.some((row) => row.subject === subject),
      hasDocuments: input.scope.documents.some((doc) => doc.subject === subject),
      weekIndex: index % 7,
      isLastDay: index === input.days - 1,
      goalSpec: input.goalSpec,
    });
    const tasks: PlanTask[] = seeds.map((seed, taskIndex) => ({
      task_id: `d${index + 1}-${taskIndex + 1}`,
      type: seed.type,
      title: seed.title,
      detail: seed.detail,
      done: false,
      knowledge_point: seed.knowledge_point,
      subject,
      minutes: seed.minutes,
    }));
    const plannedMinutes = tasks.reduce((sum, task) => sum + (task.minutes ?? 0), 0);
    days.push({
      date: isoDate(date),
      weekday: WEEKDAYS[date.getDay()],
      focus,
      minutes: input.dailyMinutes,
      planned_minutes: plannedMinutes,
      subject,
      tasks,
    });
  }

  const fallback = input.scope.fallback_subjects;
  const wrongText = input.scope.wrong.length > 0 ? `；并复习 ${input.scope.wrong.length} 道到期错题` : '';
  const route = fallback.length > 0
    ? `按${routeLabel(input.scope, input.goalSpec)}通用路径安排`
    : `优先${focusDetails.slice(0, 3).map((item) => item.point).join('、')}`;
  const fallbackText = fallback.length > 0
    ? `；${fallback.join('、')}暂无掌握度/错题/资料`
    : '';
  const summary = `围绕「${input.goal}」，未来 ${input.days} 天，每天 ${input.dailyMinutes} 分钟：${route}${fallbackText}${wrongText}。`;

  return {
    summary,
    focus_points: focusPoints,
    focus_details: focusDetails,
    goal_spec: input.goalSpec,
    days,
    source: {
      weak_points: input.scope.points.map((point) => ({
        knowledge_point: point.knowledge_point,
        probability: Math.round(point.probability * 1000) / 10,
        subject: point.subject,
      })),
      due_wrong: input.scope.wrong.length,
      documents: input.scope.documents.slice(0, 5).map((doc) => doc.filename),
      generated_at: Date.now(),
      scope: {
        subjects: input.scope.subjects,
        subject_source: input.subjectSource,
        matched: input.scope.matched,
        excluded: input.scope.excluded,
        fallback_subjects: input.scope.fallback_subjects,
      },
    },
  };
}

function assertPlanScope(content: PlanContent, subjects: string[], dailyMinutes: number): void {
  const scopeIssues: string[] = [];
  const specific = subjects.length > 0 && !subjects.includes(ALL_SUBJECTS);
  const budgetIssues: string[] = [];
  const emptyDays: string[] = [];

  if (!content.focus_details || content.focus_details.length === 0) {
    scopeIssues.push('focus_details 缺失');
  } else if (specific) {
    for (const detail of content.focus_details) {
      if (!subjects.includes(detail.subject)) {
        scopeIssues.push(`重点「${detail.point}」属于 ${detail.subject}，不在 ${subjects.join('、')}`);
      }
    }
  }

  for (const day of content.days) {
    if (!day.tasks || day.tasks.length === 0) emptyDays.push(day.date);
    if (specific && day.subject && !subjects.includes(day.subject)) {
      scopeIssues.push(`${day.date} 主学科 ${day.subject} 不在 ${subjects.join('、')}`);
    }
    let total = 0;
    for (const task of day.tasks ?? []) {
      total += task.minutes ?? 0;
      if (specific && (!task.subject || !subjects.includes(task.subject))) {
        scopeIssues.push(`${day.date} 任务「${task.title}」学科缺失或越界`);
      }
      if (!Number.isFinite(task.minutes) || (task.minutes ?? 0) <= 0) {
        budgetIssues.push(`${day.date} 任务「${task.title}」分钟数无效`);
      }
    }
    if (total > dailyMinutes) budgetIssues.push(`${day.date} 任务合计 ${total} 分钟，超过 ${dailyMinutes}`);
  }

  if (scopeIssues.length > 0) {
    throw new PlanError('PLAN_SCOPE_INVALID', scopeIssues.slice(0, 8).join('；'), 500);
  }
  if (emptyDays.length > 0) {
    throw new PlanError('PLAN_DAY_EMPTY', `${emptyDays.slice(0, 5).join('、')} 没有任何任务`, 500);
  }
  if (budgetIssues.length > 0) {
    throw new PlanError('PLAN_BUDGET_INVALID', budgetIssues.slice(0, 8).join('；'), 500);
  }
}

function preparePlan(input: CreatePlanInput): PreparedPlan {
  const goal = normalizeGoal(input.goal);
  const goalSpec = parseGoalSpec(goal);
  const formSubjects = normalizeSubjects(input.subjects);
  const resolution = reconcileSubjects(goalSpec, formSubjects);
  if (resolution.mismatch) {
    throw new PlanError('PLAN_SUBJECT_MISMATCH', resolution.message ?? '目标与学科不一致');
  }

  const subjects = resolution.subjects;
  const days = input.days === undefined || input.days === null
    ? normalizeDays(goalSpec.deadline_days ?? 7)
    : normalizeDays(input.days);
  const dailyMinutes = normalizeMinutes(input.dailyMinutes);
  const finalSpec: GoalSpec = {
    ...goalSpec,
    subjects,
    primary_subject: subjects.length === 1 && subjects[0] === ALL_SUBJECTS ? null : subjects[0] ?? null,
  };
  const scope = buildScope({
    learnerId: currentLearnerId(),
    subjects,
    preferredSubjects: subjects.includes(ALL_SUBJECTS) ? [] : subjects,
  });
  const content = buildContent({
    goal,
    days,
    dailyMinutes,
    subjects,
    subjectSource: resolution.source,
    goalSpec: finalSpec,
    scope,
  });
  assertPlanScope(content, subjects, dailyMinutes);

  return { goal, subjects, days, dailyMinutes, goalSpec: finalSpec, scope, content };
}

/** 供迁移脚本/测试 dry-run 使用：只构建内容，不写库、不归档。 */
export function previewPlanContent(input: CreatePlanInput): PlanPreview {
  const prepared = preparePlan(input);
  return {
    goal: prepared.goal,
    subjects: prepared.subjects,
    days: prepared.days,
    daily_minutes: prepared.dailyMinutes,
    content: prepared.content,
  };
}

function toPlan(row: PlanDbRow): LearningPlan {
  let subjects: string[] = [];
  try {
    const parsed = JSON.parse(row.subjects ?? '[]');
    if (Array.isArray(parsed)) subjects = parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    subjects = [];
  }

  let content: PlanContent;
  try {
    content = JSON.parse(row.content) as PlanContent;
  } catch {
    content = {
      summary: '',
      focus_points: [],
      days: [],
      source: { weak_points: [], due_wrong: 0, documents: [], generated_at: row.created_at },
    };
  }
  if (!Array.isArray(content.focus_points)) content.focus_points = [];
  if (!Array.isArray(content.days)) content.days = [];
  if (!content.source || typeof content.source !== 'object') {
    content.source = { weak_points: [], due_wrong: 0, documents: [], generated_at: row.created_at };
  }
  if (!Array.isArray(content.source.weak_points)) content.source.weak_points = [];
  if (!Array.isArray(content.source.documents)) content.source.documents = [];

  return {
    plan_id: row.plan_id,
    learner_id: row.learner_id,
    goal: row.goal,
    subjects,
    start_date: row.start_date,
    days: row.days,
    daily_minutes: row.daily_minutes,
    status: row.status,
    progress: row.progress,
    content,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function findPlan(id: string): LearningPlan | undefined {
  const row = db
    .prepare('SELECT * FROM learning_plans WHERE plan_id = ? AND learner_id = ?')
    .get(id, currentLearnerId()) as
    | PlanDbRow
    | undefined;
  return row ? toPlan(row) : undefined;
}

function recalc(content: PlanContent): { progress: number; total: number; done: number } {
  const tasks = content.days.flatMap((day) => day.tasks);
  const done = tasks.filter((task) => task.done).length;
  return {
    progress: tasks.length > 0 ? Math.round((done / tasks.length) * 1000) / 1000 : 0,
    total: tasks.length,
    done,
  };
}

function history(limit = 8): PlanHistoryItem[] {
  return db
    .prepare(
      `SELECT plan_id, goal, status, progress, days, start_date, updated_at
       FROM learning_plans WHERE learner_id = ? AND status = 'archived'
       ORDER BY updated_at DESC LIMIT ?`,
    )
    .all(currentLearnerId(), limit) as unknown as PlanHistoryItem[];
}

/** 读取当前学习者的计划总览、未归档计划和最近历史。 */
export function getPlanOverview(): PlanOverview {
  const row = db
    .prepare(
      `SELECT * FROM learning_plans WHERE learner_id = ? AND status IN ('active', 'completed')
       ORDER BY updated_at DESC LIMIT 1`,
    )
    .get(currentLearnerId()) as PlanDbRow | undefined;
  return {
    plan: row ? toPlan(row) : null,
    history: history(),
  };
}

/** 按 ID 读取当前学习者的学习计划。 */
export function getPlan(id: string): LearningPlan | undefined {
  return findPlan(id);
}

/** 根据目标、天数、每日时长和学科生成计划内容并持久化。 */
export function createPlan(input: CreatePlanInput): LearningPlan {
  const prepared = preparePlan(input);
  const now = Date.now();
  const id = randomUUID();
  const startDate = prepared.content.days[0]?.date ?? isoDate(new Date());

  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      `UPDATE learning_plans SET status = 'archived', updated_at = ?
       WHERE learner_id = ? AND status IN ('active', 'completed')`,
    ).run(now, currentLearnerId());
    db.prepare(
      `INSERT INTO learning_plans
         (plan_id, learner_id, goal, subjects, start_date, days, daily_minutes, status, progress, content, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 0, ?, ?, ?)`,
    ).run(
      id,
      currentLearnerId(),
      prepared.goal,
      JSON.stringify(prepared.subjects),
      startDate,
      prepared.days,
      prepared.dailyMinutes,
      JSON.stringify(prepared.content),
      now,
      now,
    );
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return findPlan(id)!;
}

/** 修改计划参数并重新生成任务内容，同时保留可匹配的完成状态。 */
export function updatePlan(
  id: string,
  patch: { goal?: string; days?: number; dailyMinutes?: number; subjects?: string[] },
): LearningPlan {
  const existing = findPlan(id);
  if (!existing) throw new PlanError('PLAN_NOT_FOUND', '学习计划不存在', 404);
  if (existing.status === 'archived') throw new PlanError('PLAN_ARCHIVED', '已归档的计划不能编辑', 409);

  const prepared = preparePlan({
    goal: patch.goal ?? existing.goal,
    days: patch.days ?? existing.days,
    dailyMinutes: patch.dailyMinutes ?? existing.daily_minutes,
    subjects: patch.subjects ?? existing.subjects,
  });
  db.prepare(
    `UPDATE learning_plans
     SET goal = ?, subjects = ?, start_date = ?, days = ?, daily_minutes = ?, status = 'active',
         progress = 0, content = ?, updated_at = ?
     WHERE plan_id = ?`,
  ).run(
    prepared.goal,
    JSON.stringify(prepared.subjects),
    prepared.content.days[0]?.date ?? isoDate(new Date()),
    prepared.days,
    prepared.dailyMinutes,
    JSON.stringify(prepared.content),
    Date.now(),
    id,
  );
  return findPlan(id)!;
}

/** 切换某日任务的完成状态并重算整体进度。 */
export function togglePlanTask(id: string, taskId: string, done: boolean): LearningPlan {
  const plan = findPlan(id);
  if (!plan) throw new PlanError('PLAN_NOT_FOUND', '学习计划不存在', 404);
  if (plan.status === 'archived') throw new PlanError('PLAN_ARCHIVED', '已归档的计划不能修改', 409);
  const task = plan.content.days.flatMap((day) => day.tasks).find((item) => item.task_id === taskId);
  if (!task) throw new PlanError('PLAN_TASK_NOT_FOUND', '计划任务不存在', 404);
  task.done = done;
  const { progress } = recalc(plan.content);
  db.prepare(
    `UPDATE learning_plans SET content = ?, progress = ?, status = ?, updated_at = ? WHERE plan_id = ?`,
  ).run(
    JSON.stringify(plan.content),
    Math.round(progress * 1000) / 1000,
    Math.round(progress * 1000) / 1000 >= 1 ? 'completed' : 'active',
    Date.now(),
    id,
  );
  return findPlan(id)!;
}

/** 把计划标记为归档，保留历史但移出当前视图。 */
export function archivePlan(id: string): LearningPlan {
  const plan = findPlan(id);
  if (!plan) throw new PlanError('PLAN_NOT_FOUND', '学习计划不存在', 404);
  db.prepare(`UPDATE learning_plans SET status = 'archived', updated_at = ? WHERE plan_id = ?`).run(
    Date.now(),
    id,
  );
  return findPlan(id)!;
}

/** 删除当前学习者的计划。 */
export function deletePlan(id: string): boolean {
  const result = db
    .prepare('DELETE FROM learning_plans WHERE plan_id = ? AND learner_id = ?')
    .run(id, currentLearnerId());
  return result.changes > 0;
}

/** 计算计划的完成数、总数、总天数和剩余天数。 */
export function planStats(plan: LearningPlan): { total: number; done: number; days: number; remaining_days: number } {
  const stats = recalc(plan.content);
  const today = isoDate(new Date());
  return {
    total: stats.total,
    done: stats.done,
    days: plan.content.days.length,
    remaining_days: plan.content.days.filter((day) => day.date >= today).length,
  };
}
