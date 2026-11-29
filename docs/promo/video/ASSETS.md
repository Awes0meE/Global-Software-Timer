# 宣传片素材来源和许可证

成片里出现的每样东西从哪来、凭什么能用。音频和图片文件本身不进仓库，这里记的是怎么重新取到同一份。

## 配乐

| 项 | 内容 |
|---|---|
| 曲名 · 作者 | RAVE — KKK / GANGSTER / HSHK |
| 来源 | 仓库作者提供的 MP3 文件（2:06.8，44.1 kHz，约 320 kbps，带网易云音乐的标签）。文件不进仓库，重新出片时放到 `public/audio/bgm/rave_user-provided.mp3` |
| 许可证 | **没有核实。** 这是一首商业发行的曲子，文件本身不带授权信息，不是免版税素材。用它是作者的决定 |
| 风险 | B 站可能识别出版权音乐并限流、静音或下架。成片另有一版不带配乐（保留音效），可以换别的曲子 |
| 改动 | 按小节剪成 84 秒：取 4.41–68.19 秒、76.89–85.65 秒、111.80–121.2 秒三段相接，接点交叉淡化 30 毫秒，转成 48 kHz WAV。开头的 4.41 秒里含 42.5 毫秒的输出音轨偏移补偿；画面的第一拍对的是低音进来的那一下（曲子 21.83 秒），比编曲全进的那一下早一拍。脚本 `scripts/build-bgm.sh` |

第一版用过的 Parallel Universe（Andrewkn，Freesound 404458，CC0）已弃用。

## 音效

全部来自 [Freesound](https://freesound.org)，CC0 1.0，不用署名。下载的是页面的 MP3 试听版，不是上传者的原文件。完整记录（下载地址、时间、哈希、实测时长和峰值）在 `public/audio/sfx/audio-manifest.json`。配乐很满，成片里只用了 5 条：

| 用在哪 | 素材 | 作者 | 许可证 | 改动 | SHA-256 前 12 位 |
|---|---|---|---|---|---|
| 敲 w、打仓库名 | [Keyboard_Tactile_9](https://freesound.org/people/StavSounds/sounds/766640/) | StavSounds | CC0 1.0 | 加增益 +16.2 dB → `n-fs-766640.wav` | `813ef394935b` |
| 敲 x、打仓库名 | [Keyboard - Press down](https://freesound.org/people/Foxfire-/sounds/570754/) | Foxfire- | CC0 1.0 | 加增益 +7.5 dB → `n-fs-570754.wav` | `f13c0253b3c9` |
| 光扫到表盘 | [Woosh - Metal tea strainer 4 - slowed down](https://freesound.org/people/Sadiquecat/sounds/742833/) | Sadiquecat | CC0 1.0 | 无 | `d90ecf7a54bd` |
| 「免费」砸下 | [Low Thud](https://freesound.org/people/Qvantor/sounds/879272/) | Qvantor | CC0 1.0 | 无 | `b05b02ec24cf` |
| 高潮第一拍、合成窗口 | [Impact Hit at soft but big material](https://freesound.org/people/doudar41/sounds/728515/) | doudar41 | CC0 1.0 | 无 | `37fb2e64859d` |

清单里另有 8 条第一版用过、这一版没用的（鼠标单击、发牌 ×2、纸张滑动、两条挥动声、拨动开关、小按钮），也都是 CC0。

重新取音效：在 video-shotcraft 目录运行 `python3 assets/scripts/sfx-source.py get fs:766640 fs:570754 fs:742833 fs:879272 fs:728515 --out-dir <本目录>/public/audio/sfx`，再运行 `bash scripts/normalize-sfx.sh`。「加增益」只是把录得轻的素材整体提到峰值约 −3 dBFS。选材依据的是页面描述、评分和实测波形，**我没有试听过**。

## 页面截图和海报

全部来自 GST 自己的浏览器预览（`npm run preview:ui`），由 `scripts/capture.mjs` 截取。数据是预览里的示例数据（`scripts/ui-preview/mock-data.ts`），不含任何真实使用记录。时钟固定在 2026-11-28 22:01。

5 张海报是用预览的 `__renderPoster()` 导出的，和应用里点「导出」写出的 PNG 是同一条代码路径（1080×1440）。

侧栏收成了图标条，所以「时间轴 未开放」那行字不会出现在片子里。

## 示例软件的图标

预览默认用首字母色块，片子里换成了真实图标。图标放在 `scripts/ui-preview/demo-icons/`（仓库的 `.gitignore` 本来就排除了它），**是各家的商标图形，不进仓库**，只用来在截图里如实显示「软件记录了哪些应用」。

| 软件 | 图标来源 |
|---|---|
| Visual Studio Code、Google Chrome、微信、Microsoft Excel、Steam、MATLAB、Notion、网易云音乐、Snipaste、OneDrive | 做片子那台 Mac 上已安装的应用，用系统接口（NSWorkspace）导出，裁掉透明留白。脚本 `scripts/mac-icons.js`、`scripts/mac-icons-trim.py`。带 macOS 的圆角底板，和 Windows 上的图标形状不同 |
| Windows Terminal | 微软开源仓库 [microsoft/terminal](https://github.com/microsoft/terminal) 的 `res/terminal/images/Square44x44Logo.targetsize-256_altform-unplated.png`（仓库代码是 MIT，图标是微软的商标） |
| Typora | 官网 <https://typora.io/img/icon_256x256.png>（Typora 的商标） |

想换成地道的 Windows 图标：在装了 GST 的 Windows 机器上运行 `node scripts/ui-preview/collect-demo-icons.mjs`，把生成的 `demo-icons/` 拷过来，再跑一次 `node scripts/capture.mjs`。

## 字体和品牌图标

都是仓库里已有的文件，`scripts/sync-assets.mjs` 复制到 `public/`。

| 文件 | 用途 | 许可证 |
|---|---|---|
| `src/assets/fonts/ark-pixel-12px-zh_hans.woff2` | 墨水屏里的像素体 | SIL OFL 1.1 |
| `src/assets/fonts/poster/InterVariable-latin.woff2` | 界面外的西文 | SIL OFL 1.1 |
| `src/assets/fonts/poster/NotoSansSC-VF-gb2312.woff2` | 界面外的中文 | SIL OFL 1.1 |
| `src/assets/fonts/oxanium/Oxanium-Variable.woff2` | 备用数字字体 | SIL OFL 1.1 |
| `src/assets/gst-clock.svg` | 钟表图标 | GST 自己的 |

## 制作方法和代码来源

渲染用 [Remotion](https://www.remotion.dev) 4.0.484。Remotion 对个人和三人以下的团队免费，公司使用要看它的许可条款。

第一版按 [video-shotcraft](https://github.com/Vincentwei1021/video-shotcraft)（Apache-2.0，查阅版本 `28c4648`）的镜头卡逐卡制作；作者否掉配乐后，第二版按作者的要求以苹果发布片为参考重做，镜头卡只当参考。仍然来自它的代码：

- `src/lib/PageCam.tsx`：改自它的 `assets/lib/PageCam.tsx`（3D 下用 CSS `zoom` 放大保持文字锐利的做法）
- `scripts/capture.mjs`：改自它的 `assets/scripts/capture-template.mjs`
- `analysis/` 的节拍分析方法：参照它的 `references/music-beat-sync.md`

第二版拆解了两支苹果官方发布片的低清画面（只做抽帧看语法，没有使用其中任何画面或声音，文件没有留存）。
