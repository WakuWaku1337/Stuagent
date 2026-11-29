/**
 * 语音 HTTP 路由：ASR 状态检查、音频转写和 TTS 合成。
 */

import { Hono, type Context } from 'hono';
import {
  ASR_MODEL_NAME,
  VoiceError,
  asrModelReady,
  transcribeWav,
} from '../voice/asr.ts';
import { TTS_DEFAULT_VOLUME } from '../config.ts';

const voice = new Hono();

function voiceErrorResponse(c: Context, error: unknown) {
  if (error instanceof VoiceError) {
    return c.json({ code: error.code, error: error.message, message: error.message }, error.status as 400);
  }
  const message = error instanceof Error ? error.message : String(error);
  return c.json({ code: 'VOICE_ERROR', error: message, message }, 500);
}

// ASR 状态与音频转写。
voice.get('/asr', (c) =>
  c.json({
    ready: asrModelReady(),
    model: ASR_MODEL_NAME,
    hint: asrModelReady() ? null : '在 server 目录运行 npm run asr:model 下载语音模型',
  }),
);

voice.post('/asr', async (c) => {
  let body: Record<string, unknown>;
  try {
    body = await c.req.parseBody({ all: true });
  } catch {
    return c.json({ code: 'PARSE_FAILED', error: '无法解析上传表单' }, 422);
  }
  const raw = body.audio;
  const file = raw instanceof File ? raw : Array.isArray(raw) ? raw.find((item) => item instanceof File) : undefined;
  if (!(file instanceof File)) return c.json({ code: 'AUDIO_EMPTY', error: '缺少 audio 字段' }, 400);
  if (file.size === 0) return c.json({ code: 'AUDIO_EMPTY', error: '音频为空' }, 400);
  if (file.size > 10 * 1024 * 1024) {
    return c.json({ code: 'AUDIO_TOO_LARGE', error: '音频不能超过 10MB' }, 413);
  }
  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    return c.json(await transcribeWav(buffer));
  } catch (error) {
    return voiceErrorResponse(c, error);
  }
});

function ttsMode(): 'server' | 'browser' {
  return process.env.TTS_BASE_URL?.trim() && process.env.TTS_MODEL?.trim() ? 'server' : 'browser';
}

// TTS 服务端合成；不可用时返回 browser 模式提示。
voice.get('/tts', (c) =>
  c.json({
    mode: ttsMode(),
    volume: TTS_DEFAULT_VOLUME,
    note:
      ttsMode() === 'server'
        ? '使用服务端 TTS（OpenAI 兼容 /audio/speech）；volume 为客户端应用参数，服务端不改音频'
        : '使用浏览器 speechSynthesis（系统语音，音色与语速可调）；volume 由浏览器应用',
  }),
);

voice.post('/tts', async (c) => {
  const body = await c.req.json<{ text?: string; rate?: number; volume?: number }>().catch(() => null);
  const text = body?.text?.trim();
  if (!text) return c.json({ error: 'text 不能为空', message: 'text 不能为空' }, 400);
  if (text.length > 5000) {
    return c.json({ error: '朗读文本不能超过 5000 字', message: '朗读文本不能超过 5000 字' }, 400);
  }
  // C02：volume 只做范围校验与回显，不送入 /audio/speech（OpenAI 兼容接口无标准音量参数）。
  // 实际音量由浏览器 Audio.volume / SpeechSynthesisUtterance.volume 应用；非浏览器客户端自行应用。
  const volume = Math.min(1, Math.max(0, Number(body?.volume ?? TTS_DEFAULT_VOLUME) || 0));

  if (ttsMode() === 'browser') {
    return c.json({
      mode: 'browser',
      reason: '未配置服务端 TTS，使用浏览器语音合成',
      volume,
    });
  }

  const base = process.env.TTS_BASE_URL!.trim().replace(/\/+$/, '');
  const model = process.env.TTS_MODEL!.trim();
  const apiKey = process.env.TTS_API_KEY || process.env.LLM_API_KEY || '';
  const voiceName = process.env.TTS_VOICE?.trim() || 'alloy';
  const rate = Math.min(2, Math.max(0.5, Number(body?.rate) || 1));
  try {
    const response = await fetch(`${base}/audio/speech`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({ model, input: text, voice: voiceName, speed: rate }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 200);
      return c.json(
        {
          mode: 'browser',
          error: `服务端 TTS 失败（${response.status}）${detail ? `：${detail}` : ''}`,
          message: `服务端 TTS 失败（${response.status}）${detail ? `：${detail}` : ''}`,
          volume,
        },
        502,
      );
    }
    const audio = Buffer.from(await response.arrayBuffer());
    if (audio.length === 0) {
      return c.json({ mode: 'browser', error: '服务端 TTS 返回空音频', message: '服务端 TTS 返回空音频', volume }, 502);
    }
    return c.body(audio, 200, {
      'Content-Type': response.headers.get('content-type') || 'audio/mpeg',
      'Cache-Control': 'no-store',
      'X-TTS-Mode': 'server',
      'X-TTS-Volume': String(volume),
    });
  } catch (error) {
    const message = `服务端 TTS 请求失败：${error instanceof Error ? error.message : String(error)}`;
    return c.json(
      {
        mode: 'browser',
        error: message,
        message,
        volume,
      },
      502,
    );
  }
});

export default voice;
