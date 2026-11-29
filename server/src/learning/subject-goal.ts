/**
 * 学习计划目标解析：把用户目标文本收敛为学科、考试、主题、技能、期限和目标分。
 * 纯函数，不查库、不调模型，保证同一目标每次得到同一结果。
 */

import { ALL_SUBJECTS, SUBJECT_OPTIONS } from '../../../shared/subjects.ts';

export type GoalKind = 'exam' | 'foundation' | 'practice' | 'mixed';

export interface GoalSpec {
  raw: string;
  subjects: string[];
  primary_subject: string | null;
  exam: string | null;
  topics: string[];
  skills: string[];
  target_score: number | null;
  deadline_days: number | null;
  kind: GoalKind;
}

export type SubjectSource = 'goal' | 'form' | 'mixed' | 'all';

export interface SubjectResolution {
  subjects: string[];
  source: SubjectSource;
  goal_subjects: string[];
  form_subjects: string[];
  mismatch: boolean;
  message?: string;
}

interface SubjectRule {
  subject: string;
  pattern: RegExp;
}

const SUBJECT_RULES: SubjectRule[] = [
  {
    subject: '数学',
    pattern: /数学|math|函数|方程|不等式|三角|几何|向量|数列|导数|积分|概率|统计|勾股|代数|指数|对数|集合|复数/,
  },
  {
    subject: '英语',
    pattern: /英语|英文|english|四级|六级|cet[\s\-_]*[46]|雅思|托福|词汇|语法|时态|从句|听力/,
  },
  {
    subject: '物理',
    pattern: /物理|physics|力学|电磁|电路|光学|热学|牛顿|动量|机械能/,
  },
  {
    subject: '化学',
    pattern: /化学|chemistry|元素|化学键|氧化|还原|溶液|摩尔|有机/,
  },
  {
    subject: '生物',
    pattern: /生物|biology|细胞|遗传|基因|生态|光合|呼吸/,
  },
  {
    subject: '语文',
    pattern: /语文|文言文|古诗文|现代文/,
  },
  {
    subject: '历史',
    pattern: /历史|史料|王朝|近代史|古代史/,
  },
  {
    subject: '地理',
    pattern: /地理|地图|气候|洋流|地质|区域地理/,
  },
  {
    subject: '政治',
    pattern: /政治|思想政治|哲学|经济学常识|法律常识/,
  },
];

const TOPIC_RULES: { subject: string; topic: string; pattern: RegExp }[] = [
  { subject: '数学', topic: '一元二次方程', pattern: /一元二次方程/ },
  { subject: '数学', topic: '三角函数', pattern: /三角函数/ },
  { subject: '数学', topic: '函数', pattern: /函数/ },
  { subject: '数学', topic: '数列', pattern: /数列/ },
  { subject: '数学', topic: '导数', pattern: /导数/ },
  { subject: '数学', topic: '圆锥曲线', pattern: /圆锥曲线/ },
  { subject: '数学', topic: '立体几何', pattern: /立体几何/ },
  { subject: '数学', topic: '概率统计', pattern: /概率统计/ },
  { subject: '数学', topic: '不等式', pattern: /不等式/ },
  { subject: '数学', topic: '向量', pattern: /向量/ },
  { subject: '物理', topic: '电磁感应', pattern: /电磁感应/ },
  { subject: '物理', topic: '力学', pattern: /力学/ },
  { subject: '物理', topic: '电路', pattern: /电路/ },
  { subject: '物理', topic: '光学', pattern: /光学/ },
  { subject: '化学', topic: '化学平衡', pattern: /化学平衡/ },
  { subject: '化学', topic: '有机化学', pattern: /有机化学/ },
  { subject: '化学', topic: '电化学', pattern: /电化学/ },
];

const SKILL_RULES: { skill: string; pattern: RegExp }[] = [
  { skill: '词汇', pattern: /词汇|单词/ },
  { skill: '语法', pattern: /语法|时态|从句/ },
  { skill: '听力', pattern: /听力|听写/ },
  { skill: '阅读', pattern: /阅读|精读/ },
  { skill: '写作', pattern: /写作|作文/ },
  { skill: '翻译', pattern: /翻译/ },
];

const CHINESE_NUMBERS: Record<string, number> = {
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

/** 从任意文本中识别强学科触发词；返回规范学科，按 SUBJECT_OPTIONS 排序。 */
export function subjectsFromText(text: string): string[] {
  const found = new Set<string>();
  for (const rule of SUBJECT_RULES) {
    if (rule.pattern.test(text)) found.add(rule.subject);
  }
  return SUBJECT_OPTIONS.filter((subject) => found.has(subject));
}

/**
 * 规范化单个学科：别名/英文名/含单学科关键词的写法归一。
 * 无法识别时保留用户自定义学科（例如“编程”），空值返回 null。
 */
export function normalizeSubject(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  if (raw === ALL_SUBJECTS) return ALL_SUBJECTS;
  // PDF/旧题数据里的替换字符不能当成学科，交给知识点归因。
  if (/\uFFFD/.test(raw)) return null;

  const lower = raw.toLowerCase();
  const aliases: Record<string, string> = {
    english: '英语',
    eng: '英语',
    math: '数学',
    maths: '数学',
    mathematics: '数学',
    physics: '物理',
    chemistry: '化学',
    biology: '生物',
    chinese: '语文',
  };
  if (aliases[lower]) return aliases[lower];

  const guessed = subjectsFromText(raw);
  if (guessed.length === 1) return guessed[0];
  return raw.slice(0, 20);
}

/** 解析目标期限，支持阿拉伯数字与常见中文数字，单位支持天/日/周/星期/月/个月。 */
export function parseDeadlineDays(text: string): number | null {
  const match = /(\d+|一|二|两|三|四|五|六|七|八|九|十)\s*(个月|月|周|星期|天|日)/.exec(text);
  if (!match) return null;
  const amount = /^\d+$/.test(match[1]) ? Number(match[1]) : CHINESE_NUMBERS[match[1]];
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const unit = match[2];
  if (unit === '个月' || unit === '月') return amount * 30;
  if (unit === '周' || unit === '星期') return amount * 7;
  return amount;
}

function parseExam(text: string): string | null {
  if (/cet[\s\-_]*6|大学英语六级|英语六级|六级/i.test(text)) return 'CET-6';
  if (/cet[\s\-_]*4|大学英语四级|英语四级|四级/i.test(text)) return 'CET-4';
  if (/雅思|ielts/i.test(text)) return '雅思';
  if (/托福|toefl/i.test(text)) return '托福';
  if (/高考/.test(text)) return '高考';
  if (/中考/.test(text)) return '中考';
  if (/期末/.test(text)) return '期末';
  if (/考研/.test(text)) return '考研';
  return null;
}

function parseTopics(text: string, subjects: string[]): string[] {
  const found: string[] = [];
  for (const rule of TOPIC_RULES) {
    if (subjects.length > 0 && !subjects.includes(rule.subject)) continue;
    if (rule.pattern.test(text) && !found.includes(rule.topic)) found.push(rule.topic);
  }
  return found.slice(0, 3);
}

function parseSkills(text: string, subjects: string[]): string[] {
  if (!subjects.includes('英语') && !/英语|英文|english|四六级|四级|六级|雅思|托福/i.test(text)) {
    return [];
  }
  const found: string[] = [];
  for (const rule of SKILL_RULES) {
    if (rule.pattern.test(text) && !found.includes(rule.skill)) found.push(rule.skill);
  }
  return found.slice(0, 4);
}

/** 把目标文本解析成结构化 GoalSpec。 */
export function parseGoalSpec(goal: string): GoalSpec {
  const raw = goal.trim();
  const subjects = subjectsFromText(raw);
  const exam = parseExam(raw);
  const topics = parseTopics(raw, subjects);
  const skills = parseSkills(raw, subjects);
  const targetMatch = /(\d+)\s*分(?!钟)/.exec(raw);
  const target_score = targetMatch ? Number(targetMatch[1]) : null;
  const deadline_days = parseDeadlineDays(raw);

  let kind: GoalKind = 'mixed';
  if (exam) kind = 'exam';
  else if (/基础|补|入门|从头|打基础/.test(raw)) kind = 'foundation';
  else if (/刷题|练习|提分|提高|冲刺/.test(raw)) kind = 'practice';

  return {
    raw,
    subjects,
    primary_subject: subjects[0] ?? null,
    exam,
    topics,
    skills,
    target_score: Number.isFinite(target_score) ? target_score : null,
    deadline_days,
    kind,
  };
}

/**
 * 协调目标学科与表单学科。冲突不在这里抛错，由 plan.ts 转成 PlanError，
 * 方便测试和不同调用方复用。
 */
export function reconcileSubjects(goalSpec: GoalSpec, formValues: string[]): SubjectResolution {
  const formSubjects = [...new Set(formValues.map((value) => normalizeSubject(value)).filter((value): value is string => Boolean(value)))];
  const goalSubjects = goalSpec.subjects;

  if (goalSubjects.length === 0 && formSubjects.length === 0) {
    return {
      subjects: [ALL_SUBJECTS],
      source: 'all',
      goal_subjects: [],
      form_subjects: [],
      mismatch: false,
    };
  }
  if (formSubjects.length === 0) {
    return {
      subjects: goalSubjects,
      source: 'goal',
      goal_subjects: goalSubjects,
      form_subjects: [],
      mismatch: false,
    };
  }
  if (goalSubjects.length === 0) {
    return {
      subjects: formSubjects,
      source: 'form',
      goal_subjects: [],
      form_subjects: formSubjects,
      mismatch: false,
    };
  }

  const missingInForm = goalSubjects.filter((subject) => !formSubjects.includes(subject));
  const extraInForm = formSubjects.filter((subject) => !goalSubjects.includes(subject));
  if (missingInForm.length > 0 || extraInForm.length > 0) {
    return {
      subjects: [],
      source: 'mixed',
      goal_subjects: goalSubjects,
      form_subjects: formSubjects,
      mismatch: true,
      message:
        `目标识别为「${goalSubjects.join('、')}」，但学科填写了「${formSubjects.join('、')}」；` +
        '请确认目标或学科后再生成。',
    };
  }

  return {
    subjects: goalSubjects,
    source: 'mixed',
    goal_subjects: goalSubjects,
    form_subjects: formSubjects,
    mismatch: false,
  };
}
