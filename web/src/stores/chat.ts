/**
 * 聊天状态仓库：管理消息、流式状态、待上传图片、本地缓存和发送/续写流程。
 */

import { defineStore } from 'pinia';
import { ref } from 'vue';
import { streamChatIn, type Citation } from '../api/chat';
import { uploadImage } from '../api/media';
import {
  deleteConversation as apiDeleteConversation,
  fetchConversation,
  fetchConversations,
  parseAttachments,
  parseCitations,
  updateConversation as apiUpdateConversation,
  type ConversationItem,
  type ConversationMessage,
  type MessageAttachment,
} from '../api/conversations';
import { prepareImage } from '../utils/image';

export interface ChatMessage {
  message_id?: string;
  role: 'user' | 'assistant';
  content: string;
  citations?: Citation[];
  agent?: string;
  attachments?: MessageAttachment[];
  created_at?: number;
  incomplete?: boolean;
  thinking?: boolean;
  visualization?: import('../api/visualize').Visualization;
  visualization_id?: string | null;
}

export interface PendingImage {
  id: string;
  previewUrl: string;
  name: string;
  uploading: boolean;
  media?: MessageAttachment;
}

interface RecentCacheEntry {
  savedAt: number;
  messages: ChatMessage[];
}

const LIST_CACHE_KEY = 'edupi.chat.conversations.v1';
const RECENT_CACHE_KEY = 'edupi.chat.recent.v1';
const RECENT_LIMIT = 5;
const CACHE_TTL = 12 * 60 * 60 * 1000;

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 配额或隐私模式下忽略缓存失败
  }
}

function readRecent(): Record<string, RecentCacheEntry> {
  const raw = readJson<Record<string, RecentCacheEntry>>(RECENT_CACHE_KEY);
  if (!raw || typeof raw !== 'object') return {};
  const now = Date.now();
  const valid: Record<string, RecentCacheEntry> = {};
  for (const [id, entry] of Object.entries(raw)) {
    if (entry && Array.isArray(entry.messages) && now - entry.savedAt < CACHE_TTL) valid[id] = entry;
  }
  return valid;
}

function writeRecent(cache: Record<string, RecentCacheEntry>): void {
  const entries = Object.entries(cache)
    .sort(([, a], [, b]) => b.savedAt - a.savedAt)
    .slice(0, RECENT_LIMIT);
  writeJson(RECENT_CACHE_KEY, Object.fromEntries(entries));
}

function fromStored(message: ConversationMessage): ChatMessage {
  return {
    message_id: message.message_id,
    role: message.role,
    content: message.content,
    agent: message.agent ?? undefined,
    citations: parseCitations(message.citations),
    attachments: parseAttachments(message.attachments),
    visualization_id: message.visualization_id ?? null,
    created_at: message.created_at,
  };
}

function localId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function errText(error: unknown): string {
  const detail = error as {
    response?: { data?: { error?: string; message?: string } };
    message?: string;
  };
  return (
    detail.response?.data?.error ??
    detail.response?.data?.message ??
    (error instanceof Error ? error.message : String(error))
  );
}

export const useChatStore = defineStore('chat', () => {
  const messages = ref<ChatMessage[]>([]);
  const conversations = ref<ConversationItem[]>([]);
  const conversationId = ref('');
  const conversationTitle = ref('');
  const search = ref('');
  const loadingList = ref(false);
  const loadingMessages = ref(false);
  const loadingOlder = ref(false);
  const hasMore = ref(false);
  const nextCursor = ref<string | null>(null);
  const total = ref(0);
  const streaming = ref(false);
  const error = ref('');
  const listError = ref('');
  const pendingImages = ref<PendingImage[]>([]);

  let controller: AbortController | null = null;
  let listToken = 0;
  let openToken = 0;

  function sortConversations() {
    conversations.value = [...conversations.value].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (b.updated_at !== a.updated_at) return b.updated_at - a.updated_at;
      return b.created_at - a.created_at;
    });
  }

  function mergeConversation(item: ConversationItem) {
    const index = conversations.value.findIndex((c) => c.conversation_id === item.conversation_id);
    if (index >= 0) conversations.value[index] = { ...conversations.value[index], ...item };
    else conversations.value.push(item);
    sortConversations();
    writeJson(LIST_CACHE_KEY, conversations.value);
  }

  function cacheRecent(id: string, items: ChatMessage[]) {
    if (!items.length) return;
    const cache = readRecent();
    cache[id] = { savedAt: Date.now(), messages: items.slice(-40) };
    writeRecent(cache);
  }

  function hydrate() {
    if (conversations.value.length > 0) return;
    const cached = readJson<ConversationItem[]>(LIST_CACHE_KEY);
    if (Array.isArray(cached)) conversations.value = cached;
  }

  function removeImage(id: string) {
    const item = pendingImages.value.find((image) => image.id === id);
    if (item) URL.revokeObjectURL(item.previewUrl);
    pendingImages.value = pendingImages.value.filter((image) => image.id !== id);
  }

  function clearPendingImages() {
    for (const item of pendingImages.value) URL.revokeObjectURL(item.previewUrl);
    pendingImages.value = [];
  }

  /**
   * 预处理并上传最多 4 张图片；单张失败会移除占位并继续处理其余图片。
   * @param files 用户选择的文件。
   * @returns 可展示的错误消息数组。
   */
  async function addImages(files: File[]): Promise<string[]> {
    const errors: string[] = [];
    const room = 4 - pendingImages.value.length;
    if (room <= 0) return ['一次最多添加 4 张图片'];
    if (files.length > room) errors.push(`最多添加 4 张图片，已取前 ${room} 张`);
    for (const file of files.slice(0, room)) {
      let item: PendingImage | null = null;
      try {
        const prepared = await prepareImage(file);
        item = {
          id: localId(),
          previewUrl: prepared.previewUrl,
          name: file.name,
          uploading: true,
        };
        pendingImages.value.push(item);
        const entry = pendingImages.value[pendingImages.value.length - 1]!;
        const media = await uploadImage(prepared.file);
        entry.media = media;
        entry.uploading = false;
      } catch (e) {
        if (item) {
          URL.revokeObjectURL(item.previewUrl);
          pendingImages.value = pendingImages.value.filter((image) => image.id !== item!.id);
        }
        errors.push(errText(e));
      }
    }
    return errors;
  }

  /**
   * 加载会话列表，并用递增 token 丢弃过期请求结果。
   * @param q 搜索词。
   */
  async function loadConversations(q = search.value) {
    const token = ++listToken;
    loadingList.value = true;
    listError.value = '';
    try {
      const result = await fetchConversations({ q, limit: 60 });
      if (token !== listToken) return;
      conversations.value = result.conversations;
      total.value = result.total;
      writeJson(LIST_CACHE_KEY, result.conversations);
    } catch (e) {
      if (token === listToken) listError.value = errText(e);
    } finally {
      if (token === listToken) loadingList.value = false;
    }
  }

  /**
   * 打开会话：先展示本地最近缓存，再拉取服务端详情；通过 token 防止快速切换时旧响应覆盖新会话。
   * @param id 会话 ID。
   */
  async function open(id: string) {
    if (!id) return;
    stop();
    clearPendingImages();
    const token = ++openToken;
    const cached = readRecent()[id];
    const known = conversations.value.find((c) => c.conversation_id === id);
    conversationId.value = id;
    conversationTitle.value = known?.title ?? '';
    messages.value = cached?.messages ?? [];
    hasMore.value = false;
    nextCursor.value = null;
    error.value = '';
    loadingMessages.value = true;
    try {
      const detail = await fetchConversation(id, 30);
      if (token !== openToken) return;
      conversationTitle.value = detail.conversation.title;
      messages.value = detail.messages.map(fromStored);
      hasMore.value = detail.hasMore;
      nextCursor.value = detail.nextCursor;
      cacheRecent(id, messages.value);
      mergeConversation(detail.conversation);
    } catch (e) {
      if (token !== openToken) return;
      error.value = errText(e);
      if (!cached?.messages.length) {
        messages.value = [];
        conversationId.value = '';
        conversationTitle.value = '';
      }
    } finally {
      if (token === openToken) loadingMessages.value = false;
    }
  }

  /**
   * 静默刷新会话消息并保留本地已加载的较早分页与未完成标记。
   * @param id 会话 ID。
   */
  async function refreshSilently(id: string) {
    try {
      const detail = await fetchConversation(id, 30);
      if (conversationId.value !== id) return;
      const previousHasMore = hasMore.value;
      const previousCursor = nextCursor.value;
      const incompleteContents = new Set(
        messages.value.filter((item) => item.incomplete && item.content).map((item) => item.content),
      );
      const fetched = detail.messages.map(fromStored).map((item) =>
        item.role === 'assistant' && incompleteContents.has(item.content) ? { ...item, incomplete: true } : item,
      );
      const fetchedIds = new Set(
        fetched.map((m) => m.message_id).filter((value): value is string => Boolean(value)),
      );
      const oldestFetched = fetched[0]?.created_at ?? Number.POSITIVE_INFINITY;
      const older = messages.value.filter(
        (m) =>
          m.message_id &&
          !fetchedIds.has(m.message_id) &&
          (m.created_at ?? 0) < oldestFetched,
      );
      conversationTitle.value = detail.conversation.title;
      if (older.length > 0) {
        messages.value = [...older, ...fetched];
        hasMore.value = previousHasMore;
        nextCursor.value = previousCursor;
      } else {
        messages.value = fetched;
        hasMore.value = detail.hasMore;
        nextCursor.value = detail.nextCursor;
      }
      cacheRecent(id, messages.value);
      mergeConversation(detail.conversation);
    } catch {
      // 保留本地消息，列表刷新会给出最终状态
    }
  }

  /**
   * 发送消息：乐观插入用户与助手占位消息，消费 SSE 增量，结束后刷新会话；空回复会从界面移除。
   * @param text 用户文本。
   * @param reasoning 可选思考强度。
   */
  async function send(text: string, reasoning?: 'low' | 'medium' | 'high') {
    const message = text.trim();
    const images = pendingImages.value
      .filter((image) => image.media && !image.uploading)
      .map((image) => image.media!);
    if ((!message && images.length === 0) || streaming.value) return;
    if (pendingImages.value.some((image) => image.uploading)) return;
    error.value = '';
    const userMessage: ChatMessage = {
      role: 'user',
      content: message,
      attachments: images.length > 0 ? images : undefined,
      created_at: Date.now(),
    };
    messages.value.push(userMessage);
    const reply: ChatMessage = { role: 'assistant', content: '', created_at: Date.now() };
    messages.value.push(reply);
    const mediaIds = images.map((image) => image.media_id);
    clearPendingImages();
    streaming.value = true;
    controller = new AbortController();
    let activeConversation = conversationId.value;
    try {
      await streamChatIn(
        conversationId.value || null,
        message,
        (event) => {
          if (event.type === 'conversation' && event.conversation_id) {
            activeConversation = event.conversation_id;
            if (!conversationId.value) {
              conversationId.value = event.conversation_id;
              conversationTitle.value = event.title ?? '';
            }
          }
          if (event.type === 'media' && event.attachments?.length) {
            userMessage.attachments = event.attachments;
          }
          if (event.type === 'delta' && event.text) {
            reply.content += event.text;
            reply.thinking = false;
          }
          if (event.type === 'thinking') reply.thinking = !reply.content;
          if (event.type === 'done') {
            if (typeof event.text === 'string' && event.text) reply.content = event.text;
            reply.thinking = false;
            streaming.value = false;
          }
          if (event.type === 'citations' && event.citations) {
            reply.citations = [...(reply.citations ?? []), ...event.citations];
          }
          if (event.type === 'route' && event.agent_name) reply.agent = event.agent_name;
          if (event.type === 'incomplete') reply.incomplete = true;
          if (event.type === 'visualization' && event.visualization) reply.visualization = event.visualization;
          if (event.type === 'error') error.value = event.message ?? '对话出错';
        },
        controller.signal,
        reasoning,
        mediaIds.length > 0 ? mediaIds : undefined,
      );
      if (!reply.content && !error.value) error.value = '未收到回复';
    } catch (e) {
      if (!controller.signal.aborted) error.value = errText(e);
    } finally {
      streaming.value = false;
      controller = null;
      if (!reply.content) {
        const index = messages.value.indexOf(reply);
        if (index >= 0) messages.value.splice(index, 1);
      }
      if (activeConversation) {
        await refreshSilently(activeConversation);
        await loadConversations(search.value);
      }
    }
  }

  /**
   * 对最后一条回答执行继续生成或重新生成，并复用同一流式处理逻辑。
   * @param action continue 或 regenerate。
   */
  async function continueLast(action: 'continue' | 'regenerate') {
    if (streaming.value || !conversationId.value) return;
    error.value = '';
    const id = conversationId.value;
    if (action === 'regenerate') {
      // 先把旧回答从界面移除；否则上一次被拦截/截断的残缺回答会一直留在上方，
      // 看起来像是“重新生成出了乱码”，实际上只是旧消息还没被服务端替换。
      for (let i = messages.value.length - 1; i >= 0; i -= 1) {
        if (messages.value[i].role === 'assistant') {
          messages.value.splice(i, 1);
          break;
        }
      }
    }
    const reply: ChatMessage = { role: 'assistant', content: '', created_at: Date.now() };
    messages.value.push(reply);
    streaming.value = true;
    controller = new AbortController();
    try {
      await streamChatIn(
        id,
        '',
        (event) => {
          if (event.type === 'delta' && event.text) {
            reply.content += event.text;
            reply.thinking = false;
          }
          if (event.type === 'thinking') reply.thinking = !reply.content;
          if (event.type === 'done') {
            if (typeof event.text === 'string' && event.text) reply.content = event.text;
            reply.thinking = false;
            streaming.value = false;
          }
          if (event.type === 'citations' && event.citations) {
            reply.citations = [...(reply.citations ?? []), ...event.citations];
          }
          if (event.type === 'route' && event.agent_name) reply.agent = event.agent_name;
          if (event.type === 'incomplete') reply.incomplete = true;
          if (event.type === 'visualization' && event.visualization) reply.visualization = event.visualization;
          if (event.type === 'error') error.value = event.message ?? '续写失败';
        },
        controller.signal,
        undefined,
        undefined,
        action,
      );
      if (!reply.content && !error.value) error.value = action === 'continue' ? '未收到续写内容' : '未收到重新生成的内容';
    } catch (e) {
      if (!controller.signal.aborted) error.value = errText(e);
    } finally {
      streaming.value = false;
      controller = null;
      if (!reply.content) {
        const index = messages.value.indexOf(reply);
        if (index >= 0) messages.value.splice(index, 1);
      }
      await refreshSilently(id);
      await loadConversations(search.value);
    }
  }

  /**
   * 中止当前聊天流。
   */
  function stop() {
    controller?.abort();
  }

  /**
   * 清空当前会话状态、待发图片、分页游标和临时错误。
   */
  function reset() {
    stop();
    clearPendingImages();
    messages.value = [];
    conversationId.value = '';
    conversationTitle.value = '';
    error.value = '';
    hasMore.value = false;
    nextCursor.value = null;
    loadingMessages.value = false;
    loadingOlder.value = false;
  }

  /**
   * 使用 before 游标向前加载更早消息，并按 message_id 去重。
   */
  async function loadOlder() {
    const id = conversationId.value;
    const cursor = nextCursor.value;
    if (!id || !cursor || loadingOlder.value) return;
    loadingOlder.value = true;
    try {
      const page = await fetchConversation(id, 30, cursor);
      if (conversationId.value !== id) return;
      const existing = new Set(
        messages.value.map((m) => m.message_id).filter((value): value is string => Boolean(value)),
      );
      const older = page.messages
        .map(fromStored)
        .filter((m) => !m.message_id || !existing.has(m.message_id));
      messages.value = [...older, ...messages.value];
      hasMore.value = page.hasMore;
      nextCursor.value = page.nextCursor;
      cacheRecent(id, messages.value);
    } catch (e) {
      error.value = errText(e);
    } finally {
      loadingOlder.value = false;
    }
  }

  /**
   * 重命名会话并同步列表与当前标题。
   * @param id 会话 ID。
   * @param title 新标题。
   */
  async function rename(id: string, title: string) {
    const updated = await apiUpdateConversation(id, { title });
    mergeConversation(updated);
    if (conversationId.value === id) conversationTitle.value = updated.title;
  }

  /**
   * 切换会话置顶状态并重新排序。
   * @param id 会话 ID。
   */
  async function togglePin(id: string) {
    const item = conversations.value.find((c) => c.conversation_id === id);
    if (!item) return;
    const updated = await apiUpdateConversation(id, { pinned: !item.pinned });
    mergeConversation(updated);
  }

  /**
   * 删除会话、同步本地列表/最近缓存；若删除当前会话则重置状态。
   * @param id 会话 ID。
   */
  async function remove(id: string) {
    await apiDeleteConversation(id);
    conversations.value = conversations.value.filter((c) => c.conversation_id !== id);
    total.value = Math.max(0, total.value - 1);
    writeJson(LIST_CACHE_KEY, conversations.value);
    const cache = readRecent();
    delete cache[id];
    writeRecent(cache);
    if (conversationId.value === id) reset();
  }

  return {
    messages,
    conversations,
    conversationId,
    conversationTitle,
    search,
    loadingList,
    loadingMessages,
    loadingOlder,
    hasMore,
    nextCursor,
    total,
    streaming,
    error,
    listError,
    pendingImages,
    hydrate,
    loadConversations,
    addImages,
    removeImage,
    clearPendingImages,
    open,
    send,
    continueLast,
    stop,
    reset,
    loadOlder,
    rename,
    togglePin,
    remove,
  };
});
