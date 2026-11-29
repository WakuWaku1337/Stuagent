/**
 * 长期记忆与学习者画像：写入/召回记忆，并把画像压缩为对话上下文。
 */

import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../store.ts';
import { currentLearnerId } from './context.ts';

const serverRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const dataRoot = process.env.EDU_DATA_DIR?.trim()
  ? resolve(process.env.EDU_DATA_DIR)
  : resolve(serverRoot, 'data');
const memoryDir = join(dataRoot, 'memory');

async function mirrorMemory(item: MemoryItem, learnerId: string): Promise<void> {
  try {
    const dir = join(memoryDir, learnerId);
    await mkdir(dir, { recursive: true });
    const body = [
      '# 学习记忆',
      '',
      `- 类型：${item.type}`,
      `- 更新时间：${new Date(item.updated_at).toISOString()}`,
      `- ID：${item.memory_id}`,
      '',
      item.content,
      '',
    ].join('\n');
    await writeFile(join(dir, `${item.memory_id}.md`), body, 'utf8');
  } catch {
    // 文件镜像失败不影响数据库主链路
  }
}

/**
 * 确保当前学习者存在基础画像行，缺失时创建默认高中生记录。
 */
export function ensureLearner(): void {
  const learnerId = currentLearnerId();
  const row = db.prepare('SELECT learner_id FROM learners WHERE learner_id = ?').get(learnerId);
  if (!row) {
    db.prepare('INSERT INTO learners (learner_id, name, grade, subjects, created_at) VALUES (?, ?, ?, ?, ?)').run(
      learnerId,
      '同学',
      '高中',
      '',
      Date.now(),
    );
  }
}

export interface MemoryItem {
  memory_id: string;
  type: string;
  content: string;
  updated_at: number;
}

/**
 * 写入去重后的长期记忆，并异步镜像为 Markdown；相同内容只刷新更新时间。
 * @param content 记忆正文。
 * @param type 记忆分类，默认 fact。
 * @returns 已保存的记忆项。
 */
export function writeMemory(content: string, type = 'fact'): MemoryItem {
  ensureLearner();
  const learnerId = currentLearnerId();
  const trimmed = content.trim();
  if (!trimmed) throw new Error('记忆内容不能为空');
  const existing = db
    .prepare('SELECT memory_id FROM memories WHERE learner_id = ? AND content = ?')
    .get(learnerId, trimmed) as { memory_id: string } | undefined;
  if (existing) {
    db.prepare('UPDATE memories SET updated_at = ? WHERE memory_id = ?').run(Date.now(), existing.memory_id);
    const item = { memory_id: existing.memory_id, type, content: trimmed, updated_at: Date.now() };
    void mirrorMemory(item, learnerId);
    return item;
  }
  const memoryId = randomUUID();
  db.prepare(
    'INSERT INTO memories (memory_id, learner_id, type, content, updated_at) VALUES (?, ?, ?, ?, ?)',
  ).run(memoryId, learnerId, type, trimmed, Date.now());
  const item = { memory_id: memoryId, type, content: trimmed, updated_at: Date.now() };
  void mirrorMemory(item, learnerId);
  return item;
}

/**
 * 按更新时间倒序列出当前学习者的记忆。
 * @param limit 最大条数。
 * @returns 记忆列表。
 */
export function listMemories(limit = 50): MemoryItem[] {
  ensureLearner();
  return db
    .prepare('SELECT memory_id, type, content, updated_at FROM memories WHERE learner_id = ? ORDER BY updated_at DESC LIMIT ?')
    .all(currentLearnerId(), limit) as unknown as MemoryItem[];
}

/**
 * 按关键词做简单的 LIKE 召回；空查询退化为最近记忆。
 * @param query 检索词。
 * @param limit 最大条数。
 * @returns 匹配的记忆列表。
 */
export function recallMemories(query: string, limit = 10): MemoryItem[] {
  ensureLearner();
  const q = query.trim();
  if (!q) return listMemories(limit);
  return db
    .prepare(
      `SELECT memory_id, type, content, updated_at FROM memories
       WHERE learner_id = ? AND content LIKE ?
       ORDER BY updated_at DESC LIMIT ?`,
    )
    .all(currentLearnerId(), `%${q}%`, limit) as unknown as MemoryItem[];
}

/** 每轮对话注入的画像上下文 */
export function profileContext(): string {
  const memories = listMemories(10);
  const learner = db
    .prepare('SELECT name, grade, subjects FROM learners WHERE learner_id = ?')
    .get(currentLearnerId()) as { name: string; grade: string; subjects: string } | undefined;
  const weak = db
    .prepare('SELECT knowledge_point, probability FROM mastery WHERE learner_id = ? ORDER BY probability ASC LIMIT 5')
    .all(currentLearnerId()) as unknown as { knowledge_point: string; probability: number }[];

  const lines: string[] = [];
  if (learner) lines.push(`学生：${learner.name}（${learner.grade}），学科：${learner.subjects}`);
  if (weak.length) {
    lines.push(
      `薄弱知识点：${weak.map((w) => `${w.knowledge_point}（掌握度 ${(w.probability * 100).toFixed(0)}%）`).join('、')}`,
    );
  }
  if (memories.length) {
    lines.push(`已知信息：\n${memories.map((m) => `- ${m.content}`).join('\n')}`);
  }
  return lines.join('\n');
}

/**
 * 删除当前学习者的指定记忆及对应文件镜像。
 * @param id 记忆 ID。
 */
export function deleteMemory(id: string): void {
  const learnerId = currentLearnerId();
  db.prepare('DELETE FROM memories WHERE memory_id = ? AND learner_id = ?').run(id, learnerId);
  void unlink(join(memoryDir, learnerId, `${id}.md`)).catch(() => undefined);
}