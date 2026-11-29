// 高潮 B · 循环 4（幕内 785–1047）：主题色。
// 概览页同一布局的 8 张真实截图，同一个相机。一拍一张（循环内第 0–7 拍），硬换：
// 7 个深色主题色原位换图，第 7 拍换成浅色，随后一道掠光扫过。最后一帧是浅色窗口，下一幕直接切黑。
// 主题色之间的差别在窗口光晕和选中的导航图标上，所以窗口背后的那团光跟着当前主题色走，换色那一帧最亮。
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { Vignette } from "../lib/surfaces";
import { camTrack, E, hit, loopStart, Plate, ramp, Slam, type CamKey, type Part } from "./A3Kit";

export const THEME_FROM = loopStart(3);
const END = 262;

// 次序，以及各主题色在截图里的取值（选中的导航图标上量的），只用来给窗口背后的光定色。
const THEMES: { src: string; rgb: [number, number, number] }[] = [
  { src: "textures/overview-dark-blue.png", rgb: [89, 165, 247] },
  { src: "textures/overview-dark-cyan.png", rgb: [60, 195, 214] },
  { src: "textures/overview-dark-green.png", rgb: [78, 203, 136] },
  { src: "textures/overview-dark-amber.png", rgb: [238, 180, 73] },
  { src: "textures/overview-dark-graphite.png", rgb: [165, 175, 190] },
  { src: "textures/overview-dark-rose.png", rgb: [247, 119, 158] },
  { src: "textures/overview-dark-violet.png", rgb: [163, 136, 243] },
  { src: "textures/overview-light-violet.png", rgb: [206, 196, 255] },
];
const LAST = THEMES.length - 1;
/** 第 k 张换上去的帧（段内）：循环内第 k 拍的鼓点。0 / 33 / 66 / 99 / 131 / 164 / 197 / 230 */
const SWITCH = THEMES.map((_, k) => hit(3, k));
const CENTER_Y = 404;

// 相机只做一条很慢的摆正，不算重音
const KEYS: CamKey[] = [
  { f: 0, cx: 720, cy: 450, zoom: 0.8, rotX: 12, rotY: -20, rotZ: 2.8, persp: 1700 },
  { f: END, zoom: 0.865, rotX: 6, rotY: -6, rotZ: 0.7, ease: E.glide },
];

const TEXT: Part[][] = [[{ t: "浅色、深色，" }, { t: "8 种主题色", g: true }]];

export const A3Themes: React.FC = () => {
  const f = useCurrentFrame();
  let k = 0;
  while (k < LAST && f >= SWITCH[k + 1]) k++;
  // 换色那一下：换上去的那一帧最强，之后指数落下。只作用在窗口和它背后的光上
  const punch = Math.exp(-(f - SWITCH[k]) / 8);
  const rgb = THEMES[k].rgb.join(",");
  const light = k === LAST ? 1 : 0;

  const base = camTrack(KEYS, f);
  const cam = { ...base, zoom: base.zoom * (1 + 0.008 * punch) };

  return (
    <AbsoluteFill style={{ background: "#09090c" }}>
      {/* 窗口背后的光：跟着主题色走，换色那一帧最亮 */}
      <AbsoluteFill
        style={{
          background: [
            `radial-gradient(1500px 860px at 50% 38%, rgba(${rgb},${(0.32 + 0.2 * punch + 0.08 * light).toFixed(3)}), transparent 72%)`,
            `radial-gradient(1700px 460px at 50% 86%, rgba(${rgb},${(0.1 + 0.06 * punch).toFixed(3)}), transparent 72%)`,
          ].join(", "),
        }}
      />
      <Plate
        layers={[{ src: THEMES[k].src }]}
        cam={cam}
        centerY={CENTER_Y}
        sheen={k === LAST ? ramp(f, SWITCH[LAST] + 1, SWITCH[LAST] + 28, E.sine) : undefined}
        sheenStrength={0.5}
      >
        <div
          style={{
            position: "absolute",
            inset: 0,
            borderRadius: 22,
            boxShadow: `0 0 ${(150 + 60 * punch).toFixed(0)}px 12px rgba(${rgb},${(0.2 + 0.2 * punch).toFixed(3)})`,
          }}
        />
      </Plate>
      <Vignette opacity={0.6} />
      <div style={{ position: "absolute", left: 0, right: 0, bottom: 62, display: "flex", justifyContent: "center" }}>
        <Slam lines={TEXT} at={0} size={96} origin="50% 60%" />
      </div>
    </AbsoluteFill>
  );
};
