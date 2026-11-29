import type { CSSProperties, ReactNode } from "react";
import { AbsoluteFill } from "remotion";
import { C, EINK_PAPER, EINK_SHADOW, FONT, STAGE_BG } from "./theme";

/** 光晕舞台，铺满全幅。 */
export const Stage: React.FC<{ children?: ReactNode; style?: CSSProperties }> = ({ children, style }) => (
  <AbsoluteFill style={{ background: STAGE_BG, fontFamily: FONT.ui, color: C.ink, overflow: "hidden", ...style }}>
    {children}
  </AbsoluteFill>
);

const GRAIN =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='240' height='240'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .55 0'/></filter><rect width='240' height='240' filter='url(%23n)'/></svg>\")";

/** 墨水屏：内凹哑光纸面 + 颗粒，不发光。里面的字用像素体。 */
export const EInk: React.FC<{ children?: ReactNode; style?: CSSProperties; radius?: number; extraShadow?: string }> = ({
  children,
  style,
  radius = 16,
  extraShadow,
}) => (
  <div
    style={{
      position: "relative",
      background: EINK_PAPER,
      borderRadius: radius,
      color: C.einkInk,
      fontFamily: FONT.pixel,
      boxShadow: extraShadow ? `${EINK_SHADOW}, ${extraShadow}` : EINK_SHADOW,
      overflow: "hidden",
      ...style,
    }}
  >
    <div style={{ position: "absolute", inset: 0, opacity: 0.45, mixBlendMode: "soft-light", backgroundImage: GRAIN, pointerEvents: "none" }} />
    <div
      style={{
        position: "absolute",
        inset: 0,
        background: "linear-gradient(180deg, rgba(255,255,255,.05), transparent 38%, rgba(0,0,0,.10))",
        pointerEvents: "none",
      }}
    />
    <div style={{ position: "relative", zIndex: 1 }}>{children}</div>
  </div>
);

/** 云母玻璃面板。blur=false 时不用 backdrop-filter（3D 层里或大面积时省栅格化）。 */
export const Glass: React.FC<{ children?: ReactNode; style?: CSSProperties; radius?: number; blur?: boolean }> = ({
  children,
  style,
  radius = 32,
  blur = true,
}) => (
  <div
    style={{
      background: C.glass,
      border: `1.5px solid ${C.edge}`,
      borderRadius: radius,
      boxShadow: "inset 0 1.5px 0 rgba(255,255,255,.10), 0 40px 90px rgba(0,0,0,.45)",
      backdropFilter: blur ? "blur(40px) saturate(1.4)" : undefined,
      WebkitBackdropFilter: blur ? "blur(40px) saturate(1.4)" : undefined,
      ...style,
    }}
  >
    {children}
  </div>
);

/** 特写时压一圈暗角，把注意力收到画面中间。 */
export const Vignette: React.FC<{ opacity?: number }> = ({ opacity = 1 }) => (
  <AbsoluteFill
    style={{ opacity, background: "radial-gradient(ellipse at 50% 46%, transparent 55%, rgba(0,0,0,.5))", pointerEvents: "none" }}
  />
);
