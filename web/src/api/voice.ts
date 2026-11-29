/**
 * 语音 API 客户端：ASR 状态、音频转写和 TTS 合成。
 */

import { http } from './http';

export interface AsrStatus {
  ready: boolean;
  model?: string;
  hint?: string | null;
}

export interface SpeechResult {
  mode: 'browser' | 'server';
  audioUrl?: string;
  reason?: string;
  volume?: number;
}

/**
 * 检查本地 ASR 模型是否就绪。
 * @returns 状态与提示。
 */
export async function asrStatus(): Promise<AsrStatus> {
  const { data } = await http.get<AsrStatus>('/api/asr', { timeout: 8000 });
  return data;
}

/**
 * 上传 WAV 并转写为文字。
 * @param audio 16k 单声道 WAV。
 * @returns 识别文本。
 */
export async function transcribeAudio(audio: Blob): Promise<string> {
  const form = new FormData();
  form.append('audio', audio, 'voice.wav');
  const { data } = await http.post<{ text?: string }>('/api/asr', form, { timeout: 120_000 });
  const text = data?.text?.trim();
  if (!text) throw new Error('没有识别到语音，请重试');
  return text;
}

/**
 * 请求 TTS；服务端返回音频时生成 Blob URL，否则提示前端使用浏览器合成。
 * @param text 朗读文本。
 * @param rate 语速。
 * @param volume 音量。
 * @returns 合成模式及可选音频 URL。
 */
export async function synthesizeSpeech(
  text: string,
  rate: number,
  volume = 1,
): Promise<SpeechResult> {
  const res = await fetch('/api/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, rate, volume }),
  });
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    const data = (await res.json().catch(() => null)) as
      | { mode?: string; reason?: string; error?: string; message?: string; volume?: number }
      | null;
    if (!res.ok) throw new Error(data?.error ?? data?.message ?? `语音合成失败（${res.status}）`);
    return {
      mode: data?.mode === 'server' ? 'server' : 'browser',
      reason: data?.reason,
      volume: data?.volume,
    };
  }
  if (!res.ok) throw new Error(`语音合成失败（${res.status}）`);
  const blob = await res.blob();
  return { mode: 'server', audioUrl: URL.createObjectURL(blob) };
}
