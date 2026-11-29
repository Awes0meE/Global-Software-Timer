// 第一幕、第四幕共用的画内大字（只给 A1Intro / A4Calm 用）。
// 和 lib/Kinetic 的 Type 是同一套语法（逐字错峰：透明度、上移、虚化共用一个进度，整行字距从松收紧），多了三样：
//   一行里分段（局部渐变、局部换字体和字号）；渐变是跨字连续的；退场可以选「朝镜头穿过去」。
// 时间都是幕内的实际帧（60 fps）。
import type { CSSProperties } from "react";
import { Easing, interpolate, useCurrentFrame } from "remotion";
import { C, FONT } from "../lib/theme";

const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;
const OUT = Easing.bezier(0.16, 1, 0.3, 1);

/** GST 光晕的蓝→紫→粉，和 Kinetic 的 gradientColor 同一组色标。 */
export const GRADIENT = "linear-gradient(90deg, rgb(111,180,255), rgb(154,140,255) 52%, rgb(240,122,184))";

export type Seg = {
  text: string;
  gradient?: boolean;
  color?: string;
  font?: string;
  weight?: number;
  scale?: number; // 相对整行字号的倍数
  unit?: boolean; // 整段当一个字出现（数字读数用）
  tracking?: number; // 这一段自己的字距，em
  dy?: number; // 基线微调，em
};

export type LineProps = {
  segs: Seg[] | string;
  at: number; // 第一个字开始出现的帧
  out?: number; // 开始退场的帧
  outDur?: number;
  exit?: "lift" | "through" | "fade";
  size: number;
  weight?: number;
  color?: string;
  stagger?: number; // 相邻两个字的间隔，帧
  dur?: number; // 单个字的入场时长，帧
  tracking?: number; // 落定后的字距，em
  trackFrom?: number; // 入场时多出来的字距，em
  rise?: number; // 入场上移的距离，em
  soft?: number; // 入场虚化，em
  drift?: number; // 停留期间每帧放大多少（极慢的推近），例如 0.00012
  style?: CSSProperties;
};

type Glyph = { ch: string; seg: Seg; i: number; n: number };

/** 一行大字。自己不定位，外面摆。 */
export const Line: React.FC<LineProps> = ({
  segs,
  at,
  out,
  outDur = 22,
  exit = "lift",
  size,
  weight = 600,
  color = C.ink,
  stagger = 3,
  dur = 30,
  tracking = 0.02,
  trackFrom = 0.07,
  rise = 0.3,
  soft = 0.1,
  drift = 0,
  style,
}) => {
  const frame = useCurrentFrame();
  const list = typeof segs === "string" ? [{ text: segs }] : segs;
  const glyphs: Glyph[] = [];
  for (const seg of list) {
    const chars = seg.unit ? [seg.text] : Array.from(seg.text);
    chars.forEach((ch, i) => glyphs.push({ ch, seg, i, n: chars.length }));
  }
  const end = at + (glyphs.length - 1) * stagger + dur;
  const ex = out === undefined ? 0 : interpolate(frame, [out, out + outDur], [0, 1], { ...clamp, easing: Easing.in(Easing.cubic) });
  if (frame < at || ex >= 1) return null;

  const settle = interpolate(frame, [at, end], [0, 1], { ...clamp, easing: OUT });
  const push = 1 + Math.max(0, frame - at) * drift;
  const exitT =
    exit === "through"
      ? `scale(${push * (1 + ex * 0.16)})`
      : exit === "lift"
        ? `translateY(${-ex * size * 0.22}px) scale(${push})`
        : `scale(${push})`;

  return (
    <div
      style={{
        fontFamily: FONT.ui,
        fontSize: size,
        fontWeight: weight,
        lineHeight: 1.12,
        whiteSpace: "pre",
        color,
        letterSpacing: `${tracking + (1 - settle) * trackFrom}em`,
        opacity: 1 - ex,
        transform: exitT,
        filter: ex > 0 ? `blur(${ex * size * (exit === "through" ? 0.14 : 0.07)}px)` : undefined,
        ...style,
      }}
    >
      {glyphs.map((g, k) => {
        const p = interpolate(frame, [at + k * stagger, at + k * stagger + dur], [0, 1], { ...clamp, easing: OUT });
        const s = g.seg;
        const period = 1 + (s.tracking ?? tracking);
        const paint: CSSProperties = s.gradient
          ? {
              backgroundImage: GRADIENT,
              backgroundSize: s.unit ? "100% 100%" : `${g.n * period}em 100%`,
              backgroundPosition: s.unit ? "0 0" : `${-g.i * period}em 0`,
              backgroundRepeat: "no-repeat",
              WebkitBackgroundClip: "text",
              backgroundClip: "text",
              color: "transparent",
            }
          : { color: s.color };
        return (
          <span
            key={k}
            style={{
              display: "inline-block",
              fontFamily: s.font,
              fontWeight: s.weight,
              fontSize: s.scale ? `${s.scale}em` : undefined,
              letterSpacing: s.tracking !== undefined ? `${s.tracking}em` : undefined,
              position: "relative",
              top: s.dy ? `${s.dy}em` : undefined,
              opacity: p,
              transform: `translateY(${(1 - p) * rise}em)`,
              filter: p < 1 ? `blur(${(1 - p) * soft}em)` : undefined,
              ...paint,
            }}
          >
            {g.ch}
          </span>
        );
      })}
    </div>
  );
};
