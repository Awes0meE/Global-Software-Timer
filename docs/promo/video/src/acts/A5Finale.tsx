// 第五幕：蓄力（幕内 0–524 帧）+ 终章（两个 8 拍循环，起点 524、785）+ 片尾定版静止（曲终之后）。
//
// 一个 3D 舞台贯穿全幕：前面出现过的页面是一片片玻璃，平躺着摞在一起，从斜上方看。
// 玻璃从上方和四周落下来；每落一片，整摞被压下去一格（带一点回弹），新的一片永远在最上面、最清楚，越往下越暗越虚。
// 第 524 帧整摞合成一块窗口（概览页），镜头升起、环绕、拉远，窗口退到画面上方压暗，片尾四行出齐。
//
// 节奏按实测鼓点排（analysis/rave_hits.json，配乐后移一拍之后重算的那版）。
// 规矩：接触 / 最清楚的那一帧在鼓点上，之前是提前起飞，之后是回弹。
// 时间表（幕内实际帧；1 拍 = 32.73 帧；帧号 = round(拍 × 32.73)）
//   蓄力（不是循环型：第 1–7 拍鼓密，之后越来越空，第 15、16 拍两下最重，第 16 拍就是合成）
//     0    硬切进来，第一片正在半空往下落（第 0 拍没有重鼓，不当重音）
//     密   成就 b1(33) · 统计本月 b1.5(49) · 软件 b2(65) · 统计近 7 天 b2.5(82)
//          主题色概览：b3(98) b3.5(115) · b4(131，鼓轻) · b4.5(147) b5(164) · b5.5(180，鼓轻) b6(196，鼓轻)
//          海报（中）b7(229)
//     稀   海报（左）b9(295) · 海报（右）b13(426)，都落得轻
//     空   b12–b15：整摞的层间距慢慢张开悬着、让到右边；浅色概览从 b13.85 起在半空往下落
//     重   b15(491)：浅色概览砸在最上面 +「免费」
//          b15–b16：层间距越收越快；深色概览从镜头这边砸下来
//   终章 循环一（起点 524）
//     524  位置 0     深色概览砸到摞上，整摞在这一帧合成一块窗口 +「开源」：边缘一圈光、整块弹大一下、往下一沉
//     524–598         镜头从斜上方升到正面（慢动作，不算重音）
//     557  位置 1     全曲最响的一下：窗口边缘再亮一下、再弹一下，掠光从这一帧开始扫
//     573  位置 1.5   两个词切掉，窗口开始滑向画面中央（630 到中央）
//     589  位置 2     窗口边缘亮一下          655  位置 4  窗口边缘亮一下
//     605–785         拉远（慢动作），785 到位，949 彻底停住
//     720  位置 6     钟表图标 + 字标
//     753  位置 7     免费开源 · 数据只存本机
//   终章 循环二（起点 785）
//     785  位置 0     搜索框弹出
//     795–835         逐字打出仓库名，最后一个字落在 835（位置 1.5 的重鼓），搜索框边缘亮一下
//     851  位置 2     点个 Star 支持一下，谢谢大家
//   HOLD（982）之后所有属性钳死；曲终约在 1080，片尾静止到 1243。
import type { CSSProperties, ReactNode } from "react";
import { AbsoluteFill, Easing, Img, interpolate, spring, staticFile, useCurrentFrame } from "remotion";
import { bf } from "../lib/beat";
import { gradientColor } from "../lib/Kinetic";
import { C, FONT } from "../lib/theme";

// ───────────────────────── 时间 ─────────────────────────

/** 幕内第 b 拍的鼓点帧（取整到最近的帧）。 */
const hit = (b: number) => Math.round(bf(b));
const LOOP1 = hit(16); // 524：终章第一个循环的起点
const LOOP2 = hit(24); // 785：第二个循环的起点
const MERGE = LOOP1; // 整摞合成一块
const WORDS_OUT = hit(17.5); // 573：循环一位置 1.5，两个词切掉、窗口开始滑向中央
const HOLD = hit(30); // 982：这一帧之后画面不再变

const clampOpt = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;
const c01 = (v: number) => Math.min(1, Math.max(0, v));
const SINE = Easing.inOut(Easing.sin);
const IO = Easing.inOut(Easing.cubic);
const OUT = Easing.bezier(0.16, 1, 0.3, 1);
const PULL = Easing.bezier(0.5, 0, 0.2, 1); // 拉远：起得慢，尾巴长

type Key = [frame: number, value: number, ease?: (v: number) => number];
/** 关键帧插值，两端钳住。每个关键帧的缓动管「到它为止」的那一段。 */
const kf = (f: number, keys: Key[]) => {
  if (f <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (f <= keys[i][0]) {
      const [f0, v0] = keys[i - 1];
      const [f1, v1, ease = SINE] = keys[i];
      return v0 + (v1 - v0) * ease((f - f0) / (f1 - f0));
    }
  }
  return keys[keys.length - 1][1];
};

// ───────────────────────── 那一摞玻璃 ─────────────────────────

const PAGE_W = 1440;
const PAGE_H = 900;
const POSTER_W = 450;
const POSTER_H = 600;

type Pose = { x: number; y: number; z: number; rx: number; ry: number; rz: number };
type PaneDef = {
  src: string;
  w: number;
  h: number;
  x: number; // 在这一层里的位置（层中心为原点）
  r: number; // 圆角
  slot: number; // 第几层（从最底下数）
  push: number; // 落下时把整摞往下压几格：每层的第一片是 1，同层后面的是 0
  land: number; // 接触到摞上的那一帧（在鼓点上）
  fly: number; // 飞行时长，帧（提前起飞）
  from: Pose; // 起飞时相对落点的偏移（这一摞自己的坐标系）
  thud: number; // 落位时整摞往下一沉的量
  flash: number; // 落位时边缘那圈光的强度，跟着鼓的轻重
  ring: number; // 那圈光的衰减，帧
};

const page = (src: string, slot: number, beat: number, flyBeats: number, from: Pose, thud: number, flash: number, ring = 7): PaneDef => ({
  src: `textures/${src}.png`,
  w: PAGE_W,
  h: PAGE_H,
  x: 0,
  r: 22,
  slot,
  push: 1,
  land: hit(beat),
  fly: bf(flyBeats),
  from,
  thud,
  flash,
  ring,
});
const poster = (src: string, x: number, push: number, beat: number, from: Pose, thud: number, flash: number): PaneDef => ({
  src: `textures/${src}.png`,
  w: POSTER_W,
  h: POSTER_H,
  x,
  r: 26,
  slot: 11,
  push,
  land: hit(beat),
  fly: bf(1.2),
  from,
  thud,
  flash,
  ring: 7,
});

/** 七片主题色概览：从四周轮着来。 */
const around = (i: number): Pose => {
  const a = ((i * 137.5 + 35) * Math.PI) / 180;
  return { x: Math.cos(a) * 1250, y: Math.sin(a) * 900, z: 1050, rx: -Math.sin(a) * 30, ry: Math.cos(a) * 30, rz: (i % 2 ? 1 : -1) * 16 };
};

// 落位的拍都是实测有鼓的位置：第 1–7 拍密，之后稀，第 15、16 拍最重。
const PANES: PaneDef[] = [
  page("a5-achievements-dark-90d", 0, 1, 1.4, { x: -520, y: 160, z: 900, rx: -16, ry: 22, rz: -16 }, 26, 1),
  page("a5-statistics-dark-month", 1, 1.5, 0.95, { x: 1500, y: -500, z: 1000, rx: 14, ry: -34, rz: 20 }, 22, 0.9),
  page("a5-software-dark", 2, 2, 0.95, { x: -300, y: -1200, z: 1250, rx: 34, ry: 8, rz: -14 }, 22, 0.9),
  page("a5-statistics-dark-7d", 3, 2.5, 0.95, { x: -1400, y: 500, z: 1000, rx: -12, ry: 36, rz: 16 }, 22, 0.9),
  page("a5-overview-dark-amber", 4, 3, 0.9, around(0), 20, 0.9),
  page("a5-overview-dark-green", 5, 3.5, 0.9, around(1), 20, 0.9),
  page("a5-overview-dark-rose", 6, 4, 0.9, around(2), 11, 0.5),
  page("a5-overview-dark-cyan", 7, 4.5, 0.9, around(3), 20, 0.9),
  page("a5-overview-dark-violet", 8, 5, 0.9, around(4), 20, 0.9),
  page("a5-overview-dark-graphite", 9, 5.5, 0.9, around(5), 11, 0.5),
  page("a5-overview-dark-blue", 10, 6, 0.9, around(6), 11, 0.5),
  poster("poster-daily-dark", 0, 1, 7, { x: 0, y: -700, z: 1300, rx: 38, ry: 0, rz: 12 }, 22, 0.9),
  poster("poster-achievement-dark", -480, 0, 9, { x: -900, y: 300, z: 1100, rx: -10, ry: 44, rz: -20 }, 9, 0.45),
  poster("poster-daily-light", 480, 0, 13.02, { x: 900, y: -200, z: 1100, rx: 12, ry: -44, rz: 20 }, 9, 0.45), // 实测那下轻鼓在 425.6 → 426
  // 最重的两下。第 15 拍：浅色概览。
  page("a5-overview-light-violet", 12, 15, 1.15, { x: 500, y: -700, z: 1500, rx: 26, ry: -22, rz: 12 }, 52, 1, 12),
  // 第 16 拍：概览（深色）砸到摞上的那一帧就是合成，之后只剩它。用 3 倍原图，环绕时要经得起近看。
  // 它自己不另算一沉（thud 0），合成那一下统一算。
  page("overview-dark", 13, 16, 0.95, { x: 0, y: -300, z: 1700, rx: 22, ry: 0, rz: -10 }, 0, 1, 12),
];
const TOP = PANES.length - 1;

/** 落位后把整摞压下去的进度：0 → 1，略微过冲再回来。 */
const pushed = (f: number, land: number) =>
  f < land ? 0 : spring({ frame: f - land, fps: 60, config: { damping: 13, stiffness: 190, mass: 0.7 } });

/** 落位那一下的冲击：0 → 1 → 0，峰值在落位后 5 帧。 */
const bump = (tau: number) => (tau < 0 ? 0 : (tau / 5) * Math.exp(1 - tau / 5));

// ───────────────────────── 相机（其实是摆这一摞） ─────────────────────────

// 蓄力段：这一摞平躺着，从斜上方看（等轴测那种角度），每一层都露出前沿。
// 合成之后镜头升到正面，绕着窗口转过去，再拉远。镜头都是慢动作，不算重音；重音在玻璃、字和层间距上。
const IN = Easing.in(Easing.cubic);
const RISE0 = MERGE; // 524：开始升
const RISE1 = hit(18.25); // 597：升到正面
const PULL0 = hit(18.5); // 605：开始拉远
const PULL1 = LOOP2; // 785：到位
const rig = (f: number) => {
  const pull = kf(f, [[PULL0, 0], [PULL1, 1, PULL]]); // 拉远的进度
  const kickAt = (at: number, k: number) => (f >= at ? k * Math.exp(-(f - at) / 10) : 0); // 鼓点那一帧整块弹大一下再回去（只作用在主体上）
  return {
    rotX: kf(f, [[0, 58], [bf(15), 50], [RISE0, 50], [RISE1, 8, IO], [PULL0, 6]]) + 34 * pull,
    rotZ: kf(f, [[0, -34], [bf(15), -20], [RISE0, -20], [RISE1, -1.5, IO], [PULL0, -1.5]]) + 3 * pull,
    rotY: kf(f, [[hit(16.5), 0], [PULL0, -20, IO], [bf(22), 15], [bf(29), 9, IO]]),
    scale:
      kf(f, [[0, 0.56], [bf(15), 0.6], [MERGE, 0.62], [WORDS_OUT, 0.67], [hit(19.25), 0.88, IO]]) *
      (1 - 0.58 * pull) *
      (1 + kickAt(MERGE, 0.06) + kickAt(hit(17), 0.03)),
    // 前半段没有字，这一摞居中；空拍里慢慢让到右边，给第 15、16 拍的两个词腾地方；两个词切掉之后滑回中央
    cx: kf(f, [[0, 1060], [bf(9), 1060], [bf(14.5), 1255], [WORDS_OUT, 1255], [hit(19.25), 960, IO]]),
    cy: kf(f, [[0, 520], [bf(7), 470], [bf(15), 476], [WORDS_OUT, 476], [hit(19.25), 540, IO]]) - 356 * pull,
    // 层间距：空拍里慢慢张开（悬着），第 15 拍被砸回去，然后越收越快，第 16 拍收到 0
    gap: kf(f, [[0, 170], [hit(7), 128], [hit(12), 128], [hit(15), 205], [hit(15) + 10, 132, OUT], [MERGE, 0, IN]]),
    dim: kf(f, [[bf(18.5), 0], [bf(23.5), 0.34, IO]]),
    defocus: kf(f, [[bf(20), 0], [bf(23.5), 1.1, IO]]),
  };
};

// ───────────────────────── 黑场光晕（Aurora 的固定帧版本） ─────────────────────────
// 公共件 Aurora 自己读当前帧、一直在游；片尾要完全静止，所以这里把帧号当参数传进来。

const AuroraAt: React.FC<{ f: number; intensity: number; focus: { x: number; y: number } }> = ({ f, intensity: k, focus }) => {
  const a = (speed: number, phase: number) => Math.sin(f * speed + phase);
  const fx = (focus.x / 1920) * 100;
  const fy = (focus.y / 1080) * 100;
  return (
    <AbsoluteFill
      style={{
        background: [
          `radial-gradient(900px 620px at ${12 + a(0.006, 0.4) * 5}% ${4 + a(0.005, 2.1) * 6}%, rgba(80,150,255,${0.34 * k}), transparent 64%)`,
          `radial-gradient(860px 640px at ${92 + a(0.005, 3.2) * 5}% ${16 + a(0.006, 0.9) * 6}%, rgba(236,92,170,${0.26 * k}), transparent 62%)`,
          `radial-gradient(1100px 760px at ${fx}% ${fy + 46}%, rgba(150,110,255,${0.3 * k}), transparent 64%)`,
          `radial-gradient(1200px 800px at ${fx}% ${fy}%, rgba(120,130,255,${0.12 * k}), transparent 70%)`,
          "#09090c",
        ].join(", "),
      }}
    >
      <AbsoluteFill style={{ background: "radial-gradient(ellipse at 50% 50%, transparent 52%, rgba(0,0,0,.55))" }} />
    </AbsoluteFill>
  );
};

// ───────────────────────── 一片玻璃 ─────────────────────────

const EDGE = [1, 2, 3, 4, 5];
const THICK = 4.4; // 每层板的间距，五层一共 22 px 厚

const Pane: React.FC<{
  def: PaneDef;
  transform: string;
  opacity: number;
  fog: number; // 0–1 压暗
  blur: number; // px
  flash: number; // 0–1 落位时边缘那圈光
  children?: ReactNode;
}> = ({ def, transform, opacity, fog, blur, flash, children }) => {
  const plate: CSSProperties = { position: "absolute", inset: 0, borderRadius: def.r, opacity };
  return (
    <div
      style={{
        position: "absolute",
        left: def.x - def.w / 2,
        top: -def.h / 2,
        width: def.w,
        height: def.h,
        transform,
        transformStyle: "preserve-3d",
      }}
    >
      {/* 厚度：背后叠五层实色板，上亮下暗，斜着看是一条玻璃的侧边；最底下那层带投影 */}
      {EDGE.map((n) => {
        const t = (n - 1) / (EDGE.length - 1);
        const lit = (1 - fog * 0.85) * (1 - t * 0.78);
        return (
          <div
            key={n}
            style={{
              ...plate,
              transform: `translateZ(${-n * THICK}px)`,
              background: `rgb(${Math.round(12 + 64 * lit)},${Math.round(13 + 72 * lit)},${Math.round(18 + 104 * lit)})`,
              boxShadow: n === EDGE.length ? "0 70px 130px rgba(0,0,0,.6)" : undefined,
            }}
          />
        );
      })}
      {/* 落位时的一圈光：只在这一片的边缘 */}
      {flash > 0.01 ? (
        <div
          style={{
            ...plate,
            opacity: opacity * flash,
            transform: "translateZ(-1px)",
            boxShadow: "0 0 0 2px rgba(228,234,255,.85), 0 0 34px 3px rgba(170,180,255,.34), 0 0 90px 10px rgba(170,140,255,.16)",
          }}
        />
      ) : null}
      {/* 正面 */}
      <div style={{ ...plate, overflow: "hidden", background: C.base, filter: blur > 0.25 ? `blur(${blur.toFixed(2)}px)` : undefined }}>
        <Img src={staticFile(def.src)} style={{ position: "absolute", left: 0, top: 0, width: def.w, height: def.h, maxWidth: "none" }} />
        {children}
        {fog > 0.004 ? <div style={{ position: "absolute", inset: 0, background: `rgba(6,6,9,${fog.toFixed(3)})` }} /> : null}
        {/* 玻璃边缘：上沿一行高光、整圈细描边；压暗时也留着一点，轮廓不丢 */}
        <div
          style={{
            position: "absolute",
            inset: 0,
            borderRadius: def.r,
            opacity: 1 - 0.6 * fog,
            boxShadow: "inset 0 1.5px 0 rgba(255,255,255,.26), inset 0 0 0 1.5px rgba(255,255,255,.12)",
          }}
        />
        {flash > 0.01 ? (
          <div style={{ position: "absolute", inset: 0, borderRadius: def.r, opacity: flash, boxShadow: "inset 0 0 0 2px rgba(232,238,255,.7), inset 0 0 70px rgba(170,180,255,.16)" }} />
        ) : null}
      </div>
    </div>
  );
};

const Stack: React.FC<{ f: number }> = ({ f }) => {
  const cam = rig(f);
  const merged = f >= MERGE;

  // 落位冲击：整摞沿自己的法线往下一沉再回来
  let dip = 0;
  for (const p of PANES) dip += p.thud * bump(f - p.land);
  dip += 60 * bump(f - MERGE) + 22 * bump(f - hit(17));

  const panes = PANES.map((p, i) => {
    if (merged && i !== TOP) return null;
    const land = p.land;
    const q = c01((f - (land - p.fly)) / p.fly); // 飞行进度：land 那一帧 q = 1，正好接触
    if (q <= 0) return null;
    // 被后来的层压下去几格
    let depth = 0;
    for (let j = i + 1; j < PANES.length; j++) if (PANES[j].slot > p.slot) depth += PANES[j].push * pushed(f, PANES[j].land);
    if (depth > 7.4) return null;

    const pos = 0.35 * q + 0.65 * q * q * q; // 越飞越快，带着速度落位
    const k = 1 - pos;
    const z = -depth * cam.gap + i * 1.5 + k * p.from.z; // i×1.5：后落的永远在上面，避免同一平面打架
    const transform =
      `translate3d(${(k * p.from.x).toFixed(2)}px, ${(k * p.from.y).toFixed(2)}px, ${z.toFixed(2)}px) ` +
      `rotateX(${(k * p.from.rx).toFixed(3)}deg) rotateY(${(k * p.from.ry).toFixed(3)}deg) rotateZ(${(k * p.from.rz).toFixed(3)}deg)`;

    const far = interpolate(depth, [5.6, 7.4], [1, 0], clampOpt);
    const opacity = Math.min(1, q * 4) * far;
    const fog = 1 - Math.pow(0.8, depth);
    const blur = Math.min(10, 1.5 * depth) + k * 16;
    const flash = f >= land ? p.flash * Math.exp(-(f - land) / p.ring) : 0; // 接触那一帧最亮

    if (i !== TOP) return <Pane key={i} def={p} transform={transform} opacity={opacity} fog={fog} blur={blur} flash={flash} />;

    // 最上面这片 = 合成之后的那块窗口：掠光、浅景深、拉远后的压暗和失焦都在它身上
    // 合成那一帧边缘最亮；位置 1（全曲最响的一下）再亮一下；之后在位置 2、4 各亮一下（弱）
    const pulse = (at: number, k: number, d: number) => (f >= at ? k * Math.exp(-(f - at) / d) : 0);
    const mergeFlash = pulse(MERGE, 1, 14) + pulse(hit(17), 0.8, 12) + pulse(hit(18), 0.5, 9) + pulse(hit(20), 0.45, 9);
    const sheen = interpolate(f, [hit(17), hit(20)], [0, 1], clampOpt); // 掠光从位置 1 那一帧开始扫
    const dofK = merged ? Math.min(1, Math.abs(cam.rotY) / 12) * (1 - c01(cam.defocus / 1.1)) : 0;
    const focusX = 720 - cam.rotY * 8;
    const pct = (v: number) => `${Math.max(0, Math.min(100, (v / PAGE_W) * 100)).toFixed(2)}%`;
    const mask = `linear-gradient(to right, #000 0%, #000 ${pct(focusX - 860)}, transparent ${pct(focusX - 400)}, transparent ${pct(focusX + 400)}, #000 ${pct(focusX + 860)}, #000 100%)`;
    return (
      <Pane key={i} def={p} transform={transform} opacity={opacity} fog={cam.dim} blur={k * 16 + cam.defocus} flash={Math.min(1, Math.max(flash, mergeFlash))}>
        {dofK > 0.02 ? (
          <Img
            src={staticFile(p.src)}
            style={{ position: "absolute", left: 0, top: 0, width: PAGE_W, height: PAGE_H, maxWidth: "none", filter: "blur(4px)", opacity: dofK, maskImage: mask, WebkitMaskImage: mask }}
          />
        ) : null}
        {f >= hit(17) && sheen < 1 ? (
          <div
            style={{
              position: "absolute",
              inset: 0,
              opacity: 0.55,
              mixBlendMode: "screen",
              background: `linear-gradient(112deg, transparent ${sheen * 150 - 34}%, rgba(200,218,255,.16) ${sheen * 150 - 27}%, rgba(238,244,255,.72) ${sheen * 150 - 22}%, rgba(200,218,255,.14) ${sheen * 150 - 17}%, transparent ${sheen * 150 - 9}%)`,
            }}
          />
        ) : null}
      </Pane>
    );
  });

  return (
    <AbsoluteFill style={{ perspective: 1700, perspectiveOrigin: "960px 540px", overflow: "hidden" }}>
      <div
        style={{
          position: "absolute",
          left: cam.cx,
          top: cam.cy,
          width: 0,
          height: 0,
          transformStyle: "preserve-3d",
          transform: `rotateX(${cam.rotX.toFixed(3)}deg) rotateY(${cam.rotY.toFixed(3)}deg) rotateZ(${cam.rotZ.toFixed(3)}deg) scale3d(${cam.scale.toFixed(4)}, ${cam.scale.toFixed(4)}, ${cam.scale.toFixed(4)}) translateZ(${(-dip).toFixed(2)}px)`,
        }}
      >
        {panes}
      </div>
    </AbsoluteFill>
  );
};

// ───────────────────────── 蓄力段的两个词 ─────────────────────────

const GRAD = "linear-gradient(90deg, rgb(111,180,255), rgb(154,140,255) 52%, rgb(240,122,184))";

/** 砸入的进度：鼓点前 4 帧起步、越来越快，鼓点那一帧正好到 1。 */
const attack = (f: number, at: number, n = 4) => {
  const a = c01((f - (at - n)) / n);
  return a * a;
};
/** 鼓点之后的余势：鼓点那一帧是 1，n 帧后正好回到 0（多项式，不留尾巴）。 */
const decay = (f: number, at: number, n: number) => (f < at ? 0 : Math.max(0, 1 - (f - at) / n) ** 2);

/** 鼓点上砸下来的大词：鼓点那一帧最清楚、最亮，之后往里一缩再回来。WORDS_OUT 那一帧起 4 帧内切掉。渐变横贯整个词。 */
const Slam: React.FC<{ f: number; text: string; at: number; top: number; size?: number }> = ({ f, text, at, top, size = 264 }) => {
  if (f <= at - 4 || f >= WORDS_OUT + 3) return null;
  const e = c01((f - WORDS_OUT + 1) / 4); // 退场：573 那一帧就开始变，576 没了
  const chars = Array.from(text);
  const a = attack(f, at);
  const tau = f - at;
  const scale = tau < 0 ? 1.9 - 0.9 * a : (1 - 0.035 * bump(tau * 1.25)) * (1 + 0.02 * c01(tau / (WORDS_OUT - at))) * (1 + 0.08 * e);
  const blur = (1 - a) * 28 + e * 16;
  const bright = tau < 0 ? 1 : 1 + 0.85 * Math.exp(-tau / 6);
  return (
    <div
      style={{
        position: "absolute",
        left: 138,
        top,
        fontFamily: FONT.ui,
        fontSize: size,
        fontWeight: 600,
        lineHeight: 1,
        whiteSpace: "pre",
        letterSpacing: "0.02em",
        opacity: a * (1 - e),
        transform: `scale(${scale.toFixed(4)})`,
        transformOrigin: "0% 56%",
        filter: `${blur > 0.2 ? `blur(${blur.toFixed(2)}px) ` : ""}brightness(${bright.toFixed(3)})`,
      }}
    >
      {chars.map((ch, i) => (
        <span
          key={i}
          style={{
            display: "inline-block",
            backgroundImage: GRAD,
            backgroundSize: `${chars.length * 100}% 100%`,
            backgroundPosition: `${chars.length > 1 ? (i / (chars.length - 1)) * 100 : 50}% 0`,
            WebkitBackgroundClip: "text",
            backgroundClip: "text",
            color: "transparent",
          }}
        >
          {ch}
        </span>
      ))}
    </div>
  );
};

// ───────────────────────── 片尾定版 ─────────────────────────

const WORDMARK = "全局软件计时器";
const LINE1 = "免费开源 · 数据只存本机";
const PREFIX = "GitHub 搜";
const REPO = "Global-Software-Timer";
const LINE3 = "点个 Star 支持一下，谢谢大家";

// 片尾四行各对一个鼓点：到位（最清楚、最亮）的那一帧在鼓点上，之前 4 帧砸入，之后只有一点余光和字距回收。
const T_MARK = hit(22); // 720：循环一 位置 6
const T_LINE1 = hit(23); // 753：循环一 位置 7
const T_PILL = LOOP2; // 785：循环二起点
const T_TYPED = hit(25.5); // 835：循环二 位置 1.5 的重鼓，仓库名最后一个字落在这一帧
const T_LINE3 = hit(26); // 851：循环二 位置 2
const CPF = 2; // 打字：每个字 2 帧（795 起）

/** 片尾的一行：鼓点那一帧到位。自己不定位。 */
const HitLine: React.FC<{ f: number; at: number; children: ReactNode; style?: CSSProperties; glow?: string }> = ({ f, at, children, style, glow = "255,255,255" }) => {
  if (f <= at - 4) return <div style={{ visibility: "hidden", ...style }}>{children}</div>;
  const a = attack(f, at);
  const d = decay(f, at, 26);
  const settle = interpolate(f, [at, at + 40], [0, 1], { ...clampOpt, easing: OUT });
  return (
    <div
      style={{
        opacity: a,
        transform: a < 1 ? `scale(${(1.08 - 0.08 * a).toFixed(4)})` : undefined,
        filter: a < 1 ? `blur(${((1 - a) * 10).toFixed(2)}px)` : undefined,
        textShadow: `0 6px 40px rgba(0,0,0,.55)${d > 0 ? `, 0 0 ${(18 + 30 * d).toFixed(1)}px rgba(${glow},${(0.6 * d).toFixed(3)})` : ""}`,
        ...style,
        letterSpacing: `${(Number(style?.letterSpacing ?? 0) + (1 - settle) * 0.03).toFixed(4)}em`,
      }}
    >
      {children}
    </div>
  );
};

const Row: React.FC<{ top: number; height: number; children: ReactNode; style?: CSSProperties }> = ({ top, height, children, style }) => (
  <div style={{ position: "absolute", left: 0, right: 0, top, height, display: "flex", justifyContent: "center", alignItems: "center", ...style }}>{children}</div>
);

const Endcard: React.FC<{ f: number }> = ({ f }) => {
  if (f <= T_MARK - 4) return null;

  const pillA = attack(f, T_PILL);
  const pillFlash = Math.max(decay(f, T_PILL, 22), 0.8 * decay(f, T_TYPED, 22)); // 弹出那一帧、打完那一帧，边缘各亮一下
  // 第 k 个字（从 1 数）在 T_TYPED − (21 − k) × CPF 出现，最后一个字正好落在 T_TYPED
  const typed = Math.max(0, Math.min(REPO.length, Math.floor((f - T_TYPED) / CPF + 1e-6) + REPO.length));
  const caret = interpolate(f, [T_PILL + 2, T_PILL + 5], [0, 1], clampOpt) * (1 - interpolate(f, [T_TYPED + 8, T_TYPED + 18], [0, 1], clampOpt));
  const idle = 1 - interpolate(f, [T_TYPED - REPO.length * CPF, T_TYPED], [0, 1], clampOpt); // 待命的光，随打字退掉，打完正好退完
  const iconD = decay(f, T_MARK, 26);
  const line1 = Array.from(LINE1);

  return (
    <AbsoluteFill style={{ fontFamily: FONT.ui, color: C.ink }}>
      {/* 1 钟表图标 + 字标 */}
      <Row top={380} height={150}>
        <HitLine f={f} at={T_MARK} style={{ display: "flex", alignItems: "center", gap: 40, fontSize: 132, fontWeight: 600, lineHeight: 1.12, whiteSpace: "pre", letterSpacing: 0.03 }}>
          <Img
            src={staticFile("brand/gst-clock.svg")}
            style={{ width: 146, height: 146, flex: "none", filter: iconD > 0 ? `brightness(${(1 + 0.25 * iconD).toFixed(3)})` : undefined }}
          />
          <span>{WORDMARK}</span>
        </HitLine>
      </Row>

      {/* 2 */}
      <Row top={566} height={72}>
        <HitLine f={f} at={T_LINE1} glow="170,160,255" style={{ fontSize: 60, fontWeight: 600, lineHeight: 1.12, whiteSpace: "pre", letterSpacing: 0.05 }}>
          {line1.map((ch, i) => (
            <span key={i} style={{ color: gradientColor(i / (line1.length - 1)) }}>
              {ch}
            </span>
          ))}
        </HitLine>
      </Row>

      {/* 3 搜索框 */}
      {pillA > 0 ? (
        <Row top={678} height={124}>
          <div
            style={{
              position: "relative",
              overflow: "hidden",
              boxSizing: "border-box",
              height: 124,
              padding: "0 60px 0 48px",
              display: "flex",
              alignItems: "center",
              gap: 28,
              borderRadius: 999,
              background: "rgba(34,35,44,.72)",
              border: `1.5px solid rgba(255,255,255,${(0.15 + 0.5 * pillFlash).toFixed(3)})`,
              boxShadow: `inset 0 1.5px 0 rgba(255,255,255,.16), 0 26px 70px rgba(0,0,0,.5)${pillFlash > 0 ? `, 0 0 ${(20 + 40 * pillFlash).toFixed(1)}px rgba(160,165,255,${(0.42 * pillFlash).toFixed(3)})` : ""}`,
              fontSize: 58,
              lineHeight: "72px",
              fontWeight: 500,
              whiteSpace: "pre",
              opacity: pillA,
              transform: pillA < 1 ? `scale(${(1.14 - 0.14 * pillA).toFixed(4)})` : undefined,
              filter: pillA < 1 ? `blur(${((1 - pillA) * 8).toFixed(2)}px)` : undefined,
            }}
          >
            {idle > 0.004 ? (
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  opacity: idle,
                  background: "linear-gradient(90deg, rgba(111,180,255,0) 0%, rgba(111,180,255,.12) 36%, rgba(154,140,255,.34) 74%, rgba(240,122,184,.46) 100%)",
                }}
              />
            ) : null}
            <svg width={50} height={50} viewBox="0 0 24 24" fill="none" stroke={C.muted} strokeWidth={2} strokeLinecap="round" style={{ position: "relative", flex: "none" }}>
              <circle cx={11} cy={11} r={7} />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <span style={{ position: "relative", flex: "none" }}>
              <span style={{ color: C.muted }}>{PREFIX}</span>{" "}
              <span>{REPO.slice(0, typed)}</span>
              <span style={{ display: "inline-block", width: 4, height: 56, margin: "0 0 -8px 4px", borderRadius: 2, background: C.ink, opacity: caret }} />
              <span style={{ visibility: "hidden" }}>{REPO.slice(typed)}</span>
            </span>
          </div>
        </Row>
      ) : null}

      {/* 4 */}
      <Row top={852} height={68}>
        <HitLine f={f} at={T_LINE3} style={{ fontSize: 56, fontWeight: 500, lineHeight: 1.12, whiteSpace: "pre", letterSpacing: 0.03, color: C.ink2 }}>
          {LINE3}
        </HitLine>
      </Row>
    </AbsoluteFill>
  );
};

// ───────────────────────── 整幕 ─────────────────────────

export const A5Finale: React.FC = () => {
  const frame = useCurrentFrame();
  const f = Math.min(frame, HOLD); // 片尾静止：HOLD 之后所有自己算的属性都不再变
  const cam = rig(f);
  // 主体背后的光：慢慢涨；第 15 拍、合成那一帧、位置 1 各顶一下（鼓点那一帧最亮）
  const kick = (at: number, k: number, d: number) => (f >= at ? k * Math.exp(-(f - at) / d) : 0);
  const glow =
    kf(f, [[0, 0.4], [bf(12), 0.5], [bf(15), 0.64], [bf(16), 0.8], [bf(20), 0.74], [bf(24), 0.58, IO]]) + kick(hit(15), 0.13, 14) + kick(MERGE, 0.22, 22) + kick(hit(17), 0.14, 16);
  return (
    <AbsoluteFill style={{ background: "#09090c" }}>
      <AuroraAt f={f} intensity={glow} focus={{ x: cam.cx, y: cam.cy + kf(f, [[PULL0, 0], [PULL1, 150, PULL]]) }} />
      <Stack f={f} />
      <Slam f={f} text="免费" at={hit(15)} top={236} />
      <Slam f={f} text="开源" at={MERGE} top={524} />
      <Endcard f={f} />
    </AbsoluteFill>
  );
};
