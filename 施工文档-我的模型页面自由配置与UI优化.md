# 施工文档：我的模型页面自由配置与 UI 优化（2026-11-28）

## 0. 结论与范围

一句话：把「我的模型」从固定预设表单改成可自由填写的模型配置页，完成页面结构、对齐、窄屏适配和黄边修正，并按施工文档第 8 节修完审核 P1/P2/P3 的可修项；前端已同步到生产 `8.148.185.212:3000`，容器 `healthy`。

本次做：

- 模型字段改为可输入任意模型 ID，内置模型列表只作为快捷建议。
- 接口地址改为始终展示、可直接编辑；受 `ALLOW_CUSTOM_BASE_URL` 策略控制。
- 移除「当前生效」卡片左侧的黄色状态边，状态只由右侧状态标签表达。
- 页面接入统一 `.page.narrow` 容器，修复标题、卡片、表单、API Key 面板和底部生成参数的边距与对齐。
- 修复 `.panel-head` 继承全局 `space-between` 导致的图标/标题错位。
- 补齐 1280 / 760 / 390 三档响应式：状态区换行、长名称换行、场景参数两列/单列、输入框撑满网格。
- 修完审核 P1：状态/占位符/按钮焦点对比度、思考强度组名与焦点环、Key 字段标签、自动完成重复 combobox。
- 修完可本地完成的 P2/P3：功能字号上调、侧栏文字对比度、路由标题、空状态拍平、页面网格移除。
- 生产开启 gzip 与静态资源 immutable cache；重建镜像并部署，记录资源、健康检查与回滚入口。

本次不做：

- 不改 Provider 协议列表；服务商仍是协议选择，非列表厂商按 OpenAI 兼容接入。
- 不做 Element Plus 按需引入；它仍是全站预加载的 vendor chunk，列入后续 P2。
- 不改数据库结构，不执行迁移；本轮只有前端和部署配置变化。
- 不做多主题/暗色模式。

## 1. 现状与问题

| 编号 | 现状 | 影响 | 处理 |
| --- | --- | --- | --- |
| S1 | 「当前生效」卡片左侧使用 3px 黄色状态边 | 与页面中性配色冲突，像警告/报错，用户第一眼以为是异常 | 删除左边框，保留 1px 中性色描边；状态由 `state-chip` 表达 |
| S2 | `.panel-head` 只写了 flex，未覆盖全局 `justify-content: space-between` 和 padding | 图标在左、标题被推到右边，面板内部出现双重内边距 | 局部覆盖为 `justify-content: flex-start; padding: 0` |
| S3 | `MyModelView` 根节点没有 `.page` 容器 | 卡片贴住侧栏和视口右缘，标题与内容左边不齐 | 改为 `.page.narrow.my-model` |
| S4 | 状态区与标题同排，窄屏没有断点 | 长 Provider 名 + 长模型 ID 会把「尚未配置/可用 Key」挤出视口 | `access-band` 在 ≤820px 改纵向；标题行 `flex-wrap`，模型名可换行 |
| S5 | 模型只能是预设下拉，接口地址在策略关闭时置灰 | 用户无法使用新模型或自建 OpenAI 兼容端点 | 模型改 `el-autocomplete`；地址改常驻输入框 + `effectiveBaseUrl` |
| S6 | 生成参数/场景参数输入框固定 150px，760px 下场景行三列后「清除」掉到下一行左侧 | 窄屏留白大、按钮位置看起来错位 | 输入框 `width:100%`；≤980px 场景行两列；≤640px 单列 |
| S7 | API Key 输入只有 placeholder | 审核发现读屏只能读到「sk-...」，缺少持久标签 | 已补可见标签、`aria-label` 与 `aria-describedby`，P1 关闭 |

## 2. 目标与验收口径

### 2.1 必须达成

1. 任意模型 ID 可保存；保存、测试连接、保存 Key 三处使用同一个 `effectiveBaseUrl`。
2. `allowCustomBaseUrl=false` 时，地址输入框禁用，保存/测试强制使用官方地址，不能把自定义地址偷偷提交。
3. 清空接口地址时回退服务商官方地址；自定义地址只接受后端 URL 策略允许的 HTTPS 地址。
4. 1280、760、390 三档无横向滚动；长 Provider 名、长模型 ID 不遮挡状态区。
5. 桌面端页面内容左边与顶栏标题对齐；移动端使用统一 16px 页面边距。
6. 生产 `/health`、首页 200，容器 `healthy`；新前端资源可访问。

### 2.2 验收结果

| 项目 | 结果 |
| --- | --- |
| 前端类型检查 | `npx vue-tsc -b` 通过 |
| 前端构建 | `npm run build` 通过；最新入口 `index-C4L9erx1.js`、`index-B-zZCYYa.css`、`MyModelView-CPRh_GGx.js`、`MyModelView-D0WHjmzW.css` |
| 页面宽度 | 1280 / 760 / 390 截图复核；`scrollWidth === innerWidth`，无横向溢出 |
| 审核器宽度 | 1280 / 390 扫描；仅剩 `codex-grid-background` 一条 advisory，已核实为侧栏伪元素 |
| 任意模型保存 | HTTP 实测 `provider=openai, model=gpt-5.2, baseUrl=https://api.deepseek.com/v1` 保存成功 |
| 无障碍 | warning 5.54:1、placeholder 5.60:1、按钮焦点 7.68:1、侧栏 7.36:1；只有一个 combobox |
| 路由标题 | `/my-model` 为「我的模型 · 智学 EduPi」 |
| 生产健康 | `health=200`、`/my-model=200`，容器 `Up ... (healthy)` |
| 生产资源 | `index-C4L9erx1.js`、`MyModelView-CPRh_GGx.js`、`MyModelView-D0WHjmzW.css`，均为 gzip + immutable |
| 审核结论 | **17/20（Good）**，P0 0 / P1 0 / P2 1 / P3 1 |

## 3. 施工方案

### 3.1 模型与接口地址自由化

模型字段从 `el-select` 改为 `el-autocomplete`：

- 用户可以输入任意模型 ID。
- `modelOptions` 只作为建议来源，`suggestModels()` 按 id/name 过滤。
- 不在列表中的模型仍可保存，实际可用性由服务商决定。

接口地址去掉「使用自定义 Base URL」复选框，输入框常驻：

```ts
const effectiveBaseUrl = computed(() =>
  model.value?.policy.allowCustomBaseUrl
    ? baseUrl.value.trim() || officialBaseUrl.value
    : officialBaseUrl.value,
);
```

策略行为：

- `allowCustomBaseUrl=true`：可填写任意 HTTPS 的 OpenAI 兼容地址；留空使用官方地址。
- `allowCustomBaseUrl=false`：输入框禁用，保存/测试/Key 全部回退官方地址。
- 切换服务商时把地址重置为该服务商官方地址。

### 3.2 页面结构与对齐

- 根节点改为 `.page.narrow.my-model`，复用全站页面宽度和断点。
- `.panel-head` 局部覆盖全局样式：

```css
.panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: flex-start;
  gap: 12px;
  padding: 0;
}
```

- `access-title` 改为可换行的 baseline flex；模型名不再固定 `margin-left`，长名称自动落到下一行。
- 删除 `.access-band.ok/.warn` 的左边框规则；状态仍由 `state-chip` 的颜色表达。

### 3.3 响应式与生成参数

- `≤820px`：`access-band` 纵向排列，状态区改为横向标签；长标题不再挤掉状态。
- `≤640px`：字段标签与控件上下排列，场景参数和参数网格改单列。
- `≤980px`：场景行改两列，第三个输入框和「清除」落在第二行，避免按钮单独跑到最左侧。
- 参数网格和场景行内的 `el-input-number` 统一 `width: 100%`，窄屏不再留大片空白。

### 3.4 文案与提示

- 面板说明改为「服务商决定接口协议；模型 ID 可自由输入；接口地址选填。」
- 模型提示改为「不在列表里就直接输入服务商控制台的模型 ID，列表仅作快捷填充。」
- 地址提示说明「可填任意 HTTPS 的 OpenAI 兼容地址；留空或填官方地址均可。」
- `.field-hint` 从 11.5px 上调到 12.5px，与面板说明、字段标签、Key 提示统一；`.empty-keys` 字号 12.5、去掉卡片边框，只保留底部分隔线。

## 4. 变更清单

| 文件 | 变更 |
| --- | --- |
| `web/src/views/MyModelView.vue` | 模型自由输入、地址常驻编辑、`effectiveBaseUrl`、页面容器、面板标题、黄边移除、响应式、参数输入框撑满；P1/P2/P3 的字号、标签、焦点、空状态、重复 combobox 清理 |
| `web/src/App.vue` | `.canvas` 增加 `is-model` 类，配置表单页保持纯纸面；`review-pill` 字号 12 |
| `web/src/styles/app.css` | warning/placeholder token 加深、按钮焦点环、侧栏字号与对比度、`.canvas.is-model` 去网格、`.empty-keys` 拍平 |
| `web/src/router/index.ts` | 新增 `router.afterEach`，按 `route.meta.title` 更新 `document.title` |
| `web/src/views/ChatView.vue` | 本轮未改；此前已有未配置门禁和 Enter 拦截 |
| `server/src/settings/url-guard.ts` | 本轮未改；继续负责 Base URL 校验 |
| 生产 Nginx | `/etc/nginx/conf.d/edupi.conf` 开启 gzip 与 `/assets/` immutable cache |
| `deploy` / 生产 `.env` | 生产启用 `ALLOW_CUSTOM_BASE_URL=1`，允许用户填写自定义端点 |

生产环境变量现状：

```env
USER_MODEL_AUTONOMY=1
PLATFORM_LLM_FALLBACK=1
ALLOW_CUSTOM_BASE_URL=1
```

## 5. 部署记录

- 目标：`http://8.148.185.212:3000/my-model`
- 容器：`edu-agent`
- Compose：`/opt/edu-agent/docker/docker-compose.cloud.yml`
- 镜像：`docker-edu-agent`
- 宿主端口：`127.0.0.1:3001`，Nginx 对外 `3000`
- 部署方式：上传 `MyModelView.vue` / `App.vue` / `router/index.ts` / `styles/app.css` → `docker compose build` → `docker compose up -d`；随后按字号和 combobox 修复再重建两次
- 生产源码备份：`/opt/edu-agent.ui-a11y-bak.20261128-1145.tgz`
- Nginx 配置备份：`/etc/nginx/conf.d/edupi.conf.bak.20261128-1145`
- 健康检查：`/health=200`，`/my-model=200`，容器 `Up ... (healthy)`
- 当前资源：`index-C4L9erx1.js`、`index-B-zZCYYa.css`、`MyModelView-CPRh_GGx.js`、`MyModelView-D0WHjmzW.css`
- 缓存实测：三类资源均 `Content-Encoding: gzip`、`Cache-Control: public, max-age=31536000, immutable`
- 体积实测：`index` gzip 43,927 B；`element-plus` gzip 346,249 B；主 CSS gzip 62,531 B

本轮没有数据库迁移；SQLite 数据未改。此前备份仍保留：

- 数据库：`/app/data/backups/edu-2026-11-27T15-59-43.db`
- 代码：`/opt/edu-agent.code.bak.20261127.tgz`

## 6. 审核结论与遗留

审核对象是「我的模型」页，整改后结论 **17/20（Good）**：P0 0、P1 0、P2 1、P3 1。完整报告：

- 整改后：`web/.impeccable/audit/2026-11-28T12-07-24Z__src-views-mymodelview-vue.md`
- 整改前：`web/.impeccable/audit/2026-11-28T05-11-32Z__web-src-views-mymodelview-vue.md`（14/20）

| 优先级 | 问题 | 状态 | 证据 |
| --- | --- | --- | --- |
| P1 | warning 3.96:1、Key 占位符 2.60:1 | 已修 | `.state-chip.warn` 5.54:1；placeholder 5.60:1 |
| P1 | 分段控件组名 `segmented`、焦点落在 0×0 radio、Key 输入无标签 | 已修 | `radiogroup "思考强度"`；父项焦点环 2px 深蓝；`textbox "Key 备注"`、`textbox "API Key"` |
| P1 | 按钮焦点环 2.18:1 | 已修 | `outline 2px solid var(--accent-deep)`，7.68:1，`box-shadow: none` |
| P1 | 自动完成重复 combobox | 已修 | DOM 只剩服务商一个 combobox；模型输入为 `textfield "模型 ID"` |
| P2 | 首屏 JS/CSS 约 1.58 MB，无 gzip/cache | 部分修复 | 已开 gzip + immutable；Element Plus 仍为 gzip 344.6 KB，待按需引入 |
| P2 | 功能说明文字 11–11.5px | 已修 | 功能文字统一 11.5–12.5px，`field-hint` 12.5px |
| P2 | 浏览器标题不随路由变化 | 已修 | `/my-model` →「我的模型 · 智学 EduPi」 |
| P2 | 共享侧栏标签 3.3–4.1:1 | 已修 | 侧栏文字约 7.36:1；`brand-tag` 11px、`nav-group-label` 12px、`nav-foot` 12px |
| P3 | API Key 空状态卡片套卡片 | 已修 | 无边框，仅保留底部分隔线 |
| P3 | 双轴网格背景 advisory | 已核实为壳层 | 页面 `.canvas.is-model` 与 `body` 均 `background-image: none`；残留 `.nav-shell::before` 品牌网格 |

仍留在报告里的 P2 只有 Element Plus 整包 vendor chunk；P3 只有侧栏品牌网格 advisory。两者都不阻塞发布。

未做真机/读屏验证：NVDA/VoiceOver 未实读，200% 纯文字缩放和真实触屏未测；生产页面受登录态限制，视觉证据来自本地同构建 + `AUTH_ENABLED=0` 预览。

## 7. 回滚与开关

1. **只关闭自定义端点**：把生产 `.env` 的 `ALLOW_CUSTOM_BASE_URL` 改为 `0`，重建容器；页面地址输入框会自动禁用，保存/测试回退官方地址。
2. **回滚 UI**：本轮无独立镜像 tag，但部署前已备份生产前端源码 `/opt/edu-agent.ui-a11y-bak.20261128-1145.tgz`；解包回 `web/src` 后重建即可。不要直接用 11-27 整包代码备份，否则会连同用户模型功能一起回退。
3. **回滚 Nginx**：恢复 `/etc/nginx/conf.d/edupi.conf.bak.20261128-1145`，执行 `nginx -t && systemctl reload nginx`；仅影响 gzip/cache，不影响页面功能。
4. **整体回退**：使用 `/opt/edu-agent.code.bak.20261127.tgz` 与 `/opt/edu-agent/server/.env.bak.20261128-005445`，会连同此前的用户模型改造一起回退；执行前先备份当前 SQLite。
5. 本轮没有迁移，不需要恢复 `edu-2026-11-27T15-59-43.db`，除非同时回退服务端模型改造。

## 8. 后续施工清单与执行结果

本轮按第 8 节原清单执行，完成情况：

| # | 原计划 | 结果 |
| --- | --- | --- |
| 1 | `/impeccable harden`：分段控件名称、Key 表单标签、重复 combobox | 已完成 |
| 2 | `/impeccable polish`：对比度、按钮焦点环、共享侧栏对比度 | 已完成 |
| 3 | `/impeccable optimize`：gzip/brotli、缓存头、Element Plus 拆分 | gzip 与缓存头已完成；Element Plus 拆分未做 |
| 4 | `/impeccable typeset`：功能文字统一到 12–13px | 已完成（11.5–12.5px） |
| 5 | `/impeccable clarify`：路由标题、Key 字段说明 | 已完成 |
| 6 | `/impeccable layout`：空状态拍平、网格背景复核 | 已完成；页面网格移除，advisory 核实为侧栏伪元素 |
| 7 | 修完重跑 `/impeccable audit` | 已完成：14/20 → 17/20 |

剩余可选项：

1. Element Plus 按需引入，降低首屏 344.6 KB（gzip）的 vendor 体积；建议另开一轮 `optimize`，不要混在 UI 收尾里。
2. 侧栏 `.nav-shell::before` 品牌网格确认保留或删除；保留则让检测器忽略，删除则需重跑三视口截图。
3. 有真实登录态时补生产截图；条件允许时补 NVDA/VoiceOver、200% 纯文字缩放和触屏实测。

验收口径：构建通过、生产 healthy、P1 为 0；剩余 P2/P3 均为非阻塞项。

### 8.1 关键实现

- `MyModelView.vue`：思考强度 label 改为 `field-label`，`el-segmented` 加 `aria-label="思考强度"` 与 `reasoning-segmented`；`normalizeModelCombobox()` 在 loading 结束后 `nextTick` 清理自动完成根节点的 `role` / `aria-haspopup` / `aria-owns` / `aria-controls`；Key 表单加可见标签、`aria-label`、`aria-describedby`。
- `app.css`：`--warning` 与 `--el-color-warning` 改为 `#8a5514`，`--el-text-color-placeholder` 改为 `var(--muted)`；`.el-button:focus-visible` 改 `--accent-deep` 2px outline；侧栏字号与 alpha 上调；`.canvas.is-model` 去网格；`.empty-keys` 拍平。
- `App.vue` / `router/index.ts`：`.canvas` 按路由加 `is-model`；`router.afterEach` 用 `route.meta.title` 更新 `document.title`。
- Nginx：`/etc/nginx/conf.d/edupi.conf` 增加 gzip 与 `/assets/` 的 `Cache-Control: public, max-age=31536000, immutable`；配置测试通过后 reload。

### 8.2 复测证据

- 构建：`npx vue-tsc -b`、`npm run build` 均通过。
- 本地：`AUTH_ENABLED=0` 后端 + `vite preview`，1280/760/390 全页截图无横向溢出；页面标题正确。
- AX：`combobox "服务商"`、`textfield "模型 ID"`、`radiogroup "思考强度"`、`textbox "Key 备注"`、`textbox "API Key"`；无第二个 combobox。
- 键盘：Tab 到思考强度时父项 outline 为 `rgb(31,69,199) solid 2px`；Tab 到按钮同样 2px、`box-shadow: none`。
- 生产：`health=200`、`/my-model=200`、容器 healthy；最新资源 `MyModelView-CPRh_GGx.js`、`MyModelView-D0WHjmzW.css`，gzip 与 immutable 命中。

## 附录：常用命令

```powershell
cd D:\stu\web
npx vue-tsc -b
npm run build
```

页面审核使用 `/impeccable audit`，分别跑 1280×800、760×900、390×844 三个视口；修复后重跑同一命令对比分数。

生产部署：

```bash
cd /opt/edu-agent/docker
docker compose -f docker-compose.cloud.yml build
docker compose -f docker-compose.cloud.yml up -d
curl -sS -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3001/health
```

---

文档版本：2026-11-28 · 适用范围：`/my-model` 页面与本次生产部署。
