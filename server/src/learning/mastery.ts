/**
 * 知识点掌握度读写：按学习者保存和汇总 BKT 概率，供练习推荐与展示。
 */

import { db } from '../store.ts';

export interface MasteryRow {
  knowledge_point: string;
  probability: number;
  correct_count: number;
  wrong_count: number;
  updated_at: number;
}

/**
 * 读取某学习者在指定知识点上的 BKT 状态。
 * @param learnerId 学习者 ID。
 * @param knowledgePoint 知识点名称。
 * @returns 掌握记录；尚无记录时返回 undefined。
 */
export function getMastery(learnerId: string, knowledgePoint: string): MasteryRow | undefined {
  return db
    .prepare(
      'SELECT knowledge_point, probability, correct_count, wrong_count, updated_at FROM mastery WHERE learner_id = ? AND knowledge_point = ?',
    )
    .get(learnerId, knowledgePoint) as unknown as MasteryRow | undefined;
}

/**
 * 插入或覆盖知识点掌握记录。
 * @param row 包含 learner_id、概率、对错计数和时间戳的完整状态。
 */
export function saveMastery(row: MasteryRow & { learner_id: string }): void {
  db.prepare(
    `INSERT INTO mastery (learner_id, knowledge_point, probability, correct_count, wrong_count, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(learner_id, knowledge_point) DO UPDATE SET
       probability = excluded.probability,
       correct_count = excluded.correct_count,
       wrong_count = excluded.wrong_count,
       updated_at = excluded.updated_at`,
  ).run(row.learner_id, row.knowledge_point, row.probability, row.correct_count, row.wrong_count, row.updated_at);
}

/**
 * 按掌握概率从低到高列出学习者的全部知识点。
 * @param learnerId 学习者 ID。
 * @returns 掌握度记录列表。
 */
export function listMastery(learnerId: string): MasteryRow[] {
  return db
    .prepare(
      'SELECT knowledge_point, probability, correct_count, wrong_count, updated_at FROM mastery WHERE learner_id = ? ORDER BY probability ASC',
    )
    .all(learnerId) as unknown as MasteryRow[];
}