// 高潮 B · 循环 2（幕内 262–524）：成就页。
// 前半个循环贴着热力图横移：8 月在循环起点亮着，9、10、11 月各对第 1、2、3 拍——
// 月份里用过的日子从前一个鼓点开始一格格亮，最后一格正好落在这一拍上，整个月同帧提亮一下。
// 第 3 拍出发，第 4 拍（循环正中）到位在里程碑：六块牌子对后半个循环的六个强拍（4、4.75、5、5.5、6、6.5），
// 前四块在同一个画面里连亮，第 5.5 拍相机出发，途中 1000 小时亮，第 6.5 拍到位时 6666 小时亮。
// 素材只有成就页那一张截图：暗是盖上去的暗罩，亮是把暗罩撤掉再过一道流光，没有改任何内容。
import { AbsoluteFill, useCurrentFrame } from "remotion";
import layout from "../layout.json";
import { Aurora } from "../lib/Aurora";
import { Vignette } from "../lib/surfaces";
import { boxStyle, camTrack, E, hit, landing, loopStart, Plate, ramp, Scrim, Slam, Streak, type Box, type Cam, type CamKey, type Part } from "./A3Kit";

const SHOT = "textures/achievements-dark-90d.png";
const L = layout["achievements-dark-90d"];
const CENTER_Y = 420;

export const ACH_FROM = loopStart(1);
/** 本循环第 pos 拍的鼓点（段内帧）。 */
const at = (pos: number) => hit(1, pos);
const END = 262;
/** 鼓点那一帧为 1，之后指数落下。 */
const decay = (f: number, t: number, tau: number) => (f >= t ? Math.exp(-(f - t) / tau) : 0);

// ───────── 热力图的格子（从截图里量的：格子 14px，间距 17px，第一行 y=177） ─────────
const MONTH_X = [250, 552, 854, 1156];
const BITS = [
  ["0000000", "0000000", "0000000", "0000000", "0000000", "1000000"], // 8 月：用过 1 天
  ["0111011", "1111111", "1111111", "1011111", "1110000"], // 9 月：28 天
  ["0001111", "1111111", "1111111", "1111111", "1011110"], // 10 月：30 天
  ["0000001", "1111111", "1111111", "0111111", "1111110"], // 11 月：27 天
];
type Cell = { x: number; y: number; t: number; m: number };
const MONTH_AT = [at(0), at(1), at(2), at(3)]; // 0 / 33 / 65 / 98
// 一个月的格子从这一拍之前最近的一个鼓点起亮，最后一格落在拍上：9 月从循环起点、10 月从第 1.5 拍、11 月从第 2.75 拍
const SWEEP = [0, at(1) - at(0), at(2) - at(1.5), at(3) - at(2.75)];
const CELLS: Cell[] = BITS.flatMap((rows, m) => {
  const list = rows.flatMap((row, r) => Array.from(row).flatMap((ch, c) => (ch === "1" ? [{ x: MONTH_X[m] + 17 * c, y: 177 + 17 * r }] : [])));
  return list.map((cell, i) => ({ ...cell, m, t: MONTH_AT[m] - (list.length > 1 ? (1 - i / (list.length - 1)) * SWEEP[m] : 0) }));
});

// 月份分区：横向按月份列切，纵向从读数屏上沿到统计行上面的点线
const DIAL: Box = L.dial;
const ZONE_BOTTOM = 290;
const FEATHER = 36; // 相邻两个月的暗罩互相搭一段渐变，亮起来的时候没有硬边
const ZONES: Box[] = L.months.map((m, i, all) => {
  const x0 = i === 0 ? DIAL.x - FEATHER * 2 : m.x - FEATHER / 2;
  const x1 = i === all.length - 1 ? DIAL.x + DIAL.w + FEATHER * 2 : m.x + m.w + FEATHER / 2;
  return { x: x0 - DIAL.x, y: 0, w: x1 - x0, h: ZONE_BOTTOM - DIAL.y };
});
const ZONE_MASK = `linear-gradient(to right, transparent 0px, #000 ${FEATHER}px, #000 calc(100% - ${FEATHER}px), transparent 100%)`;
const STATS_AT = at(3);

// ───────── 里程碑 ─────────
const PLATES: Box[] = L.plates;
const PLATE_AT = [4, 4.75, 5, 5.5, 6, 6.5].map(at); // 10 / 50 / 100 / 500 / 1000 / 6666 小时：段内 131 / 155 / 163 / 180 / 196 / 213，六个都是强拍
const DIM = "6,6,9";

// ───────── 相机 ─────────
const H_IN: Cam = { cx: 420, cy: 212, zoom: 2.1, rotX: 14, rotY: 18, rotZ: -4, persp: 1400, fx: 300, fr: 290, fy: 215, fyr: 92, fb: 6 };
const H_OUT: Cam = { ...H_IN, cx: 1010, cy: 220, rotX: 13, rotY: -9, rotZ: 1.5, fx: 1160, fr: 300 };
const P_WIDE: Cam = { cx: 478, cy: 618, zoom: 1.86, rotX: 16, rotY: 16, rotZ: -3.5, persp: 1400, fx: 545, fr: 440, fy: 640, fyr: 72, fb: 6 }; // 前四块牌子都在画里
const P_WIDE2: Cam = { ...P_WIDE, cx: 520, zoom: 1.92, rotY: 13 };
const P_END: Cam = { ...P_WIDE, cx: 1168, cy: 632, zoom: 2.2, rotX: 11, rotY: -12, rotZ: 2, fx: 1190, fr: 240 }; // 1000 和 6666
const P_OUT: Cam = { ...P_END, cx: 1224, cy: 634, zoom: 2.42, rotY: -9, fx: 1296, fr: 200 };
const KEYS: CamKey[] = [
  { f: 0, ...H_IN },
  { f: at(3), ...H_OUT, ease: E.glide }, // 切进来就在横移，一路减速
  ...landing(H_OUT, P_WIDE, at(3), at(4), 14, 0.1), // 第 3 拍出发，第 4 拍到位
  { f: at(5.5), ...P_WIDE2, ease: E.sine },
  ...landing(P_WIDE2, P_END, at(5.5), at(6.5), 12, 0.05), // 第 5.5 拍出发，第 6.5 拍到位（6666 同帧亮）
  { f: END, ...P_OUT, ease: E.sine },
];

const T1: Part[][] = [[{ t: "只记录" }, { t: "用过的日子", g: true }]];
const T2: Part[][] = [[{ t: "不设目标，" }, { t: "不发提醒", g: true }]];
const SIZE = 120;

export const A3Achievements: React.FC = () => {
  const f = useCurrentFrame();
  const cam = camTrack(KEYS, f);

  // 月份分区、统计行：2 帧起音，鼓点那一帧全亮
  const zoneLit = MONTH_AT.map((t) => ramp(f, t - 2, t, E.lin));
  const monthFlash = MONTH_AT.map((t) => decay(f, t, 9));
  const statsLit = ramp(f, STATS_AT - 2, STATS_AT, E.lin);
  const sheen = f < at(3.5) ? ramp(f, 4, at(3) - 4, E.sine) : ramp(f, at(4) + 4, END - 10, E.sine);

  const overlay = (
    <>
      {/* 热力图读数屏：各月分区 + 统计行 */}
      <div style={{ ...boxStyle(DIAL, 9), overflow: "hidden" }}>
        {ZONES.map((z, i) => (zoneLit[i] < 1 ? <div key={i} style={{ ...boxStyle(z), maskImage: ZONE_MASK, WebkitMaskImage: ZONE_MASK, background: `rgba(${DIM},${(0.5 * (1 - zoneLit[i])).toFixed(3)})` }} /> : null))}
        {statsLit < 1 ? (
          <div style={{ position: "absolute", left: 0, right: 0, top: ZONE_BOTTOM - DIAL.y, bottom: 0, background: `rgba(${DIM},${(0.5 * (1 - statsLit)).toFixed(3)})` }} />
        ) : null}
      </div>
      {/* 用过的日子：到点之前盖着，到点撤掉带一下闪；整个月亮齐的那一拍再一起提亮一下 */}
      {CELLS.map((c, i) => {
        const lit = ramp(f, c.t - 2, c.t, E.lin);
        const flash = Math.max(0.7 * decay(f, c.t, 5), monthFlash[c.m]);
        if (lit >= 1 && flash < 0.02) return null;
        return (
          <div key={i} style={{ position: "absolute", left: c.x - 0.5, top: c.y - 0.5, width: 15, height: 15, borderRadius: 2 }}>
            {lit < 1 ? <div style={{ position: "absolute", inset: 0, borderRadius: 2, background: `rgba(16,15,28,${(0.78 * (1 - lit)).toFixed(3)})` }} /> : null}
            {flash >= 0.02 ? (
              <div
                style={{
                  position: "absolute",
                  inset: 0.5,
                  borderRadius: 2,
                  background: `rgba(255,255,255,${(0.55 * flash).toFixed(3)})`,
                  boxShadow: `0 0 ${(9 * flash).toFixed(1)}px rgba(190,205,255,${(0.9 * flash).toFixed(3)})`,
                }}
              />
            ) : null}
          </div>
        );
      })}
      {/* 其余面板一直压着一点，不抢 */}
      <div style={{ ...boxStyle(L.records, 14), background: `rgba(${DIM},.34)` }} />
      <div style={{ position: "absolute", left: 100, top: 716, width: 1320, height: 184, background: `rgba(${DIM},.34)` }} />
      {/* 里程碑：一个强拍一块 */}
      {PLATES.map((b, i) => {
        const t = PLATE_AT[i];
        const lit = ramp(f, t - 2, t, E.lin); // 2 帧起音，鼓点那一帧全亮
        const glow = decay(f, t, i === 5 ? 22 : 11);
        const last = i === PLATES.length - 1;
        return (
          <div key={i} style={{ ...boxStyle(b, 9) }}>
            <div style={{ position: "absolute", inset: 0, borderRadius: 9, overflow: "hidden", background: `rgba(${DIM},${(0.62 * (1 - lit)).toFixed(3)})` }}>
              {glow > 0.02 ? <div style={{ position: "absolute", inset: 0, mixBlendMode: "screen", background: `rgba(180,200,255,${(0.14 * glow).toFixed(3)})` }} /> : null}
              <Streak p={ramp(f, t, t + (last ? 36 : 22), E.sine)} strength={last ? 0.5 : 0.36} />
            </div>
            {glow > 0.01 ? (
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  borderRadius: 9,
                  boxShadow: `0 0 0 1.2px rgba(150,190,255,${(0.85 * glow).toFixed(3)}), 0 0 ${last ? 34 : 22}px rgba(111,160,255,${((last ? 0.75 : 0.55) * glow).toFixed(3)})`,
                }}
              />
            ) : null}
          </div>
        );
      })}
    </>
  );

  return (
    <AbsoluteFill style={{ background: "#09090c" }}>
      <Aurora intensity={0.45} focus={{ x: 1000, y: 400 }} />
      <Plate layers={[{ src: SHOT }]} cam={cam} centerY={CENTER_Y} sheen={sheen} sheenStrength={0.3} overlay={overlay} />
      <Vignette opacity={0.8} />
      <Scrim side="bottom" reach={56} strength={0.94} />
      <div style={{ position: "absolute", left: 132, bottom: 118 }}>
        <Slam lines={T1} at={0} out={108} size={SIZE} />
      </div>
      <div style={{ position: "absolute", left: 132, bottom: 118 }}>
        <Slam lines={T2} at={at(4)} size={SIZE} />
      </div>
    </AbsoluteFill>
  );
};
