/**
 * 对话 API 客户端：会话 CRUD 及消息引用/附件解析。
 */

import { http } from './http';
import type { Citation } from './chat';

export interface ConversationItem {
  conversation_id: string;
  title: string;
  pinned: boolean;
  title_auto: boolean;
  created_at: number;
  updated_at: number;
  message_count: number;
  preview: string | null;
}

export interface MessageAttachment {
  type: 'image';
  media_id: string;
  url: string;
  filename: string;
  mime: string;
  size: number;
  ocr_text?: string;
}

export interface ConversationMessage {
  message_id: string;
  conversation_id: string;
  role: 'user' | 'assistant';
  msg_type: string;
  content: string;
  attachments: string | null;
  agent: string | null;
  citations: string | null;
  visualization_id: string | null;
  created_at: number;
}

export interface MessagePage {
  messages: ConversationMessage[];
  hasMore: boolean;
  nextCursor: string | null;
  total: number;
}

export interface ConversationDetail extends MessagePage {
  conversation: ConversationItem;
}

export interface ConversationList {
  conversations: ConversationItem[];
  total: number;
  hasMore: boolean;
}

/**
 * 分页搜索会话。
 * @param params 搜索词、条数和偏移。
 * @returns 会话页。
 */
export async function fetchConversations(
  params: { q?: string; limit?: number; offset?: number } = {},
): Promise<ConversationList> {
  const { data } = await http.get<ConversationList>('/api/conversations', {
    params: {
      q: params.q?.trim() || undefined,
      limit: params.limit ?? 50,
      offset: params.offset ?? 0,
    },
  });
  return data;
}

/**
 * 读取会话详情和最近消息。
 * @param id 会话 ID。
 * @param limit 消息条数。
 * @param before 可选分页游标。
 * @returns 会话、消息页和分页信息。
 */
export async function fetchConversation(
  id: string,
  limit = 30,
  before?: string | null,
): Promise<ConversationDetail> {
  const { data } = await http.get<ConversationDetail>(
    `/api/conversations/${encodeURIComponent(id)}`,
    { params: { limit, before: before || undefined } },
  );
  return data;
}

/**
 * 创建新会话。
 * @param title 可选标题。
 * @returns 新会话。
 */
export async function createConversation(title?: string): Promise<ConversationItem> {
  const { data } = await http.post<ConversationItem>('/api/conversations', title ? { title } : {});
  return data;
}

/**
 * 更新会话标题或置顶状态。
 * @param id 会话 ID。
 * @param patch 修改字段。
 * @returns 更新后的会话。
 */
export async function updateConversation(
  id: string,
  patch: { title?: string; pinned?: boolean },
): Promise<ConversationItem> {
  const { data } = await http.put<ConversationItem>(
    `/api/conversations/${encodeURIComponent(id)}`,
    patch,
  );
  return data;
}

/**
 * 删除会话。
 * @param id 会话 ID。
 */
export async function deleteConversation(id: string): Promise<void> {
  await http.delete(`/api/conversations/${encodeURIComponent(id)}`);
}

/**
 * 解析消息中的引用 JSON。
 * @param raw 持久化字符串。
 * @returns 引用数组；空值或损坏时返回 undefined。
 */
export function parseCitations(raw: string | null): Citation[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 ? (parsed as Citation[]) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 解析消息中的附件 JSON。
 * @param raw 持久化字符串。
 * @returns 附件数组；空值或损坏时返回 undefined。
 */
export function parseAttachments(raw: string | null): MessageAttachment[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    const items = parsed.filter(
      (item): item is MessageAttachment =>
        Boolean(item) &&
        item.type === 'image' &&
        typeof item.media_id === 'string' &&
        typeof item.url === 'string',
    );
    return items.length > 0 ? items : undefined;
  } catch {
    return undefined;
  }
}
