/**
 * HTTP 级用户自带模型验收：真实认证 + 真实 /api/me 路由 + mock 上游。
 *
 * 覆盖：
 * 1. 新账号未配置聊天返回 409，且不触达上游
 * 2. A/B 各自保存 Key 与模型，Key 掩码、列表互不可见
 * 3. 管理端账号列表只看到布尔状态，平台 Key 列表不泄漏用户 Key
 * 4. A/B 聊天时 mock 上游分别收到各自 Authorization
 * 5. 普通用户访问 /api/settings/* 仍 403
 * 6. 测试连接限流与非法 Base URL 拒绝
 *
 * 必须在临时目录运行；脚本自己创建 EDU_DATA_DIR，不碰真实库。
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

interface UpstreamRequest {
  path: string;
  authorization: string;
  model: string;
  stream: boolean;
}

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const secret = 'http-user-model-test-secret';
const dataDir = await mkdtemp(join(tmpdir(), 'edupi-user-model-http-'));
const upstream: UpstreamRequest[] = [];

let failures = 0;
function report(ok: boolean, name: string, detail = ''): void {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
}

const mock = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
  });
  req.on('end', () => {
    const path = req.url ?? '';
    if (req.method === 'GET' && path.includes('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'deepseek-chat', object: 'model' }] }));
      return;
    }
    if (req.method === 'POST' && path.includes('/chat/completions')) {
      let payload: { model?: string; stream?: boolean } = {};
      try {
        payload = JSON.parse(body) as { model?: string; stream?: boolean };
      } catch {
        // 非 JSON 直接按非流式处理
      }
      const stream = Boolean(payload.stream);
      upstream.push({
        path,
        authorization: String(req.headers.authorization ?? ''),
        model: payload.model ?? '',
        stream,
      });
      const id = `chatcmpl-${upstream.length}`;
      const base = {
        id,
        object: stream ? 'chat.completion.chunk' : 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: payload.model ?? 'deepseek-chat',
      };
      if (stream) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(
          `data: ${JSON.stringify({
            ...base,
            choices: [{ index: 0, delta: { role: 'assistant', content: '收到。' }, finish_reason: null }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            ...base,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ...base,
          choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `unexpected ${req.method} ${path}` } }));
  });
});

await new Promise<void>((resolve) => mock.listen(0, '127.0.0.1', resolve));
const address = mock.address();
if (!address || typeof address === 'string') throw new Error('mock listen failed');
const mockBaseUrl = `http://127.0.0.1:${address.port}/v1`;
const port = 4700 + Math.floor(Math.random() * 250);
const baseUrl = `http://127.0.0.1:${port}`;

const child = spawn(process.execPath, ['--import', 'jiti/register', join(repoRoot, 'server', 'src', 'index.ts')], {
  cwd: repoRoot,
  env: {
    ...process.env,
    EDU_DATA_DIR: dataDir,
    PORT: String(port),
    NODE_ENV: 'test',
    AUTH_ENABLED: '1',
    AUTH_BOOTSTRAP: '1',
    BOOTSTRAP_LOCAL_ONLY: '0',
    REGISTRATION_OPEN: '1',
    CSRF_ENABLED: '1',
    COOKIE_SECURE: '0',
    TRUST_PROXY: '0',
    EDUPI_SETTINGS_SECRET: secret,
    USER_MODEL_AUTONOMY: '1',
    PLATFORM_LLM_FALLBACK: '0',
    ALLOW_CUSTOM_BASE_URL: '1',
    ALLOW_LOCAL_MODEL: '1',
    ALLOWED_MODEL_HOSTS: '',
    USER_MODEL_TEST_PER_MIN: '10',
    AGENT_RUNTIME_MAX: '10',
    AGENT_RUNTIME_TTL_MIN: '30',
    AGENT_SESSION_PER_USER: '5',
    AGENT_MAX_CONCURRENT: '4',
    AGENT_MAX_CONCURRENT_PER_USER: '2',
    MAINTENANCE_INTERVAL_HOURS: '0',
    PI_OFFLINE: '1',
    LLM_BASE_URL: '',
    LLM_API_KEY: '',
    LLM_MODEL: '',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let childLog = '';
child.stdout?.on('data', (chunk) => {
  childLog += chunk;
});
child.stderr?.on('data', (chunk) => {
  childLog += chunk;
});

function cookieFrom(response: Response): string {
  const raw = response.headers.getSetCookie?.()[0] ?? response.headers.get('set-cookie') ?? '';
  return raw.split(';')[0];
}

interface ApiResult {
  status: number;
  body: any;
  cookie: string;
}

async function api(
  path: string,
  init: { method?: string; body?: unknown; cookie?: string } = {},
): Promise<ApiResult> {
  const headers = new Headers();
  headers.set('Origin', baseUrl);
  if (init.cookie) headers.set('cookie', init.cookie);
  if (init.body !== undefined) headers.set('content-type', 'application/json');
  const response = await fetch(`${baseUrl}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await response.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body, cookie: cookieFrom(response) };
}

async function waitForHealth(): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {
      // server not ready yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`server did not become healthy\n${childLog}`);
}

async function register(username: string, displayName: string): Promise<ApiResult> {
  const response = await api('/api/auth/register', {
    method: 'POST',
    body: { username, password: 'student12345', displayName },
  });
  assert.equal(response.status, 201, `register ${username}`);
  assert.ok(response.cookie, `register cookie ${username}`);
  return response;
}

async function createConversation(cookie: string): Promise<string> {
  const response = await api('/api/conversations', { method: 'POST', body: {}, cookie });
  assert.equal(response.status, 201, 'conversation creation');
  const id = response.body?.conversation_id;
  assert.ok(id, 'conversation id');
  return id as string;
}

async function chat(cookie: string, text: string): Promise<ApiResult> {
  const conversationId = await createConversation(cookie);
  return api('/api/chat', {
    method: 'POST',
    cookie,
    body: { message: text, conversationId, stream: false },
  });
}

async function configureAccount(cookie: string, apiKey: string): Promise<string> {
  const model = await api('/api/me/model', {
    method: 'PUT',
    cookie,
    body: {
      provider: 'deepseek',
      model: 'deepseek-chat',
      baseUrl: mockBaseUrl,
      contextLength: 131072,
    },
  });
  assert.equal(model.status, 200, 'save model');
  const key = await api('/api/me/keys', {
    method: 'PUT',
    cookie,
    body: {
      action: 'save',
      provider: 'deepseek',
      label: '验收 Key',
      apiKey,
      model: 'deepseek-chat',
      baseUrl: mockBaseUrl,
    },
  });
  assert.equal(key.status, 200, 'save key');
  const keyId = key.body?.key?.key_id;
  assert.ok(keyId, 'saved key id');
  return keyId as string;
}

try {
  await waitForHealth();

  const admin = await register('http_admin', 'HTTP 管理员');
  const userB = await register('http_user_b', 'HTTP 用户 B');
  const adminCookie = admin.cookie;
  const bCookie = userB.cookie;

  // 1) 未配置账号聊天 409，上游 0 次
  const beforeUnconfigured = upstream.length;
  const noConfig = await chat(bCookie, '没有配置时不应该发出去');
  report(noConfig.status === 409 && noConfig.body?.code === 'MODEL_NOT_CONFIGURED', 'unconfigured chat returns 409', `status=${noConfig.status} code=${noConfig.body?.code ?? ''}`);
  report(upstream.length === beforeUnconfigured, 'unconfigured chat does not call upstream', `calls=${upstream.length - beforeUnconfigured}`);

  // 2) 管理端只看到布尔状态，平台 Key 列表不泄漏
  const users = await api('/api/admin/users', { cookie: adminCookie });
  const bRow = users.body?.users?.find((item: { username: string }) => item.username === 'http_user_b');
  report(users.status === 200 && bRow?.model_configured === false, 'admin sees user unconfigured as boolean');
  const platformKeys = await api('/api/settings/keys?provider=deepseek', { cookie: adminCookie });
  report(
    platformKeys.status === 200 && !(platformKeys.body?.keys ?? []).some((item: { key_id: string }) => String(item.key_id).includes('http_user_b')),
    'platform key list has no user key',
  );

  // 3) 普通用户不能访问管理端设置
  const bSettings = await api('/api/settings/keys?provider=deepseek', { cookie: bCookie });
  report(bSettings.status === 403, 'normal user settings endpoint returns 403', `status=${bSettings.status}`);

  // 4) A/B 各自配置
  const aKeyId = await configureAccount(adminCookie, 'sk-AAAA-http-12345678');
  const bKeyId = await configureAccount(bCookie, 'sk-BBBB-http-87654321');
  report(aKeyId !== bKeyId, 'A/B save different keys');

  const aKeys = await api('/api/me/keys?provider=deepseek', { cookie: adminCookie });
  const bKeys = await api('/api/me/keys?provider=deepseek', { cookie: bCookie });
  const aMasked = aKeys.body?.keys?.[0]?.masked ?? '';
  const bMasked = bKeys.body?.keys?.[0]?.masked ?? '';
  report(aKeys.status === 200 && aKeys.body?.keys?.length === 1, 'A key list has one key');
  report(bKeys.status === 200 && bKeys.body?.keys?.length === 1, 'B key list has one key');
  report(!aMasked.includes('sk-AAAA-http-12345678') && aMasked.length > 0, 'A key is masked');
  report(!bMasked.includes('sk-BBBB-http-87654321') && bMasked.length > 0, 'B key is masked');
  report(
    !(bKeys.body?.keys ?? []).some((item: { key_id: string }) => item.key_id === aKeyId),
    'B list does not contain A key id',
  );

  // 5) A/B 聊天 Authorization 各自正确
  const beforeA = upstream.filter((item) => item.stream).length;
  const aChat = await chat(adminCookie, 'A 的账号问题');
  const aCalls = upstream.filter((item) => item.stream).slice(beforeA);
  report(aChat.status === 200, 'A chat succeeds', `status=${aChat.status}`);
  report(
    aCalls.length > 0 && aCalls.every((item) => item.authorization === 'Bearer sk-AAAA-http-12345678'),
    'A chat uses A key',
    aCalls.map((item) => item.authorization).join(','),
  );

  const beforeB = upstream.filter((item) => item.stream).length;
  const bChat = await chat(bCookie, 'B 的账号问题');
  const bCalls = upstream.filter((item) => item.stream).slice(beforeB);
  report(bChat.status === 200, 'B chat succeeds', `status=${bChat.status}`);
  report(
    bCalls.length > 0 && bCalls.every((item) => item.authorization === 'Bearer sk-BBBB-http-87654321'),
    'B chat uses B key',
    bCalls.map((item) => item.authorization).join(','),
  );

  // 6) 管理端列表变为已配置
  const usersAfter = await api('/api/admin/users', { cookie: adminCookie });
  const bAfter = usersAfter.body?.users?.find((item: { username: string }) => item.username === 'http_user_b');
  report(usersAfter.status === 200 && bAfter?.model_configured === true, 'admin sees user configured after save');

  // 7) 非法 Base URL 400
  const unsafe = await api('/api/me/model/test', {
    method: 'POST',
    cookie: bCookie,
    body: {
      provider: 'deepseek',
      model: 'deepseek-chat',
      baseUrl: 'file:///etc/passwd',
      apiKey: 'sk-BBBB-http-87654321',
    },
  });
  report(unsafe.status === 400 && unsafe.body?.code === 'UNSAFE_BASE_URL', 'file base URL rejected', `status=${unsafe.status} code=${unsafe.body?.code ?? ''}`);

  // 8) 测试连接限流：第 11 次 429（server 设置 USER_MODEL_TEST_PER_MIN=10）
  // 单独账号，避免前面的非法 Base URL 测试占用额度。
  const userC = await register('http_user_c', 'HTTP 用户 C');
  let limitedStatus = 0;
  let limitedCode = '';
  for (let i = 0; i < 11; i += 1) {
    const result = await api('/api/me/model/test', {
      method: 'POST',
      cookie: userC.cookie,
      body: {
        provider: 'deepseek',
        model: 'deepseek-chat',
        baseUrl: mockBaseUrl,
        apiKey: 'sk-CCCC-http-00000000',
      },
    });
    limitedStatus = result.status;
    limitedCode = result.body?.code ?? '';
    if (i < 10) report(result.status === 200, `test connection ${i + 1}`);
  }
  report(limitedStatus === 429 && limitedCode === 'RATE_LIMITED', '11th model test returns 429', `status=${limitedStatus} code=${limitedCode}`);

  console.log(failures === 0 ? 'ALL PASS' : `---\n${failures} FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
} finally {
  await new Promise<void>((resolve) => {
    if (child.exitCode !== null) {
      resolve();
      return;
    }
    child.once('exit', () => resolve());
    child.kill('SIGTERM');
    setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 3_000).unref();
  });
  await new Promise<void>((resolve) => mock.close(() => resolve()));
  await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
