/**
 * 番茄钟 HTTP 路由：状态、开始、暂停、继续、到点结算与跳过。
 */

import { Hono, type Context } from 'hono';
import {
  FocusError,
  completeFocus,
  getFocusState,
  getFocusStats,
  pauseFocus,
  resumeFocus,
  skipFocus,
  startFocus,
  takeoverFocus,
  updateFocusSettings,
} from '../learning/focus.ts';

const focus = new Hono();

const ERROR_STATUS = new Set([400, 404, 409, 422]);
const CLIENT_HEADER = 'x-focus-client';

/**
 * 浏览器实例 ID 优先读请求头，兼容状态接口的 query。
 */
function clientId(c: Context): string | undefined {
  return c.req.header(CLIENT_HEADER) ?? c.req.query('clientId');
}

/**
 * 把领域错误映射成统一的 JSON 响应。
 */
function errorResponse(c: Context, error: unknown) {
  if (error instanceof FocusError) {
    const status = ERROR_STATUS.has(error.status) ? (error.status as 400 | 404 | 409 | 422) : 400;
    return c.json({ code: error.code, message: error.message }, status);
  }
  return c.json(
    { code: 'FOCUS_ERROR', message: error instanceof Error ? error.message : String(error) },
    500,
  );
}

focus.get('/state', (c) => {
  const clientId = c.req.query('clientId');
  return c.json(getFocusState(clientId));
});

focus.get('/stats', (c) => {
  try {
    return c.json(
      getFocusStats({
        planId: c.req.query('planId'),
        taskId: c.req.query('taskId'),
        subject: c.req.query('subject'),
      }),
    );
  } catch (error) {
    return errorResponse(c, error);
  }
});

focus.post('/start', async (c) => {
  const body = await c.req
    .json<{
      phase?: 'focus' | 'short_break' | 'long_break';
      minutes?: number;
      clientId?: string;
      localDate?: string;
      planId?: string;
      taskId?: string;
    }>()
    .catch(() => null);
  if (!body) return c.json({ code: 'INVALID_BODY', message: '请求体必须是 JSON' }, 400);
  try {
    const session = startFocus({ ...body, clientId: body.clientId || clientId(c) });
    return c.json({ session, serverNow: Date.now() }, 201);
  } catch (error) {
    return errorResponse(c, error);
  }
});

focus.put('/settings', async (c) => {
  const body = await c.req
    .json<{ focusMinutes?: number; autoStartBreak?: boolean; autoStartNext?: boolean; soundEnabled?: boolean }>()
    .catch(() => null);
  if (!body) return c.json({ code: 'INVALID_BODY', message: '请求体必须是 JSON' }, 400);
  try {
    return c.json({ settings: updateFocusSettings(body), serverNow: Date.now() });
  } catch (error) {
    return errorResponse(c, error);
  }
});

focus.post('/:id/pause', (c) => {
  try {
    const session = pauseFocus(c.req.param('id'), clientId(c));
    return c.json({ session, serverNow: Date.now() });
  } catch (error) {
    return errorResponse(c, error);
  }
});

focus.post('/:id/resume', (c) => {
  try {
    const session = resumeFocus(c.req.param('id'), clientId(c));
    return c.json({ session, serverNow: Date.now() });
  } catch (error) {
    return errorResponse(c, error);
  }
});

focus.post('/:id/takeover', (c) => {
  try {
    const session = takeoverFocus(c.req.param('id'), clientId(c));
    return c.json({ session, serverNow: Date.now() });
  } catch (error) {
    return errorResponse(c, error);
  }
});

focus.post('/:id/complete', (c) => {
  try {
    const session = completeFocus(c.req.param('id'), clientId(c));
    return c.json({ session, serverNow: Date.now() });
  } catch (error) {
    return errorResponse(c, error);
  }
});

focus.post('/:id/skip', (c) => {
  try {
    const session = skipFocus(c.req.param('id'), clientId(c));
    return c.json({ session, serverNow: Date.now() });
  } catch (error) {
    return errorResponse(c, error);
  }
});

export default focus;
