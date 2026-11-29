/**
 * 测试辅助：启动最小 MCP 服务，验证 stdio/HTTP 工具发现和调用。
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({ name: 'mock-mcp', version: '1.0.0' });

server.registerTool(
  'echo',
  {
    description: 'Echo the provided text',
    inputSchema: { text: z.string() },
  },
  async ({ text }) => ({
    content: [{ type: 'text', text: `echo:${text}` }],
  }),
);

server.registerTool(
  'sum',
  {
    description: 'Add two numbers',
    inputSchema: { a: z.number(), b: z.number() },
  },
  async ({ a, b }) => ({
    content: [{ type: 'text', text: String(a + b) }],
  }),
);

server.registerTool(
  'env',
  {
    description: 'Read an environment variable from the MCP child process',
    inputSchema: { name: z.string() },
    annotations: { readOnlyHint: true },
  },
  async ({ name }) => ({
    content: [{ type: 'text', text: `${name}=${process.env[name] ?? '<unset>'}` }],
  }),
);

await server.connect(new StdioServerTransport());
