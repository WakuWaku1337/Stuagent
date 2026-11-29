<!-- 主导航侧栏：根据登录状态和角色展示学习、工具与管理入口。 -->

<script setup lang="ts">
import { useRoute } from 'vue-router';
import {
  Calendar,
  ChatDotRound,
  Clock,
  Collection,
  Connection,
  DataAnalysis,
  DataBoard,
  DataLine,
  EditPen,
  FolderOpened,
  Management,
  MagicStick,
  Notebook,
  Setting,
  Timer,
  TrendCharts,
  UserFilled,
} from '@element-plus/icons-vue';
import type { Component } from 'vue';

import { computed } from 'vue';
import { useAuthStore } from '../stores/auth';
import FocusTimer from './FocusTimer.vue';

defineEmits<{ navigate: [] }>();

interface NavItem {
  to: string;
  label: string;
  icon: Component;
  adminOnly?: boolean;
}

const groups: { label: string; items: NavItem[] }[] = [
  {
    label: '学习',
    items: [
      { to: '/', label: '学习台', icon: DataBoard },
      { to: '/plan', label: '学习计划', icon: Calendar },
      { to: '/chat', label: '智学对话', icon: ChatDotRound },
      { to: '/documents', label: '资料库', icon: Collection },
      { to: '/visualize', label: '统一可视化', icon: MagicStick },
    ],
  },
  {
    label: '练习',
    items: [
      { to: '/quiz', label: '智能出题', icon: EditPen },
      { to: '/exam', label: '模拟考试', icon: Timer },
      { to: '/wrongbook', label: '错题本', icon: Notebook },
    ],
  },
  {
    label: '洞察',
    items: [
      { to: '/mastery', label: '掌握度', icon: DataAnalysis },
      { to: '/review', label: '考试复盘', icon: TrendCharts },
      { to: '/tasks', label: '后台任务', icon: Clock },
    ],
  },
  {
    label: '系统',
    items: [
      { to: '/admin', label: '账号管理', icon: UserFilled, adminOnly: true },
      { to: '/governance', label: '知识库治理', icon: Management, adminOnly: true },
      { to: '/my-model', label: '我的模型', icon: Setting },
      { to: '/usage', label: '用量统计', icon: DataLine },
      { to: '/storage', label: '存储治理', icon: FolderOpened, adminOnly: true },
      { to: '/mcp', label: 'MCP 扩展', icon: Connection, adminOnly: true },
      { to: '/settings', label: '平台兜底', icon: Setting, adminOnly: true },
    ],
  },
];

const auth = useAuthStore();
const visibleGroups = computed(() =>
  groups
    .map((group) => ({
      ...group,
      items: group.items.filter(
        (item) => !item.adminOnly || !auth.enabled || auth.user?.role === 'admin',
      ),
    }))
    .filter((group) => group.items.length > 0),
);

const route = useRoute();

function isActive(to: string) {
  return to === '/' ? route.path === '/' : route.path.startsWith(to);
}
</script>

<template>
  <div class="nav-shell">
    <router-link to="/" class="brand" @click="$emit('navigate')">
      <span class="brand-mark" aria-hidden="true"><span /><span /><span /><span /></span>
      <span>
        <span class="brand-name">智学</span>
        <span class="brand-tag">EDUPI</span>
      </span>
    </router-link>

    <nav class="nav" aria-label="主导航">
      <div v-for="group in visibleGroups" :key="group.label" class="nav-group">
        <p class="nav-group-label">{{ group.label }}</p>
        <router-link
          v-for="item in group.items"
          :key="item.to"
          :to="item.to"
          class="nav-item"
          :class="{ active: isActive(item.to) }"
          @click="$emit('navigate')"
        >
          <el-icon class="nav-icon"><component :is="item.icon" /></el-icon>
          <span>{{ item.label }}</span>
        </router-link>
      </div>
    </nav>

    <FocusTimer />

    <div class="nav-foot">
      EduPi 0.1 · 高中学习智能体
    </div>
  </div>
</template>
