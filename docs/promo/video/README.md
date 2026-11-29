# GST 宣传片的 Remotion 工程

B 站宣传片的源码，按 [video-shotcraft](https://github.com/Vincentwei1021/video-shotcraft) 的流程做。分镜和每句话的出处在 `../storyboard.md`，素材来源和许可证在 `ASSETS.md`。

成片 1920×1080、60 fps、84 秒，合成名 `GstPromo`。MP4 不进仓库。

## 重新出片

需要 Node 22、FFmpeg、uv（只有重新分析配乐时用）。

```bash
# 1. 仓库根目录另开终端，起浏览器预览（全是示例数据）
npm ci && npm run preview:ui
# 示例软件的真实图标要先放进 scripts/ui-preview/demo-icons/，见 ASSETS.md

# 2. 本目录
npm install
node scripts/sync-assets.mjs     # 复制字体和图标进 public/
node scripts/capture.mjs         # 截真实页面进 public/textures/，写 src/layout.json
node scripts/capture-a5.mjs      # 把终章要用的截图缩成 1.5 倍（macOS 的 sips）
bash scripts/build-bgm.sh        # 把配乐剪成 84 秒（配乐文件要自己放进 public/audio/bgm/，见 ASSETS.md）
npx remotion render src/index.ts GstPromo out/gst-promo.mp4
npx remotion render src/index.ts GstPromo out/gst-promo-nobgm.mp4 --props=props-nobgm.json
```

单幕预览：`npx remotion studio src/index.ts`，或出静帧 `npx remotion still src/index.ts act-dropA out/qa/dropA/f0300.png --frame=300`。

## 目录

| 路径 | 内容 |
|---|---|
| `src/timeline.ts` | 唯一的时间表：BPM、小节线、五幕的边界 |
| `src/Main.tsx` | 主合成：五幕、音效、配乐 |
| `src/acts/` | 五幕，一幕一个文件，幕内按小节分镜 |
| `src/lib/` | 公共件：`Slab`（斜放的玻璃板相机）、`Kinetic`（画内大字）、`Aurora`（黑场光晕）、`beat`（拍点工具）、`PageCam` |
| `src/sfx.ts` | 音效钉帧表 |
| `src/layout.json` | 截图里各元素的位置（页面 CSS px，采集脚本生成） |
| `scripts/` | 采集、资源同步、配乐剪辑、图标导出 |
| `analysis/` | 配乐的节拍分析脚本和结果 |
| `styleframes/` | 第一版开做之前定视觉用的静态关键帧（留档，第二版没用） |

`public/textures/`、`public/fonts/`、`public/brand/`、音频文件和 `out/` 都能用脚本重新生成，不进仓库。

## 写镜头的约定

- **剪在拍上**。时间用幕内的实际帧（60 fps）写，拍点用 `src/lib/beat.ts` 的 `bf(拍)`、`barf(小节)` 换算，不写裸帧号。切点落在小节线上，大动作落在拍点上。
- **真实页面只用截图**。页面用 `Slab` 或 `PageCam` 铺 `public/textures/` 里的截图，局部用 `Crop` 裁，位置从 `src/layout.json` 读。不手搓仿制 UI，不画截图里没有的界面内容和数字。页面是 1440×900 CSS px。
- **确定性**。不用 `Math.random`、`Date.now`；伪随机用 `beat.ts` 的 `hash`。所有插值两端钳住。
- **字是画面的一部分**。用 `Kinetic` 的 `Type`。要读的字不小于 64 px，停留够读完。画面里的每一句话都必须在 `../storyboard.md` 的结构表里。
- **声音不放在镜头里**，统一在 `src/sfx.ts` 钉帧。
- **光和冲击要省着用**。全画面的闪光全片只有高潮第一拍那一次；拍点脉冲只作用在主角元素上，不作用在相机和整个画面上；不加手持抖动。
- **颜色字体**只用 `src/lib/theme.ts` 和 `Kinetic` 的渐变。像素体只用在墨水屏式的数字读数上。标题字重 600。信号橙只留给界面里原有的「正在记录」灯。
