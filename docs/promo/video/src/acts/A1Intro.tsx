// 第一幕 前奏（片内小节 0–8，幕内 0–1047 帧）。
//
// 时间表（幕内实际帧，60 fps；小节线 = round(barf(n))）
//   0        全黑起；背后的光晕 0–110 慢慢亮到很暗的一档
//   10–82    「你今天开了几个小时电脑？」逐字浮出；230 起朝镜头穿过去，256 清场
//   262      小节 2：「真正在用的，又有多久？」逐字浮出（前五个字渐变），331 落定；492 起退场，518 清场
//   524      小节 4：硬切到玻璃板，画面还是黑的
//   532–844  一道光从左上扫向右下，扫过的地方留在微光里；约 590（第 3 拍）扫到表盘，约 660 出画
//   655      小节 5：钟表图标 + 字标「全局软件计时器」，713 落定
//   720      小节 5 第 3 拍：「Windows 也有「屏幕使用时间」了」，794 落定，静止到 916
//   810–870  第二道很淡的掠光
//   916      小节 7：鼓花闪切，切点对着配乐里实测的鼓点（见 FILL；配乐 2026-11-30 后移一拍后重量过）：
//            916 表盘（一整拍）/ 949 表盘近 / 965 9.6 / 981 6.3 / 998 图标
//            1014 热力图 / 1019 里程碑 6666 / 1023 表盘刻度（跟着余音暗下去）
//   1035     全黑到 1046；鼓花的滚奏在下一幕第 0 帧起，交给下一幕
import type { ReactNode } from "react";
import { AbsoluteFill, Easing, Img, interpolate, staticFile, useCurrentFrame } from "remotion";
import { Aurora } from "../lib/Aurora";
import { barf, bf } from "../lib/beat";
import { PAGE_H, PAGE_W } from "../lib/PageCam";
import { Slab, type Dof, type SlabCam } from "../lib/Slab";
import { C } from "../lib/theme";
import { lerp } from "../lib/time";
import { Line } from "./A14Type";

const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;
const BLACK = "#030304";
const OV = "textures/overview-dark-4x.png";
const ACH = "textures/achievements-dark-90d.png";

const B2 = Math.round(barf(2)); // 262
const B4 = Math.round(barf(4)); // 524
const B5 = Math.round(barf(5)); // 655
const B7 = Math.round(barf(7)); // 916
const END = Math.round(barf(8)); // 1047
const SUB = B5 + Math.round(bf(2)); // 720，副标

// ---------------------------------------------------------------- 小节 0–4：两句提问

const Q_SIZE = 132;

const Questions: React.FC<{ frame: number }> = ({ frame }) => {
  const glow =
    interpolate(frame, [0, 110], [0, 0.5], { ...clamp, easing: Easing.out(Easing.quad) }) *
    interpolate(frame, [B4 - 50, B4 - 4], [1, 0], clamp);
  const center: React.CSSProperties = { position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center" };
  return (
    <>
      <AbsoluteFill style={{ opacity: glow }}>
        <Aurora intensity={1} base={BLACK} />
      </AbsoluteFill>
      {/* 全角问号的字面偏左，整行往右让 0.18 em 才是视觉居中 */}
      <div style={{ ...center, transform: `translateX(${Q_SIZE * 0.18}px)` }}>
        <Line segs="你今天开了几个小时电脑？" at={10} out={230} outDur={26} exit="through" size={Q_SIZE} stagger={3.5} dur={34} drift={0.00014} />
      </div>
      <div style={{ ...center, transform: `translateX(${Q_SIZE * 0.18}px)` }}>
        <Line
          segs={[{ text: "真正在用的", gradient: true }, { text: "，又有多久？" }]}
          at={B2}
          out={492}
          outDur={26}
          exit="through"
          size={Q_SIZE}
          stagger={3.5}
          dur={34}
          drift={0.00014}
        />
      </div>
    </>
  );
};

// ---------------------------------------------------------------- 小节 4–7：玻璃板显形

// Slab 的掠光是页面坐标里一条 112° 的渐变；这里用同一条轴，自己画「光 + 暗部」，两者才对得上。
const AX = { x: Math.sin((112 * Math.PI) / 180), y: -Math.cos((112 * Math.PI) / 180) };
const AXIS_LEN = PAGE_W * Math.abs(AX.x) + PAGE_H * Math.abs(AX.y);
/** 页面上一点在 112° 渐变轴上的位置（百分比）。 */
const axisPct = (x: number, y: number) => (((x - PAGE_W / 2) * AX.x + (y - PAGE_H / 2) * AX.y) / AXIS_LEN + 0.5) * 100;

const DIAL = { x: 226, y: 179 };

const dark = (a: number) => `rgba(3,3,5,${Math.max(0, Math.min(1, a)).toFixed(3)})`;

/** 压在玻璃板上的光：光带的位置 at（轴上的百分比）；光带前方是 ahead 的暗，身后留 behind 的暗。 */
const LightOnGlass: React.FC<{ at: number; ahead: number; behind: number; spec: number; second?: { at: number; k: number } }> = ({
  at,
  ahead,
  behind,
  spec,
  second,
}) => {
  const streak = (L: number, k: number) =>
    `linear-gradient(112deg, transparent ${L - 9}%, rgba(190,210,255,${0.1 * k}) ${L - 5}%, rgba(240,246,255,${0.62 * k}) ${L - 1.6}%, rgba(190,210,255,${0.12 * k}) ${L + 1.4}%, transparent ${L + 5}%)`;
  // 光带在上沿扫到哪里（页面 x）：上沿那一线高光跟着光走
  const rimX = PAGE_W / 2 + (((at - 1.6) / 100 - 0.5) * AXIS_LEN + (PAGE_H / 2) * AX.y) / AX.x;
  return (
    <>
      <div
        style={{
          position: "absolute",
          inset: -3,
          borderRadius: 25,
          background: `radial-gradient(ellipse 760px 520px at ${DIAL.x + 40}px ${DIAL.y}px, transparent 26%, rgba(3,3,5,.6) 100%), linear-gradient(112deg, ${dark(behind)} 0%, ${dark(behind)} ${at - 22}%, ${dark(behind * 0.25)} ${at - 7}%, ${dark(0)} ${at - 2}%, ${dark(ahead * 0.7)} ${at + 5}%, ${dark(ahead)} ${at + 13}%, ${dark(ahead)} 100%)`,
        }}
      />
      <div style={{ position: "absolute", inset: 0, borderRadius: 22, background: streak(at, spec) }} />
      {second ? <div style={{ position: "absolute", inset: 0, borderRadius: 22, background: streak(second.at, second.k) }} /> : null}
      {/* 上沿的一线反光 */}
      <div
        style={{
          position: "absolute",
          left: 22,
          right: 22,
          top: -1.2,
          height: 2.2,
          borderRadius: 2,
          background: `linear-gradient(90deg, transparent ${((rimX - 320) / PAGE_W) * 100}%, rgba(255,255,255,${0.95 * spec}) ${(rimX / PAGE_W) * 100}%, transparent ${((rimX + 320) / PAGE_W) * 100}%)`,
        }}
      />
    </>
  );
};

const Reveal: React.FC<{ f: number }> = ({ f }) => {
  const total = B7 - B4;
  // 机位：一直在慢慢推近，前快后慢，但到切走那一帧也没有停死
  const lin = interpolate(f, [0, total], [0, 1], clamp);
  const p = lerp(lin, Math.sin((lin * Math.PI) / 2), 0.5);
  const cam: SlabCam = {
    cx: lerp(372, 392, p),
    cy: lerp(262, 250, p),
    zoom: lerp(2.3, 2.62, p),
    rotX: lerp(44, 38, p),
    rotY: lerp(-13, -8, p),
    rotZ: lerp(-12, -8, p),
    persp: 1150,
  };
  // 光：第 4 小节第 3 拍（f≈66）扫到表盘，之后越走越慢，字标出来时还在板面上
  const sweep = interpolate(f, [8, 320], [-18, 84], { ...clamp, easing: Easing.out(Easing.quad) });
  const spec = interpolate(f, [8, 36, 240, 320], [0, 1, 0.8, 0], clamp);
  const behind = interpolate(f, [20, 220], [0.34, 0.1], clamp);
  const second = { at: interpolate(f, [286, 392], [-12, 96], clamp), k: 0.4 * interpolate(f, [286, 310, 366, 392], [0, 1, 1, 0], clamp) };
  const glow = interpolate(f, [30, 220], [0, 1], clamp);

  const mark = B5 - B4; // 字标
  const icon = interpolate(f, [mark - 8, mark + 30], [0, 1], { ...clamp, easing: Easing.bezier(0.16, 1, 0.3, 1) });
  const scrim = interpolate(f, [mark - 40, mark + 20], [0, 1], clamp);

  return (
    <>
      {/* 主体背后的一团微光 */}
      <AbsoluteFill
        style={{
          opacity: glow,
          background:
            "radial-gradient(900px 520px at 34% 20%, rgba(96,130,255,.20), transparent 68%), radial-gradient(760px 460px at 78% 30%, rgba(190,100,220,.10), transparent 70%)",
        }}
      />
      <Slab src={OV} cam={cam} centerY={430} dof={{ axis: "y", focus: DIAL.y, range: 118, blur: 7 }}>
        {/* 玻璃的厚度：背面一圈棱，只在斜着看的边上露出一线 */}
        <div
          style={{
            position: "absolute",
            inset: 0,
            borderRadius: 22,
            transform: "translateZ(-7px)",
            opacity: interpolate(f, [14, 70], [0, 1], clamp),
            background: "linear-gradient(100deg, rgba(196,212,255,.75), rgba(120,138,190,.28) 30%, rgba(90,100,140,.16))",
          }}
        />
        <LightOnGlass at={sweep} ahead={interpolate(f, [0, 36], [1, 0.985], clamp)} behind={behind} spec={spec} second={second} />
      </Slab>
      {/* 近处沉进黑里，给字留地方；四周压暗 */}
      <AbsoluteFill
        style={{
          background: [
            `linear-gradient(180deg, transparent 49%, rgba(3,3,5,${0.42 + 0.56 * scrim}) 60%, rgba(3,3,5,${0.8 + 0.195 * scrim}) 66%, rgba(3,3,5,.995) 82%)`,
            "radial-gradient(ellipse 78% 78% at 44% 40%, transparent 52%, rgba(3,3,5,.82))",
          ].join(", "),
        }}
      />
      <div style={{ position: "absolute", left: 150, bottom: 132 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 30, height: 130 }}>
          <Img
            src={staticFile("brand/gst-clock.svg")}
            style={{
              width: 116,
              height: 116,
              opacity: icon,
              transform: `scale(${0.8 + 0.2 * icon})`,
              filter: icon < 1 ? `blur(${(1 - icon) * 10}px)` : undefined,
            }}
          />
          <Line segs="全局软件计时器" at={B5} size={116} stagger={4} dur={34} tracking={0.03} />
        </div>
        <div style={{ height: 76, marginTop: 30 }}>
          <Line
            segs={[{ text: "Windows 也有" }, { text: "「屏幕使用时间」", gradient: true }, { text: "了" }]}
            at={SUB}
            size={64}
            weight={500}
            color="rgba(241,243,247,.78)"
            stagger={2.6}
            dur={32}
            tracking={0.02}
            trackFrom={0.05}
          />
        </div>
      </div>
    </>
  );
};

// ---------------------------------------------------------------- 小节 7：鼓花闪切

// 配乐这一小节实测（成片时间 = bgm-edit.wav + 42.5 ms 输出偏移；配乐后移一拍之后的版本），幕内帧：
//   916   上一小节型的最后一下，925 前收干净；925–948 没有鼓
//   948.7 / 965.5 / 981.6 / 998.4   四下轻的，各隔半拍
//   1014.3 起一串重的（峰在 1015、1018、1020、1023、1025），1027 掉下去，余音拖到约 1040
//   1041–1046 静；1047（下一幕第 0 帧）滚奏进来
// 切点就落在这些鼓点上（都比鼓点早不到 1 帧），重的那一串之后跟着余音收黑。
type Shot = { beat: number; src: string; a: SlabCam; b?: Partial<SlabCam>; dof: Dof };

const FILL: Shot[] = [
  // 表盘（一整拍：小节线上那一下之后是空的，镜头慢慢暗下去）
  { beat: 0, src: OV, a: { cx: 232, cy: 176, zoom: 3.5, rotY: 26, rotX: 16, rotZ: 5 }, b: { zoom: 3.9, rotY: 21 }, dof: { axis: "x", focus: 226, range: 78, blur: 7 } },
  // 表盘，再近：「今日已过 22:01」
  { beat: 1, src: OV, a: { cx: 226, cy: 184, zoom: 6.4, rotY: -20, rotX: 24, rotZ: -7 }, b: { zoom: 6.8 }, dof: { axis: "y", focus: 186, range: 26, blur: 6 } },
  // 像素数字 9.6
  { beat: 1.5, src: OV, a: { cx: 398, cy: 178, zoom: 5.0, rotY: -30, rotX: 12, rotZ: -4 }, b: { zoom: 5.3, cx: 404 }, dof: { axis: "x", focus: 392, range: 52, blur: 7 } },
  // 像素数字 6.3
  { beat: 2, src: OV, a: { cx: 724, cy: 178, zoom: 5.4, rotY: 30, rotX: -10, rotZ: 4 }, b: { zoom: 5.7, cx: 718 }, dof: { axis: "x", focus: 728, range: 52, blur: 7 } },
  // 软件图标（概览页的软件表）
  { beat: 2.5, src: OV, a: { cx: 150, cy: 440, zoom: 6.2, rotY: -34, rotX: 22, rotZ: -9 }, b: { zoom: 6.6, cy: 444 }, dof: { axis: "y", focus: 440, range: 30, blur: 6 } },
  // 重的三下：热力图格子（11 月）
  { beat: 3, src: ACH, a: { cx: 1212, cy: 226, zoom: 6.4, rotY: 22, rotX: -26, rotZ: 7 }, dof: { axis: "y", focus: 226, range: 22, blur: 6 } },
  // 里程碑牌子 6666
  { beat: 3.14, src: ACH, a: { cx: 1206, cy: 634, zoom: 3.7, rotY: -24, rotX: 16, rotZ: -5 }, dof: { axis: "x", focus: 1290, range: 90, blur: 7 } },
  // 表盘刻度，跟着余音暗到全黑
  { beat: 3.27, src: OV, a: { cx: 292, cy: 150, zoom: 8.0, rotY: -18, rotX: 28, rotZ: -14 }, dof: { axis: "x", focus: 292, range: 30, blur: 6 } },
];
const CUTS = FILL.map((s) => B7 + Math.round(bf(s.beat)));
const BLACK_AT = B7 + Math.round(bf(3.63)); // 1035

const Fill: React.FC<{ frame: number }> = ({ frame }) => {
  if (frame >= BLACK_AT) return null;
  let i = 0;
  for (let k = 0; k < CUTS.length; k++) if (frame >= CUTS[k]) i = k;
  const shot = FILL[i];
  const start = CUTS[i];
  const end = i + 1 < CUTS.length ? CUTS[i + 1] : BLACK_AT;
  const local = frame - start;
  const q = (local + 0.5) / (end - start);
  const to = { ...shot.a, ...shot.b };
  const cam: SlabCam = {
    cx: lerp(shot.a.cx, to.cx, q),
    cy: lerp(shot.a.cy, to.cy, q),
    // 没写终点的短镜头也给一点推近，免得是死图
    zoom: shot.b?.zoom !== undefined ? lerp(shot.a.zoom, to.zoom, q) : shot.a.zoom * (1 + 0.012 * local),
    rotX: lerp(shot.a.rotX ?? 0, to.rotX ?? 0, q),
    rotY: lerp(shot.a.rotY ?? 0, to.rotY ?? 0, q),
    rotZ: lerp(shot.a.rotZ ?? 0, to.rotZ ?? 0, q),
    persp: 1100,
  };
  // 曝光跟着鼓的余音走：切入最亮，随后暗下去
  const last = i === FILL.length - 1;
  const dim = last ? Math.min(1, local / (end - start - 0.5)) ** 1.5 : 0.52 * (1 - Math.exp(-local / 11));
  // 掠光扫过对准点
  const sc = (axisPct(shot.a.cx, shot.a.cy) + 20.5) / 140;
  const sheen = sc - 0.05 + 0.1 * q;
  return (
    <>
      <Slab src={shot.src} cam={cam} dof={shot.dof} dim={dim} sheen={sheen} sheenStrength={0.24} />
      <AbsoluteFill style={{ background: "radial-gradient(ellipse 74% 82% at 50% 50%, transparent 38%, rgba(3,3,5,.86))" }} />
    </>
  );
};

// ----------------------------------------------------------------

export const A1Intro: React.FC = () => {
  const frame = useCurrentFrame();
  let scene: ReactNode = null;
  if (frame < B4) scene = <Questions frame={frame} />;
  else if (frame < B7) scene = <Reveal f={frame - B4} />;
  else if (frame < END) scene = <Fill frame={frame} />;
  return <AbsoluteFill style={{ background: BLACK, color: C.ink, overflow: "hidden" }}>{scene}</AbsoluteFill>;
};
