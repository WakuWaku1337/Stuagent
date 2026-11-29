/**
 * MCP API 客户端：服务配置、测试、工具授权与确认。
 */

export type McpTransport = 'stdio' | 'http' | 'sse';
export type McpExposure = 'direct' | 'deferred' | 'codemode' | 'hidden';

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  enabled: boolean;
  side_effect: boolean;
  confirmed_at: number | null;
}

export interface McpServerView {
  server_id: string;
  name: string;
  transport: McpTransport;
  command: string | null;
  args: string[];
  url: string | null;
  env_keys: string[];
  header_keys: string[];
  enabled: boolean;
  exposure: McpExposure;
  status: 'unknown' | 'connected' | 'error' | 'disabled';
  last_error: string | null;
  tools: McpToolInfo[];
  created_at: number;
  updated_at: number;
}

export interface McpServerInput {
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  enabled?: boolean;
  exposure?: McpExposure;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.message ?? data?.error ?? `请求失败（${res.status}）`);
  return data as T;
}

/**
 * 读取 MCP 服务与工具授权状态。
 * @returns 服务列表。
 */
export function fetchMcpServers(): Promise<{ servers: McpServerView[] }> {
  return request('/api/mcp/servers');
}

/**
 * 创建 MCP 服务。
 * @param input 传输、命令/URL 和工具配置。
 * @returns 新服务。
 */
export function createMcpServer(input: McpServerInput): Promise<{ server: McpServerView }> {
  return request('/api/mcp/servers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

/**
 * 更新 MCP 服务配置。
 * @param id 服务 ID。
 * @param input 修改字段。
 * @returns 更新后的服务。
 */
export function updateMcpServer(
  id: string,
  input: Partial<McpServerInput>,
): Promise<{ server: McpServerView }> {
  return request(`/api/mcp/servers/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

/**
 * 删除 MCP 服务。
 * @param id 服务 ID。
 */
export function deleteMcpServer(id: string): Promise<{ deleted: string }> {
  return request(`/api/mcp/servers/${id}`, { method: 'DELETE' });
}

/**
 * 测试 MCP 服务连通性和工具发现。
 * @param id 服务 ID。
 * @returns 服务状态与延迟。
 */
export function testMcpServer(id: string): Promise<{ server: McpServerView; latency_ms: number }> {
  return request(`/api/mcp/servers/${id}/test`, { method: 'POST' });
}

/**
 * 开启或关闭单个 MCP 工具授权。
 * @param serverId 服务 ID。
 * @param toolName 工具名。
 * @param enabled 是否启用。
 */
export function toggleMcpTool(
  serverId: string,
  toolName: string,
  enabled: boolean,
): Promise<{ server: McpServerView }> {
  return request(`/api/mcp/servers/${serverId}/tools/${encodeURIComponent(toolName)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });
}

/**
 * 确认有副作用的 MCP 工具。
 * @param serverId 服务 ID。
 * @param toolName 工具名。
 */
export function confirmMcpTool(
  serverId: string,
  toolName: string,
): Promise<{ server: McpServerView }> {
  return request(`/api/mcp/servers/${serverId}/tools/${encodeURIComponent(toolName)}/confirm`, {
    method: 'POST',
  });
}
