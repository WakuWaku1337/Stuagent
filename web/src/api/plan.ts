/**
 * 学习计划 API 客户端：读取、生成、更新、任务勾选和归档。
 */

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

export interface PlanGoalSpec {
  raw: string;
  subjects: string[];
  primary_subject: string | null;
  exam: string | null;
  topics: string[];
  skills: string[];
  target_score: number | null;
  deadline_days: number | null;
  kind: 'exam' | 'foundation' | 'practice' | 'mixed';
}

export interface PlanScopeMeta {
  subjects: string[];
  subject_source: 'goal' | 'form' | 'mixed' | 'all';
  matched: { points: number; wrong: number; documents: number };
  excluded: { points: number; wrong: number; documents: number };
  fallback_subjects: string[];
}

export interface PlanSourcePoint {
  knowledge_point: string;
  probability: number;
  subject?: string;
}

export interface PlanSource {
  weak_points: PlanSourcePoint[];
  due_wrong: number;
  documents: string[];
  generated_at: number;
  scope?: PlanScopeMeta;
}

export interface PlanContent {
  summary: string;
  focus_points: string[];
  focus_details?: { point: string; subject: string }[];
  goal_spec?: PlanGoalSpec;
  days: PlanDay[];
  source: PlanSource;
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

export interface PlanStats {
  total: number;
  done: number;
  days: number;
  remaining_days: number;
}

export interface PlanOverview {
  plan: LearningPlan | null;
  history: PlanHistoryItem[];
  stats: PlanStats | null;
}

export interface PlanInput {
  goal: string;
  days?: number | null;
  dailyMinutes?: number;
  subjects?: string[];
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(data?.message ?? data?.error ?? `请求失败（${res.status}）`);
  }
  return data as T;
}

/**
 * 读取当前学习计划与统计。
 * @returns 计划概览。
 */
export function fetchPlan(): Promise<PlanOverview> {
  return request<PlanOverview>('/api/plan');
}

/**
 * 按目标与节奏生成学习计划。
 * @param input 计划参数。
 * @returns 新计划和统计。
 */
export function generatePlan(input: PlanInput): Promise<{ plan: LearningPlan; stats: PlanStats }> {
  return request('/api/plan/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

/**
 * 修改计划参数并重新生成任务。
 * @param planId 计划 ID。
 * @param input 修改字段。
 * @returns 更新后的计划。
 */
export function updatePlan(
  planId: string,
  input: PlanInput,
): Promise<{ plan: LearningPlan; stats: PlanStats }> {
  return request(`/api/plan/${planId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

/**
 * 切换计划任务完成状态。
 * @param planId 计划 ID。
 * @param taskId 任务 ID。
 * @param done 是否完成。
 * @returns 更新后的计划。
 */
export function togglePlanTask(
  planId: string,
  taskId: string,
  done: boolean,
): Promise<{ plan: LearningPlan; stats: PlanStats }> {
  return request(`/api/plan/${planId}/tasks/${taskId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ done }),
  });
}

/**
 * 归档计划。
 * @param planId 计划 ID。
 * @returns 更新后的计划。
 */
export function archivePlan(planId: string): Promise<{ plan: LearningPlan }> {
  return request(`/api/plan/${planId}/archive`, { method: 'POST' });
}
