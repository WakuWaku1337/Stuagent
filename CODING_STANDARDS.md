# 编码规范（review 用）

这份文件给 **review** 读，不塞进实现上下文。只写判断类规则：能用 linter/CI 机械判定的，去 `.github/workflows/ci.yml` 加检查，不要写成条目。

实现时按需查阅；review 时逐条对照。

## 1. 有副作用的组件只挂一次

含 store 初始化、事件监听、全局 toast 的组件，在 `App.vue` 里只能有一个挂载点；第二份只保留纯展示，或用幂等守卫。

- 反例：`FocusTimer` 由 `SideNav` 渲染，而 `SideNav` 在桌面 rail 与移动抽屉各一份 → 三份 `init()`，同一条错误弹两次 toast，每次窗口获焦重复拉计划。
- 改法：初始化上移至 `App.vue`，或让 store 的 `init()` 真正幂等，第二份只读。

## 2. 预期业务冲突不是错误

409 / 422 这类服务端业务态在客户端是正常分支：静默 `sync()` 或映射成对应 UI 状态，不写全局 `error`，不弹 toast。

- 反例：非控制窗口倒计时到点直接 `POST /complete`，拿到 `409 FOCUS_CONTROLLED_ELSEWHERE`，`settleDue` 把它写进 `error`，用户看到“已在其他窗口继续”。
- 改法：按 `code` 分支处理，`FOCUS_NOT_RUNNING` / `FOCUS_CONTROLLED_ELSEWHERE` 一律视为“别人已经结算”，只同步不回显。

## 3. 自检断言对齐验收口径

`check-*` 的期望值必须来自 issue 的验收标准或施工文档口径，不能把实现输出抄成期望值。断言旁注明对应哪条 AC。

- 反例：`check-focus.ts` 把今日分钟断言成 40，正好固化了“跳过 5 分钟不计”的实现偏差，而 #8 的口径是“已结束会话按实际秒数汇总、不足 30 秒才不计”。
- 改法：写断言前先回读 AC；口径有歧义就停下来问，不要用测试替产品做决定。

## 4. 读路径不写库

GET / 状态读取只读。默认值初始化放到显式写操作（首次改设置、首次开始），或在启动时一次性完成。

- 反例：`getFocusSettings` 每次 `/state` 都 `INSERT OR IGNORE`，读请求带写锁。
- 改法：`ensureSettings()` 只在 `PUT /settings` 与 `POST /start` 调用。

## 5. 机械项不要写这里

以下属于 CI/工具链，加检查而不是加条目：缩进与换行、import 形状、类型错误、文件位置、命名大小写。当前 CI 覆盖 `tsc --noEmit`、Web 构建与 `check:focus`；新增检查优先加进 `.github/workflows/ci.yml`，而不是扩充本文件。
