/**
 * 学习计划作用域：把掌握度、错题、资料按学科归因并过滤。
 *
 * v0.1 不新增 mastery.subject / wrong_records.subject 列：
 * - questions.subject 是主依据；
 * - 错题快照的 subject / knowledge_point 是次依据；
 * - 学科关键词作为最后的只读兜底；
 * - 归因不了的证据在指定学科计划中直接排除，绝不跨学科猜。
 */

import { db, listDocuments, type DocumentRow } from '../store.ts';
import { listMastery, type MasteryRow } from './mastery.ts';
import { listWrongRecords, type WrongRow } from './wrongbook.ts';
import { ALL_SUBJECTS } from '../../../shared/subjects.ts';
import { normalizeSubject, subjectsFromText } from './subject-goal.ts';

export interface ScopedPoint {
  knowledge_point: string;
  probability: number;
  subject: string;
}

export interface ScopedWrong extends WrongRow {
  subject: string;
}

export interface ScopedDocument extends DocumentRow {
  subject: string;
}

export interface ScopeCounts {
  points: number;
  wrong: number;
  documents: number;
}

export interface ScopedEvidence {
  subjects: string[];
  primary_subject: string | null;
  points: ScopedPoint[];
  wrong: ScopedWrong[];
  documents: ScopedDocument[];
  excluded: ScopeCounts;
  fallback_subjects: string[];
  matched: ScopeCounts;
}

export interface ScopeInput {
  learnerId: string;
  subjects: string[];
  preferredSubjects?: string[];
  mastery?: MasteryRow[];
  wrong?: WrongRow[];
  documents?: DocumentRow[];
}

interface SubjectIndex {
  byPoint: Map<string, string[]>;
  byQuestion: Map<string, string[]>;
}

function addCandidate(map: Map<string, string[]>, key: string, subject: string): void {
  const list = map.get(key) ?? [];
  if (!list.includes(subject)) {
    list.push(subject);
    map.set(key, list);
  }
}

/** 一次读取题目学科，构建知识点/题目到学科的索引，避免逐条 N+1。 */
export function loadSubjectIndex(learnerId: string): SubjectIndex {
  const byPoint = new Map<string, string[]>();
  const byQuestion = new Map<string, string[]>();

  const pointRows = db
    .prepare(
      `SELECT knowledge_point, subject FROM questions
       WHERE learner_id = ? AND subject IS NOT NULL AND subject <> ''`,
    )
    .all(learnerId) as unknown as { knowledge_point: string; subject: string }[];
  for (const row of pointRows) {
    const subject = normalizeSubject(row.subject);
    if (subject && subject !== ALL_SUBJECTS) addCandidate(byPoint, row.knowledge_point, subject);
  }

  const questionRows = db
    .prepare(
      `SELECT question_id, subject FROM questions
       WHERE learner_id = ? AND subject IS NOT NULL AND subject <> ''`,
    )
    .all(learnerId) as unknown as { question_id: string; subject: string }[];
  for (const row of questionRows) {
    const subject = normalizeSubject(row.subject);
    if (subject && subject !== ALL_SUBJECTS) addCandidate(byQuestion, row.question_id, subject);
  }

  return { byPoint, byQuestion };
}

function pickCandidate(candidates: string[], preferred: string[]): string | null {
  if (candidates.length === 0) return null;
  if (preferred.length > 0) {
    const matched = candidates.filter((subject) => preferred.includes(subject));
    if (matched.length === 1) return matched[0];
    if (matched.length > 1) return null;
  }
  if (candidates.length === 1) return candidates[0];
  return null;
}

function subjectFromKnowledgePoint(knowledgePoint: string): string | null {
  const found = subjectsFromText(knowledgePoint);
  return found.length === 1 ? found[0] : null;
}

/** 掌握度归因：题库 > 知识点关键词 > null。 */
export function resolveMasterySubject(
  row: MasteryRow,
  index: SubjectIndex,
  preferred: string[],
): string | null {
  const candidates = index.byPoint.get(row.knowledge_point) ?? [];
  const picked = pickCandidate(candidates, preferred);
  if (picked) return picked;
  return subjectFromKnowledgePoint(row.knowledge_point);
}

function subjectFromSnapshot(snapshot: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(snapshot);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const record = parsed as { subject?: unknown; knowledge_point?: unknown; exam?: unknown };
  if (typeof record.subject === 'string') {
    const subject = normalizeSubject(record.subject);
    if (subject) return subject;
  }
  if (typeof record.knowledge_point === 'string') {
    const subject = subjectFromKnowledgePoint(record.knowledge_point);
    if (subject) return subject;
  }
  if (typeof record.exam === 'string') {
    const found = subjectsFromText(record.exam);
    if (found.length === 1) return found[0];
  }
  return null;
}

/** 错题归因：题目学科 > 快照 subject/knowledge_point/exam > null。 */
export function resolveWrongSubject(
  row: WrongRow,
  index: SubjectIndex,
  preferred: string[],
): string | null {
  const candidates = index.byQuestion.get(row.question_id) ?? [];
  const picked = pickCandidate(candidates, preferred);
  if (picked) return picked;
  return subjectFromSnapshot(row.question_snapshot);
}

/** 资料归因：显式 subject > 文件名/标签/路径关键词 > null。 */
export function resolveDocumentSubject(doc: DocumentRow): string | null {
  const explicit = normalizeSubject(doc.subject);
  if (explicit) return explicit;
  const sources = [doc.filename, doc.tags, doc.source_path].filter(
    (value): value is string => typeof value === 'string' && value.trim().length > 0,
  );
  for (const source of sources) {
    const found = subjectsFromText(source);
    if (found.length === 1) return found[0];
  }
  return null;
}

function isPlanableDocument(doc: DocumentRow): boolean {
  return doc.status === 'parsed' || doc.status === 'indexed';
}

/**
 * 构建本次计划的证据作用域。
 * 指定学科时，未归因或归到其他学科的证据一律排除；综合计划保留全部。
 */
export function buildScope(input: ScopeInput): ScopedEvidence {
  const requested = [...new Set(input.subjects.map((subject) => normalizeSubject(subject)).filter((subject): subject is string => Boolean(subject)))];
  const all = requested.length === 0 || requested.includes(ALL_SUBJECTS);
  const preferred = all ? [] : requested;

  const mastery = input.mastery ?? listMastery(input.learnerId);
  const wrong = input.wrong ?? listWrongRecords(input.learnerId, true);
  const documentRows = input.documents ?? listDocuments(input.learnerId);
  const index = loadSubjectIndex(input.learnerId);

  const points: ScopedPoint[] = [];
  const scopedWrong: ScopedWrong[] = [];
  const documents: ScopedDocument[] = [];
  const excluded: ScopeCounts = { points: 0, wrong: 0, documents: 0 };

  for (const row of mastery) {
    const subject = resolveMasterySubject(row, index, preferred);
    if (!subject) {
      if (all) {
        points.push({ knowledge_point: row.knowledge_point, probability: row.probability, subject: ALL_SUBJECTS });
      } else {
        excluded.points += 1;
      }
      continue;
    }
    if (all || requested.includes(subject)) {
      points.push({ knowledge_point: row.knowledge_point, probability: row.probability, subject });
    } else {
      excluded.points += 1;
    }
  }

  for (const row of wrong) {
    const subject = resolveWrongSubject(row, index, preferred);
    if (!subject) {
      if (all) {
        scopedWrong.push({ ...row, subject: ALL_SUBJECTS });
      } else {
        excluded.wrong += 1;
      }
      continue;
    }
    if (all || requested.includes(subject)) {
      scopedWrong.push({ ...row, subject });
    } else {
      excluded.wrong += 1;
    }
  }

  for (const doc of documentRows) {
    if (!isPlanableDocument(doc)) {
      excluded.documents += 1;
      continue;
    }
    const subject = resolveDocumentSubject(doc);
    if (!subject) {
      if (all) {
        documents.push({ ...doc, subject: ALL_SUBJECTS });
      } else {
        excluded.documents += 1;
      }
      continue;
    }
    if (all || requested.includes(subject)) {
      documents.push({ ...doc, subject });
    } else {
      excluded.documents += 1;
    }
  }

  const derivedSubjects = [...new Set([
    ...points.map((point) => point.subject),
    ...scopedWrong.map((row) => row.subject),
    ...documents.map((doc) => doc.subject),
  ])];
  const subjects = all
    ? (derivedSubjects.length > 0 ? derivedSubjects : [ALL_SUBJECTS])
    : requested;
  const primarySubject = subjects.length === 1 && subjects[0] === ALL_SUBJECTS ? null : subjects[0] ?? null;

  const hasEvidence = (subject: string): boolean =>
    points.some((point) => point.subject === subject) ||
    scopedWrong.some((row) => row.subject === subject) ||
    documents.some((doc) => doc.subject === subject);

  const fallbackSubjects = all
    ? (points.length === 0 && scopedWrong.length === 0 && documents.length === 0 ? [ALL_SUBJECTS] : [])
    : requested.filter((subject) => !hasEvidence(subject));

  return {
    subjects,
    primary_subject: primarySubject,
    points,
    wrong: scopedWrong,
    documents,
    excluded,
    fallback_subjects: fallbackSubjects,
    matched: {
      points: points.length,
      wrong: scopedWrong.length,
      documents: documents.length,
    },
  };
}
