import { useCurrentFrame } from "remotion";
import { BAR, BEAT, FPS } from "../timeline";

// 幕内的拍点工具。每一幕的起点都在小节线上，所以幕内第 0 帧就是一拍的拍头。

/** 幕内第 b 拍对应的帧（可以是小数拍）。 */
export const bf = (b: number) => b * BEAT * FPS;
/** 幕内第 n 小节对应的帧。 */
export const barf = (n: number) => n * BAR * FPS;

/** 当前幕内的时间：frame 实际帧、beat 拍数（小数）、bar 小节数（小数）、sec 秒。 */
export const useBeat = () => {
  const frame = useCurrentFrame();
  return { frame, beat: frame / (BEAT * FPS), bar: frame / (BAR * FPS), sec: frame / FPS };
};

/** 拍头脉冲：拍头为 1，之后按指数衰减。只用在主角元素上，不要用在整个画面或相机上。 */
export const pulse = (beat: number, decay = 5, every = 1) => {
  const phase = (((beat / every) % 1) + 1) % 1;
  return Math.exp(-decay * phase * every);
};

/** 确定性的伪随机（0–1），代替 Math.random。 */
export const hash = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
