/**
 * 题库服务：保存题目、按条件查询或随机抽题，并生成隐藏答案的公开题目视图。
 */

import { randomUUID } from 'node:crypto';
import { db } from '../store.ts';
import { currentLearnerId } from './context.ts';

export interface QuestionRow {
  question_id: string;
  bank_id: string;
  learner_id: string;
  subject: string | null;
  knowledge_point: string;
  difficulty: string;
  content: string;
  options: string;
  answer: string;
  explanation: string | null;
  source: string | null;
}

interface LlmQuestion {
  stem: string;
  options: { A: string; B: string; C: string; D: string };
  answer: 'A' | 'B' | 'C' | 'D';
  explanation: string;
  knowledge_point?: string;
}

/**
 * 批量保存模型生成的单选题，并绑定到当前学习者与题库。
 * @param items 题目正文、选项、答案、解析和知识点。
 * @param meta 题库 ID、学科、默认知识点、难度和来源。
 * @returns 已落库的题目行。
 */
export function saveQuestions(
  items: LlmQuestion[],
  meta: { bankId: string; subject?: string; knowledgePoint: string; difficulty: string; source?: string },
): QuestionRow[] {
  const rows: QuestionRow[] = [];
  const stmt = db.prepare(
    `INSERT INTO questions (question_id, bank_id, learner_id, subject, knowledge_point, difficulty, content, options, answer, explanation, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const q of items) {
    const id = randomUUID();
    const row: QuestionRow = {
      question_id: id,
      bank_id: meta.bankId,
      learner_id: currentLearnerId(),
      subject: meta.subject ?? null,
      knowledge_point: q.knowledge_point?.trim() || meta.knowledgePoint,
      difficulty: meta.difficulty,
      content: q.stem.trim(),
      options: JSON.stringify(q.options),
      answer: q.answer,
      explanation: q.explanation ?? null,
      source: meta.source ?? null,
    };
    stmt.run(
      row.question_id,
      row.bank_id,
      row.learner_id,
      row.subject,
      row.knowledge_point,
      row.difficulty,
      row.content,
      row.options,
      row.answer,
      row.explanation,
      row.source,
      Date.now(),
    );
    rows.push(row);
  }
  return rows;
}

/**
 * 按 ID 读取当前学习者的题目；其他账号的题目不可见。
 * @param id 题目 ID。
 * @returns 题目行或 undefined。
 */
export function getQuestion(id: string): QuestionRow | undefined {
  return db
    .prepare('SELECT * FROM questions WHERE question_id = ? AND learner_id = ?')
    .get(id, currentLearnerId()) as unknown as QuestionRow | undefined;
}

/**
 * 按题库/学科筛选题目，按创建时间倒序限制返回条数。
 * @param filter 可选题库、学科和条数上限。
 * @returns 题目行列表。
 */
export function listQuestions(filter: { bankId?: string; subject?: string; limit?: number }): QuestionRow[] {
  const clauses: string[] = ['learner_id = ?'];
  const values: (string | number)[] = [currentLearnerId()];
  if (filter.bankId) {
    clauses.push('bank_id = ?');
    values.push(filter.bankId);
  }
  if (filter.subject) {
    clauses.push('subject = ?');
    values.push(filter.subject);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return db
    .prepare(`SELECT * FROM questions ${where} ORDER BY created_at DESC LIMIT ?`)
    .all(...values, filter.limit ?? 100) as unknown as QuestionRow[];
}

/**
 * 汇总当前学习者的题库及题目数量。
 * @returns 每个题库的来源、题数和最近创建时间。
 */
export function listBanks(): { bank_id: string; source: string | null; count: number; created_at: number }[] {
  return db
    .prepare(
      `SELECT bank_id, MAX(source) AS source, COUNT(*) AS count, MAX(created_at) AS created_at
       FROM questions WHERE learner_id = ? GROUP BY bank_id ORDER BY created_at DESC`,
    )
    .all(currentLearnerId()) as unknown as { bank_id: string; source: string | null; count: number; created_at: number }[];
}

/**
 * 按题库/学科条件随机抽题。
 * @param count 期望题数。
 * @param bankId 可选题库过滤。
 * @param subject 可选学科过滤。
 * @returns 随机题目列表。
 */
export function pickRandomQuestions(count: number, bankId?: string, subject?: string): QuestionRow[] {
  const clauses: string[] = ['learner_id = ?'];
  const values: (string | number)[] = [currentLearnerId()];
  if (bankId) {
    clauses.push('bank_id = ?');
    values.push(bankId);
  }
  if (subject) {
    clauses.push('subject = ?');
    values.push(subject);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return db
    .prepare(`SELECT * FROM questions ${where} ORDER BY RANDOM() LIMIT ?`)
    .all(...values, count) as unknown as QuestionRow[];
}

/**
 * 把数据库行转换为前端题目视图，并解析选项 JSON。
 * @param q 题目数据行。
 * @returns 含选项对象的公开题目；调用方需自行决定是否隐藏答案。
 */
export function publicQuestion(q: QuestionRow) {
  return {
    question_id: q.question_id,
    knowledge_point: q.knowledge_point,
    difficulty: q.difficulty,
    content: q.content,
    options: JSON.parse(q.options) as Record<string, string>,
    answer: q.answer,
    explanation: q.explanation,
  };
}