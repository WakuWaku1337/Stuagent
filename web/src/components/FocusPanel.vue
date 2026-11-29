<!-- 番茄钟设置与统计面板：桌面浮层和手机底部弹层共用。 -->

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useFocusStore } from '../stores/focus';

const focus = useFocusStore();
const panelTab = ref<'settings' | 'stats'>('settings');
const statsMax = computed(() => Math.max(1, ...(focus.stats?.days.map((day) => day.minutes) ?? [0])));
const durations = [15, 25, 45] as const;

/**
 * 设置开关；异步保存失败时 store 会回滚并同步。
 */
function toggle(key: 'autoStartBreak' | 'autoStartNext' | 'soundEnabled'): void {
  void focus.updateSettings({ [key]: !focus.settings[key] });
}

/**
 * 选择今日任务；再次点击已选任务回到自由专注。
 */
function chooseTask(taskId: string): void {
  const task = focus.planTasks.find((item) => item.taskId === taskId) ?? null;
  focus.selectTask(focus.selectedTask?.taskId === taskId ? null : task);
}

/**
 * 打开统计并读取最新数据。
 */
function openStats(): void {
  panelTab.value = 'stats';
  void focus.loadStats();
}

/**
 * 柱状图高度百分比。
 */
function barPercent(minutes: number): string {
  return `${Math.max(2, Math.round((minutes / statsMax.value) * 100))}%`;
}

/**
 * 当前任务筛选值，格式为 planId|taskId。
 */
function taskFilterValue(): string {
  const filter = focus.statsFilter;
  return filter.taskId ? `${filter.planId ?? ''}|${filter.taskId}` : '';
}

/**
 * 切换任务筛选，保留学科筛选。
 */
function onTaskFilter(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  const [planId, taskId] = value.split('|');
  void focus.loadStats({
    subject: focus.statsFilter.subject,
    planId: taskId ? planId : undefined,
    taskId: taskId || undefined,
  });
}

/**
 * 切换学科筛选，保留任务筛选。
 */
function onSubjectFilter(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  void focus.loadStats({ ...focus.statsFilter, subject: value || undefined });
}

/**
 * 最近记录的时间展示。
 */
function recordTime(ms: number): string {
  return new Date(ms).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}
</script>

<template>
  <div class="focus-panel">
    <div class="focus-panel-tabs" role="tablist" aria-label="番茄钟面板">
      <button
        type="button"
        role="tab"
        :aria-selected="panelTab === 'settings'"
        :class="{ active: panelTab === 'settings' }"
        @click="panelTab = 'settings'"
      >
        设置
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="panelTab === 'stats'"
        :class="{ active: panelTab === 'stats' }"
        @click="openStats"
      >
        统计
      </button>
    </div>

    <div v-if="panelTab === 'settings'" class="focus-settings-body">
      <div class="focus-task-picker">
        <div class="focus-setting-label">今日任务</div>
        <div class="focus-task-list">
          <button
            type="button"
            class="focus-task-item"
            :class="{ active: !focus.selectedTask }"
            @click="focus.selectTask(null)"
          >
            自由专注
          </button>
          <button
            v-for="task in focus.planTasks"
            :key="task.taskId"
            type="button"
            class="focus-task-item"
            :class="{ active: focus.selectedTask?.taskId === task.taskId }"
            @click="chooseTask(task.taskId)"
          >
            <span class="focus-task-title">{{ task.title }}</span>
            <span v-if="task.subject || task.minutes" class="focus-task-meta">
              {{ task.subject || '' }}<span v-if="task.subject && task.minutes"> · </span
              ><span v-if="task.minutes">{{ task.minutes }} 分钟</span>
            </span>
          </button>
          <p v-if="focus.planTasks.length === 0" class="focus-task-empty">今天没有未完成的计划任务。</p>
        </div>
      </div>

      <div class="focus-setting">
        <span class="focus-setting-label">专注时长</span>
        <div class="focus-duration" role="group" aria-label="专注时长">
          <button
            v-for="minute in durations"
            :key="minute"
            type="button"
            :class="{ active: focus.settings.focusMinutes === minute }"
            :aria-pressed="focus.settings.focusMinutes === minute"
            @click="void focus.updateSettings({ focusMinutes: minute })"
          >
            {{ minute }}
          </button>
        </div>
      </div>

      <button
        class="focus-setting focus-switch-row"
        type="button"
        role="switch"
        :aria-checked="focus.settings.autoStartBreak"
        @click="toggle('autoStartBreak')"
      >
        <span>自动开始休息</span>
        <span class="focus-switch" :class="{ on: focus.settings.autoStartBreak }"><span /></span>
      </button>
      <button
        class="focus-setting focus-switch-row"
        type="button"
        role="switch"
        :aria-checked="focus.settings.autoStartNext"
        @click="toggle('autoStartNext')"
      >
        <span>全自动下一轮</span>
        <span class="focus-switch" :class="{ on: focus.settings.autoStartNext }"><span /></span>
      </button>
      <button
        class="focus-setting focus-switch-row"
        type="button"
        role="switch"
        :aria-checked="focus.settings.soundEnabled"
        @click="toggle('soundEnabled')"
      >
        <span>提示音</span>
        <span class="focus-switch" :class="{ on: focus.settings.soundEnabled }"><span /></span>
      </button>
      <p v-if="!focus.notifySupported" class="focus-settings-note">
        当前为 HTTP 环境，系统通知不可用；到点仍会提示音并更新标签标题。
      </p>
      <button
        v-else
        class="focus-setting focus-switch-row"
        type="button"
        role="switch"
        :aria-checked="focus.notifyEnabled"
        @click="void focus.toggleNotifications()"
      >
        <span>系统通知</span>
        <span class="focus-switch" :class="{ on: focus.notifyEnabled }"><span /></span>
      </button>
      <p class="focus-settings-note">已有会话按开始时的时长继续，不回溯修改。</p>
    </div>

    <div v-else class="focus-stats">
      <div v-if="focus.statsLoading" class="focus-stats-state">正在读取统计…</div>
      <div v-else-if="focus.statsError" class="focus-stats-state">
        <p>{{ focus.statsError }}</p>
        <button type="button" @click="void focus.loadStats()">重试</button>
      </div>
      <template v-else-if="focus.stats">
        <div class="focus-stats-metrics">
          <div>
            <strong class="numeric">{{ focus.stats.today.minutes }}</strong>
            <span>今日分钟</span>
          </div>
          <div>
            <strong class="numeric">{{ focus.stats.today.pomodoros }}</strong>
            <span>完成番茄</span>
          </div>
          <div>
            <strong class="numeric">{{ focus.stats.streakDays }}</strong>
            <span>连续天数</span>
          </div>
        </div>

        <div class="focus-stats-filters">
          <label>
            <span>任务</span>
            <select :value="taskFilterValue()" aria-label="按任务筛选" @change="onTaskFilter">
              <option value="">全部任务</option>
              <option
                v-for="task in focus.stats.filters.tasks"
                :key="`${task.planId ?? ''}|${task.taskId}`"
                :value="`${task.planId ?? ''}|${task.taskId}`"
              >
                {{ task.title }}<template v-if="task.subject"> · {{ task.subject }}</template>
              </option>
            </select>
          </label>
          <label>
            <span>学科</span>
            <select
              :value="focus.statsFilter.subject ?? ''"
              aria-label="按学科筛选"
              @change="onSubjectFilter"
            >
              <option value="">全部学科</option>
              <option v-for="subject in focus.stats.filters.subjects" :key="subject" :value="subject">
                {{ subject }}
              </option>
            </select>
          </label>
        </div>

        <div class="focus-stats-heading">近 7 天</div>
        <div class="focus-stats-chart" aria-label="近 7 天专注分钟">
          <div
            v-for="day in focus.stats.days"
            :key="day.date"
            class="focus-stat-day"
            :title="`${day.date} ${day.minutes} 分钟 · ${day.pomodoros} 个番茄`"
          >
            <div class="focus-stat-track">
              <span :style="{ height: barPercent(day.minutes) }" />
            </div>
            <span class="focus-stat-label">{{ day.label }}</span>
          </div>
        </div>

        <div class="focus-stats-heading">最近记录</div>
        <ul v-if="focus.stats.recent.length" class="focus-stats-recent">
          <li v-for="record in focus.stats.recent" :key="record.sessionId">
            <div class="focus-record-title">{{ record.taskTitle || '自由专注' }}</div>
            <div class="focus-record-meta">
              <span>{{ recordTime(record.completedAt) }}</span>
              <span>{{ record.minutes }} 分钟</span>
              <span v-if="record.subject">{{ record.subject }}</span>
            </div>
          </li>
        </ul>
        <p v-else class="focus-stats-empty">还没有完成的专注记录。</p>
      </template>
    </div>
  </div>
</template>
