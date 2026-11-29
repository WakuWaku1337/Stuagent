/**
 * 视觉模型调用封装：把图片和提示词发送给模型，并解析结构化 JSON 结果。
 */

import { callLlm, parseJson } from './llm.ts';

interface VisionOptions {
  scenario?: string;
  subject?: string;
}

/** 多模态识别：图片整卷 → 模型 JSON 输出 */
export async function chatVisionJson<T>(
  dataUrl: string,
  instruction: string,
  options: VisionOptions = {},
): Promise<T> {
  const result = await callLlm({
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: instruction },
          { type: 'image_url', image_url: { url: dataUrl } },
        ],
      },
    ],
    scenario: options.scenario ?? 'vision',
    subject: options.subject,
    json: true,
  });
  return parseJson<T>(result.text);
}