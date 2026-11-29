<!-- 我的模型：每个账号接入自己的 API Key、模型与生成参数。 -->

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Check, Connection, Delete, Key, Plus, Setting } from '@element-plus/icons-vue';
import { meApi, type MyModelInfo, type MyModelKeyInfo } from '../api/me';
import type { ReasoningLevel } from '../api/data';

interface ScenarioRow {
  key: string;
  label: string;
  note: string;
  temperature?: number;
  topP?: number;
  maxTokens?: number;
}

const scenarioMeta = [
  { key: 'chat', label: '答疑对话', note: '主讲 / 解题' },
  { key: 'quiz', label: '出题与题库', note: '出题 / 提取' },
  { key: 'review', label: '考试复盘', note: '识别 / 报告' },
  { key: 'courseware', label: '交互课件', note: 'HTML 生成' },
];

const loading = ref(true);
const saving = ref(false);
const testing = ref(false);
const savingKey = ref(false);
const deletingKeyId = ref('');
const errorMessage = ref('');
const testMessage = ref('');
const model = ref<MyModelInfo | null>(null);
const keys = ref<MyModelKeyInfo[]>([]);

const selectedProvider = ref('');
const selectedModel = ref('');
const baseUrl = ref('');
const contextLength = ref(131072);
const reasoning = ref<ReasoningLevel>('medium');
const keyForm = ref({ label: '', apiKey: '' });
const showAdvanced = ref(false);
const generation = ref({
  temperature: 0.5,
  topP: 0.95,
  maxTokens: 8192,
  monthlyBudget: 0,
});
const scenarioRows = ref<ScenarioRow[]>([]);

const providerDef = computed(() => model.value?.providers.find((item) => item.id === selectedProvider.value));
const modelOptions = computed(() => providerDef.value?.models ?? []);
const requiresKey = computed(() => providerDef.value?.requiresKey ?? true);
const officialBaseUrl = computed(() => providerDef.value?.baseUrl ?? '');
const effectiveBaseUrl = computed(() =>
  model.value?.policy.allowCustomBaseUrl
    ? baseUrl.value.trim() || officialBaseUrl.value
    : officialBaseUrl.value,
);
const sourceLabel = computed(() => {
  if (!model.value) return '加载中';
  if (model.value.configured === false) return '尚未配置';
  if (model.value.source === 'user') return '自己的 Key';
  if (model.value.source === 'platform') return '平台兜底';
  return '尚未配置';
});
const sourceTone = computed(() => {
  if (!model.value) return 'muted';
  if (model.value.source === 'user') return 'ok';
  if (model.value.source === 'platform') return 'warn';
  return 'muted';
});
const activeKeys = computed(() => keys.value.filter((key) => key.source === 'db' && key.status === 'active'));
const keyCount = computed(() => keys.value.filter((key) => key.source === 'db').length);
const formattedCost = computed(() => `$${generation.value.monthlyBudget.toFixed(2)}`);

function applyModel(data: MyModelInfo) {
  model.value = data;
  const availableProviders = data.providers.map((item) => item.id);
  const providerId = availableProviders.includes(data.provider)
    ? data.provider
    : data.providers[0]?.id ?? '';
  const fallbackProvider = data.providers.find((item) => item.id === providerId);
  const fallbackModel = fallbackProvider?.models[0];
  selectedProvider.value = providerId;
  selectedModel.value = providerId === data.provider ? data.model : fallbackModel?.id ?? '';
  baseUrl.value =
    providerId === data.provider && data.policy.allowCustomBaseUrl
      ? data.baseUrl
      : fallbackProvider?.baseUrl ?? '';
  contextLength.value =
    (providerId === data.provider ? data.contextLength : fallbackModel?.contextWindow) || 131072;
  reasoning.value = data.reasoning;
  generation.value = {
    temperature: data.temperature,
    topP: data.topP,
    maxTokens: data.maxTokens,
    monthlyBudget: data.monthlyBudget,
  };
  scenarioRows.value = scenarioMeta.map((meta) => {
    const params = data.scenarioParams[meta.key] ?? {};
    return {
      ...meta,
      temperature: params.temperature,
      topP: params.topP,
      maxTokens: params.maxTokens,
    };
  });
}

async function load(showMessage = false) {
  loading.value = true;
  errorMessage.value = '';
  try {
    const data = await meApi.model();
    applyModel(data);
    if (selectedProvider.value) await loadKeys(selectedProvider.value);
    if (showMessage) ElMessage.success('已刷新');
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error);
  } finally {
    loading.value = false;
  }
}

async function loadKeys(providerId: string) {
  if (!providerId) {
    keys.value = [];
    return;
  }
  try {
    const data = await meApi.keys(providerId);
    keys.value = data.keys;
  } catch {
    keys.value = [];
  }
}

async function onProviderChange(providerId: string) {
  const provider = model.value?.providers.find((item) => item.id === providerId);
  selectedModel.value = provider?.models[0]?.id ?? '';
  baseUrl.value = provider?.baseUrl ?? '';
  contextLength.value = provider?.models[0]?.contextWindow ?? 131072;
  testMessage.value = '';
  await loadKeys(providerId);
}

function suggestModels(query: string, callback: (items: { value: string; label: string }[]) => void) {
  const keyword = query.trim().toLowerCase();
  const suggestions = modelOptions.value
    .filter(
      (item) =>
        !keyword ||
        item.id.toLowerCase().includes(keyword) ||
        item.name.toLowerCase().includes(keyword),
    )
    .map((item) => ({
      value: item.id,
      label: item.name && item.name !== item.id ? `${item.name} · ${item.id}` : item.id,
    }));
  callback(suggestions);
}

async function saveModel() {
  const modelId = selectedModel.value.trim();
  if (!selectedProvider.value || !modelId) {
    ElMessage.warning('请选择服务商并填写模型 ID');
    return;
  }
  saving.value = true;
  testMessage.value = '';
  try {
    const payloadBaseUrl = effectiveBaseUrl.value;
    await meApi.updateModel({
      provider: selectedProvider.value,
      model: modelId,
      baseUrl: payloadBaseUrl,
      contextLength: contextLength.value,
    });
    await meApi.updateReasoning(reasoning.value);
    await load();
    ElMessage.success('模型已保存，下一轮对话生效');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error));
  } finally {
    saving.value = false;
  }
}

async function testConnection() {
  const modelId = selectedModel.value.trim();
  if (!selectedProvider.value || !modelId) {
    ElMessage.warning('请先选择服务商并填写模型 ID');
    return;
  }
  testing.value = true;
  testMessage.value = '';
  try {
    const result = await meApi.test({
      provider: selectedProvider.value,
      model: modelId,
      baseUrl: effectiveBaseUrl.value,
      apiKey: keyForm.value.apiKey.trim() || undefined,
    });
    testMessage.value = `连接成功，延迟 ${result.latencyMs}ms`;
    ElMessage.success(testMessage.value);
  } catch (error) {
    testMessage.value = error instanceof Error ? error.message : String(error);
    ElMessage.error(testMessage.value);
  } finally {
    testing.value = false;
  }
}

async function saveGeneration() {
  saving.value = true;
  try {
    const overrides: Record<string, { temperature?: number; topP?: number; maxTokens?: number }> = {};
    for (const row of scenarioRows.value) {
      const item: { temperature?: number; topP?: number; maxTokens?: number } = {};
      if (typeof row.temperature === 'number') item.temperature = row.temperature;
      if (typeof row.topP === 'number') item.topP = row.topP;
      if (typeof row.maxTokens === 'number') item.maxTokens = row.maxTokens;
      if (Object.keys(item).length > 0) overrides[row.key] = item;
    }
    await meApi.updateGeneration({
      ...generation.value,
      contextLength: contextLength.value,
      scenarioParams: overrides,
    });
    await load();
    ElMessage.success('生成参数已保存');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error));
  } finally {
    saving.value = false;
  }
}

async function addKey() {
  if (!selectedProvider.value) return;
  const modelId = selectedModel.value.trim();
  if (!modelId) {
    ElMessage.warning('请先填写模型 ID');
    return;
  }
  if (!keyForm.value.apiKey.trim()) {
    ElMessage.warning('请填写 API Key');
    return;
  }
  savingKey.value = true;
  try {
    await meApi.saveKey({
      provider: selectedProvider.value,
      label: keyForm.value.label.trim() || `我的 Key ${keyCount.value + 1}`,
      apiKey: keyForm.value.apiKey.trim(),
      model: modelId,
      baseUrl: effectiveBaseUrl.value,
    });
    keyForm.value = { label: '', apiKey: '' };
    await load();
    ElMessage.success('Key 已通过校验并加密保存');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error));
  } finally {
    savingKey.value = false;
  }
}

async function removeKey(key: MyModelKeyInfo) {
  try {
    await ElMessageBox.confirm(`删除密钥「${key.label}」？`, '删除 API Key', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  deletingKeyId.value = key.key_id;
  try {
    await meApi.deleteKey(key.key_id);
    await load();
    ElMessage.success('密钥已删除');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error));
  } finally {
    deletingKeyId.value = '';
  }
}

function clearScenario(row: ScenarioRow) {
  row.temperature = undefined;
  row.topP = undefined;
  row.maxTokens = undefined;
}

/**
 * Element Plus 会在自动完成组件根节点上再挂一个无名称的 combobox，
 * 与内部 textbox 重复。根节点本身不可聚焦，移除该冗余角色即可。
 */
function normalizeModelCombobox() {
  const input = document.getElementById('model');
  const root = input?.closest('.el-autocomplete');
  if (!(root instanceof HTMLElement)) return;
  root.removeAttribute('role');
  root.removeAttribute('aria-haspopup');
  root.removeAttribute('aria-owns');
  root.removeAttribute('aria-controls');
}

watch(loading, (value) => {
  if (!value) void nextTick(normalizeModelCombobox);
});

onMounted(() => void load());
</script>

<template>
  <div class="page narrow my-model">
    <div v-if="loading" class="model-loading">正在读取你的模型配置…</div>

    <template v-else>
      <section class="access-band" :class="sourceTone">
        <div>
          <p class="eyebrow">当前生效</p>
          <h2 class="access-title">
            {{ model?.providerName || '尚未选择 Provider' }}
            <span v-if="model?.model" class="access-model">{{ model.model }}</span>
          </h2>
          <p class="access-note">
            <template v-if="model?.source === 'user' && model.configured">使用你自己保存的 API Key，费用由你的账号预算控制。</template>
            <template v-else-if="model?.source === 'platform'">当前借用平台兜底模型；添加自己的 Key 后会自动切换到你的配置。</template>
            <template v-else>还没有可用模型。按下面的三步接入，聊天功能会立即恢复。</template>
          </p>
        </div>
        <div class="access-side">
          <span class="state-chip" :class="sourceTone">{{ sourceLabel }}</span>
          <span class="key-count">{{ activeKeys.length }} 个可用 Key</span>
        </div>
      </section>

      <el-alert
        v-if="errorMessage"
        :title="errorMessage"
        type="error"
        :closable="false"
        show-icon
        class="model-alert"
      />
      <el-alert
        v-if="model && !model.policy.autonomy"
        title="管理员已关闭“用户自带模型”，当前只能使用平台配置。"
        type="warning"
        :closable="false"
        show-icon
        class="model-alert"
      />

      <div class="model-grid">
        <section class="panel">
          <header class="panel-head">
            <span class="panel-icon"><el-icon><Setting /></el-icon></span>
            <div>
              <h3>模型与端点</h3>
              <p>服务商决定接口协议；模型 ID 可自由输入；接口地址选填。</p>
            </div>
          </header>

          <div class="field-row">
            <label class="field-label" for="provider">服务商</label>
            <el-select
              id="provider"
              v-model="selectedProvider"
              placeholder="选择服务商"
              :disabled="!model?.policy.autonomy"
              class="field-control"
              @change="onProviderChange"
            >
              <el-option
                v-for="provider in model?.providers ?? []"
                :key="provider.id"
                :label="provider.name"
                :value="provider.id"
              />
            </el-select>
          </div>

          <div class="field-row">
            <label class="field-label" for="model">模型</label>
            <div class="field-control">
              <el-autocomplete
                id="model"
                v-model="selectedModel"
                :fetch-suggestions="suggestModels"
                :disabled="!model?.policy.autonomy"
                placeholder="选择常用模型，或直接输入模型 ID"
                aria-label="模型 ID"
                clearable
                class="field-control"
              />
              <p class="field-hint">不在列表里就直接输入服务商控制台的模型 ID，列表仅作快捷填充。</p>
            </div>
          </div>

          <div class="field-row">
            <label class="field-label" for="base-url">接口地址</label>
            <div class="field-control">
              <el-input
                id="base-url"
                v-model="baseUrl"
                :disabled="!model?.policy.allowCustomBaseUrl"
                :placeholder="officialBaseUrl ? `留空使用官方地址：${officialBaseUrl}` : 'https://your-endpoint.example.com/v1'"
                spellcheck="false"
              />
              <p class="field-hint">
                <template v-if="model?.policy.allowCustomBaseUrl">可填任意 HTTPS 的 OpenAI 兼容地址；留空或填官方地址均可。</template>
                <template v-else>当前平台未开启自定义端点，使用服务商官方地址；需要其它平台请让管理员开启。</template>
              </p>
            </div>
          </div>

          <div class="field-row">
            <label class="field-label" for="context">上下文长度</label>
            <el-input-number
              id="context"
              v-model="contextLength"
              :min="512"
              :max="2000000"
              :step="1024"
              controls-position="right"
              class="field-control"
            />
          </div>

          <div class="field-row">
            <span class="field-label">思考强度</span>
            <el-segmented
              v-model="reasoning"
              aria-label="思考强度"
              class="reasoning-segmented"
              :options="[
                { label: '低', value: 'low' },
                { label: '中', value: 'medium' },
                { label: '高', value: 'high' },
              ]"
            />
          </div>

          <div class="panel-actions">
            <el-button type="primary" :loading="saving" :icon="Check" @click="saveModel">
              保存模型
            </el-button>
            <el-button :loading="testing" :icon="Connection" @click="testConnection">测试连接</el-button>
            <span v-if="testMessage" class="test-message" :class="{ bad: testMessage.includes('失败') || testMessage.includes('错误') }">
              {{ testMessage }}
            </span>
          </div>
        </section>

        <section class="panel">
          <header class="panel-head">
            <span class="panel-icon"><el-icon><Key /></el-icon></span>
            <div>
              <h3>API Key</h3>
              <p>只保存在本机数据库；其他账号和管理员都看不到。</p>
            </div>
          </header>

          <div v-if="requiresKey" class="key-list">
            <div v-for="key in keys.filter((item) => item.source === 'db')" :key="key.key_id" class="key-row">
              <div>
                <strong>{{ key.label }}</strong>
                <span class="key-mask">{{ key.masked }}</span>
              </div>
              <div class="key-actions">
                <el-tag :type="key.status === 'active' ? 'success' : 'warning'" size="small">
                  {{ key.status === 'active' ? '可用' : '冷却中' }}
                </el-tag>
                <el-button
                  text
                  type="danger"
                  :loading="deletingKeyId === key.key_id"
                  :icon="Delete"
                  @click="removeKey(key)"
                >
                  删除
                </el-button>
              </div>
            </div>
            <p v-if="!keys.some((item) => item.source === 'db')" class="empty-keys">
              还没有自己的 Key。粘贴服务商控制台生成的 Key，保存前会先做一次最小调用。
            </p>
          </div>
          <p v-else class="empty-keys">当前服务商无需 API Key。</p>

          <div v-if="requiresKey" class="key-form">
            <label class="key-field">
              <span class="key-field-label">备注</span>
              <el-input
                v-model="keyForm.label"
                placeholder="例如：主 Key"
                maxlength="40"
                aria-label="Key 备注"
              />
            </label>
            <label class="key-field">
              <span class="key-field-label">API Key</span>
              <el-input
                v-model="keyForm.apiKey"
                type="password"
                show-password
                placeholder="sk-..."
                spellcheck="false"
                autocomplete="off"
                aria-label="API Key"
                aria-describedby="key-hint"
              />
            </label>
            <el-button type="primary" plain :loading="savingKey" :icon="Plus" @click="addKey">
              校验并保存 Key
            </el-button>
          </div>

          <p v-if="requiresKey" id="key-hint" class="key-hint">
            平台环境变量 Key 不会出现在这里；如果当前显示“平台兜底”，说明还没有自己的 Key。
          </p>
        </section>
      </div>

      <section class="panel advanced">
        <button class="advanced-toggle" type="button" @click="showAdvanced = !showAdvanced">
          <span>生成参数与月预算</span>
          <span class="advanced-meta">{{ generation.temperature.toFixed(1) }} · Top P {{ generation.topP.toFixed(2) }} · {{ formattedCost }}/月</span>
          <span class="advanced-arrow" :class="{ open: showAdvanced }">⌄</span>
        </button>

        <div v-if="showAdvanced" class="advanced-body">
          <div class="parameter-grid">
            <label>
              <span>温度</span>
              <el-input-number v-model="generation.temperature" :min="0" :max="2" :step="0.05" controls-position="right" />
            </label>
            <label>
              <span>Top P</span>
              <el-input-number v-model="generation.topP" :min="0" :max="1" :step="0.01" controls-position="right" />
            </label>
            <label>
              <span>最大输出 token</span>
              <el-input-number v-model="generation.maxTokens" :min="1" :max="200000" :step="256" controls-position="right" />
            </label>
            <label>
              <span>月预算（美元，0 = 不限制）</span>
              <el-input-number v-model="generation.monthlyBudget" :min="0" :max="100000" :step="1" controls-position="right" />
            </label>
          </div>

          <div class="scenario-list">
            <div v-for="row in scenarioRows" :key="row.key" class="scenario-row">
              <div class="scenario-name">
                <strong>{{ row.label }}</strong>
                <span>{{ row.note }}</span>
              </div>
              <el-input-number v-model="row.temperature" :min="0" :max="2" :step="0.05" placeholder="温度" controls-position="right" />
              <el-input-number v-model="row.topP" :min="0" :max="1" :step="0.01" placeholder="Top P" controls-position="right" />
              <el-input-number v-model="row.maxTokens" :min="1" :max="200000" :step="256" placeholder="tokens" controls-position="right" />
              <el-button text @click="clearScenario(row)">清除</el-button>
            </div>
          </div>

          <div class="panel-actions">
            <el-button type="primary" :loading="saving" :icon="Check" @click="saveGeneration">
              保存生成参数
            </el-button>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.my-model {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.model-loading {
  min-height: 240px;
  display: grid;
  place-items: center;
  color: var(--muted);
  font-size: 13px;
}

.access-band {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 24px;
  padding: 24px 26px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--white);
}

.eyebrow {
  margin: 0 0 6px;
  color: var(--muted);
  font-size: 12px;
  letter-spacing: 0.06em;
}

.access-title {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 10px;
  margin: 0;
  color: var(--ink);
  font-size: 24px;
  font-weight: 650;
  line-height: 1.3;
}

.access-model {
  margin-left: 0;
  color: var(--ink-soft);
  font-family: var(--font-num);
  font-size: 14px;
  font-weight: 400;
  overflow-wrap: anywhere;
}

.access-note {
  margin: 8px 0 0;
  max-width: 640px;
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.6;
}

.access-side {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  white-space: nowrap;
}

.state-chip {
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--paper-deep);
  color: var(--muted);
  font-size: 12px;
}

.state-chip.ok { background: var(--success-soft); color: var(--success); }
.state-chip.warn { background: var(--warning-soft); color: var(--warning); }

.key-count {
  color: var(--faint);
  font-size: 12px;
}

.model-alert { margin: 0; }

.model-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
  gap: 16px;
  align-items: start;
}

.panel {
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--white);
  padding: 20px 22px;
}

.panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: flex-start;
  gap: 12px;
  margin-bottom: 16px;
  padding: 0;
}

.panel-head > div { min-width: 0; }

.panel-icon {
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  border-radius: 8px;
  background: var(--accent-soft);
  color: var(--accent);
  flex: none;
}

.panel-head h3 {
  margin: 0;
  color: var(--ink);
  font-size: 15px;
  font-weight: 650;
}

.panel-head p {
  margin: 3px 0 0;
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.5;
}

.field-row {
  display: grid;
  grid-template-columns: 92px minmax(0, 1fr);
  gap: 12px;
  align-items: start;
  padding: 9px 0;
}

.field-label {
  padding-top: 6px;
  color: var(--ink-soft);
  font-size: 12.5px;
}

.field-control { width: 100%; }

.field-hint {
  margin: 5px 0 0;
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.5;
}

.reasoning-segmented {
  width: 100%;
  max-width: 320px;
}

.reasoning-segmented :deep(.el-segmented__item:focus-within) {
  outline: 2px solid var(--accent-deep);
  outline-offset: 2px;
  border-radius: 7px;
}

.panel-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 16px;
}

.test-message {
  color: var(--success);
  font-size: 12px;
}

.test-message.bad { color: var(--danger); }

.key-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 14px;
}

.key-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--paper);
}

.key-row strong {
  display: block;
  color: var(--ink);
  font-size: 12.5px;
  font-weight: 600;
}

.key-mask {
  display: block;
  margin-top: 3px;
  color: var(--muted);
  font-family: var(--font-num);
  font-size: 12px;
}

.key-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.empty-keys {
  margin: 0 0 14px;
  padding: 0 0 12px;
  border: 0;
  border-bottom: 1px solid var(--line);
  border-radius: 0;
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.65;
}

.key-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.key-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.key-field-label {
  color: var(--ink-soft);
  font-size: 12.5px;
}

.key-hint {
  margin: 12px 0 0;
  color: var(--faint);
  font-size: 12px;
  line-height: 1.55;
}

.advanced { padding: 0; overflow: hidden; }

.advanced-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px 22px;
  border: 0;
  background: transparent;
  color: var(--ink);
  cursor: pointer;
  text-align: left;
}

.advanced-toggle > span:first-child {
  font-size: 14px;
  font-weight: 600;
}

.advanced-meta {
  margin-left: auto;
  color: var(--muted);
  font-family: var(--font-num);
  font-size: 12px;
}

.advanced-arrow {
  color: var(--muted);
  transition: transform 160ms ease;
}

.advanced-arrow.open { transform: rotate(180deg); }

.advanced-body {
  padding: 0 22px 20px;
  border-top: 1px solid var(--line);
}

.parameter-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  padding: 16px 0;
}

.parameter-grid label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  color: var(--ink-soft);
  font-size: 12.5px;
}

.parameter-grid :deep(.el-input-number),
.scenario-row :deep(.el-input-number) {
  width: 100%;
}

.scenario-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scenario-row {
  display: grid;
  grid-template-columns: minmax(140px, 1.2fr) repeat(3, minmax(110px, 1fr)) auto;
  gap: 8px;
  align-items: center;
  padding: 8px 0;
  border-top: 1px dashed var(--line);
}

.scenario-name strong {
  display: block;
  color: var(--ink);
  font-size: 12px;
}

.scenario-name span {
  color: var(--faint);
  font-size: 11.5px;
}

@media (max-width: 980px) {
  .model-grid { grid-template-columns: 1fr; }
  .parameter-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .scenario-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .scenario-name { grid-column: 1 / -1; }
  .scenario-row .el-button { justify-self: start; }
}

@media (max-width: 820px) {
  .access-band { flex-direction: column; gap: 12px; }
  .access-side { flex-direction: row; align-items: center; }
}

@media (max-width: 640px) {
  .field-row { grid-template-columns: 1fr; gap: 4px; }
  .field-label { padding-top: 0; }
  .scenario-row { grid-template-columns: 1fr; }
  .parameter-grid { grid-template-columns: 1fr; }
  .access-side { flex-wrap: wrap; }
}
</style>
