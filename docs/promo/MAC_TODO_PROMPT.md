# 给 Mac 上 Claude Code 的任务 Prompt

把下面分隔线之间的内容整段贴给 Mac 上的 Claude Code。

---

请用中文和我交流，包括所有进度说明。

## 任务

给我的开源 Windows 软件「全局软件计时器」（Global Software Timer，简称 GST）做一支产品宣传片，发 B 站，目的是给 GitHub 仓库拉 Star。宣传片用 video-shotcraft 这个 skill 来做。这台 Mac 专门干这件事，我的 Windows 电脑留着开发软件本体，所以渲染这类重活都在这台 Mac 上做。

## 第 1 步：拿资料

```bash
git clone https://github.com/Awes0meE/Global-Software-Timer.git ~/Projects/Global-Software-Timer
cd ~/Projects/Global-Software-Timer
git switch promo/video
```

先完整读 `docs/promo/README.md`，那里有：目标规格、能说的卖点（只能用那些，不许编）、分镜草案、B 站文案、风格偏好、素材怎么拿。再读仓库根目录的 `README.md`，了解软件本身。

## 第 2 步：装工具

1. 检查 Node.js 版本（video-shotcraft / Remotion 需要的版本以它的 README 为准）、FFmpeg、git。缺什么，先告诉我缺什么、打算怎么装（Homebrew 或 nvm），等我同意再装。
2. 安装 skill：**先完整读** https://github.com/Vincentwei1021/video-shotcraft 的 `README_CN.md` 和 `SKILL.md`，跟我说清楚它会下载、安装、运行什么，等我同意再装。装好后告诉我怎么确认它已经被 Claude Code 识别（可能要重开会话）。

## 第 3 步：准备素材

GST 是 Windows 软件，但仓库自带一个纯浏览器的 UI 预览，全是示例数据，在 Mac 上能跑：

```bash
cd ~/Projects/Global-Software-Timer
npm ci
npm run preview:ui     # http://localhost:1421
```

用 `?theme=`、`?page=`、`?tick`、`?poster=` 这些参数切页面和主题（`docs/promo/README.md` 里有表，完整说明在 `scripts/ui-preview/vite.config.ts` 顶部注释）。按 video-shotcraft 的流程截取真实页面。

注意：
- 「时间轴」页显示「未开放」，片子里不要出现，也不要宣称已经有这个功能。
- 只用示例数据，不要用任何真实个人数据。

## 第 4 步：先出分镜，等我点头

按 video-shotcraft 的流程，在 `docs/promo/README.md` 分镜草案的基础上，从它的镜头卡里挑镜头，写成正式分镜（每个镜头：时间、镜头卡名、画面、字幕）。另外附几张关键帧静帧或者一段短预览。**发给我看，我同意之前不要渲染整片。** 我习惯先看到真实画面再拍板。

## 第 5 步：做片子

- 主片：16:9，1920×1080，60 fps，60–90 秒。
- 我同意后再做的可选项：9:16 竖版剪辑（1080×1920，30–45 秒）。
- 配乐和音效只用能商用、免版权的素材，并告诉我每个素材的来源和许可证。B 站会查版权音乐。
- 字幕用简体中文。结尾卡要有：「免费开源 · 数据只存本机」「GitHub 搜 Global-Software-Timer」「点个 Star 支持一下，谢谢大家」。
- 风格：深色、克制、有仪器感，跟 GST 的「云母玻璃 + 像素墨水屏」调性一致；一屏一句话，不加解释性小字。
- 渲染前后都按 skill 的要求逐帧检查（文字有没有被裁、有没有错别字、数字和卖点是否和 README 一致）。

## 第 6 步：交付和提交

- MP4 输出到 `~/Movies/GST-promo/`，**不要提交进 git**（GitHub 单文件有 100 MB 上限，也会撑大仓库历史）。
- 能提交的只有小体积的文本和源码：正式分镜、Remotion 工程源码（不含 node_modules、渲染产物、大素材）、素材来源清单。放在 `docs/promo/` 下，提交到 `promo/video` 分支并推送。
  - 提交信息用 Conventional Commits，比如 `docs(promo): add the storyboard for the B站 promo`。
  - 提交只署我自己（Awes0meE），**不要加 Co-Authored-By，也不要加 "Generated with Claude Code"**。
  - 不要碰 `main`，不要开 PR，不要合并。
  - 只 `git add` 你自己新建或修改的具体文件，不要用 `git commit -a`。
- 最后告诉我：MP4 的完整路径、时长和大小，用了哪些镜头卡，配乐来源和许可证，还有哪些地方我可能想改。

## 边界

- 不要替我在 B 站或任何平台发布、发帖、登录。
- 除了上面说的安装步骤，不要装别的全局软件；要装就先问我。
- 不要往 GST 的软件代码（`src/`、`src-tauri/`）里改任何东西。

---
