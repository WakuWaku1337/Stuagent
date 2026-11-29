<!-- 番茄钟侧栏入口：显示阶段与剩余时间，提供开始、暂停、继续、跳过、休息提示和设置。 -->

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { CloseBold, Setting, VideoPause, VideoPlay } from '@element-plus/icons-vue';
import FocusPanel from './FocusPanel.vue';
import { useFocusStore } from '../stores/focus';

const focus = useFocusStore();
const settingsOpen = ref(false);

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

watch(
  () => focus.error,
  (message) => {
    if (message) ElMessage.error(message);
  },
);

watch(
  () => focus.pendingTask,
  (task) => {
    if (task) settingsOpen.value = false;
  },
);

onMounted(() => {
  void focus.init();
});

/**
 * 关闭设置并开始专注。
 */
function beginFocus(): void {
  settingsOpen.value = false;
  void focus.start();
}

/**
 * 打开设置时刷新今日任务，避免计划页勾选后这里仍是旧列表。
 */
function toggleSettings(): void {
  settingsOpen.value = !settingsOpen.value;
  if (settingsOpen.value) void focus.loadPlanTasks();
}
</script>

<template>
  <section class="focus-dock" aria-label="番茄钟">
    <div class="focus-dock-copy" :title="focus.selectedTask?.title">
      <span class="focus-dock-kicker">{{ phaseLabel }}</span>
      <span class="focus-dock-time numeric" role="timer" :aria-label="clockLabel">
        {{ focus.displayTime }}
      </span>
    </div>

    <div class="focus-dock-actions">
      <button
        v-if="focus.controlledElsewhere"
        class="focus-dock-button takeover"
        type="button"
        aria-label="在本窗口接管专注"
        title="在本窗口接管专注"
        @click="void focus.takeover()"
      >
        在此接管
      </button>
      <button
        v-else-if="focus.pendingBreak"
        class="focus-dock-button takeover rest"
        type="button"
        aria-label="开始休息"
        title="开始休息"
        @click="void focus.startBreak()"
      >
        开始休息
      </button>
      <button
        v-else-if="!focus.isActive"
        class="focus-dock-button primary"
        type="button"
        aria-label="开始专注"
        title="开始专注"
        :disabled="focus.loading"
        @click="beginFocus"
      >
        <el-icon><VideoPlay /></el-icon>
      </button>
      <button
        v-else-if="focus.isRunning"
        class="focus-dock-button"
        type="button"
        aria-label="暂停专注"
        title="暂停专注"
        @click="void focus.pause()"
      >
        <el-icon><VideoPause /></el-icon>
      </button>
      <button
        v-else
        class="focus-dock-button"
        type="button"
        aria-label="继续专注"
        title="继续专注"
        @click="void focus.resume()"
      >
        <el-icon><VideoPlay /></el-icon>
      </button>
      <button
        v-if="focus.pendingBreak && !focus.controlledElsewhere"
        class="focus-dock-button quiet skip-rest"
        type="button"
        aria-label="跳过休息，直接开始专注"
        title="跳过休息，直接开始专注"
        @click="beginFocus"
      >
        跳过
      </button>
      <button
        v-if="focus.isActive && !focus.controlledElsewhere"
        class="focus-dock-button quiet"
        type="button"
        :aria-label="focus.phase === 'focus' ? '跳过本轮' : '结束休息'"
        :title="focus.phase === 'focus' ? '跳过本轮' : '结束休息'"
        @click="void focus.skip()"
      >
        <el-icon><CloseBold /></el-icon>
      </button>
      <button
        v-if="!focus.pendingBreak"
        class="focus-dock-button quiet"
        type="button"
        :aria-label="settingsOpen ? '关闭番茄钟设置' : '打开番茄钟设置'"
        :aria-expanded="settingsOpen"
        :title="settingsOpen ? '关闭番茄钟设置' : '打开番茄钟设置'"
        @click="toggleSettings"
      >
        <el-icon><Setting /></el-icon>
      </button>
    </div>

    <div v-if="settingsOpen" class="focus-settings" role="dialog" aria-label="番茄钟设置">
      <div class="focus-settings-head">
        <span>番茄钟设置</span>
        <button type="button" aria-label="关闭番茄钟设置" title="关闭" @click="settingsOpen = false">
          <el-icon><CloseBold /></el-icon>
        </button>
      </div>
      <FocusPanel />
    </div>

    <div
      v-if="focus.pendingTask"
      class="focus-task-confirm"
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
  </section>
</template>
