// 音效钉帧表（集中管理，镜头组件里不放音频）。配乐很满，音效只留少数几处真实动作。
// 每条写的是「声音的峰值要落在某一幕内第几帧」，播放起点由 sfxFrom 统一换算：
//   起点 = 目标峰值帧 − 音源自身的峰值滞后 − 输出音轨偏移      （见文件末尾的实测记录）
// 素材都是 Freesound 的 CC0 预览版，来源见 ASSETS.md 和 public/audio/sfx/audio-manifest.json。
import { ACTS, FPS, type ActId } from "./timeline";

export const OUTPUT_AUDIO_OFFSET_F = 2.55;

type Source = { file: string; peak: number; dur: number }; // peak / dur：秒，取自 audio-manifest.json 的实测
const S = {
  keyA: { file: "audio/sfx/n-fs-766640.wav", peak: 0.145, dur: 0.19 }, // 机械键盘单键
  keyB: { file: "audio/sfx/n-fs-570754.wav", peak: 0.105, dur: 0.36 }, // 键盘按下
  whoosh: { file: "audio/sfx/fs-742833.mp3", peak: 0.355, dur: 1.27 }, // 较长的风声
  thud: { file: "audio/sfx/fs-879272.mp3", peak: 0.015, dur: 0.53 }, // 低频落定
  impact: { file: "audio/sfx/fs-728515.mp3", peak: 0.025, dur: 1.34 }, // 软而大的落地
} satisfies Record<string, Source>;

export type SfxCue = { from: number; src: string; volume: number; durationInFrames: number; note: string };

const cue = (act: ActId, local: number, source: Source, volume: number, note: string): SfxCue => ({
  from: Math.max(0, Math.round(ACTS[act].from + local - source.peak * FPS - OUTPUT_AUDIO_OFFSET_F)),
  src: source.file,
  volume,
  durationInFrames: Math.ceil(source.dur * FPS) + 2,
  note,
});

export const SFX: SfxCue[] = [
  cue("intro", 590, S.whoosh, 0.3, "光扫到表盘"),
  cue("dropA", 0, S.impact, 0.5, "高潮第一拍，窗口冲出"),
  cue("dropA", 949, S.keyA, 0.55, "敲 w"),
  cue("dropA", 982, S.keyB, 0.55, "敲 x"),
  cue("finale", 491, S.thud, 0.5, "「免费」砸下"),
  cue("finale", 524, S.impact, 0.5, "「开源」砸下，整摞合成一块窗口"),
  // 打仓库名：21 个字符每 2 帧一个（795–835），隔 8 帧给一声，两个样本交替、音量递减
  ...[795, 803, 811, 819, 827, 835].map((f, i) => cue("finale", f, i % 2 === 0 ? S.keyA : S.keyB, 0.28 - i * 0.02, `打仓库名 ${i + 1}/6`)),
];

// 输出音轨偏移的实测记录（换 Remotion 版本 / 编码 / 采样率 / 容器任一项都要重测）：
//   2026-11-30 · Remotion 4.0.484 · AAC 48 kHz · mp4 · 60 fps
//   探针：鼠标单击 ×2、低频落定、拨动开关、软落地，共 5 处，原文件对渲出音轨做归一化互相关（analysis/av_offset.py）
//   结果：+42.3 ~ +43.0 ms（约 2032 个采样，AAC 编码器垫头的量级）= 2.54 ~ 2.58 帧，五处一致，取 2.55
//   配乐一侧的同一偏移在 scripts/build-bgm.sh 里扣（把配乐开头多裁 42.5 ms），不改 timeline.ts 的小节线
