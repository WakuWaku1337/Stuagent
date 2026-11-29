<!-- RAG 治理管理页：待复核、冲突裁决、质量事件与版本链。 -->

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  deprecateGovernanceDocument,
  fetchGovernanceSummary,
  fetchVersionChain,
  listGovernanceConflicts,
  listGovernanceDocuments,
  listQualityEvents,
  publishGovernanceDocument,
  rescanGovernanceDocument,
  resolveGovernanceConflict,
  type GovernanceConflict,
  type GovernanceDocument,
  type GovernanceSummary,
  type QualityEvent,
  type VersionItem,
} from '../api/governance';

const summary = ref<GovernanceSummary | null>(null);
const docs = ref<GovernanceDocument[]>([]);
const conflicts = ref<GovernanceConflict[]>([]);
const events = ref<QualityEvent[]>([]);
const versions = ref<VersionItem[]>([]);
const loading = ref(false);
const tab = ref('review');
const conflictStatus = ref('open');
const versionInput = ref('');
const resolveOpen = ref(false);
const resolving = ref(false);
const activeConflict = ref<GovernanceConflict | null>(null);
const resolveForm = reactive({ resolution: '', preferred: '' });

// 窄屏下取消右侧固定列，否则操作列会吃掉表格大部分可用宽度。
const wideTable = ref(false);
function syncWideTable(): void {
  wideTable.value = window.innerWidth >= 1100;
}

const reviewDocs = computed(() =>
  docs.value.filter((doc) => doc.governance_status === 'draft' || doc.governance_status === 'quarantined'),
);

const statusLabels: Record<string, string> = {
  draft: '待复核',
  quarantined: '已隔离',
  published: '已发布',
  verified: '已校验',
  deprecated: '已废弃',
};

const stageLabels: Record<string, string> = {
  ingest: '入库',
  parse: '解析',
  chunk: '切片',
  ocr: '识别',
};

const metricLabels: Record<string, string> = {
  quality_problems: '质量问题',
  metadata_authority: '元数据权威性',
  metadata_source: '元数据来源',
  metadata_grade_or_edition: '年级 / 教材版本',
  metadata_subject: '学科标注',
  structure_chunk_count: '切片数量',
  structure_page_ratio: '页码覆盖率',
  structure_heading_ratio: '章节覆盖率',
  text_avg_chunk_length: '平均切片长度',
  text_cjk_ratio: '中文字符占比',
  text_repetition_ratio: '文本重复率',
  text_garbled_ratio: '乱码率',
  text_empty_chunk_ratio: '空切片占比',
  ocr_skipped: '跳过文字识别',
  ocr_low_confidence_ratio: '低置信页占比',
  ocr_empty_ratio: '空识别页占比',
  ocr_failed_ratio: '识别失败页占比',
};

const actionLabels: Record<string, string> = {
  pass: '通过',
  review: '待复核',
  quarantine: '隔离',
};

function displayLabel(map: Record<string, string>, value: string): string {
  return map[value] ?? value;
}

function displayNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

function actionTagType(action: string): 'success' | 'warning' | 'danger' | 'info' {
  if (action === 'pass') return 'success';
  if (action === 'review') return 'warning';
  if (action === 'quarantine') return 'danger';
  return 'info';
}

function fmt(value: number | null | undefined): string {
  return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—';
}

function statusType(status: string): 'success' | 'warning' | 'danger' | 'info' {
  if (status === 'published') return 'success';
  if (status === 'draft') return 'warning';
  if (status === 'quarantined' || status === 'deprecated') return 'danger';
  return 'info';
}

function severityType(severity: string): 'danger' | 'warning' | 'info' {
  return severity === 'high' ? 'danger' : severity === 'medium' ? 'warning' : 'info';
}

function errorText(error: unknown): string {
  if (typeof error === 'object' && error && 'response' in error) {
    const response = (error as { response?: { data?: { message?: string } } }).response;
    if (response?.data?.message) return response.data.message;
  }
  return error instanceof Error ? error.message : String(error);
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    const [summaryData, docList] = await Promise.all([fetchGovernanceSummary(), listGovernanceDocuments()]);
    summary.value = summaryData;
    docs.value = docList;
  } catch (error) {
    ElMessage.error(errorText(error));
  } finally {
    loading.value = false;
  }
}

async function loadConflicts(): Promise<void> {
  try {
    conflicts.value = await listGovernanceConflicts(conflictStatus.value);
  } catch (error) {
    ElMessage.error(errorText(error));
  }
}

async function loadEvents(): Promise<void> {
  try {
    events.value = await listQualityEvents();
  } catch (error) {
    ElMessage.error(errorText(error));
  }
}

async function publish(docLike: unknown, force = false): Promise<void> {
  const doc = docLike as GovernanceDocument;
  try {
    if (force) {
      await ElMessageBox.confirm('强制发布会跳过质量分与高危冲突检查，确定继续？', '强制发布', { type: 'warning' });
    }
    await publishGovernanceDocument(doc.document_id, force);
    ElMessage.success(force ? '已强制发布' : '已发布');
    await load();
  } catch (error) {
    if (error === 'cancel') return;
    ElMessage.error(errorText(error));
  }
}

async function deprecate(docLike: unknown): Promise<void> {
  const doc = docLike as GovernanceDocument;
  try {
    await ElMessageBox.confirm(`废弃《${doc.filename}》后将从检索中移除，确定？`, '废弃文档', { type: 'warning' });
    await deprecateGovernanceDocument(doc.document_id);
    ElMessage.success('已废弃');
    await load();
  } catch (error) {
    if (error === 'cancel') return;
    ElMessage.error(errorText(error));
  }
}

async function rescan(docLike: unknown): Promise<void> {
  const doc = docLike as GovernanceDocument;
  try {
    await rescanGovernanceDocument(doc.document_id);
    ElMessage.success('已加入冲突检测队列');
  } catch (error) {
    ElMessage.error(errorText(error));
  }
}

function openResolve(conflictLike: unknown): void {
  const conflict = conflictLike as GovernanceConflict;
  activeConflict.value = conflict;
  resolveForm.resolution = '';
  resolveForm.preferred = conflict.preferred_chunk_id ?? '';
  resolveOpen.value = true;
}

async function submitResolve(): Promise<void> {
  if (!activeConflict.value) return;
  if (resolveForm.resolution.trim().length < 5) {
    ElMessage.warning('裁决说明至少 5 个字');
    return;
  }
  resolving.value = true;
  try {
    await resolveGovernanceConflict(activeConflict.value.conflict_id, {
      resolution: resolveForm.resolution.trim(),
      preferred_chunk_id: resolveForm.preferred || undefined,
    });
    ElMessage.success('已裁决');
    resolveOpen.value = false;
    await Promise.all([load(), loadConflicts()]);
  } catch (error) {
    ElMessage.error(errorText(error));
  } finally {
    resolving.value = false;
  }
}

async function loadVersions(): Promise<void> {
  if (!versionInput.value.trim()) return;
  try {
    versions.value = await fetchVersionChain(versionInput.value.trim());
  } catch (error) {
    ElMessage.error(errorText(error));
  }
}

async function refreshTab(name: string | number): Promise<void> {
  if (name === 'conflicts') await loadConflicts();
  if (name === 'events') await loadEvents();
  if (name === 'versions' && versionInput.value.trim()) await loadVersions();
}

onMounted(() => {
  syncWideTable();
  window.addEventListener('resize', syncWideTable, { passive: true });
  void load();
  void loadConflicts();
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', syncWideTable);
});
</script>

<template>
  <section class="page governance-view">
    <header class="head">
      <div>
        <h1>知识库治理台</h1>
        <p class="sub">清洗、质量门、冲突裁决与版本发布，默认只让已发布文档进入检索。</p>
      </div>
      <el-button :loading="loading" @click="load">刷新</el-button>
    </header>

    <div v-if="summary" class="stats">
      <div class="stat">
        <span>文档总数</span>
        <strong>{{ summary.documents.total }}</strong>
      </div>
      <div class="stat">
        <span>已发布</span>
        <strong>{{ summary.documents.by_status.published ?? 0 }}</strong>
      </div>
      <div class="stat">
        <span>待复核 / 隔离</span>
        <strong>{{ (summary.documents.by_status.draft ?? 0) + (summary.documents.by_status.quarantined ?? 0) }}</strong>
      </div>
      <div class="stat">
        <span>开放冲突</span>
        <strong>{{ summary.conflicts.open }}</strong>
      </div>
      <div class="stat">
        <span>平均质量分</span>
        <strong>{{ summary.documents.avg_quality_score ?? '—' }}</strong>
      </div>
    </div>

    <el-tabs v-model="tab" class="tabs" @tab-change="refreshTab">
      <el-tab-pane label="待复核" name="review">
        <el-table :data="reviewDocs" empty-text="没有待复核文档" stripe>
          <el-table-column prop="filename" label="文档" min-width="220" show-overflow-tooltip />
          <el-table-column prop="subject" label="学科" width="90" />
          <el-table-column prop="edition" label="教材版本" width="130" />
          <el-table-column label="质量分" width="90">
            <template #default="{ row }">{{ row.quality_score ?? '—' }}</template>
          </el-table-column>
          <el-table-column label="状态" width="100">
            <template #default="{ row }">
              <el-tag :type="statusType(row.governance_status)">{{ statusLabels[row.governance_status] ?? row.governance_status }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="切片" width="80" prop="chunk_count" />
          <el-table-column label="操作" width="250" :fixed="wideTable ? 'right' : false">
            <template #default="{ row }">
              <div class="row-actions">
                <el-button size="small" type="primary" @click="publish(row)">发布</el-button>
                <el-button size="small" @click="publish(row, true)">强制</el-button>
                <el-button size="small" @click="rescan(row)">重扫</el-button>
                <el-button size="small" type="danger" plain @click="deprecate(row)">废弃</el-button>
              </div>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane label="冲突" name="conflicts">
        <div class="toolbar">
          <el-select v-model="conflictStatus" style="width: 140px" @change="loadConflicts">
            <el-option label="开放" value="open" />
            <el-option label="已裁决" value="resolved" />
          </el-select>
        </div>
        <el-table :data="conflicts" empty-text="没有冲突" stripe>
          <el-table-column prop="type" label="类型" width="90" />
          <el-table-column label="严重度" width="90">
            <template #default="{ row }">
              <el-tag :type="severityType(row.severity)">{{ row.severity }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="scope_key" label="知识点" min-width="140" show-overflow-tooltip />
          <el-table-column prop="document_a" label="文档 A" width="100" show-overflow-tooltip />
          <el-table-column prop="document_b" label="文档 B" width="100" show-overflow-tooltip />
          <el-table-column prop="evidence_a" label="证据 A" min-width="200" show-overflow-tooltip />
          <el-table-column prop="evidence_b" label="证据 B" min-width="200" show-overflow-tooltip />
          <el-table-column label="操作" width="100" fixed="right">
            <template #default="{ row }">
              <el-button v-if="row.status === 'open'" size="small" type="primary" @click="openResolve(row)">裁决</el-button>
              <span v-else>{{ row.preferred_chunk_id ?? '—' }}</span>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane label="质量事件" name="events">
        <el-table :data="events" empty-text="没有质量事件" stripe>
          <el-table-column label="文档" min-width="220" show-overflow-tooltip>
            <template #default="{ row }">{{ row.filename || row.document_id }}</template>
          </el-table-column>
          <el-table-column label="阶段" width="80">
            <template #default="{ row }">{{ displayLabel(stageLabels, row.stage) }}</template>
          </el-table-column>
          <el-table-column label="指标" min-width="200">
            <template #default="{ row }">{{ displayLabel(metricLabels, row.metric) }}</template>
          </el-table-column>
          <el-table-column label="值" width="100">
            <template #default="{ row }">{{ displayNumber(row.value) }}</template>
          </el-table-column>
          <el-table-column label="阈值" width="90">
            <template #default="{ row }">{{ displayNumber(row.threshold) }}</template>
          </el-table-column>
          <el-table-column label="动作" width="100">
            <template #default="{ row }">
              <el-tag size="small" :type="actionTagType(row.action)">
                {{ displayLabel(actionLabels, row.action) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="detail" label="说明" min-width="220" show-overflow-tooltip />
          <el-table-column label="时间" width="170">
            <template #default="{ row }">{{ fmt(row.created_at) }}</template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane label="版本链" name="versions">
        <div class="toolbar">
          <el-input v-model="versionInput" placeholder="输入 document_id" style="max-width: 360px" clearable />
          <el-button type="primary" @click="loadVersions">查询</el-button>
        </div>
        <el-table :data="versions" empty-text="没有版本记录" stripe>
          <el-table-column prop="version" label="版本" width="80" />
          <el-table-column prop="filename" label="文档" min-width="220" />
          <el-table-column prop="document_id" label="document_id" min-width="220" show-overflow-tooltip />
          <el-table-column label="状态" width="100">
            <template #default="{ row }">
              <el-tag :type="statusType(row.governance_status)">{{ statusLabels[row.governance_status] ?? row.governance_status }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="quality_score" label="质量分" width="90" />
          <el-table-column prop="supersedes" label="替代" min-width="160" show-overflow-tooltip />
          <el-table-column label="创建时间" width="170">
            <template #default="{ row }">{{ fmt(row.created_at) }}</template>
          </el-table-column>
        </el-table>
      </el-tab-pane>
    </el-tabs>

    <el-dialog v-model="resolveOpen" title="冲突裁决" width="560px">
      <div v-if="activeConflict" class="resolve-body">
        <p class="resolve-title">{{ activeConflict.scope_key || '未标注知识点' }} · {{ activeConflict.type }} · {{ activeConflict.severity }}</p>
        <el-radio-group v-model="resolveForm.preferred">
          <el-radio value="">保留双方，仅记录裁决</el-radio>
          <el-radio :value="activeConflict.chunk_a">以 A 为准</el-radio>
          <el-radio :value="activeConflict.chunk_b">以 B 为准</el-radio>
        </el-radio-group>
        <el-input v-model="resolveForm.resolution" type="textarea" :rows="3" placeholder="裁决说明，例如：以人教版 2024 版为准，B 为旧版表述" />
      </div>
      <template #footer>
        <el-button @click="resolveOpen = false">取消</el-button>
        <el-button type="primary" :loading="resolving" @click="submitResolve">提交裁决</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<style scoped>
.governance-view {
  max-width: none;
  padding-inline: 30px;
}
.head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
h1 { margin: 0; font-size: 30px; }
.sub { margin: 8px 0 0; color: var(--muted); }
.stats { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 14px; margin: 22px 0 8px; }
.stat { padding: 14px 16px; border: 1px solid #e5e7eb; border-radius: 12px; background: #fff; }
.stat span { display: block; color: #6b7280; font-size: 13px; }
.stat strong { display: block; margin-top: 6px; font-size: 24px; }
.tabs { margin-top: 18px; }
.toolbar { display: flex; gap: 10px; margin-bottom: 12px; }
.resolve-body { display: grid; gap: 14px; }
.resolve-title { margin: 0; color: #374151; font-weight: 650; }
.row-actions { display: flex; flex-wrap: nowrap; align-items: center; gap: 6px; }
:deep(.row-actions .el-button) { margin-left: 0; }
:deep(.el-table) { border-radius: 12px; }
@media (max-width: 1100px) {
  .stats { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .stats .stat:last-child { grid-column: span 2; }
}
@media (max-width: 900px) {
  .governance-view { padding-inline: 18px; }
}
@media (max-width: 720px) {
  .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .stats .stat:last-child { grid-column: 1 / -1; }
}
</style>
