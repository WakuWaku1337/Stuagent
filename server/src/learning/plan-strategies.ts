/**
 * 学习计划学科策略：任务模板、通用回退路径与每日分钟预算。
 * 只生成任务种子，学科字段由 plan.ts 统一补齐。
 */

import { ALL_SUBJECTS } from '../../../shared/subjects.ts';
import type { GoalSpec } from './subject-goal.ts';

export type StrategyTaskType = 'review' | 'wrongbook' | 'practice' | 'reading' | 'summary';

export interface StrategyTask {
  type: StrategyTaskType;
  title: string;
  detail: string;
  minutes: number;
  knowledge_point?: string;
}

export interface StrategyInput {
  subject: string;
  focus: string;
  budget: number;
  hasWrong: boolean;
  hasDocuments: boolean;
  weekIndex: number;
  isLastDay: boolean;
  goalSpec: GoalSpec;
}

/** 英语考试前缀：CET-6 -> 六级，CET-4 -> 四级，其余用英语。 */
export function examPrefix(spec: GoalSpec): string {
  if (spec.exam === 'CET-6') return '六级';
  if (spec.exam === 'CET-4') return '四级';
  return '英语';
}

/** 没有该学科证据时使用的重点标签，不允许出现其他学科词。 */
export function baselineFocusPoints(subject: string, spec: GoalSpec): string[] {
  if (subject === '英语') {
    const prefix = examPrefix(spec);
    const base = [`${prefix}核心词汇`, `${prefix}听力`, `${prefix}阅读`, `${prefix}翻译/写作`, '每周模考'];
    const skills = spec.skills;
    if (skills.length === 0) return base;
    const preferred = skills
      .map((skill) => {
        if (skill === '词汇') return `${prefix}核心词汇`;
        if (skill === '听力') return `${prefix}听力`;
        if (skill === '阅读') return `${prefix}阅读`;
        if (skill === '写作' || skill === '翻译') return `${prefix}翻译/写作`;
        if (skill === '语法') return `${prefix}语法`;
        return '';
      })
      .filter(Boolean);
    return [...new Set([...preferred, ...base])];
  }
  if (subject === '数学') {
    return [...new Set([...spec.topics, '数学基础概念', '数学练习', '错题复盘'])];
  }
  if (subject === ALL_SUBJECTS) {
    return ['综合复习', '错题复盘', '阶段复盘'];
  }
  return [...new Set([...spec.topics, `${subject}基础概念`, `${subject}例题与练习`, '错题复盘'])];
}

interface Candidate {
  priority: number;
  task: StrategyTask;
}

function packTasks(candidates: Candidate[], budget: number): StrategyTask[] {
  const sorted = [...candidates].sort((a, b) => a.priority - b.priority);
  const tasks: StrategyTask[] = [];
  let remaining = Math.max(0, budget);
  for (const candidate of sorted) {
    if (remaining < 5) break;
    const minutes = Math.min(candidate.task.minutes, remaining);
    if (minutes < 5) continue;
    tasks.push({ ...candidate.task, minutes });
    remaining -= minutes;
    if (remaining === 0) break;
  }
  return tasks;
}

function englishCandidates(input: StrategyInput): Candidate[] {
  const prefix = examPrefix(input.goalSpec);
  const candidates: Candidate[] = [];
  const weekly = input.weekIndex === 6;

  if (input.isLastDay || weekly) {
    candidates.push({
      priority: 0,
      task: {
        type: 'summary',
        title: input.isLastDay ? '阶段复盘：模考错因与下一阶段重点' : '本周模考与复盘',
        detail: `完成 1 套${prefix}真题或错题回顾，记录失分原因，整理下周要补的 2 个薄弱项。`,
        minutes: 30,
      },
    });
  }

  if (input.hasWrong) {
    candidates.push({
      priority: 1,
      task: {
        type: 'wrongbook',
        title: '复习英语到期错题',
        detail: '先重做 2 道到期错题，再按遗忘曲线安排下一次复习。',
        minutes: 10,
      },
    });
  }

  const writingDay = input.weekIndex % 4 === 3;
  if (writingDay) {
    candidates.push({
      priority: 2,
      task: {
        type: 'practice',
        title: `完成 1 篇${prefix}翻译/写作`,
        detail: `按${prefix}考试要求限时完成 1 篇翻译或作文，写完后对照范文改 3 处表达。`,
        minutes: 20,
      },
    });
    candidates.push({
      priority: 3,
      task: {
        type: 'review',
        title: `背诵并复习 20 个${prefix}核心词`,
        detail: '先过一遍词表，标记 5 个难词；晚上用 5 分钟回看标记词。',
        minutes: 10,
      },
    });
  } else {
    candidates.push({
      priority: 2,
      task: {
        type: 'review',
        title: `背诵并复习 30 个${prefix}核心词`,
        detail: '先过一遍词表，标记 5 个难词；晚上用 5 分钟回看标记词。',
        minutes: 15,
      },
    });
    const preferReading = input.goalSpec.skills.includes('阅读') && !input.goalSpec.skills.includes('听力');
    const readingDay = preferReading || input.weekIndex % 2 === 1;
    candidates.push({
      priority: 3,
      task: {
        type: readingDay ? 'reading' : 'practice',
        title: readingDay
          ? `精读 1 篇${prefix}阅读真题`
          : `精听 1 篇${prefix}听力真题并跟读`,
        detail: readingDay
          ? '限时做题，定位 3 个长难句，整理 5 个高频表达。'
          : '先做题，再逐句听写，最后跟读 2 遍；记录 3 个没听清的连读。',
        minutes: 15,
      },
    });
  }

  if (input.hasDocuments) {
    candidates.push({
      priority: 4,
      task: {
        type: 'reading',
        title: `阅读${prefix}资料并整理表达`,
        detail: `围绕「${input.focus}」阅读资料，摘录 3 个可复用句型。`,
        minutes: 15,
      },
    });
  }

  return candidates;
}

function mathCandidates(input: StrategyInput): Candidate[] {
  const candidates: Candidate[] = [];
  if (input.isLastDay) {
    candidates.push({
      priority: 0,
      task: {
        type: 'summary',
        title: '阶段复盘：错题与下一阶段重点',
        detail: '回看完成情况和错题变化，整理下一阶段优先攻克的 1~3 个知识点。',
        minutes: 10,
      },
    });
  }
  if (input.hasWrong) {
    candidates.push({
      priority: 1,
      task: {
        type: 'wrongbook',
        title: '复习到期错题',
        detail: '先重做 2 道到期错题，再按遗忘曲线重新安排。',
        minutes: 10,
      },
    });
  }
  candidates.push({
    priority: 2,
    task: {
      type: 'review',
      title: `复习薄弱知识点：${input.focus}`,
      detail: '先回顾定义、定理与例题，再做一道基础题确认理解。',
      minutes: 10,
    },
  });
  candidates.push({
    priority: 3,
    task: {
      type: 'practice',
      title: `完成 3 道「${input.focus}」练习`,
      detail: '在智能出题中选择对应知识点；作答后查看解析，错题会自动进入错题本。',
      minutes: 20,
    },
  });
  if (input.hasDocuments && input.weekIndex % 3 === 0) {
    candidates.push({
      priority: 4,
      task: {
        type: 'reading',
        title: '阅读数学资料并整理例题',
        detail: `结合「${input.focus}」定位相关章节，记下 1~2 个仍不清楚的问题。`,
        minutes: 15,
      },
    });
  }
  return candidates;
}

function genericCandidates(input: StrategyInput): Candidate[] {
  const candidates: Candidate[] = [];
  if (input.isLastDay) {
    candidates.push({
      priority: 0,
      task: {
        type: 'summary',
        title: '阶段复盘',
        detail: '回看完成情况和错题变化，整理下一阶段要优先攻克的 1~3 个知识点。',
        minutes: 10,
      },
    });
  }
  if (input.hasWrong) {
    candidates.push({
      priority: 1,
      task: {
        type: 'wrongbook',
        title: `复习${input.subject}到期错题`,
        detail: '先重做 2 道到期错题，再按遗忘曲线重新安排。',
        minutes: 10,
      },
    });
  }
  candidates.push({
    priority: 2,
    task: {
      type: 'review',
      title: `复习${input.subject}基础：${input.focus}`,
      detail: '回顾定义、公式与例题，整理一张知识卡片。',
      minutes: 10,
    },
  });
  candidates.push({
    priority: 3,
    task: {
      type: 'practice',
      title: `完成 3 道「${input.focus}」练习`,
      detail: '先做基础题，再做一道变式题；错题自动进入错题本。',
      minutes: 20,
    },
  });
  if (input.hasDocuments && input.weekIndex % 3 === 0) {
    candidates.push({
      priority: 4,
      task: {
        type: 'reading',
        title: `阅读${input.subject}资料`,
        detail: `结合「${input.focus}」定位相关章节，记下 1~2 个仍不清楚的问题。`,
        minutes: 15,
      },
    });
  }
  return candidates;
}

/** 生成某天、某学科的任务种子；总分钟数不超过 budget。 */
export function buildDayTasks(input: StrategyInput): StrategyTask[] {
  const budget = Math.max(5, Math.round(input.budget));
  const subject = input.subject;
  const candidates = subject === '英语'
    ? englishCandidates(input)
    : subject === '数学'
      ? mathCandidates(input)
      : genericCandidates(input);
  const tasks = packTasks(candidates, budget);
  if (tasks.length > 0) return tasks;

  return [
    {
      type: 'practice',
      title: `完成${subject === ALL_SUBJECTS ? '综合' : subject}基础练习`,
      detail: '从当前资料或题库中选择 2 道基础题，做完后对照解析。',
      minutes: budget,
    },
  ];
}
