/**
 * 每日练习 API 客户端：概览、开始练习和提交答案。
 */

export interface DailyPractice {
  date: string;
  learner_id: string;
  session_id: string;
  total: number;
  status: 'active' | 'completed';
  score: number | null;
  created_at: number;
  finished_at: number | null;
}

export interface DailyQuestion {
  question_id: string;
  knowledge_point: string;
  difficulty: string;
  content: string;
  options: Record<string, string>;
}

export interface DailyHistoryItem {
  date: string;
  status: 'active' | 'completed';
  score: number | null;
  total: number;
}

export interface DailyOverview {
  practice: DailyPractice | null;
  questions: DailyQuestion[];
  answered_ids: string[];
  streak: number;
  history: DailyHistoryItem[];
  recommendation: { focus_points: string[]; due_wrong: number };
}

export interface StartDailyResult {
  practice: DailyPractice;
  questions: DailyQuestion[];
  answered_ids: string[];
  reused: boolean;
  streak: number;
}

export interface GradeResult {
  question_id: string;
  is_correct: boolean;
  correct_answer: string;
  student_answer: string;
  explanation: string | null;
  knowledge_point: string;
  mastery: number;
  wrong_record_id?: string;
}

export interface AnswerDailyResult {
  result: GradeResult;
  practice: DailyPractice;
  streak: number;
  completed: boolean;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.message ?? data?.error ?? `请求失败（${res.status}）`);
  return data as T;
}

/**
 * 读取今日练习、连续天数和推荐重点。
 * @returns 每日练习概览。
 */
export function fetchDaily(): Promise<DailyOverview> {
  return request('/api/daily');
}

/**
 * 开始或复用今日每日练习。
 * @param subject 可选学科。
 * @returns 练习会话和题目。
 */
export function startDaily(subject?: string): Promise<StartDailyResult> {
  return request('/api/daily/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subject: subject?.trim() || undefined }),
  });
}

/**
 * 提交每日练习答案。
 * @param questionId 题目 ID。
 * @param answer 学生答案。
 * @returns 判分、进度和连续天数。
 */
export function answerDaily(questionId: string, answer: string): Promise<AnswerDailyResult> {
  return request('/api/daily/answer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question_id: questionId, answer }),
  });
}
