/**
 * 可视化 API 客户端：列表、详情、创建、删除和生成。
 */

import type { VizDiagnostic } from '../../../shared/viz/types';

export type VisualizationType =
  | 'geometry3d'
  | 'function2d'
  | 'function3d'
  | 'conic'
  | 'molecule'
  | 'terrain'
  | 'biology'
  | 'physics'
  | 'diagram'
  | 'legacy-html';

export interface Visualization {
  visualization_id: string;
  type: VisualizationType;
  title: string;
  spec: Record<string, unknown>;
  source: string | null;
  created_at: number;
  schema_version?: number;
  input_text?: string | null;
  diagnostics?: VizDiagnostic[];
  kind?: 'preset' | 'generated' | 'legacy';
  html_url?: string;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.message ?? data?.error ?? `请求失败（${res.status}）`);
  return data as T;
}

/**
 * 列出当前学习者的可视化，可按类型过滤。
 * @param type 可选类型。
 * @returns 可视化列表。
 */
export function fetchVisualizations(type?: VisualizationType): Promise<{ visualizations: Visualization[] }> {
  return request(`/api/visualize${type ? `?type=${type}` : ''}`);
}

/**
 * 读取单条可视化。
 * @param id 可视化 ID。
 * @returns 可视化记录。
 */
export function fetchVisualization(id: string): Promise<{ visualization: Visualization }> {
  return request(`/api/visualize/${id}`);
}

/**
 * 保存一行可视化记录。
 * @param input 类型、标题和 spec。
 * @returns 新建记录。
 */
export function createVisualization(input: {
  type: VisualizationType;
  title: string;
  spec: Record<string, unknown>;
}): Promise<{ visualization: Visualization }> {
  return request('/api/visualize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

/**
 * 删除可视化记录。
 * @param id 可视化 ID。
 */
export function deleteVisualization(id: string): Promise<{ deleted: string }> {
  return request(`/api/visualize/${id}`, { method: 'DELETE' });
}

/**
 * 按题目生成或匹配可视化。
 * @param input 题目与可选学科。
 * @returns 可视化结果及来源（modeled/preset/none）。
 */
export function generateVisualization(input: {
  question: string;
  subject?: string;
}): Promise<{ visualization: Visualization | null; matched: 'modeled' | 'preset' | 'none'; basis?: string }> {
  return request('/api/visualize/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}
