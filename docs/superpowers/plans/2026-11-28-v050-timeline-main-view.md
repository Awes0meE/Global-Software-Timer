# v0.5.0 时间轴主视图 实施计划

规格：`docs/superpowers/specs/2026-11-22-timeline-page-design.md`（以文首「v0.5.0 修订」和「分版」为准）。用词：`docs/time-naming.md`。数据：v0.3.1 的只读命令 `get_timeline_summary(date, include_hidden)`，本版不改 Rust 采集、不改 schema（仍为 3）。

**本版做**：侧栏「时间轴」开放；主视图（全天轨迹、图标坞、泳道、缩放、播放头、视窗台账与聚光、切换与连续活跃小结、空白解释、历史日期、隐藏开关）；成就页热力图点某天跳到那天的时间轴。
**本版不做**：回放页、回放预览卡、页头「回放」键（v0.5.1）。

样稿基线：一次性分支 `feat/v0.5.0-mock` 的 `src/components/TimelineMock.tsx`（只参照外观和尺寸，不合并、不复制代码结构）；截图在 scratchpad `v050/r1`。

## 分支与流程

- 版本分支 `feat/v0.5.0`（`.worktrees/v0.5.0`，已推送）。每个任务开 `feat/v0.5.0-<topic>`，worktree `.worktrees/v0.5.0-<topic>`，各自 `npm ci`；做完合回版本分支后删掉分支和 worktree。
- 每个任务：先写失败的测试 → 实现 → 任务指定的检查 → 自查 diff → 规格符合性评审 → 代码质量评审 → 修完再合。提交按 Conventional Commits，只按路径 `git add`，作者 Awes0meE，不加 Claude 署名。
- 本机测试和构建用低优先级、最多 2 个并行任务（用户会在这台电脑上玩游戏）。
- 任务 1、2 互不依赖，可以并行；3 依赖 2；4 依赖 2、3；5 依赖 1–4；6 只依赖 5 的导航改动，可与 4 并行；7–9 在全部合回之后。

## 任务 1 `data`：前端类型、api 包装和预览演示数据

文件：`src/api.ts`、`src/__tests__/api.test.ts`、`scripts/ui-preview/tauri-core.ts`、`scripts/ui-preview/mock-data.ts`（或新建 `scripts/ui-preview/mock-timeline.ts`）、`src/__tests__/previewMock*.test.ts`。

- `TimelineSummary` 及子类型照 `src-tauri/src/commands.rs` 的 DTO 逐字段写（`segments`、`focus_segments`、`active_segments`、`running[].intervals / window_intervals / window_seconds`、`software`、`day_status`、`collection_started_at`、`first_recorded_date`、`generated_at`、`day_start`、`day_end`）。
- `getTimelineSummary({ date, includeHidden })` → `invoke("get_timeline_summary", { date, includeHidden })`，参数名和现有命令一样按 Tauri 的 camelCase 约定，测试断言调用参数。
- 预览 `invoke` 支持 `get_timeline_summary`，固定种子生成，注释写明 “Not real usage records”：
  - 今天（完整采集日，到 `generated_at`）：30 个以上软件同时运行、挂机段、桌面段、一个隐藏软件、`tracker_started` / `scan_gap` / `clock_rollback` 各一处、0 点 `day_changed`；
  - 前天：`collection_started`，前半天没有段；
  - 更早一天：`before_collection`（只有 `running.intervals`）；
  - 再早一天：空日期；
  - `?stress`：5000 段的压力日，只供性能检查。
  - `include_hidden = false` 时按命令口径处理隐藏身份：段变成 `focus_identity_key = null`、`focus_hidden = true`，去掉它的 `running` 和 `software` 条目。
- 图标沿用 `demo-icons`（gitignored），没有时回退字母方块。

检查：`npx vitest run src/__tests__/api.test.ts src/__tests__/previewMock*.test.ts`；`tsc` 带 `scripts/ui-preview` 的临时 tsconfig 检查 mock 文件。

## 任务 2 `model`：纯函数（不碰 DOM）

文件：新建 `src/timeline/model.ts`、`src/timeline/geometry.ts`、`src/__tests__/timelineModel.test.ts`、`src/__tests__/timelineGeometry.test.ts`；`src/i18n.ts` 加 `formatClock(date, withSeconds)`（本地 24 小时制，`i18n.test.ts` 补用例）。

先把命令返回解析成毫秒数和按起点排序的数组，再提供：

- **几何**：时刻 ↔ x；以锚点缩放（锚点下的时刻不动）；跨度夹紧到 [600 秒, 当天长度]，平移不出当天；23 / 25 小时日的整天跨度；预设 24小时 / 6小时 / 1小时 / 10分钟，非预设跨度不高亮。
- **身份色**：当天专注时长前 7 依次 `--mix-1…7`，其余中性灰。
- **运行与窗口**：每个身份 `intervals ∪ window_intervals`（1 秒容差）为「运行」；`window_intervals` 为「窗口」；运行而不在窗口里为「后台」。逐段记录之前不分窗口和后台。
- **泳道选择**：跨度 > 8 小时只列专注前 6，其余计数为 `+N 个`；≤ 8 小时列出视窗内有运行区间的全部软件；≤ 1.5 小时给专注段标起止（放不下不标）。
- **台账** `ledgerForWindow(data, a, b)`：专注、其中活跃按 `seconds × 交集 / 段长` 比例取；窗口取 `window_intervals` 与视窗交集的区间长度；切换进入只数 `focus_changed`；排序和出行规则按规格「视窗台账与聚光」；采集前日期只有「软件」「运行」两列。
- **小结**：切换次数与前 3 对（不分方向、任一端为 null 不列）；最长连续活跃前 3 块（`segments` 一行即一块）。
- **空白分类**：未来 / 未开机（下一段 `tracker_started`）/ 休眠或睡眠（`scan_gap`）/ 系统时钟被调过（`clock_rollback`）/ 没在记录（当天末尾）；`day_changed` 前没有空白；不足 1 个物理像素的空白不画。
- **坞状态** `dockAt(t)`：专注 / 窗口 / 后台三档，排序（专注 → 窗口 → 后台，档内按当天专注降序），最多 9 个加 `+N`，读数文案（含「还没到这个时刻」「这一天还没有逐段记录」「逐段记录从 15:20 开始」「挂机 · 软件名」「桌面或未识别软件」「已隐藏软件」），`运行 N 个 · 窗口 M 个`。
- **播放头查询**：二分查找；时钟回拨造成的重叠段取覆盖该时刻的最后一段，不报错。
- **初始播放头**：今天在「此刻」，其他日期在当天最后一段的结束处。

检查：上面两个测试文件用固定夹具断言每一格的值，覆盖规格「验收标准 → 前端测试」里几何、阈值、台账、空白分类、坞的全部条目；台账在 5000 段夹具上一次重算 < 4ms（测试里只记录耗时并设宽松上限，正式数字在任务 8 量）。

## 任务 3 `track`：轨迹画布

文件：新建 `src/components/TimelineTrack.tsx`、`src/components/TimelinePage.css`（或 `TimelineTrack.css`）、`src/__tests__/TimelineTrack.test.tsx`。

- 一个 `<canvas>` 画刻度尺、专注带、活跃带、运行波形和泳道；标签列（软件图标 + 名称）、播放头、此刻竖线和读数用 DOM。
- 画法照规格「专注带、活跃带、运行波形与泳道」「空白解释」「历史日期」「隐藏软件口径」，颜色从 CSS 变量读（主题、主题色、身份色），深色下身份色可带同色微光。
- 画布：DPR 后备尺寸、1px 对齐物理像素、ResizeObserver、`matchMedia("(resolution: …)")`、`<html data-theme>` 的 MutationObserver 重读变量；只在有变化时 rAF，页面不可见或动画结束就停；首次画文字前等 `document.fonts.ready`；字体 `--font-num` / `--font-ui`。
- 输入：鼠标移动带播放头（余辉 300ms × `--motion-scale`）、滚轮缩放（$1.0015^{\Delta y}$）、拖动平移、双击回全天、← / → 1 分钟、Shift 10 分钟、+ / − 跨度减半 / 加倍；缩放平滑约 150ms。减少动画按 `motionReduced()`：没有余辉和平滑，直接到终态。
- 无障碍：画布 `aria-hidden`；轨迹容器 `tabIndex=0`、`role="slider"`、`aria-valuetext` 读「14:32:05，专注 软件名」。
- jsdom 下 `getContext` 返回 null 时跳过绘制、不报错。

检查：组件测试（键盘和滚轮改变跨度与播放头、双击、slider 属性、null context 不报错、减少动画不调用 `Element.animate`）；`npm.cmd test`。

## 任务 4 `dock-ledger`：图标坞、台账和面板

文件：新建 `src/components/TimelineDock.tsx`、`src/components/TimelineLedger.tsx`，测试 `TimelineDock.test.tsx`、`TimelineLedger.test.tsx`。

- 坞：「这一刻」一行里的不透明浮卡（`--glass-solid`），跟播放头横移、不出面板；40 / 28 / 22px 三档，专注档身份色描边加柔光，没有单边色条；弹入 300ms、淡出 220ms、FLIP 换位 280ms（都乘 `--motion-scale`，减少动画时直接到位）。
- 台账：真实表格（软件 / 专注 / 其中活跃 / 窗口 / 切换进入），标题右侧写视窗范围；点行聚光（其他软件降到 .25，180ms），再点、Esc、换日期取消，行上 `aria-pressed`；表下两行小结；采集前日期只有两列、没有小结；采集上线当天视窗含起点之前时标题追加「15:20 之前没有逐段记录」。
- 「全天轨迹」面板头：标题、`?` 气泡（专注带和挂机怎么看、每 5 秒记一次）、摘要 `专注 · 其中活跃 · 挂机 · 切换`、「包含隐藏软件」开关（样式同统计页）。
- 空状态「这一天没有记录」；读取失败的警告条。
- 用词检查：页面文本里不出现「达标」「目标」「得分」「还差」「焦点」「托盘」「离开」「开着」「前台」。

检查：组件测试覆盖规格验收里坞、台账、聚光、历史日期的条目；`npm.cmd test`。

## 任务 5 `page`：页面装配和导航

文件：新建 `src/components/TimelinePage.tsx`；改 `src/App.tsx`、`src/appearancePresets.ts`（`START_PAGE_IDS`、`START_PAGE_NAMES` 加时间轴）、`src/pageReads.ts`、`src/api.ts`（`START_PAGE` 归一化注释）、`scripts/ui-preview/tauri-core.ts`（`pageLabels`）、`scripts/ui-preview/probe.mjs`（`PAGE_LABELS`）、`src/__tests__/App.test.tsx`、`startPage.test.ts`、`keyboardShortcuts.test.ts`、`previewStartPage.test.tsx`。

- `PageId` 由 `StartPage` 带出时间轴；侧栏 `available: true`；`lazy()` 加载并进 `pageWarmers`；时间轴进 `pagesWithDateControl`，复用 `DateControl`（日历、`今天`、`Ctrl+←/→`）；页头 `window-actions` 放缩放分段选择器（`useSelectionGlide` 滑块）。
- 日期状态：从侧栏进入是今天；成就页跳转带日期；离开页面再回来回到今天、24小时、播放头默认。
- 读取：`pageReads.timeline` 按 `{date, includeHidden}` 记住上次结果；今天每 60 秒 `startVisiblePolling` 刷新，刷新不动视窗、播放头和聚光；超过 300ms 才变暗；换日期、开关隐藏用 `runSwap` 原地溶解。
- 启动时打开多一个「时间轴」；快捷键按侧栏顺序（时间轴 `Ctrl+5`、成就 `Ctrl+6`、设置 `Ctrl+7`，`Ctrl+,` 不变）。
- 改写的旧断言：`App.test.tsx` 里「时间轴」从未开放列表移出、页头日期键表加时间轴为显示；侧栏悬停气泡不再写「时间轴：该功能暂未完成」。

检查：`npm.cmd test`、`npm.cmd run build`；预览 `?page=timeline` 能打开。

## 任务 6 `heatmap`：成就页热力图跳转

文件：`src/components/ActivityHeatmap.tsx`、`src/components/AchievementsPage.tsx`、`src/App.tsx`（`onOpenDate`）、`src/components/AchievementsPage.css`、`src/__tests__/AchievementsPage.test.tsx`。

- 有记录的过去日期和今天的格子改成 `<button type="button">`，类名不变，`aria-label` 加「，打开这一天的时间轴」；未来、空白、无记录、范围外的格子保持 `<i>`。
- 容器 `role="img"` 改 `role="group"`；roving tabindex：← / → 一天，↑ / ↓ 一周，Enter 打开；手形光标，焦点环 `var(--focus)`。
- `onOpenDate(date)` 设时间轴日期并切页（走 `runSwap("page")`）。
- 按规格改写 `getByRole("img")` 和精确 `getByLabelText` 的旧断言。

检查：`npx vitest run src/__tests__/AchievementsPage.test.tsx src/__tests__/App.test.tsx`。

## 任务 7 视觉检查和性能

- 预览 + 演示数据，用 `probe.mjs shot`：1440×900 和 1180×760、`--scale 1.25` 的 1280×800（文字大小「大」即 1024×640 CSS px）；浅色 / 深色；24小时 / 1小时；采集上线当天、采集前日期、空日期；`?accent=` 换两种主题色；`?motion=reduce`。控制台无错误、没有横向滚动，截图和样稿逐张对照。
- `probe.mjs frames` 在 `?stress` 压力日上拖动和滚轮：60fps；台账一次重算 ≤ 4ms；数据到达后 200ms 内首次绘制。只在用户不用电脑时测帧率，一次只跑一个 probe。
- 100% / 125% / 150% 缩放下线条和字清晰。

## 任务 8 本机数据验收（只读副本）

- 生产库 `VACUUM INTO` 到 scratchpad，只读打开；挑一个 `day_status = collected` 的完整日（不用升级当天），打开「包含隐藏软件」、24小时视窗，用独立 SQL 核对：每个软件台账专注 = `daily_software_focus_usage.focused_seconds`；段秒数之和 = `recorded_seconds`；活跃段之和 = `active_seconds`；摘要专注 + 桌面或未识别 = 记录；台账窗口与 `foreground_seconds` 之差不超过当天窗口段行数。关掉开关，确认机器级的记录不变。
- 文档里只写通过与否、天数和行数，不写真实数字。

## 任务 9 文档和发布（需要用户点头）

- 按规格「文档与发布要更新的地方」和修订 R13：`docs/CURRENT_STATE.md`、`CHANGELOG.md`、`README.md`（时间轴截图浅色 / 深色、功能卡、预览参数）、`PRIVACY.md`（只读本地逐段记录，不新增采集）、`AGENTS.md`（v0.5.0 additionally includes）、`memory.md`、`DESIGN.md`（专注带、坞、泳道、台账）、统计与成就规格的边界行、`docs/releases/v0.5.0.md`（结尾带代码签名一行）。
- 发布流程：7 处版本号 → `scripts/check.ps1` → README 截图 → 两步推送 → CI、CodeQL、Windows release 全绿 → 核对安装包校验和与 `latest.json`。
- 装机：用户点「检查更新…」一键更新后，核对数据库在更新后仍在写入、时间轴页能打开今天和往日（v0.4.9 教训）。

## 完成标准

- `scripts/check.ps1` 全绿（vitest、build、rustfmt、cargo test、npm audit），clippy 无警告。
- 规格「验收标准」里除回放（v0.5.1）以外的条目全部有测试或截图对应。
- 任务 8 的等式全部通过。
- 用户看过真实截图并同意发布。
