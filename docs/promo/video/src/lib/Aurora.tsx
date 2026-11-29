import { AbsoluteFill, useCurrentFrame } from "remotion";

/** 黑场 + 缓慢游动的光晕。intensity 0–1 控制光晕亮度；focus 给了的话，主光团跟到那个屏幕坐标（主体背后）。 */
export const Aurora: React.FC<{ intensity?: number; focus?: { x: number; y: number }; base?: string }> = ({
  intensity = 0.6,
  focus,
  base = "#09090c",
}) => {
  const f = useCurrentFrame();
  const a = (speed: number, phase: number) => Math.sin(f * speed + phase);
  const fx = focus ? (focus.x / 1920) * 100 : 50 + a(0.004, 0) * 6;
  const fy = focus ? (focus.y / 1080) * 100 : 54 + a(0.005, 1.3) * 5;
  const k = intensity;
  return (
    <AbsoluteFill
      style={{
        background: [
          `radial-gradient(900px 620px at ${12 + a(0.006, 0.4) * 5}% ${4 + a(0.005, 2.1) * 6}%, rgba(80,150,255,${0.34 * k}), transparent 64%)`,
          `radial-gradient(860px 640px at ${92 + a(0.005, 3.2) * 5}% ${16 + a(0.006, 0.9) * 6}%, rgba(236,92,170,${0.26 * k}), transparent 62%)`,
          `radial-gradient(1100px 760px at ${fx}% ${fy + 46}%, rgba(150,110,255,${0.3 * k}), transparent 64%)`,
          `radial-gradient(1200px 800px at ${fx}% ${fy}%, rgba(120,130,255,${0.12 * k}), transparent 70%)`,
          base,
        ].join(", "),
      }}
    >
      <AbsoluteFill style={{ background: "radial-gradient(ellipse at 50% 50%, transparent 52%, rgba(0,0,0,.55))" }} />
    </AbsoluteFill>
  );
};
