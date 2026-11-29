/**
 * 自检脚本：验证学习计划的学科作用域与每日分钟预算。
 *
 * 重点覆盖截图中“英语六级目标生成数学任务”的事故路径：
 * 数学证据必须被英语计划排除，任务/重点/依据只能出现英语。
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dataDir = await mkdtemp(join(tmpdir(), 'edupi-plan-scope-'));
process.env.EDU_DATA_DIR = dataDir;

const { PlanError, createPlan, getPlanOverview, previewPlanContent, updatePlan } = await import(
  '../src/learning/plan.ts'
);
const { db } = await import('../src/store.ts');

let failures = 0;

function report(ok: boolean, name: string, detail = ''): void {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
}

function expectPlanError(action: () => unknown, code: string, status?: number): boolean {
  try {
    action();
    return false;
  } catch (error) {
    return (
      error instanceof PlanError &&
      error.code === code &&
      (status === undefined || error.status === status)
    );
  }
}

function seedMathEvidence(): void {
  const now = Date.now();
  const insertMastery = db.prepare(
    `INSERT INTO mastery (learner_id, knowledge_point, probability, correct_count, wrong_count, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  insertMastery.run('default', '一元二次方程根与系数的关系', 0.119, 1, 2, now);
  insertMastery.run('default', '三角函数的单调性', 0.146, 1, 2, now);
  insertMastery.run('default', '指数函数的图像与性质', 0.146, 1, 2, now);

  const insertWrong = db.prepare(
    `INSERT INTO wrong_records
       (record_id, learner_id, question_id, question_snapshot, student_answer, reason,
        review_count, ease, interval_days, next_review, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  insertWrong.run(
    'w-math',
    'default',
    'q-math',
    JSON.stringify({ knowledge_point: '一元二次方程根与系数的关系', subject: '数学' }),
    'A',
    '知识点薄弱',
    0,
    2.5,
    0,
    now - 1000,
    now,
  );

  const insertDocument = db.prepare(
    `INSERT INTO documents
       (document_id, learner_id, filename, file_type, size, hash, subject, tags,
        source_path, status, chunk_count, error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  insertDocument.run(
    'd-math',
    'default',
    'math-notes.md',
    'md',
    100,
    'hash-math',
    '数学',
    null,
    null,
    'indexed',
    1,
    null,
    now,
  );
}

function seedEnglishEvidence(): void {
  const now = Date.now();
  const insertMastery = db.prepare(
    `INSERT INTO mastery (learner_id, knowledge_point, probability, correct_count, wrong_count, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  insertMastery.run('default', '英语从句', 0.25, 1, 2, now);
  insertMastery.run('default', '六级听力场景词', 0.32, 1, 2, now);

  const insertWrong = db.prepare(
    `INSERT INTO wrong_records
       (record_id, learner_id, question_id, question_snapshot, student_answer, reason,
        review_count, ease, interval_days, next_review, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  insertWrong.run(
    'w-en',
    'default',
    'q-en',
    JSON.stringify({ knowledge_point: '英语从句', subject: '英语' }),
    'B',
    '语法薄弱',
    0,
    2.5,
    0,
    now - 1000,
    now,
  );

  const insertDocument = db.prepare(
    `INSERT INTO documents
       (document_id, learner_id, filename, file_type, size, hash, subject, tags,
        source_path, status, chunk_count, error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  insertDocument.run(
    'd-en',
    'default',
    'cet6-listening.md',
    'md',
    100,
    'hash-en',
    '英语',
    null,
    null,
    'indexed',
    1,
    null,
    now,
  );
}

function assertBudget(plan: ReturnType<typeof createPlan>, minutes: number): boolean {
  return plan.content.days.every((day) => {
    const total = day.tasks.reduce((sum, task) => sum + (task.minutes ?? 0), 0);
    return (
      day.tasks.length > 0 &&
      total <= minutes &&
      (day.planned_minutes ?? -1) === total &&
      day.tasks.every((task) => Number.isFinite(task.minutes) && (task.minutes ?? 0) > 0)
    );
  });
}

try {
  seedMathEvidence();

  const english = createPlan({
    goal: '2个月通过英语六级',
    dailyMinutes: 30,
    subjects: ['英语'],
  });
  const englishTasks = english.content.days.flatMap((day) => day.tasks);
  const englishText = [
    english.content.summary,
    ...english.content.focus_points,
    ...englishTasks.map((task) => `${task.title}${task.detail}`),
  ].join('\n');

  report(
    english.days === 60 &&
      english.subjects.length === 1 &&
      english.subjects[0] === '英语' &&
      english.content.days.length === 60,
    '英语目标按 2 个月生成 60 天',
    `${english.days} days`,
  );
  report(
    englishTasks.every((task) => task.subject === '英语') &&
      english.content.focus_details?.every((item) => item.subject === '英语') === true,
    '任务与重点全部是英语',
    `${englishTasks.length} tasks`,
  );
  report(
    !/一元二次|三角函数|勾股定理|指数函数|数学/.test(englishText),
    '摘要/重点/任务没有数学内容',
  );
  report(
    english.content.source.scope?.excluded.points === 3 &&
      english.content.source.scope?.excluded.wrong === 1 &&
      english.content.source.scope?.excluded.documents === 1,
    '数学证据全部计入 excluded',
    JSON.stringify(english.content.source.scope?.excluded),
  );
  report(
    english.content.source.scope?.fallback_subjects.includes('英语') === true &&
      english.content.source.due_wrong === 0,
    '英语无证据时走 fallback 且到期错题为 0',
  );
  report(assertBudget(english, 30), '每日任务总分钟不超过 30');
  report(
    englishTasks.length > 90 && englishTasks.length < 181,
    '任务数量不再固定为 60×3+1',
    `${englishTasks.length} tasks`,
  );
  report(
    english.content.days[0].tasks.some((task) => task.title.includes('核心词')) &&
      english.content.days[0].tasks.some((task) => task.title.includes('听力')),
    '第 1 天是英语词汇+听力任务',
  );
  report(
    english.content.days[6].tasks.some((task) => task.type === 'summary'),
    '第 7 天安排周模考/复盘',
  );
  report(
    english.content.focus_points.some((point) => point.includes('六级')) &&
      !english.content.focus_points.some((point) => point.includes('数学')),
    '重点标签使用六级基线',
    english.content.focus_points.join('、'),
  );

  const beforeMismatch = getPlanOverview().plan?.plan_id;
  report(
    expectPlanError(
      () => createPlan({ goal: '2个月通过英语六级', subjects: ['数学'] }),
      'PLAN_SUBJECT_MISMATCH',
      400,
    ),
    '目标英语 + 表单数学被拒绝',
  );
  report(
    getPlanOverview().plan?.plan_id === beforeMismatch,
    '校验失败不会归档旧计划',
  );

  const unchanged = getPlanOverview().plan!;
  const oldContent = JSON.stringify(unchanged.content);
  report(
    expectPlanError(
      () => updatePlan(unchanged.plan_id, { goal: '2个月通过英语六级', subjects: ['数学'] }),
      'PLAN_SUBJECT_MISMATCH',
      400,
    ),
    '调整计划时目标与学科冲突被拒绝',
  );
  report(
    JSON.stringify(getPlanOverview().plan?.content) === oldContent,
    '校验失败不会改写旧计划内容',
  );

  seedEnglishEvidence();
  const englishWithEvidence = createPlan({
    goal: '通过英语六级',
    days: 7,
    dailyMinutes: 30,
    subjects: [],
  });
  const scope = englishWithEvidence.content.source.scope;
  const evidenceText = [
    ...englishWithEvidence.content.focus_points,
    ...englishWithEvidence.content.days.flatMap((day) => day.tasks.map((task) => task.title)),
  ].join('\n');
  report(
    scope?.matched.points === 2 &&
      scope?.matched.wrong === 1 &&
      scope?.matched.documents === 1 &&
      englishWithEvidence.content.source.due_wrong === 1,
    '英语证据被正确纳入',
    JSON.stringify(scope?.matched),
  );
  report(
    !/一元二次|三角函数|指数函数|数学/.test(evidenceText),
    '有英语证据时仍不会混入数学',
  );
  report(
    englishWithEvidence.content.focus_points.includes('英语从句') ||
      englishWithEvidence.content.focus_points.includes('六级听力场景词'),
    '重点优先选择英语薄弱点',
    englishWithEvidence.content.focus_points.join('、'),
  );

  const allSubjects = createPlan({ goal: '系统复习', days: 7, dailyMinutes: 30, subjects: [] });
  report(
    allSubjects.subjects.length === 1 &&
      allSubjects.subjects[0] === '综合' &&
      allSubjects.content.source.scope?.subjects.includes('数学') === true,
    '目标与表单都没学科时按综合保留全部证据',
    allSubjects.subjects.join('、'),
  );

  const beforePreview = getPlanOverview().plan?.plan_id;
  const preview = previewPlanContent({ goal: '2个月通过英语六级', subjects: ['英语'], dailyMinutes: 20 });
  report(
    preview.days === 60 &&
      preview.content.days.length === 60 &&
      preview.content.focus_points.every((point) => !point.includes('数学')),
    'preview 可独立生成英语计划',
  );
  report(getPlanOverview().plan?.plan_id === beforePreview, 'preview 不写库');

  const tight = createPlan({ goal: '通过英语六级', days: 7, dailyMinutes: 10, subjects: ['英语'] });
  report(assertBudget(tight, 10), '10 分钟预算下任务不超时且每天非空');

  report(
    expectPlanError(
      () => createPlan({ goal: '2个月通过英语六级', days: 0, subjects: ['英语'] }),
      'PLAN_DAYS_RANGE',
    ),
    '拒绝非法天数',
  );

  console.log(failures === 0 ? 'ALL PASS' : `---\n${failures} FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
} finally {
  db.close();
  await rm(dataDir, { recursive: true, force: true });
}
