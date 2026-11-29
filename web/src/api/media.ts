/**
 * 媒体 API 客户端：图片上传及返回附件信息。
 */

import { http } from './http';
import type { MessageAttachment } from './conversations';

/**
 * 上传聊天图片。
 * @param file 已预处理的图片。
 * @returns 服务端附件信息。
 */
export async function uploadImage(file: File): Promise<MessageAttachment> {
  const form = new FormData();
  form.append('file', file);
  const { data } = await http.post<MessageAttachment>('/api/media/upload', form, {
    timeout: 30_000,
  });
  return data;
}
