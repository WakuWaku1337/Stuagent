<!-- 番茄钟手机入口：顶栏胶囊与底部专注面板。 -->

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { CloseBold, VideoPause, VideoPlay } from '@element-plus/icons-vue';
import FocusPanel from './FocusPanel.vue';
import { useFocusStore } from '../stores/focus';

const focus = useFocusStore();
const open = ref(false);
const mobileQuery = window.matchMedia('(max-width: 900px)');
const isMobile = ref(mobileQuery.matches);

const phaseLabel = computed(() => {
  if (focus.controlledElsewhere) return '其他窗口';
  if (focus.pendingBreak) return '待休息';
  if (!focus.isActive) return focus.selectedTask ? '任务' : '专注';
  if (focus.isPaused) return '已暂停';
  if (focus.phase === 'short_break') return '短休';
  if (focus.phase === 'long_break') return '长休';
  return '专注中';
});

const clockLabel = computed(() => {
  if (focus.pendingBreak) return `待休息 ${focus.displayTime}`;
  return `剩余 ${focus.displayTime}`;
});

const sheetState = computed(() => {
  if (focus.pendingBreak) return '待开始休息';
  if (focus.isPaused) return '已暂停';
  if (!focus.isActive) return '准备开始';
  if (focus.phase === 'short_break') return '短休中';
  if (focus.phase === 'long_break') return '长休中';
  return '保持专注';
});

/**
 * 只在手机布局下响应视口切换；桌面不弹底部面板。
 */
function syncViewport(event: MediaQueryListEvent): void {
  isMobile.value = event.matches;
  if (!event.matches) open.value = false;
}

onMounted(() => {
  mobileQuery.addEventListener('change', syncViewport);
  void focus.init();
});

onBeforeUnmount(() => {
  mobileQuery.removeEventListener('change', syncViewport);
});

watch(
  () => focus.pendingTask,
  (task) => {
    if (task && isMobile.value) open.value = true;
  },
);

/**
 * 打开底部面板前刷新今日任务。
 */
function openSheet(): void {
  open.value = true;
  void focus.loadPlanTasks();
}
</script>

<template>
  <button
    class="focus-mobile-trigger"
    type="button"
    :aria-expanded="open"
    :aria-label="`${phaseLabel} ${clockLabel}，打开番茄钟面板`"
    @click="openSheet"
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
    <div class="focus-sheet" role="dialog" aria-label="番茄钟">
      <div class="focus-sheet-grip" aria-hidden="true" />
      <div class="focus-sheet-head">
        <div>
          <span class="focus-sheet-kicker">{{ phaseLabel }}</span>
          <p v-if="focus.selectedTask" class="focus-sheet-task">任务 · {{ focus.selectedTask.title }}</p>
        </div>
        <button type="button" aria-label="关闭番茄钟面板" title="关闭" @click="open = false">
          <el-icon><CloseBold /></el-icon>
        </button>
      </div>

      <div class="focus-sheet-timer">
        <span class="numeric" role="timer" :aria-label="clockLabel">{{ focus.displayTime }}</span>
        <span class="focus-sheet-state">{{ sheetState }}</span>
      </div>

      <div class="focus-sheet-actions">
        <button
          v-if="focus.controlledElsewhere"
          type="button"
          class="primary"
          @click="void focus.takeover()"
        >
          在此接管
        </button>        <button
          v-else-if="focus.pendingBreak"
          type="button"
          class="primary"
          @click="void focus.startBreak()"
        >
          开始休息
        </button>
        <button
          v-else-if="!focus.isActive"
          type="button"
          class="primary"
          :disabled="focus.loading"
          @click="void focus.start()"
        >
          <el-icon><VideoPlay /></el-icon>
          开始专注
        </button>
        <button
          v-else-if="focus.isRunning"
          type="button"
          @click="void focus.pause()"
        >
          <el-icon><VideoPause /></el-icon>
          暂停
        </button>
        <button v-else type="button" @click="void focus.resume()">
          <el-icon><VideoPlay /></el-icon>
          继续
        </button>
        <button
          v-if="focus.pendingBreak && !focus.controlledElsewhere"
          type="button"
          class="quiet"
          @click="void focus.start()"
        >
          跳过休息
        </button>
        <button
          v-if="focus.isActive && !focus.controlledElsewhere"
          type="button"
          class="quiet"
          @click="void focus.skip()"
        >
          {{ focus.phase === 'focus' ? '跳过本轮' : '结束休息' }}
        </button>
      </div>

      <div
        v-if="focus.pendingTask"
        class="focus-sheet-confirm"
        :class="{ invalid: focus.pendingTask.status === 'invalid' }"
        role="alertdialog"
        aria-live="polite"
      >
        <p class="focus-task-confirm-kicker">
          {{ focus.pendingTask.status === 'invalid' ? '任务不可用' : '本轮完成' }}
        </p>
        <p class="focus-task-confirm-title">{{ focus.pendingTask.title }}</p>
        <p v-if="focus.pendingTask.status === 'confirm'" class="focus-task-confirm-copy">
          这一轮专注对应这个任务，标记为完成？
        </p>
        <p v-else class="focus-task-confirm-copy">
          {{ focus.pendingTask.message || '正在核对任务状态…' }}
        </p>
        <div v-if="focus.pendingTask.status === 'confirm'" class="focus-task-confirm-actions">
          <button type="button" class="primary" @click="void focus.confirmTask()">标记完成</button>
          <button type="button" class="quiet" @click="focus.dismissTask()">暂不</button>
        </div>
        <div v-else-if="focus.pendingTask.status === 'invalid'" class="focus-task-confirm-actions">
          <router-link to="/plan" class="focus-task-link">查看学习计划</router-link>
          <button type="button" class="quiet" @click="focus.dismissTask()">关闭</button>
        </div>
      </div>

      <FocusPanel />
    </div>
  </el-drawer>
</template>
