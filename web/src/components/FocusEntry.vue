<!-- 番茄钟入口：桌面顶栏胶囊 + 浮层，手机顶栏胶囊 + 底部弹层。 -->

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { VideoPause, VideoPlay } from '@element-plus/icons-vue';
import FocusSheet from './FocusSheet.vue';
import { useFocusStore } from '../stores/focus';

const focus = useFocusStore();
const open = ref(false);
const mobileQuery = window.matchMedia('(max-width: 900px)');
const isMobile = ref(mobileQuery.matches);

const phaseLabel = computed(() => {
  if (focus.controlledElsewhere) return '其他窗口';
  if (focus.pendingBreak) return '待休息';
  if (!focus.isActive) return focus.selectedTask ? '任务专注' : '专注';
  if (focus.isPaused) return '已暂停';
  if (focus.phase === 'short_break') return '短休';
  if (focus.phase === 'long_break') return '长休';
  return '专注中';
});

const clockLabel = computed(() => {
  if (focus.pendingBreak) return `待休息 ${focus.displayTime}`;
  return `剩余 ${focus.displayTime}`;
});

/**
 * 胶囊右侧直线动作：空闲开始、运行中暂停、暂停后继续。
 */
const actionKind = computed<'takeover' | 'break' | 'start' | 'pause' | 'resume'>(() => {
  if (focus.controlledElsewhere) return 'takeover';
  if (focus.pendingBreak) return 'break';
  if (!focus.isActive) return 'start';
  if (focus.isRunning) return 'pause';
  return 'resume';
});

const actionLabel = computed(() => {
  if (actionKind.value === 'takeover') return '在本窗口接管专注';
  if (actionKind.value === 'break') return '开始休息';
  if (actionKind.value === 'pause') return '暂停专注';
  if (actionKind.value === 'resume') return '继续专注';
  return '开始专注';
});

const actionDisabled = computed(() => focus.loading && (actionKind.value === 'start' || actionKind.value === 'resume'));

watch(
  () => focus.error,
  (message) => {
    if (message) ElMessage.error(message);
  },
);

watch(
  () => focus.pendingTask,
  (task) => {
    if (task) open.value = true;
  },
);

/**
 * 视口切换时收起面板，避免抽屉与浮层同时挂着。
 */
function syncViewport(event: MediaQueryListEvent): void {
  isMobile.value = event.matches;
  open.value = false;
}

/**
 * 顶栏胶囊上的直线动作，不打断面板状态。
 */
function runPrimary(): void {
  if (actionKind.value === 'takeover') {
    void focus.takeover();
    return;
  }
  if (actionKind.value === 'break') {
    void focus.startBreak();
    return;
  }
  if (actionKind.value === 'start') {
    open.value = false;
    void focus.start();
    return;
  }
  if (actionKind.value === 'pause') {
    void focus.pause();
    return;
  }
  void focus.resume();
}

onMounted(() => {
  mobileQuery.addEventListener('change', syncViewport);
  void focus.init();
});

onBeforeUnmount(() => {
  mobileQuery.removeEventListener('change', syncViewport);
});
</script>

<template>
  <el-popover
    v-if="!isMobile"
    v-model:visible="open"
    trigger="click"
    placement="bottom-end"
    :width="352"
    :offset="10"
    :show-arrow="false"
    popper-class="focus-pop"
  >
    <template #reference>
      <div class="focus-chip" role="group" aria-label="番茄钟">
        <button
          class="focus-chip-main"
          type="button"
          :aria-expanded="open"
          :aria-label="`${phaseLabel}，${clockLabel}，打开番茄钟面板`"
        >
          <span class="focus-chip-dot" :class="{ active: focus.isActive }" />
          <span class="focus-chip-label">{{ phaseLabel }}</span>
          <span class="focus-chip-time numeric" role="timer" :aria-label="clockLabel">
            {{ focus.displayTime }}
          </span>
        </button>
        <button
          class="focus-chip-action"
          :class="{
            solid: actionKind === 'start' || actionKind === 'break',
            word: actionKind === 'takeover' || actionKind === 'break',
          }"
          type="button"
          :aria-label="actionLabel"
          :title="actionLabel"
          :disabled="actionDisabled"
          @click.stop="runPrimary"
        >
          <span v-if="actionKind === 'takeover'" class="focus-chip-word">接管</span>
          <span v-else-if="actionKind === 'break'" class="focus-chip-word">休息</span>
          <el-icon v-else-if="actionKind === 'pause'"><VideoPause /></el-icon>
          <el-icon v-else><VideoPlay /></el-icon>
        </button>
      </div>
    </template>

    <FocusSheet @close="open = false" />
  </el-popover>

  <template v-else>
    <button
      class="focus-mobile-trigger"
      type="button"
      :aria-expanded="open"
      :aria-label="`${phaseLabel} ${clockLabel}，打开番茄钟面板`"
      @click="open = true"
    >
      <span class="focus-mobile-dot" :class="{ active: focus.isActive }" />
      <span class="focus-mobile-label">{{ phaseLabel }}</span>
      <span class="focus-mobile-time numeric">{{ focus.displayTime }}</span>
    </button>

    <el-drawer
      v-model="open"
      direction="btt"
      size="min(680px, 92vh)"
      :with-header="false"
      append-to-body
      class="focus-mobile-sheet"
      modal-class="focus-mobile-modal"
    >
      <FocusSheet handle @close="open = false" />
    </el-drawer>
  </template>
</template>
