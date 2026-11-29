// 高潮 B 四段共用的小件：鼓点换算、带景深参数的相机轨（含「带着速度到位」的落位）、能叠多张截图的玻璃板、
// 一出来就能读的砸入字、压字用的暗场。只给 A3*.tsx 用，不动 src/lib。
import type { CSSProperties, ReactNode } from "react";
import { AbsoluteFill, Easing, Img, interpolate, staticFile, useCurrentFrame } from "remotion";
import { bf } from "../lib/beat";
import { gradientColor } from "../lib/Kinetic";
import { PAGE_H, PAGE_W, PageCam } from "../lib/PageCam";
import { C, FONT } from "../lib/theme";

// ───────── 鼓点 ─────────
// 配乐高潮段的律动是 8 拍一个循环（4.364 秒 = 261.8 帧），本幕正好四个循环，一段一个。
// 实测有鼓的位置（循环内拍，配乐后移一拍之后）：0 1 1.5 2 2.75 3 3.5 4 4.5(中) 4.75 5 5.5 6 6.5 6.75 7(中) 7.5。重音只放在这些位置上。
/** 第 n 个循环（0–3）的起点，幕内帧，取整。四段的切点。 */
export const loopStart = (n: number) => Math.round(bf(n * 8));
/** 第 n 个循环、循环内第 pos 拍的鼓点，换成该段的段内帧（取整，和鼓点差不到半帧）。 */
export const hit = (n: number, pos: number) => Math.round(bf(n * 8 + pos)) - loopStart(n);

export const CLAMP = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;
export const lerp = (a: number, b: number, p: number) => a + (b - a) * p;

export const E = {
  out: Easing.bezier(0.16, 1, 0.3, 1),
  outCubic: Easing.out(Easing.cubic),
  inOut: Easing.bezier(0.65, 0, 0.35, 1),
  smooth: Easing.bezier(0.33, 0, 0.15, 1),
  fly: Easing.bezier(0.55, 0, 0.18, 1), // 站与站之间的飞行：慢起、快过、稳稳落在拍点上
  glide: Easing.bezier(0.2, 0.6, 0.3, 1), // 切进来时已经在动，一路减速
  sine: Easing.inOut(Easing.sin),
  whip: Easing.bezier(0.5, 0, 0.3, 0.79), // 落位用：慢起，到点时还带着三成的速度（末端斜率 0.3），余势交给下一段
  lin: (v: number) => v,
} as const;

/** 从 a 帧到 b 帧，0 → 1，两端钳住。 */
export const ramp = (f: number, a: number, b: number, ease: (v: number) => number = E.out) =>
  b <= a ? (f >= b ? 1 : 0) : interpolate(f, [a, b], [0, 1], { ...CLAMP, easing: ease });

// ───────── 相机轨 ─────────
/** 相机状态。后五个是景深：清晰区在页面上的中心 (fx, fy)、横向和纵向的半宽 (fr, fyr)、最虚处的模糊半径 fb。 */
export type Cam = {
  cx: number;
  cy: number;
  zoom: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  persp: number;
  fx: number;
  fr: number;
  fy: number;
  fyr: number;
  fb: number;
};
/** 关键帧：没写的字段沿用上一个关键帧。ease 是「飞到这一帧」用的缓动；hop 是途中拉远的比例（弧线，不是平移）。 */
export type CamKey = Partial<Cam> & { f: number; ease?: (v: number) => number; hop?: number };

const CAM0: Cam = { cx: 720, cy: 450, zoom: 1, rotX: 0, rotY: 0, rotZ: 0, persp: 1400, fx: 720, fr: 4000, fy: 450, fyr: 4000, fb: 0 };
const FIELDS = Object.keys(CAM0) as (keyof Cam)[];

export const camTrack = (keys: CamKey[], frame: number): Cam => {
  const full: { f: number; cam: Cam; ease: (v: number) => number; hop: number }[] = [];
  let prev = CAM0;
  for (const k of keys) {
    const cam = { ...prev };
    for (const key of FIELDS) if (k[key] !== undefined) cam[key] = k[key] as number;
    full.push({ f: k.f, cam, ease: k.ease ?? E.smooth, hop: k.hop ?? 0 });
    prev = cam;
  }
  if (frame <= full[0].f) return full[0].cam;
  const last = full[full.length - 1];
  if (frame >= last.f) return last.cam;
  let i = 0;
  while (i < full.length - 2 && frame > full[i + 1].f) i++;
  const a = full[i];
  const b = full[i + 1];
  const p = ramp(frame, a.f, b.f, b.ease);
  const out = { ...a.cam };
  for (const key of FIELDS) out[key] = lerp(a.cam[key], b.cam[key], p);
  if (b.hop) out.zoom *= 1 - b.hop * Math.sin(Math.PI * p) ** 2;
  return out;
};

export const mixCam = (a: Cam, b: Cam, p: number): Cam => {
  const out = { ...a };
  for (const key of FIELDS) out[key] = lerp(a[key], b[key], p);
  return out;
};

/**
 * 落位：dep 帧从 from 出发，hit 帧到位，之后 settle 帧里顺着余势滑到 rest 停住。
 * 到位那一帧相机还带着速度（E.whip 的末端斜率 0.3），余势段用 outCubic（起始斜率 3）接上，两段速度连续：
 * 余势的路程 = 0.1 × settle / (hit − dep) × 飞行路程。画面上的「到」就是 hit 这一帧。
 */
export const landing = (from: Cam, rest: Cam, dep: number, hitF: number, settle = 14, hop = 0): CamKey[] => {
  const carry = (0.1 * settle) / (hitF - dep);
  return [
    { f: hitF, ...mixCam(from, rest, 1 / (1 + carry)), ease: E.whip, hop },
    { f: hitF + settle, ...rest, ease: E.outCubic },
  ];
};

// ───────── 玻璃板 ─────────
export type PlateLayer = { src: string; opacity?: number; clip?: string };

/**
 * 和 lib/Slab 同一种「斜放的玻璃」，多两样：能叠几张截图（换图、扫场时虚化层跟着一起换），
 * 景深参数跟着相机关键帧走。overlay 在截图和虚化层之上、掠光之下（局部压暗、提亮）。
 */
export const Plate: React.FC<{
  layers: PlateLayer[]; // 自下而上，第一张是底
  cam: Cam;
  centerY?: number;
  radius?: number;
  sheen?: number; // 0–1，光带从左上扫到右下
  sheenStrength?: number;
  dim?: number;
  overlay?: ReactNode;
  children?: ReactNode; // 页面坐标系里、不被窗口裁掉的层
}> = ({ layers, cam, centerY = 540, radius = 22, sheen, sheenStrength = 0.4, dim = 0, overlay, children }) => {
  const [base, ...rest] = layers;
  // 清晰区之外逐渐换成虚化的那一层：横向一条带、纵向一条带，两张蒙版取并集
  const band = (dir: string, size: number, c: number, r: number) => {
    const pct = (v: number) => `${Math.max(0, Math.min(100, (v / size) * 100)).toFixed(2)}%`;
    return `linear-gradient(${dir}, #000 0%, #000 ${pct(c - r * 2.3)}, transparent ${pct(c - r)}, transparent ${pct(c + r)}, #000 ${pct(c + r * 2.3)}, #000 100%)`;
  };
  const mask = cam.fb > 0.05 ? `${band("to right", PAGE_W, cam.fx, cam.fr)}, ${band("to bottom", PAGE_H, cam.fy, cam.fyr)}` : undefined;
  const img: CSSProperties = { position: "absolute", left: 0, top: 0, width: PAGE_W, height: PAGE_H };
  return (
    <PageCam
      src={base.src}
      cam={cam}
      centerY={centerY}
      radius={radius}
      pageStyle={{ willChange: "transform" }}
      layers={
        <>
          {rest.map((l) => (
            <Img key={l.src} src={staticFile(l.src)} style={{ ...img, opacity: l.opacity, clipPath: l.clip }} />
          ))}
          {mask
            ? layers.map((l) => (
                <Img
                  key={`blur-${l.src}`}
                  src={staticFile(l.src)}
                  style={{ ...img, opacity: l.opacity, clipPath: l.clip, filter: `blur(${cam.fb.toFixed(2)}px)`, maskImage: mask, WebkitMaskImage: mask, maskComposite: "add" }}
                />
              ))
            : null}
          {overlay}
          {dim > 0 ? <div style={{ position: "absolute", inset: 0, background: `rgba(6,6,9,${dim})` }} /> : null}
          {sheen !== undefined && sheen > 0 && sheen < 1 ? (
            <div
              style={{
                position: "absolute",
                inset: 0,
                opacity: sheenStrength,
                mixBlendMode: "screen",
                background: `linear-gradient(112deg, transparent ${sheen * 140 - 30}%, rgba(200,218,255,.18) ${sheen * 140 - 24}%, rgba(235,242,255,.7) ${sheen * 140 - 20.5}%, rgba(200,218,255,.16) ${sheen * 140 - 17}%, transparent ${sheen * 140 - 10}%)`,
              }}
            />
          ) : null}
          <div
            style={{
              position: "absolute",
              inset: 0,
              borderRadius: radius,
              boxShadow: "inset 0 1.5px 0 rgba(255,255,255,.22), inset 0 0 0 1.5px rgba(255,255,255,.10)",
              pointerEvents: "none",
            }}
          />
        </>
      }
    >
      {children}
    </PageCam>
  );
};

/** 页面坐标里的一个框。 */
export type Box = { x: number; y: number; w: number; h: number };
export const boxStyle = (b: Box, radius = 0): CSSProperties => ({ position: "absolute", left: b.x, top: b.y, width: b.w, height: b.h, borderRadius: radius });

/** 一道从左掠到右的流光，裁在父框里。p 取 0–1。 */
export const Streak: React.FC<{ p: number; strength?: number }> = ({ p, strength = 0.34 }) =>
  p <= 0 || p >= 1 ? null : (
    <div
      style={{
        position: "absolute",
        top: 0,
        bottom: 0,
        left: `${-45 + p * 190}%`,
        width: "45%",
        mixBlendMode: "screen",
        background: `linear-gradient(100deg, transparent 0%, rgba(205,220,255,${strength * 0.35}) 35%, rgba(235,242,255,${strength}) 50%, rgba(205,220,255,${strength * 0.35}) 65%, transparent 100%)`,
      }}
    />
  );

// ───────── 字 ─────────
export type Part = { t: string; g?: boolean };

/**
 * 砸入的大字：整句（可以两行）同时出，at 这一帧最大、最清楚，之后几帧收回到原大。
 * at 之前只有 3 帧的起音（从略大、略虚收过来）；at ≤ 0 时切进来就在。g = 蓝→紫→粉渐变。
 * 不用 lib 的 Type：它是逐字从虚焦里浮上来，半秒后才读得清，对不上鼓点。字体、字重、渐变和它一致。
 */
export const Slam: React.FC<{ lines: Part[][]; at: number; out?: number; size: number; gap?: number; origin?: string; style?: CSSProperties }> = ({
  lines,
  at,
  out,
  size,
  gap = 6,
  origin = "0% 60%",
  style,
}) => {
  const f = useCurrentFrame();
  const pre = Math.min(1, Math.max(0, (f - (at - 3)) / 3));
  const exit = out === undefined ? 0 : ramp(f, out, out + 8, Easing.in(Easing.quad));
  if (pre <= 0 || exit >= 1) return null;
  const scale = f < at ? 1.15 - 0.12 * pre : 1 + 0.03 * Math.exp(-(f - at) / 5);
  const soft = (1 - pre) * size * 0.06 + exit * size * 0.05;
  return (
    <div
      style={{
        fontFamily: FONT.ui,
        fontSize: size,
        fontWeight: 600,
        lineHeight: 1.12,
        letterSpacing: "0.01em",
        whiteSpace: "pre",
        color: C.ink,
        textShadow: "0 3px 36px rgba(0,0,0,.6)",
        opacity: pre * (1 - exit),
        transform: `translateY(${(-exit * size * 0.12).toFixed(2)}px) scale(${scale.toFixed(4)})`,
        transformOrigin: origin,
        filter: soft > 0.05 ? `blur(${soft.toFixed(2)}px)` : undefined,
        ...style,
      }}
    >
      {lines.map((parts, li) => (
        <div key={li} style={{ marginTop: li ? gap : 0 }}>
          {parts.map((p, pi) => {
            if (!p.g) return <span key={pi}>{p.t}</span>;
            const chars = Array.from(p.t);
            return chars.map((ch, ci) => (
              <span key={`${pi}-${ci}`} style={{ color: gradientColor(chars.length > 1 ? ci / (chars.length - 1) : 0.5) }}>
                {ch}
              </span>
            ));
          })}
        </div>
      ))}
    </div>
  );
};

/** 压字用的暗场：只压画面的一条边，主体那一侧不动。 */
export const Scrim: React.FC<{ side: "bottom" | "left"; reach?: number; strength?: number }> = ({ side, reach = 52, strength = 0.9 }) => (
  <AbsoluteFill
    style={{
      pointerEvents: "none",
      background: `linear-gradient(${side === "bottom" ? "to top" : "to right"}, rgba(5,5,8,${strength}) 0%, rgba(5,5,8,${strength * 0.82}) ${reach * 0.42}%, rgba(5,5,8,${strength * 0.4}) ${reach * 0.74}%, transparent ${reach}%)`,
    }}
  />
);
