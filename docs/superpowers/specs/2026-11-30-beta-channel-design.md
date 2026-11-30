# 测试版通道（beta channel）设计（2026-11-30）

状态：草案，待用户确认文末「要用户定的事」。只写设计，还没有实现。

来源：`main` 上的 `docs/2026-11-30-product-roadmap.md`「发版机制」「质量关卡」两节。用户已同意 0.5.0 按路线图走，先发 `0.5.0-beta.1`，跑满 3 天再发 `0.5.0`。

不变的约束（AGENTS.md › Privacy And Security，v0.4.6）：GST 从不自己联网；`检查更新…` 每次都要用户在弹窗里按 `联网检查` 才联网，同意不记住；不在启动、定时或后台检查；只连 `tauri.conf.json` 里的 GitHub 发布地址和清单里列出的安装包地址，不发送使用数据；updater 插件只在 Rust 里用；CI 签名并发布清单和 `SHA256SUMS.txt`，缺密钥或清单无效就拒发。

## 1. 现在的检查更新怎么工作

| 环节 | 现状 |
| --- | --- |
| 客户端 | `src-tauri/src/update.rs` 的 `check_for_update`：`updater_builder()` 用配置里的端点，比较器 `is_newer_stable`（`remote.pre.is_empty() && remote > current`），20 秒超时。前端只在 `联网检查` 后调用它 |
| 端点 | `tauri.conf.json` › `plugins.updater.endpoints` 只有一个：`https://github.com/Awes0meE/Global-Software-Timer/releases/latest/download/latest.json` |
| 清单生成 | `.github/workflows/release-validation.yml`（工作流名 `Windows release`）的 build 任务：`npm run release:build -- -Updater` 合并 `tauri.updater.conf.json`（`createUpdaterArtifacts`）出 `.sig`；evidence 步骤写 `latest.json`：`version`、`notes`、`pub_date`，`platforms` 里 `windows-x86_64` 和 `windows-x86_64-nsis` 指向 setup.exe，`windows-x86_64-msi` 指向 msi，各带 `signature`、`url`、`size` |
| 发布 | publish 任务只在 `main` 上、且这次推送的 head commit 标题恰为 `chore(release): publish X.Y.Z` 时运行；校验签名密钥、清单版本、setup 地址和大小、SHA256；`gh release create vX.Y.Z` 上传两个安装包、`SHA256SUMS.txt`、`latest.json` |
| 托管 | 清单是每个 Release 的附件。`releases/latest/download/` 由 GitHub 重定向到「Latest」那个 Release，即最新的非预发布、非草稿版本 |

**为什么现在看不到测试版**，有三道闸，任何一道都挡住：

1. evidence 步骤要求版本匹配 `^\d+\.\d+\.\d+$`，`0.5.0-beta.1` 直接拒绝；publish 也只认 `main`。
2. `releases/latest` 永远跳过预发布（prerelease）版本，所以测试版的清单不会出现在这个地址。
3. 比较器 `is_newer_stable` 丢掉所有带预发布标识的版本（已有测试 `offers_only_a_newer_stable_release`）。

另外，如果有人不加 `--prerelease` 就发布了测试版，它会变成「Latest」：稳定版用户请求到的 `latest.json` 会是 404，或者被比较器丢掉，界面显示「无法连接到 GitHub」或「已是最新版本」。这个情况必须在 CI 里拦住（见第 3 节）。

## 2. 版本号

### 能不能打包 `0.5.0-beta.1`

已对照本机的 Tauri CLI（`@tauri-apps/cli` 二进制）和 `tauri-utils 2.10.4`、`tauri-build 2.7.6`、`tauri-plugin-updater 2.14.1` 源码核实：

| 环节 | 结论 |
| --- | --- |
| 打包目标 | `bundle.targets` 是 `"all"`，Windows 上出 NSIS（setup.exe）和 WiX（msi）两种，两种都要发 |
| NSIS | 可以。安装器用 `nsis_tauri_utils::SemverCompare` 比较 `${VERSION}` 和已装版本，认识预发布标识；`VIProductVersion` 取 `0.5.0.0` |
| WiX（MSI） | **默认会失败**：预发布标识必须是不超过 65535 的纯数字（CLI 报错 `optional pre-release identifier in app version must be numeric-only … for msi target`）。可以用 `bundle.windows.wix.version` 单独指定 MSI 版本 |
| MSI 升级 | 模板在 `allowDowngrades`（默认 true，本项目没改）时用 `<MajorUpgrade AllowDowngrades="yes" />`，所以无论新旧都会替换旧安装。MSI 比较版本只看前三段，第四段不参与 |
| exe 版本资源 | `tauri-build` 用 semver 解析，预发布版本可以，`ProductVersion` 字符串就是 `0.5.0-beta.1` |
| updater | 当前版本和清单 `version` 都按 semver 解析；`0.5.0-beta.1 < 0.5.0-beta.2 < … < 0.5.0-beta.10 < 0.5.0 < 0.5.1-beta.1`（数字标识按数值比较） |

### 版本规则

| 用途 | 写法 | 例子 |
| --- | --- | --- |
| 7 处版本文件、tag、文件名 | `X.Y.0-beta.N`，N 从 1 起，只用于 minor 版本 | `0.5.0-beta.1`，tag `v0.5.0-beta.1` |
| MSI 的 ProductVersion | `X.Y.0.N`，构建时生成，不写进仓库 | `0.5.0.1` |
| 稳定版 | 不变 | `0.5.0`，MSI 也是 `0.5.0` |
| 界面显示 | 原样加 V | 侧栏和 `当前版本` 写 `V0.5.0-beta.1` |

- MSI 版本由 `scripts/release-build.ps1` 生成：版本带 `-beta.N` 时，在 `release-staging` 外写一个临时配置 `{"bundle":{"windows":{"wix":{"version":"X.Y.0.N"}}}}`，再追加一个 `--config` 传给 `tauri build`。稳定版不传，所以不会把测试版的 MSI 版本带进稳定版。版本文件仍然只有 7 处。
- 不改成 `0.5.0-1` 这类纯数字预发布：GitHub 页面和群里的人读不懂，而 MSI 用上面的办法已经能解决。
- 不允许 patch 测试版（`0.5.1-beta.1`）：路线图规定修复版随时发，只有 minor 走测试版。紧急修复照旧走稳定版。
- 侧栏宽 196 px，`V0.5.0-beta.1` 比 `V0.4.11` 多 6 个字符。实现后要截图确认展开和收起两种侧栏都放得下。

## 3. 测试版清单放在哪里，CI 怎么发

### 放在一个固定的预发布 Release 上（推荐）

- 新建一个永久的预发布 Release，tag 叫 `beta-channel`，标题「测试版更新通道」，正文一句「这里只放给『接收测试版』读取的清单，安装包请到对应版本页下载」。它只有一个附件 `latest-beta.json`，每次发版用 `gh release upload beta-channel latest-beta.json --clobber` 覆盖。
- 端点：`https://github.com/Awes0meE/Global-Software-Timer/releases/download/beta-channel/latest-beta.json`。和稳定版同一个主机、同一个仓库。
- **不变式**：`latest-beta.json` 永远是「最新稳定版」和「最新测试版」里较新的那个。于是打开开关的用户只发一次请求，就能同时收到测试版和之后的稳定版。
- 稳定版 `latest.json` 的地址和内容都不变，测试版从不写它。

放弃的方案：

| 方案 | 不用的原因 |
| --- | --- |
| `badges` 分支 + raw.githubusercontent.com | 多一个主机；`badges.yml` 每次 `git init` 强推，会把文件冲掉 |
| 把 `latest-beta.json` 挂在最新稳定版的 Release 上，用 `releases/latest/download/latest-beta.json` | 要改已发布的稳定版附件；v0.5.0 的页面上出现指向 0.5.1-beta.1 的清单，读的人会糊涂 |
| 两个端点都列给 updater | 插件按顺序取第一个能解析的清单就停（`updater.rs` 的端点循环），不会比较两个 |
| GitHub API 列出 releases | 另一个主机（api.github.com），返回的也不是 updater 格式 |

### `tauri.conf.json`

```json
"endpoints": [
  "https://github.com/Awes0meE/Global-Software-Timer/releases/latest/download/latest.json",
  "https://github.com/Awes0meE/Global-Software-Timer/releases/download/beta-channel/latest-beta.json"
]
```

两个地址都在配置里，隐私规则「只连 `tauri.conf.json` 里的地址」仍然成立。`update.rs` 把两个地址写成常量，按通道用 `.endpoints(vec![…])` 只给 updater 一个地址；测试断言配置里恰好是这两个地址、顺序如上。万一有代码不经 `update.rs` 直接用配置，插件取到的也是排第一的稳定版。

### `release-validation.yml` 怎么认出测试版

| 条件 | 稳定版 | 测试版 |
| --- | --- | --- |
| 分支 | `main` | `feat/vX.Y.0`，必须和版本的 `X.Y.0` 一致 |
| 版本 | `^\d+\.\d+\.\d+$` | `^\d+\.\d+\.0-beta\.[1-9]\d*$` |
| head commit 标题 | `chore(release): publish X.Y.Z` | `chore(release): publish X.Y.0-beta.N` |
| 发布 | `gh release create vX.Y.Z` | `gh release create vX.Y.0-beta.N --prerelease --latest=false` |
| 附件 | 安装包、`SHA256SUMS.txt`、`latest.json` | 安装包、`SHA256SUMS.txt`、`latest-beta.json` |
| 通道清单 | 新版本比 `beta-channel` 上的清单新时，用本版清单覆盖 `latest-beta.json` | 必须比 `beta-channel` 上的清单新，否则拒发；然后覆盖 |

改动要点：

- 触发分支加 `'feat/v*'`。build 任务加条件：在 `main` 上照旧；在版本分支上只有 head commit 是 `chore(release): publish` 才构建，平时推送不白跑。
- evidence 步骤按版本决定写 `latest.json` 还是 `latest-beta.json`，内容格式相同，`notes` 指向本版 tag 页。
- publish 任务：
  - 加 `concurrency: release-publish`，防止两次发布同时覆盖通道清单。
  - 发布后用 `gh release view --json isPrerelease,isLatest` 核对：测试版必须是预发布、不是 Latest；稳定版必须是 Latest。
  - 覆盖前先 `gh release download beta-channel -p latest-beta.json` 比较版本。比较函数放在 `scripts/` 里，由 `test-release-build.ps1` 测。不依赖 PowerShell `[semver]` 对预发布标识的排序。
  - 首次（`beta-channel` 不存在）由 beta.1 的 publish 用 `gh release create beta-channel --prerelease --latest=false` 建立。
  - 分成「建版本 Release」「更新通道清单」两步。第二步失败时可以重跑，已存在的版本 Release 不重建。
- 测试版期间如果从 `main` 发紧急修复 0.4.12：它比 `0.5.0-beta.1` 旧，不覆盖通道清单，这是对的。修复要另外 cherry-pick 进 `feat/v0.5.0`，随下一个 beta 发。

## 4. 设置项「接收测试版」

### 位置和外观

- `设置 › 关于与反馈`，紧接在 `当前版本`（版本号、`更新日志`、`检查更新…`）下面新加一行：图标 `FlaskConical`，标题 `接收测试版`，后面一个 `?` 气泡，右边是现有的 3D 滑动开关（`SettingSwitchRow`，状态字 `已开启` / `已关闭`）。不印说明小字。
- `?` 气泡文字：

  > 测试版是下一个稳定版的候选，比稳定版早几天发布，可能还有问题。打开后，「检查更新…」也会提示测试版，联网前仍然每次先问你。关掉后不会退回旧版本，等有比现在更新的稳定版时再提示。

### 存储

- `app_settings` 键 `ui.update_channel`，值 `stable` / `beta`。经 `set_ui_preference`（key `update_channel`）写入，`AppSettings` 加 `update_channel` 和 `update_channel_configured`，和其他 `ui.*` 一样。
- 设置导出和导入带上 `update_channel`，只在用户设过时导出，导入预览里显示「接收测试版 开 / 关」。旧版本导入新文件时，`SettingsSection` 没有 `deny_unknown_fields`，会忽略这个字段。
- 默认值：没设过就是关。是否在「正在运行测试版、又从没设过」时视为开，见文末第 3 条。
- 拨动开关只写本地设置，不联网，也不触发检查。

### 检查时

- `check_for_update` 不加参数。Rust 在检查那一刻从数据库读通道，前端不能指定地址，和 `open_feedback_link` 只收固定名字是同一个思路。
- 比较器改成按通道：

  | 通道 | 提供更新的条件 |
  | --- | --- |
  | 稳定（关） | `remote.pre` 为空且 `remote > current`（即现在的 `is_newer_stable`） |
  | 测试（开） | `remote > current` |

- 关掉开关时：正在用 `0.5.0-beta.2` 的人，稳定版清单还是 0.4.11，比现在旧，显示「已是最新版本」；0.5.0 发布后就会提示 0.5.0。不降级，不需要特殊代码。
- 打开开关时，正在用 0.5.0 的人在 0.5.1-beta.1 发布前读到的通道清单就是 0.5.0，显示「已是最新版本」。

### 弹窗文字

| 弹窗 | 开关关 | 开关开 |
| --- | --- | --- |
| `检查更新`（征得同意） | 不变：检查更新需要联网。GST 只会向 GitHub 查询最新的版本号，不会发送任何使用记录。 | 检查更新需要联网。GST 只会向 GitHub 查询最新的版本号（包括测试版），不会发送任何使用记录。 |
| `发现新版本` | 不变 | 新版本是测试版时，`新版本` 一格写 `V0.5.0-beta.2 测试版`，正文前加一句「测试版可能还有问题。」 |

按键、焦点、每次都要按 `联网检查` 这些都不变。

## 5. 0.4.11 用户怎么装上 beta.1

0.4.11 没有这个开关，只能手动装一次。`docs/releases/v0.5.0-beta.1.md` 和群公告写明：

1. 先在 GST 里 `设置` 页头 `迁移与备份 › 备份全部数据…` 存一份完整备份。手动安装不会自动生成 `GST-更新前-…` 备份。
2. 打开 `https://github.com/Awes0meE/Global-Software-Timer/releases/tag/v0.5.0-beta.1`。它在发布列表里标着「Pre-release」，不是「Latest」。
3. 下载 `Global.Software.Timer_0.5.0-beta.1_x64-setup.exe`，直链 `…/releases/download/v0.5.0-beta.1/Global.Software.Timer_0.5.0-beta.1_x64-setup.exe`。原来用 MSI 装的人下载同版本的 `_x64_en-US.msi`，不要混用两种安装包，否则会装出两份。
4. 可选：`Get-FileHash .\Global.Software.Timer_0.5.0-beta.1_x64-setup.exe -Algorithm SHA256`，和附件 `SHA256SUMS.txt` 对照。
5. 安装包没有 Windows 代码签名（SignPath 还在申请）。SmartScreen 提示「Windows 已保护你的电脑」时，点「更多信息」→「仍要运行」。
6. 装好后在 `设置 › 关于与反馈` 打开 `接收测试版`，以后 beta.2 和 0.5.0 都能在应用里一键更新。

签名：手动安装时不经过 updater 签名校验，能核对的只有 SHA-256。从 beta.1 起，每次应用内更新（beta.1 → beta.2 → 0.5.0）都会用内置公钥校验 updater 签名。公钥和 0.4.x 是同一把，CI 用同一对密钥签名。

## 6. 0.5.0-beta.1 本身要改什么

### 从版本分支发，不进 `main`

决定：测试版在 `feat/v0.5.0` 上发布，`main` 只在 0.5.0 稳定版时合入。理由：

- AGENTS.md：「`main` holds released code only」。测试版是候选，不是对稳定用户的发布。
- 测试版期间可能要从 `main` 发紧急修复（0.4.12）。`main` 上如果已经是 0.5.0 的代码，就发不出 0.4.x。
- 推送版本分支不需要用管理员身份绕过 `main` 的分支保护。
- 0.5.0 稳定版把 `feat/v0.5.0` 合进 `main` 时，beta 的发布提交随历史进入 `main`，但 `main` 的 tip 只会停在稳定版上。

代价：`ci.yml` 只在推送 `main` 和指向 `main` 的 PR 上跑。办法是开一个 `feat/v0.5.0 → main` 的草稿 PR，只用来跑 CI，不合并，直到发稳定版。发布构建本身还会跑 `scripts/check.ps1`。

### 步骤

1. 测试版通道的代码（第 3、4 节）先在 `feat/v0.5.0-beta-channel` 上做完，评审后合回 `feat/v0.5.0`。beta.1 必须带着开关，否则手动装上的人收不到 beta.2。
2. **本地试打包**（经用户同意，低优先级）：在一次性工作树里把 7 处版本改成 `0.5.0-beta.1`，不提交，跑 `npm run release:build`。核对：两个安装包都出来了，文件名里是 `0.5.0-beta.1`（`release-build.ps1` 写死了文件名，对不上会报错），MSI 属性里是 `0.5.0.1`。在一个测试用的 Windows 账户里，分别覆盖安装到 0.4.11 的 NSIS 版和 MSI 版上，各试一次。
3. 改 7 处版本为 `0.5.0-beta.1`：`package.json`、`package-lock.json`（2 处）、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json`、`src-tauri/.backlog-qa/tauri.conf.json`。
4. 文档：
   - `CHANGELOG.md` 在版本分支上加 `## v0.5.0-beta.1 - 日期`，沿用现有格式。发稳定版时把各个 beta 节合并成一个 `## v0.5.0 - 日期`，末尾一句写它试过哪几个测试版、各自日期，所以 `main` 上只留稳定版的节。
   - `docs/releases/v0.5.0-beta.1.md`：开头一句「这是测试版」，然后不超过 3 条亮点、第 5 节的手动安装步骤、反馈渠道，结尾照规定加 `## 代码签名 / Code signing policy` 一行。`docs/releases/v0.5.0.md` 留给稳定版。
   - `PRIVACY.md` 的检查更新一节、AGENTS.md 的 Privacy 规则和「v0.5.0 additionally includes」：写明第二个清单地址、开关默认关、仍然每次征得同意。
5. 两步推送到 `feat/v0.5.0`，和稳定版同一个道理：
   1. 先推发布提交之前的所有提交，等草稿 PR 的 CI 绿；
   2. 再单独推 `chore(release): publish 0.5.0-beta.1`，让它成为这次推送的 head commit。
6. 发布后核对：Release 是 Pre-release、不是 Latest；`latest.json` 仍是 0.4.11；`beta-channel/latest-beta.json` 是 0.5.0-beta.1，地址、大小、签名对得上；SHA256SUMS 对得上。
7. 装机：手动装 beta.1，确认数据库仍在写入、时间轴能打开今天和往日。打开开关后按一次 `检查更新…`，应当显示「已是最新版本」。
8. 跑满 3 天期间至少发一次 beta.2（哪怕只是小修），真正走一遍应用内「测试版 → 测试版」更新。「测试版 → 稳定版」要到 0.5.0 才走得到，所以第 2 步的本地覆盖安装要做。

## 7. 测试

**Rust（`update.rs`、`commands.rs`、`export.rs`）**

- 按通道的比较表：
  - 稳定：`0.4.11 → 0.5.0-beta.1` 否，`0.5.0-beta.2 → 0.5.0` 是，`0.5.0-beta.2 → 0.4.12` 否。
  - 测试：`0.4.11 → 0.5.0-beta.1` 是，`beta.1 → beta.2` 是，`beta.9 → beta.10` 是，`beta.2 → 0.5.0` 是，`0.5.0 → 0.5.0-beta.3` 否，`0.5.0 → 0.5.1-beta.1` 是，同版本否。
- 端点选择：稳定只给 `latest.json`，测试只给 `latest-beta.json`；读 `tauri.conf.json`，断言恰好这两个地址、这个顺序、都是 https 且在本仓库的 releases 下。
- `ui.update_channel`：`stable` / `beta` 能存，其他值拒绝；没设过时的默认值（含第 3 条决定的规则）；导出只在设过时带上；导入合并；不带这个字段的旧文件不改它。

**前端（vitest）**

- `关于与反馈` 里 `接收测试版` 紧跟 `当前版本`，默认关，是 `role="switch"`；拨动只调用 `set_ui_preference`，从不调用 `check_for_update`。
- 征得同意弹窗：开关开时文字带「（包括测试版）」，仍然只有按 `联网检查` 才检查，同意不记住（沿用 `updateFlow.test.tsx` 的写法）。
- `发现新版本` 对 `-beta.N` 版本显示「测试版」和那一句提醒。
- `V0.5.0-beta.1` 在侧栏和 `当前版本` 里原样显示；浏览器预览的 mock 能模拟测试版通道。
- 版本一致性：7 处版本相同，并且匹配 `^\d+\.\d+\.\d+$` 或 `^\d+\.\d+\.0-beta\.[1-9]\d*$`。

**发布脚本（`test-release-build.ps1`，CI 已在跑）**

- 分支和版本的组合：`main + 0.5.0` 通过；`main + 0.5.0-beta.1` 拒；`feat/v0.5.0 + 0.5.0-beta.1` 通过；`feat/v0.5.0 + 0.5.1-beta.1` 拒；`feat/v0.5.0 + 0.5.0` 拒；`beta.0` 和 `0.5.1-beta.1` 拒。
- 通道清单要不要覆盖：比较函数的表。
- MSI 版本：`0.5.0-beta.1 → 0.5.0.1`，稳定版不传额外配置。

**截图**：侧栏展开和收起、`关于与反馈` 一组，浅色和深色。

## 8. 风险

| 风险 | 对策 |
| --- | --- |
| 测试版被误发成 Latest，稳定版用户拿不到 `latest.json` | `--prerelease --latest=false`；测试版附件叫 `latest-beta.json`；发布后核对 `isLatest` |
| 通道清单被更旧的版本覆盖，或两次发布同时写 | 覆盖前比较版本，旧的拒绝；`concurrency` |
| 稳定版发布时通道清单没更新，测试用户卡在测试版 | 「更新通道清单」单独成步、可重跑；发布后核对两个清单 |
| MSI 第四段不参与比较，`0.5.0.1` 和 `0.5.0` 在 MSI 看来同版本 | 依赖 `allowDowngrades` 默认 true（模板 `AllowDowngrades="yes"`），不要改成 false；第 6 节第 2 步实测 |
| 测试版有数据问题，更新前备份只留最新 1 份：beta.1 → beta.2 后，0.4.11 时的那份就被替换了 | 手动安装前先 `备份全部数据…`；release note 提醒。0.5.0 没有改数据库结构（仍是 schema 3），必要时可以手动装回 0.4.11 |
| 以后某个测试版改了数据库结构，就不能手动降级 | 那个版本的 release note 必须写明；升级矩阵测试照路线图做 |
| 通道地址会让 GitHub 知道这台机器订阅了测试版 | 这和「请求了哪个文件」是同一种信息，不发使用数据；写进 `PRIVACY.md` |
| 下载量徽章会把清单下载也算进去（`latest.json` 现在就是这样） | 不处理，记一笔 |
| 版本分支上不跑 `ci.yml` | 草稿 PR；发布构建跑 `check.ps1` |

## 要用户定的事

1. **测试版清单放在哪**：固定的预发布 Release `beta-channel` 上的 `latest-beta.json`（推荐），还是挂在最新稳定版的 Release 上。这一条同时意味着 AGENTS.md 和 `PRIVACY.md` 的「只连一个地址」要改成「两个固定地址」。
2. **测试版从哪发**：从 `feat/v0.5.0` 发、`main` 只收稳定版（推荐），还是把测试版也推进 `main`。
3. **手动装了测试版、又从没碰过开关的人**，开关显示开（推荐：这些人显然想要 beta.2；他们一旦更新到稳定版，开关就自动回到关），还是严格按路线图一律默认关，靠 release note 提醒他们自己打开。
4. **发 beta.2 以后 3 天要不要重新算**：建议改了记录或数据的修复重新算 3 天，只改文字或外观的不重新算。


## 用户的决定（2026-11-30）

1. 测试版清单放在固定的预发布 Release `beta-channel` 上的 `latest-beta.json`。
2. 测试版从 `feat/v0.5.0` 发，`main` 只收稳定版。
3. 手动装了测试版、从没碰过开关的人，开关显示为开；更新到稳定版后自动回到关。
4. 每发一个新的测试版，「跑满 3 天」都从头重新算（没有按改动类型区分的例外）。
