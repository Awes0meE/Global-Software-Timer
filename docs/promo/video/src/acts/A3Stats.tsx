// 高潮 B · 循环 1（幕内 0–262）：统计页，本月状态的真实截图。
// 循环起点硬切进「记录 204.3 小时 比上期 +8%」这一行的大特写，第一句同帧在；第 2 拍连「活跃 … 比上期 +5%」一起亮；
// 第 3 拍出发，一道带拉远和转角的弧线，第 4 拍（循环正中）到位在「开着没用」，第二句同帧砸入；第 5、6 拍两行各亮一下。
// 画面里没有任何截图之外的界面响应：只有压暗、提亮、流光和两条标注用的细线。
import { AbsoluteFill, useCurrentFrame } from "remotion";
import layout from "../layout.json";
import { Aurora } from "../lib/Aurora";
import { Vignette } from "../lib/surfaces";
import { boxStyle, camTrack, E, hit, landing, lerp, Plate, ramp, Scrim, Slam, Streak, type Box, type Cam, type CamKey, type Part } from "./A3Kit";

const SHOT = "textures/statistics-dark-month.png";
const LM = layout["statistics-dark-month"];
const CENTER_Y = 420; // 对准点放在画面偏上，下面留给字

// ───────── 鼓点（段内帧） ─────────
const MARK_2 = hit(0, 2); // 65：第二组「比上期」亮
const DEPART = hit(0, 3); // 98：相机出发
const LAND = hit(0, 4); // 131：到位在「开着没用」，第二句砸入
const ROW_1 = hit(0, 5); // 164：微信一行亮
const ROW_2 = hit(0, 6); // 196：网易云音乐一行亮
const END = 262; // 下一段的切点（给收尾的慢推定终点）
const TEXT_1_OUT = 108;

// ───────── 截图里量出来的位置（页面 CSS px） ─────────
const CMP_1: Box = { x: 1031, y: 128, w: 66, h: 15 }; // 「比上期 +8%」
const CMP_2: Box = { x: 1230, y: 128, w: 66, h: 15 }; // 「比上期 +5%」
const CMP_ROW = { x0: 910, y: 121, h: 30 }; // 「记录 204.3 小时 …」这一行
const IDLE: Box = LM.idle;
const IDLE_ROWS: Box[] = [
  { x: IDLE.x + 1, y: 541.7, w: IDLE.w - 2, h: 43.3 }, // 微信
  { x: IDLE.x + 1, y: 585, w: IDLE.w - 2, h: 44.7 }, // 网易云音乐
];

// ───────── 相机 ─────────
const B_IN: Cam = { cx: 1040, cy: 141, zoom: 3.02, rotX: 11, rotY: -23, rotZ: 3, persp: 1400, fx: 1050, fr: 135, fy: 138, fyr: 40, fb: 6 };
const B_SET: Cam = { ...B_IN, cx: 1068, zoom: 3.4, rotX: 9, rotY: -19, rotZ: 2.4 };
const B_OUT: Cam = { ...B_SET, cx: 1186, cy: 142, zoom: 3.66, rotX: 8, rotY: -10, rotZ: 1.5, fx: 1210, fr: 150 }; // 贴着这一行从第一组滑到第二组
const C_REST: Cam = { cx: 1046, cy: 588, zoom: 2.2, rotX: 15, rotY: 15, rotZ: -3.2, persp: 1400, fx: 1090, fr: 330, fy: 585, fyr: 92, fb: 6 };
const C_OUT: Cam = { ...C_REST, cx: 1084, cy: 592, zoom: 2.4, rotX: 12, rotY: 8, rotZ: -2 };
const KEYS: CamKey[] = [
  { f: 0, ...B_IN },
  { f: 20, ...B_SET, ease: E.out }, // 切进来时还带着冲劲，20 帧内收住
  { f: DEPART, ...B_OUT, ease: E.sine },
  ...landing(B_OUT, C_REST, DEPART, LAND, 14, 0.16),
  { f: END, ...C_OUT, ease: E.sine },
];

// ───────── 字 ─────────
const T1: Part[][] = [[{ t: "每个数字，" }], [{ t: "都和上一个等长区间" }, { t: "对比", g: true }]];
const T2: Part[][] = [[{ t: "哪些软件" }, { t: "开着没用", g: true }, { t: "，" }], [{ t: "单独列出来" }]];
const SIZE = 104;

const GRAD = "linear-gradient(90deg, rgb(111,180,255), rgb(154,140,255), rgb(240,122,184))";
/** 鼓点那一帧为 1，之后指数落下。 */
const decay = (f: number, t: number, tau: number) => (f >= t ? Math.exp(-(f - t) / tau) : 0);

export const A3Stats: React.FC = () => {
  const f = useCurrentFrame();
  const cam = camTrack(KEYS, f);

  // 「比上期」：这一行之外压暗。切进来第一组就亮着；第 2 拍第二组在 3 帧内接上
  const bOn = 1 - ramp(f, DEPART - 2, DEPART + 10, E.inOut);
  const second = ramp(f, MARK_2 - 3, MARK_2, E.lin);
  const poolX1 = lerp(CMP_1.x + CMP_1.w + 8, CMP_2.x + CMP_2.w + 8, second);
  const marks = [
    { b: CMP_1, u: 1, flash: decay(f, 0, 9) },
    { b: CMP_2, u: second, flash: decay(f, MARK_2, 9) },
  ];

  // 「开着没用」：面板之外压暗，到位那一帧压到底；两行各在一拍上亮
  const cOn = ramp(f, LAND - 8, LAND, E.inOut);
  const rows = [ROW_1, ROW_2].map((t) => ({ lit: ramp(f, t - 2, t, E.lin), flash: decay(f, t, 8), streak: ramp(f, t, t + 30, E.sine) }));

  // 掠光：每一站一道
  const sheen = f < DEPART ? ramp(f, 4, DEPART - 4, E.sine) : ramp(f, LAND + 2, END - 12, E.sine);

  const overlay = (
    <>
      {bOn > 0 ? (
        <>
          <div
            style={{
              ...boxStyle({ x: CMP_ROW.x0, y: CMP_ROW.y, w: poolX1 - CMP_ROW.x0, h: CMP_ROW.h }, 10),
              boxShadow: `0 0 34px 3000px rgba(6,6,9,${(0.52 * bOn).toFixed(3)})`,
            }}
          />
          {marks.map(({ b, u, flash }, i) =>
            u > 0 ? (
              <div
                key={i}
                style={{
                  position: "absolute",
                  left: b.x,
                  top: b.y + b.h + 4,
                  width: b.w * u,
                  height: 2,
                  borderRadius: 1,
                  opacity: bOn,
                  background: GRAD,
                  backgroundSize: `${b.w}px 2px`,
                  boxShadow: `0 0 ${(7 + 9 * flash).toFixed(1)}px rgba(154,140,255,${(0.75 + 0.25 * flash).toFixed(3)})`,
                  filter: flash > 0.02 ? `brightness(${(1 + 0.7 * flash).toFixed(3)})` : undefined,
                }}
              />
            ) : null,
          )}
        </>
      ) : null}
      {cOn > 0 ? (
        <>
          <div style={{ ...boxStyle(IDLE, 14), boxShadow: `0 0 40px 3000px rgba(6,6,9,${(0.72 * cOn).toFixed(3)})` }} />
          {IDLE_ROWS.map((r, i) => (
            <div key={i} style={{ ...boxStyle(r), overflow: "hidden", background: `rgba(6,6,9,${(0.5 * cOn * (1 - rows[i].lit)).toFixed(3)})` }}>
              {rows[i].flash > 0.02 ? (
                <div style={{ position: "absolute", inset: 0, mixBlendMode: "screen", background: `rgba(190,208,255,${(0.16 * rows[i].flash).toFixed(3)})` }} />
              ) : null}
              <Streak p={rows[i].streak} />
            </div>
          ))}
        </>
      ) : null}
    </>
  );

  return (
    <AbsoluteFill style={{ background: "#09090c" }}>
      <Aurora intensity={0.5} focus={{ x: 1060, y: 400 }} />
      <Plate layers={[{ src: SHOT }]} cam={cam} centerY={CENTER_Y} sheen={sheen} sheenStrength={0.36} overlay={overlay} />
      <Vignette opacity={0.8} />
      <Scrim side="bottom" reach={58} strength={0.94} />
      <div style={{ position: "absolute", left: 132, bottom: 112 }}>
        <Slam lines={T1} at={0} out={TEXT_1_OUT} size={SIZE} />
      </div>
      <div style={{ position: "absolute", left: 132, bottom: 112 }}>
        <Slam lines={T2} at={LAND} size={SIZE} />
      </div>
    </AbsoluteFill>
  );
};
