/**
 * 回归：带区间记号 (-2,-1] 的完整回答不能被误判为截断并自动续写。
 */
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let failures = 0;
function report(ok: boolean, name: string, detail = ''): void {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
}

const answer = [
  '## 结论',
  '',
  '第（3）问的范围是 $m\\in(-2,-1]$，完整解答如下。',
  '',
  '先由周期得到 $\\omega=2$，再代入条件得到 $\\varphi=-\\dfrac{\\pi}{6}$。',
  '',
  '继续分析单调性与零点个数，水平线 $y=c$ 与曲线交点的个数由值域决定。',
  ' '.repeat(1),
  '步骤说明：'.repeat(80),
  '以上步骤已经完整结束。',
].join('');

let requests = 0;
const mock = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
  });
  req.on('end', () => {
    const url = req.url ?? '';
    if (req.method === 'POST' && url.includes('/chat/completions')) {
      requests += 1;
      const base = {
        id: `chatcmpl-${requests}`,
        object: 'chat.completion.chunk',
        created: Math.floor(Date.now() / 1000),
        model: 'test-model',
      };
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(
        `data: ${JSON.stringify({
          ...base,
          choices: [{ index: 0, delta: { role: 'assistant', content: answer }, finish_reason: null }],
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
    if (req.method === 'GET' && url.includes('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'test-model', object: 'model' }] }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `unexpected ${req.method} ${url} ${body.slice(0, 80)}` } }));
  });
});

await new Promise<void>((resolve) => mock.listen(0, '127.0.0.1', resolve));
const address = mock.address();
if (!address || typeof address === 'string') throw new Error('mock listen failed');

const dataDir = await mkdtemp(join(tmpdir(), 'edupi-regenerate-'));
process.env.EDU_DATA_DIR = dataDir;
process.env.LLM_BASE_URL = `http://127.0.0.1:${address.port}/v1`;
process.env.LLM_API_KEY = 'env-key';
process.env.LLM_MODEL = 'test-model';
process.env.LLM_VISION = '0';
process.env.EDUPI_SETTINGS_SECRET = 'regenerate-test-secret';
process.env.PI_OFFLINE = '1';
process.env.AGENT_MAX_CONCURRENT = '10';
process.env.AGENT_MAX_CONCURRENT_PER_USER = '10';
process.env.AGENT_QUEUE_WAIT_MS = '1000';

const { db } = await import('../src/store.ts');
const { chat, resetPiRuntime } = await import('../src/pi.ts');

try {
  resetPiRuntime();
  const events: string[] = [];
  const text = await chat('conv-regenerate', '讲解这道题', (event) => events.push(event.type), undefined, 'tutor', {
    history: [],
  });
  report(text.includes('(-2,-1]'), 'answer keeps interval notation');
  report(requests === 1, 'complete interval answer is not auto-continued', `requests=${requests}`);
  report(!events.includes('continuation'), 'no continuation event for complete answer');
  report(events.includes('done'), 'done event emitted');

  console.log(failures === 0 ? 'ALL PASS' : `---\n${failures} FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
} finally {
  resetPiRuntime();
  db.close();
  await new Promise<void>((resolve) => mock.close(() => resolve()));
  await rm(dataDir, { recursive: true, force: true });
}
