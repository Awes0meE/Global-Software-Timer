import { Easing, interpolate, spring, useCurrentFrame } from "remotion";
import type { SpringConfig } from "remotion";

// 成片是 60fps，镜头卡的参数全是按 30fps 调的。
// 镜头里一律用「逻辑帧」t = 实际帧 / 2（带小数）来写时序，这样卡里的数字原样可用，运动每秒有 60 个采样。

/** 当前镜头内的逻辑帧（30fps 刻度，带 0.5 的小数）。 */
export const useT = () => useCurrentFrame() / 2;

export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const lerp = (a: number, b: number, p: number) => a + (b - a) * p;

export const EASE = {
  out: Easing.bezier(0.16, 1, 0.3, 1), // quint-out 级，文字 reveal 用
  outCubic: Easing.out(Easing.cubic),
  inCubic: Easing.in(Easing.cubic),
  inOut: Easing.bezier(0.65, 0, 0.35, 1),
  smooth: Easing.bezier(0.33, 0, 0.15, 1), // PageCam 默认
  snappy: Easing.bezier(0.2, 0.9, 0.2, 1),
  crane: Easing.bezier(0.2, 0, 0.25, 1), // 升降臂：先快后慢
  flyover: Easing.bezier(0.55, 0, 0.18, 1), // 巡览站间飞行
} as const;

/** t 从 start 起、历时 d 个逻辑帧，从 0 到 1（两端钳住）。 */
export const ramp = (t: number, start: number, d: number, ease: (v: number) => number = EASE.out) =>
  interpolate(t, [start, start + d], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: ease });

/** 从 start 逻辑帧起跳的弹簧，按 30fps 积分（支持小数帧）。 */
export const springAt = (t: number, start: number, config: Partial<SpringConfig> = {}) =>
  spring({ frame: t - start, fps: 30, config });

/** 实际帧号（60fps）换成逻辑帧。 */
export const toT = (frames: number) => frames / 2;
