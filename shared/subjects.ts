/**
 * 学习计划共用学科口径：前端下拉、后端规范化都从这里取，避免两处硬编码。
 */

export const SUBJECT_OPTIONS = ['数学', '英语', '物理', '化学', '生物', '语文', '历史', '地理', '政治'] as const;

export type SubjectOption = (typeof SUBJECT_OPTIONS)[number];

/** 未指定/无法归因时的综合作用域标签。 */
export const ALL_SUBJECTS = '综合';
