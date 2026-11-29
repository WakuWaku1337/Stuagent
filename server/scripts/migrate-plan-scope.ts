/**
 * 学习计划学科作用域迁移脚本。
 *
 * 默认 dry-run：只审计并输出修复后的预期学科/任务，不写库。
 * --apply：重建 progress=0 的活动计划；progress>0 默认跳过。
 * --rebuild-progress：配合 --apply，对 progress>0 的活动计划归档旧计划并新建。
 * --all：处理全部 learner；--plan：只处理指定计划；--report：输出 JSON 报告。
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { GoalSpec } from '../src/learning/subject-goal.ts';

const { db } = await import('../src/store.ts');
const { currentLearnerId, runWithLearner } = await import('../src/learning/context.ts');
const { parseGoalSpec, reconcileSubjects } = await import('../src/learning/subject-goal.ts');
const { previewPlanContent, updatePlan, createPlan, getPlan } = await import('../src/learning/plan.ts');
const { ALL_SUBJECTS } = await import('../../shared/subjects.ts');

interface PlanRow {
  plan_id: string;
  learner_id: string;
  goal: string;
  subjects: string | null;
  start_date: string;
  days: number;
  daily_minutes: number;
  status: 'active' | 'completed' | 'archived';
  progress: number;
  content: string;
  created_at: number;
  updated_at: number;
}

interface PlanReport {
  plan_id: string;
  learner_id: string;
  goal: string;
  subjects: string[];
  status: string;
  progress: number;
  resolved_subjects: string[];
  fallback_subjects: string[];
  old_focus_points: string[];
  leaked_tasks: number;
  action: string;
  new_tasks: number;
  new_plan_id: string | null;
  error: string | null;
}

interface MigrationReport {
  generated_at: string;
  mode: 'dry-run' | 'apply';
  all_learners: boolean;
  plans: PlanReport[];
  summary: {
    total: number;
    activity_plans: number;
    activity_plans_with_leakage: number;
    rebuilt: number;
    skipped_progress: number;
    skipped_archived: number;
    errors: number;
  };
}

function argValue(name: string): string | null {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] && !process.argv[index + 1].startsWith('--')
    ? process.argv[index + 1]
    : null;
}

function parseSubjects(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function parseContent(value: string): { focus_points: string[]; days: { tasks: { subject?: string }[] }[] } {
  try {
    const parsed = JSON.parse(value) as {
      focus_points?: unknown;
      days?: { tasks?: { subject?: string }[] }[];
    };
    return {
      focus_points: Array.isArray(parsed.focus_points)
        ? parsed.focus_points.filter((item): item is string => typeof item === 'string')
        : [],
      days: Array.isArray(parsed.days) ? parsed.days : [],
    };
  } catch {
    return { focus_points: [], days: [] };
  }
}

function plannedSubjects(goal: string, existing: string[]): { subjects: string[]; spec: GoalSpec } {
  const spec = parseGoalSpec(goal);
  const resolution = reconcileSubjects(spec, existing.length > 0 ? existing : []);
  if (resolution.subjects.length > 0 && !resolution.subjects.includes(ALL_SUBJECTS)) {
    return { subjects: resolution.subjects, spec };
  }
  // 目标没写学科：保留表单学科；若表单也为空，按综合处理。
  if (spec.subjects.length > 0) return { subjects: spec.subjects, spec };
  return { subjects: existing.length > 0 ? existing : [ALL_SUBJECTS], spec };
}

function countLeaks(content: { days: { tasks: { subject?: string }[] }[] }, subjects: string[]): number {
  const specific = subjects.length > 0 && !subjects.includes(ALL_SUBJECTS);
  if (!specific) return 0;
  return content.days
    .flatMap((day) => day.tasks ?? [])
    .filter((task) => !task.subject || !subjects.includes(task.subject)).length;
}

function loadPlans(all: boolean, planId: string | null): PlanRow[] {
  if (planId) {
    return db.prepare(`SELECT * FROM learning_plans WHERE plan_id = ?`).all(planId) as unknown as PlanRow[];
  }
  if (all) {
    return db.prepare(`SELECT * FROM learning_plans ORDER BY learner_id, updated_at DESC`).all() as unknown as PlanRow[];
  }
  return db
    .prepare(`SELECT * FROM learning_plans WHERE learner_id = ? ORDER BY updated_at DESC`)
    .all(currentLearnerId()) as unknown as PlanRow[];
}

function auditPlan(row: PlanRow, apply: boolean, rebuildProgress: boolean): PlanReport {
  return runWithLearner({ learnerId: row.learner_id, userId: row.learner_id, role: 'admin' }, () => {
    const existingSubjects = parseSubjects(row.subjects);
    const oldContent = parseContent(row.content);
    const { subjects: expected } = plannedSubjects(row.goal, existingSubjects);
    const report: PlanReport = {
      plan_id: row.plan_id,
      learner_id: row.learner_id,
      goal: row.goal,
      subjects: existingSubjects,
      status: row.status,
      progress: row.progress,
      resolved_subjects: expected,
      fallback_subjects: [],
      old_focus_points: oldContent.focus_points,
      leaked_tasks: countLeaks(oldContent, expected),
      action: 'audit',
      new_tasks: 0,
      new_plan_id: null,
      error: null,
    };

    try {
      const preview = previewPlanContent({
        goal: row.goal,
        days: row.days,
        dailyMinutes: row.daily_minutes,
        subjects: expected,
      });
      report.new_tasks = preview.content.days.flatMap((day) => day.tasks).length;
      report.fallback_subjects = preview.content.source.scope?.fallback_subjects ?? [];

      if (row.status !== 'active') {
        report.action = 'skip_archived';
        return report;
      }
      if (row.progress > 0 && !(apply && rebuildProgress)) {
        report.action = 'skip_progress';
        return report;
      }
      if (!apply) {
        report.action = 'would_rebuild';
        return report;
      }

      if (row.progress === 0) {
        const updated = updatePlan(row.plan_id, {
          goal: row.goal,
          days: row.days,
          dailyMinutes: row.daily_minutes,
          subjects: expected,
        });
        report.action = 'rebuild';
        report.new_tasks = updated.content.days.flatMap((day) => day.tasks).length;
        report.new_plan_id = updated.plan_id;
        report.leaked_tasks = countLeaks(updated.content, expected);
      } else {
        const created = createPlan({
          goal: row.goal,
          days: row.days,
          dailyMinutes: row.daily_minutes,
          subjects: expected,
        });
        report.action = 'rebuild_progress';
        report.new_tasks = created.content.days.flatMap((day) => day.tasks).length;
        report.new_plan_id = created.plan_id;
        report.leaked_tasks = countLeaks(created.content, expected);
        if (!getPlan(created.plan_id)) report.error = '新建计划读取失败';
      }
    } catch (error) {
      report.action = 'error';
      report.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    }
    return report;
  });
}

const apply = process.argv.includes('--apply');
const all = process.argv.includes('--all');
const rebuildProgress = process.argv.includes('--rebuild-progress');
const planId = argValue('--plan');
const reportPath = argValue('--report');

const rows = loadPlans(all, planId);
const reports: PlanReport[] = [];

for (const row of rows) {
  const report = auditPlan(row, apply, rebuildProgress);
  reports.push(report);
  console.log(
    `plan=${report.plan_id} learner=${report.learner_id} goal=${report.goal} ` +
      `subjects=${JSON.stringify(report.resolved_subjects)} leaked_tasks=${report.leaked_tasks} ` +
      `fallback=${JSON.stringify(report.fallback_subjects)} action=${report.action}` +
      (report.error ? ` error=${report.error}` : '') +
      (report.new_plan_id ? ` new_plan_id=${report.new_plan_id}` : ''),
  );
}

const summary = {
  total: reports.length,
  activity_plans: reports.filter((report) => report.status === 'active').length,
  activity_plans_with_leakage: reports.filter(
    (report) => report.status === 'active' && report.leaked_tasks > 0,
  ).length,
  rebuilt: reports.filter((report) => report.action === 'rebuild' || report.action === 'rebuild_progress').length,
  skipped_progress: reports.filter((report) => report.action === 'skip_progress').length,
  skipped_archived: reports.filter((report) => report.action === 'skip_archived').length,
  errors: reports.filter((report) => report.action === 'error').length,
};

const output: MigrationReport = {
  generated_at: new Date().toISOString(),
  mode: apply ? 'apply' : 'dry-run',
  all_learners: all,
  plans: reports,
  summary,
};

if (reportPath) {
  const target = resolve(reportPath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(output, null, 2), 'utf8');
  console.log(`report=${target}`);
}

console.log(JSON.stringify(summary));
db.close();
if (summary.errors > 0) process.exitCode = 1;
