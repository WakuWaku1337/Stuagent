/**
 * 旧版课件兼容层：读取和删除历史 HTML 课件记录。
 */

import { unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../store.ts';
import { currentLearnerId } from '../learning/context.ts';

const serverRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const dataRoot = process.env.EDU_DATA_DIR?.trim()
  ? resolve(process.env.EDU_DATA_DIR)
  : resolve(serverRoot, 'data');
const coursewareDir = join(dataRoot, 'courseware');

export interface LegacyCourseware {
  courseware_id: string;
  title: string;
  topic: string;
  subject: string | null;
  source: string;
  created_at: number;
}

/**
 * 列出当前学习者的旧版课件。
 * @returns 课件摘要。
 */
export function listLegacyCourseware(): LegacyCourseware[] {
  return db
    .prepare(
      'SELECT courseware_id, title, topic, subject, source, created_at FROM courseware WHERE learner_id = ? ORDER BY created_at DESC',
    )
    .all(currentLearnerId()) as unknown as LegacyCourseware[];
}

/**
 * 读取旧版课件 HTML。
 * @param id 课件 ID。
 * @returns 课件或 undefined。
 */
export function getLegacyCourseware(id: string): (LegacyCourseware & { html: string }) | undefined {
  return db
    .prepare('SELECT * FROM courseware WHERE courseware_id = ? AND learner_id = ?')
    .get(id, currentLearnerId()) as unknown as (LegacyCourseware & { html: string }) | undefined;
}

/**
 * 删除旧版课件。
 * @param id 课件 ID。
 * @returns 是否删除成功。
 */
export function deleteLegacyCourseware(id: string): boolean {
  const changes = db
    .prepare('DELETE FROM courseware WHERE courseware_id = ? AND learner_id = ?')
    .run(id, currentLearnerId()).changes;
  void unlink(join(coursewareDir, `${id}.html`)).catch(() => undefined);
  return changes > 0;
}