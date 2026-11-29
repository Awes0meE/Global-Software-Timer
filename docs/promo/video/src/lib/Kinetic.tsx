import type { CSSProperties } from "react";
import { Easing, interpolate, useCurrentFrame } from "remotion";
import { C, FONT } from "./theme";

// 画内大字。逐字错峰出现：透明度、上移、虚化共用一个进度，整行字距从松收紧。
// 时间都用幕内的实际帧（60fps）。

const STOPS: [number, number, number][] = [
  [111, 180, 255], // 蓝
  [154, 140, 255], // 紫
  [240, 122, 184], // 粉
];
/** GST 光晕的蓝→紫→粉，p 取 0–1。 */
export const gradientColor = (p: number) => {
  const x = Math.min(1, Math.max(0, p)) * (STOPS.length - 1);
  const i = Math.min(STOPS.length - 2, Math.floor(x));
  const t = x - i;
  const c = STOPS[i].map((v, k) => Math.round(v + (STOPS[i + 1][k] - v) * t));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
};

const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;
const OUT = Easing.bezier(0.16, 1, 0.3, 1);

export type TypeProps = {
  text: string;
  at: number; // 第一个字开始出现的帧
  out?: number; // 开始退场的帧；不给就一直留着
  size?: number; // 字号 px
  weight?: number;
  color?: string;
  gradient?: boolean; // 逐字取蓝→紫→粉
  stagger?: number; // 相邻两个字的间隔，帧
  dur?: number; // 单个字的入场时长，帧
  mode?: "rise" | "slam"; // rise：从虚焦里浮上来；slam：拍点上砸下来（略大 → 1）
  tracking?: number; // 落定后的字距，em
  font?: string;
  style?: CSSProperties;
};

/** 一行大字。自己不定位，外面用绝对定位或 flex 摆。 */
export const Type: React.FC<TypeProps> = ({
  text,
  at,
  out,
  size = 120,
  weight = 600,
  color = C.ink,
  gradient = false,
  stagger = 2.5,
  dur = 26,
  mode = "rise",
  tracking = 0.01,
  font = FONT.ui,
  style,
}) => {
  const frame = useCurrentFrame();
  const chars = Array.from(text);
  const total = at + (chars.length - 1) * stagger + dur;
  const settle = interpolate(frame, [at, total], [0, 1], { ...clamp, easing: OUT });
  const exit = out === undefined ? 0 : interpolate(frame, [out, out + 14], [0, 1], { ...clamp, easing: Easing.in(Easing.cubic) });
  if (frame < at - 1 || exit >= 1) return <div style={{ fontSize: size, fontFamily: font, fontWeight: weight, lineHeight: 1.12, whiteSpace: "pre", letterSpacing: `${tracking}em`, visibility: "hidden", ...style }}>{text}</div>;
  return (
    <div
      style={{
        fontFamily: font,
        fontSize: size,
        fontWeight: weight,
        lineHeight: 1.12,
        whiteSpace: "pre",
        letterSpacing: `${tracking + (1 - settle) * (mode === "slam" ? 0.02 : 0.06)}em`,
        opacity: 1 - exit,
        filter: exit > 0 ? `blur(${exit * size * 0.08}px)` : undefined,
        transform: exit > 0 ? `translateY(${-exit * size * 0.18}px)` : undefined,
        ...style,
      }}
    >
      {chars.map((ch, i) => {
        const p = interpolate(frame, [at + i * stagger, at + i * stagger + dur], [0, 1], { ...clamp, easing: OUT });
        const c = gradient ? gradientColor(chars.length > 1 ? i / (chars.length - 1) : 0.5) : color;
        const t =
          mode === "slam"
            ? `scale(${1.28 - 0.28 * p})`
            : `translateY(${(1 - p) * size * 0.34}px)`;
        return (
          <span
            key={i}
            style={{
              display: "inline-block",
              color: c,
              opacity: mode === "slam" ? Math.min(1, p * 3) : p,
              transform: t,
              filter: p < 1 ? `blur(${(1 - p) * size * (mode === "slam" ? 0.05 : 0.1)}px)` : undefined,
              transformOrigin: "50% 60%",
            }}
          >
            {ch}
          </span>
        );
      })}
    </div>
  );
};

/** 把若干行大字居中叠放在全幅里（黑场字卡用）。 */
export const TypeStack: React.FC<{ children: React.ReactNode; gap?: number; y?: number; align?: "center" | "flex-start" }> = ({
  children,
  gap = 28,
  y = 0,
  align = "center",
}) => (
  <div
    style={{
      position: "absolute",
      inset: 0,
      display: "flex",
      flexDirection: "column",
      alignItems: align,
      justifyContent: "center",
      gap,
      transform: `translateY(${y}px)`,
      padding: align === "center" ? 0 : "0 160px",
    }}
  >
    {children}
  </div>
);
