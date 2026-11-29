// 视觉令牌，全部取自 GST 的 DESIGN.md / styles.css 深色主题。
export const C = {
  base: "#17171a",
  glass: "rgba(40, 40, 46, 0.42)",
  glassSolid: "#1e1e22",
  edge: "rgba(255, 255, 255, 0.11)",
  edgeStrong: "rgba(255, 255, 255, 0.18)",
  ink: "#f1f3f7",
  ink2: "#d5d9e0",
  muted: "#98a0ad",
  einkInk: "#f7f7f9",
  einkDim: "#c4c1ca",
  signal: "#ff7a2a", // 只给「现在 / 正在记录」
  accent: "#5aa9ff",
  flash: "rgba(238, 244, 255, 0.96)", // 闪切用墨水屏的冷白
} as const;

export const EINK_PAPER = "linear-gradient(105deg, #1f2d40, #281f40 52%, #401f40)";

/** 光晕舞台：三团径向渐变压在 #17171a 上。 */
export const STAGE_BG = [
  "radial-gradient(1093px 720px at 10% -4%, rgba(80, 150, 255, 0.3), transparent 62%)",
  "radial-gradient(1013px 768px at 96% 14%, rgba(236, 92, 170, 0.24), transparent 60%)",
  "radial-gradient(1147px 720px at 52% 108%, rgba(150, 110, 255, 0.28), transparent 62%)",
  C.base,
].join(", ");

export const FONT = {
  ui: '"GST Inter", "GST Noto Sans SC", sans-serif', // 标题字重用 600，不用 700
  pixel: '"GST Pixel", monospace', // 只在墨水屏里用
  num: '"GST Num", "GST Inter", sans-serif',
} as const;

export const EINK_SHADOW =
  "inset 0 2px 6px rgba(0,0,0,.28), inset 0 0 0 2px rgba(0,0,0,.10), 0 2px 0 rgba(255,255,255,.07)";
export const WINDOW_SHADOW = `0 0 0 1.5px ${C.edgeStrong}, 0 50px 120px rgba(0,0,0,.6)`;
