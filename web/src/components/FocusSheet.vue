<!-- 番茄钟面板：桌面浮层与手机底部弹层共用的主体。 -->

<script setup lang="ts">
import { computed } from 'vue';
import { CloseBold, VideoPause, VideoPlay } from '@element-plus/icons-vue';
import FocusPanel from './FocusPanel.vue';
import { useFocusStore } from '../stores/focus';

withDefaults(defineProps<{ handle?: boolean }>(), { handle: false });
const emit = defineEmits<{ (event: 'close'): void }>();

const focus = useFocusStore();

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

const sheetState = computed(() => {
  if (focus.pendingBreak) return '待开始休息';
  if (focus.isPaused) return '已暂停';
  if (!focus.isActive) return '准备开始';
  if (focus.phase === 'short_break') return '短休中';
  if (focus.phase === 'long_break') return '长休中';
  return '保持专注';
});
</script>

<template>
  <div class="focus-sheet" role="dialog" aria-label="番茄钟">
    <div v-if="handle" class="focus-sheet-grip" aria-hidden="true" />
    <div class="focus-sheet-head">
      <div>
        <span class="focus-sheet-kicker">{{ phaseLabel }}</span>
        <p v-if="focus.selectedTask" class="focus-sheet-task">任务 · {{ focus.selectedTask.title }}</p>
      </div>
      <button type="button" aria-label="关闭番茄钟面板" title="关闭" @click="emit('close')">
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
      </button>
      <button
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
      <button v-else-if="focus.isRunning" type="button" @click="void focus.pause()">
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
</template>
