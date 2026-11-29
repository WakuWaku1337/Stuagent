/**
 * Agent 角色注册表：集中定义 Tutor、Quizzer、Analyst、Solver 的展示信息、工作区目录和提示词入口。
 */

export type AgentId = 'tutor' | 'quizzer' | 'analyst' | 'solver';

export interface AgentMeta {
  id: AgentId;
  name: string;
  description: string;
  tools: string[];
}

export const AGENTS: Record<AgentId, AgentMeta> = {
  tutor: {
    id: 'tutor',
    name: 'Tutor 主讲',
    description: '启发式讲解、日常答疑、概念梳理（默认入口）',
    tools: ['knowledge_search', 'memory_write', 'memory_recall', 'wrongbook_add', 'plan_make', 'visualize_generate', 'mcp__*'],
  },
  quizzer: {
    id: 'quizzer',
    name: 'Quizzer 出题',
    description: '按知识点出题、组卷、校准难度、记录作答',
    tools: ['quiz_generate', 'mastery_update', 'mastery_report', 'knowledge_search', 'mcp__*'],
  },
  analyst: {
    id: 'analyst',
    name: 'Analyst 诊断',
    description: '掌握度分析、薄弱点诊断、考试复盘与趋势对比',
    tools: ['mastery_report', 'wrongbook_due', 'knowledge_search', 'exam_analyze', 'exam_compare', 'plan_make', 'mcp__*'],
  },
  solver: {
    id: 'solver',
    name: 'Solver 解题',
    description: '复杂题分步推理、验算、拍照题讲解',
    tools: ['knowledge_search', 'visualize_generate', 'mcp__*'],
  },
};

export const AGENT_IDS = Object.keys(AGENTS) as AgentId[];

/**
 * 判断未知值是否为已注册的 Agent ID。
 * @param value 待检查值。
 * @returns 类型守卫结果。
 */
export function isAgentId(value: unknown): value is AgentId {
  return typeof value === 'string' && AGENT_IDS.includes(value as AgentId);
}
