<!-- 聊天主页面：消息流、角色选择、图片/语音输入、流式回答、引用、续写和可视化展示。 -->

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ArrowRight, Clock, Camera, Headset, Loading, Microphone, Picture, Promotion, Refresh, VideoPause, EditPen } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { useChatStore, type ChatMessage } from '../stores/chat';
import MarkdownView from '../components/MarkdownView.vue';
import ChatHistory from '../components/ChatHistory.vue';
import InlineViz from '../components/InlineViz.vue';
import type { ConversationItem } from '../api/conversations';
import { api } from '../api/data';
import { asrStatus } from '../api/voice';
import { useSpeech } from '../composables/useSpeech';
import { useVoiceRecorder } from '../composables/useVoiceRecorder';

const chat = useChatStore();
const route = useRoute();
const router = useRouter();
const input = ref('');
const reasoning = ref<'default' | 'low' | 'medium' | 'high'>('default');
const listEl = ref<HTMLElement>();
const inputRef = ref<{ focus: () => void }>();
const cameraInput = ref<HTMLInputElement>();
const galleryInput = ref<HTMLInputElement>();
const visionMode = ref<'vision' | 'ocr' | 'none'>('vision');
const modelReady = ref(true);
const historyOpen = ref(false);
const renameVisible = ref(false);
const renameTarget = ref<ConversationItem | null>(null);
const renameInput = ref('');

const prompts = [
  '用勾股定理帮我讲一道综合题',
  '总结我最近的薄弱知识点',
  '把「一元二次方程」讲得更直观',
];

const lastAgent = computed(() => {  const assistant = [...chat.messages].reverse().find((m) => m.role === 'assistant' && m.agent);
  return assistant?.agent ?? '';
});

const lastAssistantIndex = computed(() => {
  for (let index = chat.messages.length - 1; index >= 0; index -= 1) {
    if (chat.messages[index].role === 'assistant') return index;
  }
  return -1;
});

const stateText = computed(() => {
  if (chat.streaming) return '正在作答…';
  if (chat.conversationTitle) return `当前会话 · ${chat.conversationTitle}`;
  return '在线 · 回答附带教材引用';
});

const asrReady = ref(true);
const asrHint = ref('');

const {
  supported: voiceSupported,
  recording,
  recognizing,
  seconds: recordSeconds,
  levels: recordLevels,
  start: startRecording,
  stop: stopRecording,
  cancel: cancelRecording,
} = useVoiceRecorder({
  onText: appendTranscript,
  onError: (message) => ElMessage.error(message),
});

const {
  supported: speechSupported,
  voices: ttsVoices,
  voiceGroups: ttsVoiceGroups,
  voiceURI: ttsVoice,
  rate: ttsRate,
  volume: ttsVolume,
  speaking: ttsSpeaking,
  speakingKey,
  error: speechError,
  speak: speakText,
  preview: previewSpeech,
  stop: stopSpeech,
  selectVoice: selectTtsVoice,
} = useSpeech();

const canAddImages = computed(
  () =>
    modelReady.value &&
    !chat.streaming &&
    visionMode.value !== 'none' &&
    chat.pendingImages.length < 4,
);

const imageHint = computed(() => {
  if (!modelReady.value) return '';
  if (visionMode.value === 'none') return '当前模型不支持图片，请先在模型设置切换视觉模型。';
  if (visionMode.value === 'ocr' && chat.pendingImages.length > 0) {
    return '当前模型不直接读图，发送后先识别图片文字。';
  }
  return '';
});

const micDisabled = computed(
  () => !modelReady.value || !voiceSupported.value || !asrReady.value || recognizing.value || chat.streaming,
);

const micTitle = computed(() => {
  if (recording.value) return '停止录音';
  if (!asrReady.value) return '语音模型未安装';
  if (!voiceSupported.value) return '当前浏览器不支持录音';
  return '语音输入';
});

const sendDisabled = computed(
  () =>
    !modelReady.value ||
    (!input.value.trim() && chat.pendingImages.length === 0) ||
    chat.pendingImages.some((image) => image.uploading) ||
    recording.value ||
    recognizing.value,
);

function ocrTextOf(message: ChatMessage): string {
  return message.attachments?.find((attachment) => attachment.ocr_text)?.ocr_text ?? '';
}

function previewList(message: ChatMessage): string[] {
  return (message.attachments ?? []).map((attachment) => attachment.url);
}

function formatSeconds(value: number): string {
  const total = Math.max(0, Math.floor(value));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function messageKey(message: ChatMessage, index: number): string {
  return message.message_id ?? `local-${index}`;
}

const expandedCites = ref<Record<string, boolean>>({});

function toggleCites(key: string) {
  expandedCites.value[key] = !expandedCites.value[key];
}

function appendTranscript(text: string) {
  const current = input.value.trim();
  input.value = current ? `${current} ${text}` : text;
  nextTick(() => inputRef.value?.focus());
}

/**
 * 开始或停止语音输入；停止后由录音 composable 转写并追加到输入框。
 */
function toggleRecording() {
  if (recording.value) {
    void stopRecording();
    return;
  }
  if (!asrReady.value) {
    ElMessage.warning(asrHint.value || '语音模型未安装');
    return;
  }
  void startRecording();
}

/**
 * 播放或停止指定回答的语音朗读。
 * @param message 目标消息。
 * @param index 消息索引，用作朗读状态键。
 */
async function toggleSpeak(message: ChatMessage, index: number) {
  const key = messageKey(message, index);
  if (speakingKey.value === key && ttsSpeaking.value) {
    stopSpeech();
    return;
  }
  const ok = await speakText(message.content, key);
  if (!ok && speechError.value) ElMessage.error(speechError.value);
}

async function previewTts() {
  const ok = await previewSpeech();
  if (!ok && speechError.value) ElMessage.error(speechError.value);
}

let stickToBottom = true;

/**
 * 在发送和流式输出时保持消息列表贴底。
 * @param behavior 滚动行为。
 */
function scrollToBottom(behavior: ScrollBehavior = 'smooth') {
  nextTick(() => {
    listEl.value?.scrollTo({ top: listEl.value.scrollHeight, behavior });
  });
}

/**
 * 检测用户是否向上滚动，决定是否继续自动贴底。
 */
function onThreadScroll() {
  const el = listEl.value;
  if (!el) return;
  stickToBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
}

/**
 * 校验输入与图片上传状态后发送消息，并清空待发内容。
 */
async function send() {
  if (!modelReady.value) return;
  const text = input.value;
  if ((!text.trim() && chat.pendingImages.length === 0) || chat.streaming) return;
  if (chat.pendingImages.some((image) => image.uploading)) return;
  input.value = '';
  stickToBottom = true;
  await chat.send(text, reasoning.value === 'default' ? undefined : reasoning.value);
}

function usePrompt(prompt: string) {
  input.value = prompt;
  nextTick(() => inputRef.value?.focus());
}

function pickCamera() {
  if (!canAddImages.value) return;
  cameraInput.value?.click();
}

function pickGallery() {
  if (!canAddImages.value) return;
  galleryInput.value?.click();
}

/**
 * 处理相机/相册选择，压缩并上传图片；上传失败时提示具体原因。
 * @param event 文件输入事件。
 */
async function onFilesSelected(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';
  if (files.length === 0) return;
  const errors = await chat.addImages(files);
  if (errors.length > 0) ElMessage.error(errors[0]);
}

/**
 * 切换会话并更新路由与详情状态。
 * @param id 会话 ID。
 */
async function selectConversation(id: string) {
  historyOpen.value = false;
  if (!id || id === chat.conversationId || chat.streaming) return;
  stickToBottom = true;
  await chat.open(id);
  scrollToBottom('auto');
}

/**
 * 重置当前会话视图，进入新对话。
 */
function newChat() {
  if (chat.streaming) chat.stop();
  chat.reset();
  historyOpen.value = false;
  stickToBottom = true;
  nextTick(() => inputRef.value?.focus());
}

/**
 * 加载更早的历史消息并保持滚动位置。
 */
async function loadOlder() {
  const el = listEl.value;
  const previousHeight = el?.scrollHeight ?? 0;
  const previousTop = el?.scrollTop ?? 0;
  await chat.loadOlder();
  await nextTick();
  if (el) el.scrollTop = previousTop + (el.scrollHeight - previousHeight);
}

function openRename(item: ConversationItem) {
  renameTarget.value = item;
  renameInput.value = item.title;
  renameVisible.value = true;
}

async function submitRename() {
  const target = renameTarget.value;
  const title = renameInput.value.trim();
  if (!target) return;
  if (!title) {
    ElMessage.warning('标题不能为空');
    return;
  }
  try {
    await chat.rename(target.conversation_id, title);
    renameVisible.value = false;
    ElMessage.success('已重命名');
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : '重命名失败');
  }
}

async function togglePin(item: ConversationItem) {
  try {
    await chat.togglePin(item.conversation_id);
    ElMessage.success(item.pinned ? '已取消置顶' : '已置顶');
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : '操作失败');
  }
}

/**
 * 确认后删除会话，并在删除当前会话时回到空状态。
 * @param item 目标会话。
 */
async function removeConversation(item: ConversationItem) {
  try {
    await ElMessageBox.confirm(
      `将删除「${item.title}」及其全部消息，且无法恢复。`,
      '删除会话',
      {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger',
      },
    );
  } catch {
    return;
  }
  try {
    await chat.remove(item.conversation_id);
    ElMessage.success('已删除');
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : '删除失败');
  }
}

watch(
  () => [chat.messages.length, chat.messages[chat.messages.length - 1]?.content ?? '', chat.error] as const,
  () => {
    if (!stickToBottom) return;
    scrollToBottom(chat.streaming ? 'auto' : 'smooth');
  },
);

watch(
  () => chat.conversationId,
  (id) => {
    const current = typeof route.query.c === 'string' ? route.query.c : '';
    if (id && current !== id) {
      void router.replace({ query: { ...route.query, c: id } });
    } else if (!id && current) {
      const query = { ...route.query };
      delete query.c;
      void router.replace({ query });
    }
  },
);

watch(
  () => route.query.c,
  (value) => {
    const id = typeof value === 'string' ? value : '';
    if (!id) {
      if (chat.conversationId && !chat.streaming) chat.reset();
      return;
    }
    if (id !== chat.conversationId && !chat.streaming) void selectConversation(id);
  },
);

let searchTimer: ReturnType<typeof setTimeout> | undefined;
watch(
  () => chat.search,
  (value) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void chat.loadConversations(value), 250);
  },
);

onMounted(async () => {
  chat.hydrate();
  const id = typeof route.query.c === 'string' ? route.query.c : '';
  await chat.loadConversations(chat.search);
  try {
    const model = await api.model();
    const configured = model.configured ?? true;
    modelReady.value = configured;
    visionMode.value = configured
      ? model.image_mode ?? (model.vision === false ? 'none' : 'vision')
      : 'none';
  } catch {
    visionMode.value = 'vision';
  }
  try {
    const status = await asrStatus();
    asrReady.value = status.ready;
    asrHint.value = status.hint ?? '';
  } catch {
    asrReady.value = true;
  }
  if (id) {
    stickToBottom = true;
    await chat.open(id);
    scrollToBottom('auto');
  }
});
</script>

<template>
  <div class="chat-page">
    <aside class="history-pane">
      <ChatHistory
        v-model:search="chat.search"
        :conversations="chat.conversations"
        :current-id="chat.conversationId"
        :loading="chat.loadingList"
        :error="chat.listError"
        :streaming="chat.streaming"
        @create="newChat"
        @select="selectConversation"
        @rename="openRename"
        @pin="togglePin"
        @remove="removeConversation"
      />
    </aside>

    <section class="chat-main">
    <div class="chat-bar">
      <div class="chat-who">
        <el-button
          class="history-toggle"
          text
          circle
          :icon="Clock"
          aria-label="打开历史会话"
          title="历史会话"
          @click="historyOpen = true"
        />
        <span class="agent-avatar">智</span>
        <div class="chat-who-text">
          <p class="chat-name">智学主讲</p>
          <p class="chat-state" :title="stateText">{{ stateText }}</p>
        </div>
      </div>
      <div class="chat-actions">
        <el-tag v-if="lastAgent" size="small" effect="plain" class="agent-tag">{{ lastAgent }}</el-tag>
        <el-popover placement="bottom-end" :width="304" trigger="click" popper-class="tts-popover">
          <template #reference>
            <el-button
              class="tts-button"
              text
              circle
              :icon="Headset"
              :class="{ active: ttsSpeaking }"
              aria-label="朗读设置"
              title="朗读设置"
            />
          </template>
          <div class="tts-panel">
            <div class="tts-head">
              <span>朗读设置</span>
              <span v-if="!speechSupported" class="tts-warn">当前浏览器不支持语音合成</span>
              <span v-else-if="ttsVoices.length === 0" class="tts-warn">未检测到系统语音</span>
            </div>
            <el-select
              :model-value="ttsVoice"
              filterable
              size="small"
              placeholder="系统默认语音"
              :disabled="!speechSupported"
              :teleported="false"
              @change="selectTtsVoice"
            >
              <el-option-group v-for="group in ttsVoiceGroups" :key="group.label" :label="group.label">
                <el-option
                  v-for="voice in group.items"
                  :key="voice.voiceURI"
                  :label="voice.name"
                  :value="voice.voiceURI"
                />
              </el-option-group>
            </el-select>
            <div class="tts-rate">
              <span class="tts-label">语速</span>
              <span class="tts-value numeric">{{ ttsRate.toFixed(1) }}x</span>
            </div>
            <el-slider v-model="ttsRate" :min="0.6" :max="1.6" :step="0.1" size="small" />
            <div class="tts-rate">
              <span class="tts-label">音量</span>
              <span class="tts-value numeric">{{ Math.round(ttsVolume * 100) }}%</span>
            </div>
            <el-slider v-model="ttsVolume" :min="0" :max="1" :step="0.05" size="small" />
            <div class="tts-actions">
              <el-button size="small" @click="previewTts()">试听</el-button>
              <el-button v-if="ttsSpeaking" size="small" text @click="stopSpeech()">停止朗读</el-button>
            </div>
            <p class="tts-note">默认优先使用本地系统音色；在线音色会把朗读文本发送到系统语音服务。配置云端 TTS 后会自动改用服务端音频。</p>
          </div>
        </el-popover>
        <el-select v-model="reasoning" size="small" class="reasoning-select" aria-label="单次思考强度">
          <el-option label="默认推理" value="default" />
          <el-option label="低" value="low" />
          <el-option label="中" value="medium" />
          <el-option label="高" value="high" />
        </el-select>
        <el-button text :icon="Refresh" :disabled="chat.streaming" @click="newChat">新会话</el-button>
      </div>
    </div>

    <div ref="listEl" class="thread" @scroll.passive="onThreadScroll">
      <div class="thread-inner">
        <div v-if="chat.loadingOlder || chat.hasMore" class="older-row">
          <el-button text size="small" :loading="chat.loadingOlder" @click="loadOlder">
            加载更早的消息
          </el-button>
        </div>

        <div v-if="chat.loadingMessages && chat.messages.length === 0" class="thread-loading">
          正在加载会话…
        </div>

        <div v-else-if="chat.messages.length === 0" class="chat-empty">
          <p class="chat-empty-kicker">主讲老师</p>
          <h2 class="chat-empty-title">先说清楚卡在哪一步。</h2>
          <p class="chat-empty-desc">
            可以直接问概念、贴题目、发一张题目照片，或直接说一段话。回答会标注引用来源，便于回查原文。
          </p>
          <div class="prompt-grid">
            <button
              v-for="prompt in prompts"
              :key="prompt"
              class="prompt-chip"
              @click="usePrompt(prompt)"
            >
              {{ prompt }}
            </button>
          </div>
        </div>

        <div v-for="(m, i) in chat.messages" :key="m.message_id ?? `local-${i}`" class="msg-row" :class="m.role">
          <span v-if="m.role === 'assistant'" class="agent-avatar small">智</span>
          <div class="bubble" :class="m.role">
            <div v-if="m.role === 'assistant'" class="bubble-top">
              <el-tag size="small" effect="plain">{{ m.agent ?? '智学主讲' }}</el-tag>
              <button
                v-if="m.content"
                type="button"
                class="speak-btn"
                :class="{ active: speakingKey === messageKey(m, i) }"
                :disabled="chat.streaming"
                :aria-label="speakingKey === messageKey(m, i) ? '停止朗读' : '朗读回复'"
                :title="speakingKey === messageKey(m, i) ? '停止朗读' : '朗读回复'"
                @click="toggleSpeak(m, i)"
              >
                <el-icon>
                  <VideoPause v-if="speakingKey === messageKey(m, i)" />
                  <Headset v-else />
                </el-icon>
              </button>
            </div>
            <div
              v-if="m.role === 'assistant' && !m.content && i === lastAssistantIndex && (m.thinking || chat.streaming)"
              class="thinking-hint"
            >
              <span class="thinking-dot" /><span class="thinking-dot" /><span class="thinking-dot" />
              <span>模型正在思考，首字出现前需要一点时间</span>
            </div>
            <MarkdownView v-if="m.role === 'assistant'" :text="m.content || ' '" />
            <div
              v-if="m.role === 'assistant' && i === lastAssistantIndex && m.content"
              class="reply-actions"
            >
              <span v-if="m.incomplete" class="truncated-note">输出可能被截断</span>
              <el-button
                v-if="m.incomplete"
                text
                size="small"
                :icon="Refresh"
                :disabled="chat.streaming"
                @click="chat.continueLast('continue')"
              >
                继续生成
              </el-button>
              <el-button
                text
                size="small"
                :icon="EditPen"
                :disabled="chat.streaming"
                @click="chat.continueLast('regenerate')"
              >
                重新生成
              </el-button>
            </div>
            <template v-else>
              <div
                v-if="m.attachments?.length"
                class="msg-images"
                :class="{ single: m.attachments?.length === 1 }"
              >
                <el-image
                  v-for="(attachment, ai) in m.attachments"
                  :key="attachment.media_id"
                  :src="attachment.url"
                  fit="cover"
                  class="msg-image"
                  :preview-src-list="previewList(m)"
                  :initial-index="ai"
                  preview-teleported
                  hide-on-click-modal
                />
              </div>
              <p v-if="m.content" class="user-text">{{ m.content }}</p>
              <details v-if="ocrTextOf(m)" class="ocr-block">
                <summary>识别文字</summary>
                <p>{{ ocrTextOf(m) }}</p>
              </details>
            </template>

            <div v-if="m.citations?.length" class="citations">
              <button
                type="button"
                class="cite-toggle"
                :aria-expanded="!!expandedCites[messageKey(m, i)]"
                @click="toggleCites(messageKey(m, i))"
              >
                <el-icon class="cite-toggle-icon" :class="{ open: !!expandedCites[messageKey(m, i)] }">
                  <ArrowRight />
                </el-icon>
                <span>参考资料</span>
                <span class="cite-count numeric">{{ m.citations.length }}</span>
              </button>
              <div v-show="expandedCites[messageKey(m, i)]" class="cite-list">
                <div v-for="c in m.citations" :key="c.chunk_id" class="cite">
                  <div class="cite-head">
                    <span class="cite-index numeric">[{{ c.index }}]</span>
                    <span class="cite-source">《{{ c.source_name }}》</span>
                    <span class="cite-meta">
                      {{ c.chapter || '未分章' }}<template v-if="c.page"> · 第 {{ c.page }} 页</template>
                    </span>
                    <span v-if="c.score" class="cite-score numeric">
                      {{ Math.min(100, Math.round(c.score * 100)) }}%
                    </span>
                  </div>
                  <p v-if="c.conflict_group" class="cite-conflict" :class="{ resolved: c.conflict_status === 'resolved' }">
                    {{ c.conflict_status === 'resolved' ? '该引用存在已裁决冲突，请交叉核对' : '该引用存在未决冲突，请交叉核对' }}
                  </p>
                  <p class="cite-snippet">{{ c.snippet }}</p>
                </div>
              </div>
            </div>

            <InlineViz :visualization="m.visualization" :visualization-id="m.visualization_id" />
          </div>
        </div>

        <el-alert
          v-if="chat.error"
          class="chat-error"
          :title="chat.error"
          type="error"
          :closable="false"
          show-icon
        />
      </div>
    </div>

    <div class="composer-wrap">
      <div v-if="!modelReady" class="model-gate">
        <div>
          <strong>还没有可用的模型</strong>
          <p>先在「我的模型」添加自己的 API Key 并选择模型，保存后即可开始对话。</p>
        </div>
        <router-link class="model-gate-link" to="/my-model">去配置</router-link>
      </div>
      <div class="composer">
        <div class="composer-body">
          <div v-if="recording" class="voice-panel">
            <span class="voice-dot" aria-hidden="true" />
            <span class="voice-time numeric">{{ formatSeconds(recordSeconds) }}</span>
            <div class="voice-wave" aria-hidden="true">
              <i
                v-for="(level, i) in recordLevels"
                :key="i"
                :style="{ height: `${Math.round(5 + level * 21)}px` }"
              />
            </div>
            <span class="voice-state">正在录音</span>
            <div class="voice-actions">
              <el-button text size="small" @click="cancelRecording()">取消</el-button>
              <el-button type="primary" size="small" @click="stopRecording()">停止并识别</el-button>
            </div>
          </div>
          <div v-else-if="recognizing" class="voice-panel recognizing">
            <el-icon class="is-loading"><Loading /></el-icon>
            <span class="voice-state">正在识别语音…</span>
          </div>
          <div v-if="chat.pendingImages.length" class="image-strip">
            <div v-for="image in chat.pendingImages" :key="image.id" class="image-chip">
              <img :src="image.previewUrl" :alt="image.name" />
              <span v-if="image.uploading" class="image-chip-mask">上传中…</span>
              <button
                v-else
                type="button"
                class="image-chip-remove"
                aria-label="移除图片"
                @click="chat.removeImage(image.id)"
              >
                ×
              </button>
            </div>
          </div>
          <p v-if="imageHint" class="image-hint">{{ imageHint }}</p>
          <div class="composer-row">
            <div class="composer-tools">
              <el-button
                text
                circle
                :icon="recording ? VideoPause : Microphone"
                :class="{ active: recording }"
                :disabled="micDisabled"
                :aria-label="micTitle"
                :title="micTitle"
                @click="toggleRecording"
              />
              <el-button
                text
                circle
                :icon="Camera"
                aria-label="拍照"
                title="拍照"
                :disabled="!canAddImages"
                @click="pickCamera"
              />
              <el-button
                text
                circle
                :icon="Picture"
                aria-label="上传图片"
                title="上传图片"
                :disabled="!canAddImages"
                @click="pickGallery"
              />
            </div>
            <el-input
              ref="inputRef"
              v-model="input"
              type="textarea"
              :autosize="{ minRows: 1, maxRows: 5 }"
              resize="none"
              placeholder="输入问题，Enter 发送，Shift + Enter 换行"
              @keydown.enter.exact.prevent="send"
            />
            <el-button
              v-if="!chat.streaming"
              type="primary"
              :icon="Promotion"
              :disabled="sendDisabled"
              @click="send"
            >
              发送
            </el-button>
            <el-button v-else :icon="VideoPause" @click="chat.stop()">停止</el-button>
          </div>
        </div>
      </div>
      <p class="composer-hint">Enter 发送 · Shift + Enter 换行 · 支持语音、拍照与图片提问</p>
      <input
        ref="cameraInput"
        class="file-input"
        type="file"
        accept="image/*"
        capture="environment"
        multiple
        @change="onFilesSelected"
      />
      <input
        ref="galleryInput"
        class="file-input"
        type="file"
        accept="image/*"
        multiple
        @change="onFilesSelected"
      />
    </div>
    </section>

    <el-drawer
      v-model="historyOpen"
      direction="ltr"
      size="288px"
      :with-header="false"
      class="chat-history-drawer"
    >
      <ChatHistory
        v-model:search="chat.search"
        :conversations="chat.conversations"
        :current-id="chat.conversationId"
        :loading="chat.loadingList"
        :error="chat.listError"
        :streaming="chat.streaming"
        @create="newChat"
        @select="selectConversation"
        @rename="openRename"
        @pin="togglePin"
        @remove="removeConversation"
      />
    </el-drawer>

    <el-dialog v-model="renameVisible" title="重命名会话" width="420px" @closed="renameTarget = null">
      <el-input
        v-model="renameInput"
        maxlength="60"
        show-word-limit
        placeholder="输入会话标题"
        @keyup.enter="submitRename"
      />
      <template #footer>
        <el-button @click="renameVisible = false">取消</el-button>
        <el-button type="primary" @click="submitRename">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.chat-page {
  height: 100%;
  display: flex;
  flex-direction: row;
  background: #f6f8f7;
}

.history-pane {
  display: none;
  flex: 0 0 272px;
  width: 272px;
  min-height: 0;
  background: #fff;
  border-right: 1px solid var(--line);
}

.chat-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.chat-bar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 28px;
  background: #fff;
  border-bottom: 1px solid var(--line);
}

.chat-who {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}

.chat-who-text {
  min-width: 0;
}

.history-toggle {
  display: inline-flex;
  margin-right: 2px;
  color: var(--muted);
}

.agent-avatar {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: var(--ink);
  color: #fff;
  font-family: var(--font-serif);
  font-size: 15px;
  flex: none;
}

.agent-avatar.small {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  font-size: 13px;
  margin-top: 2px;
}

.chat-name {
  font-family: var(--font-serif);
  font-size: 15px;
  font-weight: 600;
}

.chat-state {
  max-width: min(520px, 48vw);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: var(--muted);
}

.chat-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.reasoning-select {
  width: 104px;
}

.reasoning-select :deep(.el-select__wrapper) {
  min-height: 28px;
  font-size: 12px;
}

.thread {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.thread-inner {
  width: 100%;
  max-width: 920px;
  margin: 0 auto;
  padding: 28px 28px 12px;
}

.older-row {
  display: flex;
  justify-content: center;
  margin-bottom: 10px;
}

.older-row :deep(.el-button) {
  font-size: 12px;
  color: var(--muted);
}

.thread-loading {
  padding: 40px 8px;
  font-size: 13px;
  color: var(--faint);
}

.chat-empty {
  padding: 44px 8px 30px;
  max-width: 640px;
}

.chat-empty-kicker {
  font-size: 12px;
  letter-spacing: 0.08em;
  color: var(--faint);
}

.chat-empty-title {
  margin-top: 8px;
  font-family: var(--font-serif);
  font-size: 30px;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.chat-empty-desc {
  margin-top: 10px;
  font-size: 13.5px;
  line-height: 1.8;
  color: var(--muted);
}

.prompt-grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 22px;
}

.prompt-chip {
  text-align: left;
  padding: 11px 14px;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: #fff;
  color: var(--ink-soft);
  font-size: 13px;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.prompt-chip:hover {
  border-color: var(--line-strong);
  background: #fcfdfc;
}

.msg-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-bottom: 18px;
}

.msg-row.user {
  justify-content: flex-end;
}

.bubble {
  max-width: min(76%, 700px);
  padding: 13px 16px;
  border-radius: 14px;
  line-height: 1.7;
}

.bubble.assistant {
  background: #fff;
  border: 1px solid var(--line);
  border-top-left-radius: 5px;
}

.bubble.user {
  background: var(--ink);
  color: #f3f6f4;
  border-top-right-radius: 5px;
}

.bubble-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 7px;
}

.speak-btn {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--faint);
  cursor: pointer;
  transition: color 0.15s ease, background 0.15s ease;
}

.speak-btn:hover:not(:disabled) {
  color: var(--accent);
  background: var(--accent-soft);
}

.speak-btn.active {
  color: var(--accent);
  background: var(--accent-soft);
}

.speak-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.user-text {
  font-size: 14px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.msg-images {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  max-width: 340px;
  margin-bottom: 8px;
}

.msg-images.single {
  grid-template-columns: 1fr;
  max-width: 260px;
}

.msg-image {
  width: 100%;
  height: 118px;
  border-radius: 9px;
  overflow: hidden;
  background: #e9edeb;
  cursor: zoom-in;
}

.msg-images.single .msg-image {
  height: 178px;
}

.ocr-block {
  margin-top: 9px;
  padding-top: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.18);
  font-size: 11.5px;
  color: rgba(243, 246, 244, 0.76);
}

.ocr-block summary {
  cursor: pointer;
  user-select: none;
}

.ocr-block p {
  margin-top: 6px;
  max-height: 180px;
  overflow: auto;
  white-space: pre-wrap;
  line-height: 1.65;
}

.bubble.assistant :deep(.markdown) {
  font-size: 14px;
}

.citations {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}

.thinking-hint {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--muted);
}

.thinking-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--accent);
  animation: thinking-pulse 1.1s ease-in-out infinite;
}

.thinking-dot:nth-child(2) {
  animation-delay: 0.15s;
}

.thinking-dot:nth-child(3) {
  animation-delay: 0.3s;
}

@keyframes thinking-pulse {
  0%, 100% { opacity: 0.25; transform: scale(0.85); }
  50% { opacity: 1; transform: scale(1); }
}

.cite-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 6px 2px 0;
  border: 0;
  background: transparent;
  font-size: 11.5px;
  color: var(--faint);
  cursor: pointer;
}

.cite-toggle:hover {
  color: var(--accent);
}

.cite-toggle:focus-visible {
  outline: 2px solid var(--accent-soft);
  outline-offset: 2px;
  border-radius: 4px;
}

.cite-toggle-icon {
  font-size: 12px;
  transition: transform 0.15s ease;
}

.cite-toggle-icon.open {
  transform: rotate(90deg);
}

.cite-count {
  min-width: 16px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--paper, #eef2f5);
  color: var(--muted);
  font-size: 10.5px;
  line-height: 16px;
  text-align: center;
}

.cite-list {
  margin-top: 8px;
}

.cite {
  padding: 9px 11px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: #f9fbfa;
  margin-bottom: 7px;
}

.cite:last-child {
  margin-bottom: 0;
}

.cite-head {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
}

.cite-index {
  color: var(--accent);
  font-weight: 600;
}

.cite-source {
  color: var(--ink);
}

.cite-meta {
  color: var(--faint);
}

.cite-score {
  margin-left: auto;
  color: var(--faint);
  font-size: 11px;
}

.cite-conflict {
  margin-top: 4px;
  padding: 3px 7px;
  border-radius: 4px;
  background: #fff5e6;
  color: #9a5a14;
  font-size: 11px;
  line-height: 1.5;
}

.cite-conflict.resolved {
  background: #f0f4f1;
  color: var(--muted);
}

.cite-snippet {
  margin-top: 4px;
  font-size: 12px;
  line-height: 1.65;
  color: var(--muted);
}

.reply-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 6px;
}

.reply-actions :deep(.el-button) {
  height: auto;
  padding: 2px 6px;
  font-size: 11.5px;
  color: var(--faint);
}

.reply-actions :deep(.el-button:hover) {
  color: var(--accent);
}

.truncated-note {
  font-size: 11px;
  color: var(--warning);
}

.chat-error {
  margin-top: 8px;
}

.composer-wrap {
  flex: 0 0 auto;
  padding: 10px 28px 18px;
}

.model-gate {
  width: 100%;
  max-width: 920px;
  margin: 0 auto 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 16px;
  border: 1px solid #ead3b4;
  border-radius: 12px;
  background: var(--warning-soft);
}

.model-gate strong {
  color: var(--warning);
  font-size: 13px;
}

.model-gate p {
  margin: 3px 0 0;
  color: var(--ink-soft);
  font-size: 11.5px;
  line-height: 1.5;
}

.model-gate-link {
  flex: none;
  padding: 6px 12px;
  border-radius: 999px;
  background: var(--warning);
  color: #fff;
  font-size: 11.5px;
  text-decoration: none;
}

@media (max-width: 640px) {
  .model-gate {
    align-items: flex-start;
    flex-direction: column;
  }
}

.composer {
  width: 100%;
  max-width: 920px;
  margin: 0 auto;
  padding: 8px 10px;
  background: #fff;
  border: 1px solid var(--line-strong);
  border-radius: 13px;
  box-shadow: 0 6px 18px rgba(21, 32, 43, 0.05);
}

.composer-body {
  min-width: 0;
}

.composer-row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
}

.composer-tools {
  display: flex;
  align-items: center;
  padding-bottom: 2px;
  flex: none;
}

.composer-tools :deep(.el-button) {
  width: 30px;
  height: 30px;
  margin: 0;
  color: var(--muted);
}

.composer-tools :deep(.el-button:hover:not(.is-disabled)) {
  color: var(--accent);
  background: var(--accent-soft);
}

.composer-tools :deep(.el-button.active) {
  color: var(--accent);
  background: var(--accent-soft);
}

.voice-panel {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin: 2px 2px 9px;
  padding: 8px 10px;
  border: 1px solid #d8e1fc;
  border-radius: 9px;
  background: var(--accent-soft);
}

.voice-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 3px rgba(47, 91, 234, 0.12);
  animation: voice-pulse 1.4s ease-in-out infinite;
}

@keyframes voice-pulse {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.55;
    transform: scale(0.82);
  }
}

.voice-time {
  min-width: 38px;
  font-size: 12px;
  color: var(--accent-deep);
}

.voice-wave {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 2px;
  min-width: 140px;
  height: 28px;
  overflow: hidden;
}

.voice-wave i {
  width: 3px;
  border-radius: 2px;
  background: var(--accent);
  opacity: 0.6;
  transition: height 0.08s linear;
}

.voice-state {
  font-size: 11.5px;
  color: var(--muted);
  white-space: nowrap;
}

.voice-actions {
  display: flex;
  flex: none;
  gap: 4px;
}

.voice-panel.recognizing {
  gap: 8px;
  color: var(--muted);
  font-size: 12.5px;
}

.voice-panel.recognizing :deep(.el-icon) {
  color: var(--accent);
}

.tts-button.active {
  color: var(--accent);
  background: var(--accent-soft);
}

.tts-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tts-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
}

.tts-warn {
  font-size: 11px;
  font-weight: 400;
  color: var(--muted);
}

.tts-label {
  font-size: 11.5px;
  color: var(--muted);
}

.tts-rate {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.tts-value {
  font-size: 12px;
  color: var(--ink-soft);
}

.tts-actions {
  display: flex;
  gap: 8px;
}

.tts-note {
  margin: 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--faint);
}

.tts-panel :deep(.el-select) {
  width: 100%;
}

.composer-row :deep(.el-input) {
  flex: 1;
  min-width: 0;
}

.composer :deep(.el-textarea__inner) {
  box-shadow: none;
  padding: 6px 2px;
  background: transparent;
  font-size: 14px;
  line-height: 1.65;
}

.composer :deep(.el-textarea__inner:focus) {
  box-shadow: none;
}

.composer-row :deep(.el-button) {
  flex: none;
  height: 34px;
}

.composer-row :deep(.el-button.is-disabled) {
  opacity: 0.55;
  box-shadow: none;
}

.image-strip {
  display: flex;
  gap: 8px;
  padding: 2px 2px 9px;
  overflow-x: auto;
}

.image-chip {
  position: relative;
  flex: none;
  width: 66px;
  height: 66px;
  border: 1px solid var(--line);
  border-radius: 9px;
  overflow: hidden;
  background: #fff;
}

.image-chip img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.image-chip-mask {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgba(21, 32, 43, 0.48);
  color: #fff;
  font-size: 10.5px;
}

.image-chip-remove {
  position: absolute;
  top: 2px;
  right: 2px;
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: rgba(21, 32, 43, 0.72);
  color: #fff;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}

.image-hint {
  padding: 0 2px 7px;
  font-size: 11.5px;
  color: var(--muted);
}

.file-input {
  display: none;
}

.composer-hint {
  max-width: 920px;
  margin: 8px auto 0;
  text-align: center;
  font-size: 11px;
  color: var(--faint);
}

@media (min-width: 1180px) {
  .history-pane {
    display: flex;
    flex-direction: column;
  }

  .history-toggle {
    display: none;
  }
}

@media (max-width: 900px) {
  .chat-bar {
    padding: 10px 16px;
    flex-wrap: wrap;
  }

  .agent-tag {
    display: none;
  }

  .chat-state {
    max-width: 46vw;
  }

  .thread-inner {
    padding: 20px 16px 8px;
  }

  .bubble {
    max-width: 86%;
  }

  .msg-images {
    max-width: 100%;
  }

  .composer-wrap {
    padding: 8px 12px 14px;
  }

  .chat-empty-title {
    font-size: 24px;
  }
}
</style>

<style>
.chat-history-drawer .el-drawer__body {
  padding: 0;
  background: #fff;
}
</style>