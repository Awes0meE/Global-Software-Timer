// 第二幕「高潮 A」（片内小节 8–16）。全片的主视觉在这一幕的第一帧。
//
// 鼓是 8 拍一个循环（261.8 帧），作者数的四拍在循环内第 0、2、4、6 拍。四个循环各管一件事：
//   循环 1（0–262）    第 0 帧黑场硬切到面前的整块窗口，光和缩放的峰值都在这一帧；
//                      第 2 拍换一个角度、光掠过；第 3 拍（131）镜头扎到「9.6 小时」到位
//   循环 2（262–524）  镜头在 262 甩到「6.3 小时」到位；第 3 拍（393）硬切贴近
//   循环 3（524–785）  表盘特写，三句话落在第 1、2、3 拍（524、589、655）
//   循环 4（785–1047） 特别关注表三列点亮；第 3 拍（916）硬切到搜索，w、x 落在 949、982
// 重音一律是「鼓点那一帧到位」：提前起步，鼓点帧接触，之后才是回弹和余势。
//
// 公共件 Slab 的景深只能沿一个方向变，这里另写了一块 Glass：径向的两级景深、厚度、背光、
// 屏幕上任意位置的对准点。页面内容仍然只来自截图。
import type { CSSProperties, ReactNode } from "react";
import { AbsoluteFill, Easing, Img, interpolate, staticFile, useCurrentFrame } from "remotion";
import layout from "../layout.json";
import { Aurora } from "../lib/Aurora";
import { barf, bf } from "../lib/beat";
import { gradientColor } from "../lib/Kinetic";
import { C, FONT } from "../lib/theme";
import { clamp01, EASE, lerp } from "../lib/time";

const PW = 1440;
const PH = 900;

const TEX = {
  overview: "textures/overview-dark-4x.png",
  soft: "textures/software-dark.png",
  focus: "textures/software-dark-search-focus.png",
  w: "textures/software-dark-search-w.png",
  wx: "textures/software-dark-search-wx.png",
} as const;

// ───────── 切点（幕内实际帧，都在小节线上） ─────────
const CUT_DIAL = Math.round(barf(4)); // 524
const CUT_TABLE = Math.round(barf(6)); // 785
const CUT_SEARCH = Math.round(barf(7)); // 916
const END = Math.round(barf(8)); // 1047

const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;
/** f 从 a 到 b 的进度 0–1，两端钳住。 */
const seg = (f: number, a: number, b: number, ease: (v: number) => number = EASE.inOut) =>
  interpolate(f, [a, b], [0, 1], { ...clamp, easing: ease });
/** 从 at 起的指数衰减脉冲（at 之前为 0）。只用在主体的光上。 */
const hit = (f: number, at: number, tau: number) => (f < at ? 0 : Math.exp(-(f - at) / tau));
/** 欠阻尼的阶跃响应：从 0 出发，冲过 1 一点再稳住。t 秒。 */
const settle = (t: number, omega: number, zeta: number) => {
  if (t <= 0) return 0;
  const wd = omega * Math.sqrt(1 - zeta * zeta);
  return 1 - Math.exp(-zeta * omega * t) * (Math.cos(wd * t) + ((zeta * omega) / wd) * Math.sin(wd * t));
};

const BLUE = gradientColor(0);
const VIOLET = gradientColor(0.5);
const PINK = gradientColor(1);
const SUB = "rgba(241,243,247,.78)";

/** 鼓点帧：第 cycle 个循环（从 0 起）里第 pos 拍，取整到最近的帧。 */
const H = (cycle: number, pos: number) => Math.round(bf(cycle * 8 + pos));
const linear = (v: number) => v;
/** 第 0 帧的冲击：1 → 5 帧回到 0 → 往回过一点（第 8 帧 −0.16）→ 15 帧稳住。 */
const punch = (f: number) => (f < 0 ? 1 : Math.exp(-f / 5) * Math.cos((2 * Math.PI * f) / 20));
/** 带运动的重音：from 起步、越走越快，at 那一帧到位（=1），之后弹回一点再稳住。 */
const arrive = (f: number, from: number, at: number, recoil = 0.04) => {
  if (f <= from) return 0;
  if (f < at) return ((f - from) / (at - from)) ** 3;
  const t = f - at;
  return 1 - recoil * Math.sin((Math.PI * t) / 9) * Math.exp(-t / 7);
};

/** 砸在鼓点上的字。提前 3 帧起音，at 帧（整数）已经到位、最亮、最清楚，之后是回弹和余光。
    soft：副句，不缩放，只在 at 帧前 3 帧浮到位。镜头在 at 帧硬切进来时，字就是切进来那一帧整句出现。 */
const Slam: React.FC<{
  text: string;
  at: number;
  out?: number;
  size: number;
  weight?: number;
  color?: string;
  gradient?: boolean;
  soft?: boolean;
  style?: CSSProperties;
}> = ({ text, at, out, size, weight = 600, color = C.ink, gradient = false, soft = false, style }) => {
  const f = useCurrentFrame();
  const chars = Array.from(text);
  const PRE = 3;
  const base: CSSProperties = { fontFamily: FONT.ui, fontSize: size, fontWeight: weight, lineHeight: 1.12, whiteSpace: "pre", letterSpacing: "0.01em", color, ...style };
  const exit = out === undefined ? 0 : seg(f, out, out + 8, EASE.inCubic);
  if (f <= at - PRE || exit >= 1) return <div style={{ ...base, visibility: "hidden" }}>{text}</div>;
  const q = Math.min(1, (f - (at - PRE)) / PRE);
  const t = Math.max(0, f - at);
  const glow = f >= at ? Math.exp(-t / 7) : 0;
  const recoil = f >= at ? Math.sin((Math.PI * t) / 9) * Math.exp(-t / 6) : 0;
  const scale = soft ? 1 : 1 + 0.34 * (1 - q * q) - 0.035 * recoil;
  const dy = (soft ? (1 - q * q) * size * 0.3 - recoil * size * 0.03 : 0) - exit * size * 0.12;
  const blur = (1 - q) * size * 0.05 + exit * size * 0.06;
  const filters = [blur > 0.01 ? `blur(${blur}px)` : "", glow > 0.01 ? `brightness(${1 + (soft ? 0.25 : 0.5) * glow})` : ""].filter(Boolean).join(" ");
  return (
    <div
      style={{
        ...base,
        opacity: q * (1 - exit),
        transform: `translateY(${dy}px) scale(${scale})`,
        transformOrigin: "50% 62%",
        filter: filters || undefined,
        textShadow: `0 4px 44px rgba(0,0,0,.6)${glow > 0.01 ? `, 0 0 ${glow * size * (soft ? 0.25 : 0.42)}px rgba(232,238,255,${(soft ? 0.4 : 0.7) * glow})` : ""}`,
      }}
    >
      {gradient
        ? chars.map((ch, i) => (
            <span key={i} style={{ color: gradientColor(chars.length > 1 ? i / (chars.length - 1) : 0.5) }}>
              {ch}
            </span>
          ))
        : text}
    </div>
  );
};

// ───────── 一块玻璃 ─────────

type Cam = {
  cx: number; // 对准点，页面 CSS px
  cy: number;
  zoom: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  persp: number;
  ax: number; // 对准点落在屏幕的哪里
  ay: number;
};

const mixCam = (a: Cam, b: Cam, p: number): Cam => ({
  cx: lerp(a.cx, b.cx, p),
  cy: lerp(a.cy, b.cy, p),
  zoom: Math.exp(lerp(Math.log(a.zoom), Math.log(b.zoom), p)), // 对数插值：推近的速度看起来才匀
  rotX: lerp(a.rotX, b.rotX, p),
  rotY: lerp(a.rotY, b.rotY, p),
  rotZ: lerp(a.rotZ, b.rotZ, p),
  persp: lerp(a.persp, b.persp, p),
  ax: lerp(a.ax, b.ax, p),
  ay: lerp(a.ay, b.ay, p),
});

/** 径向景深：(x, y) 处清晰，往外先轻虚再重虚，同时压暗。单位都是页面 px。 */
type Focus = { x: number; y: number; rx: number; ry: number; blur: number; amt: number; dim?: number };
type Sheen = { p: number; strength: number; angle?: number };

const IMG: CSSProperties = { position: "absolute", left: 0, top: 0, width: PW, height: PH, maxWidth: "none" };
const FILL: CSSProperties = { position: "absolute", inset: 0 };
const THICKNESS = [3.5, 7, 10.5, 14, 17.5];

const Glass: React.FC<{
  src: string;
  cam: Cam;
  focus?: Focus;
  overlay?: ReactNode; // 画面的一部分（换状态的截图裁片、输入光标），跟着一起虚
  lights?: ReactNode; // 打在画面上的光，不虚
  shade?: number; // 整体压暗 0–1
  sheen?: Sheen;
  rim?: number; // 边缘高光加亮 0–1
  halo?: number; // 背后的光 0–1
  radius?: number;
}> = ({ src, cam, focus, overlay, lights, shade = 0, sheen, rim = 0, halo = 0, radius = 22 }) => {
  const z = cam.zoom;
  const fa = focus ? focus.amt : 0;
  const picture = (
    <>
      <Img src={staticFile(src)} style={IMG} />
      {overlay}
    </>
  );
  const at = focus ? `at ${focus.x}px ${focus.y}px` : "";
  const near = focus ? `radial-gradient(ellipse ${focus.rx}px ${focus.ry}px ${at}, transparent 48%, #000 100%)` : "";
  const far = focus ? `radial-gradient(ellipse ${focus.rx * 2.4}px ${focus.ry * 2.4}px ${at}, transparent 40%, #000 100%)` : "";
  const sp = sheen ? sheen.p * 150 - 25 : 0;
  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      <div style={{ ...FILL, perspective: `${cam.persp * z}px`, perspectiveOrigin: "960px 540px" }}>
        <div
          style={{
            position: "absolute",
            width: PW,
            height: PH,
            zoom: z,
            transform: `translate(${cam.ax / z - cam.cx}px, ${cam.ay / z - cam.cy}px) rotateY(${cam.rotY}deg) rotateX(${cam.rotX}deg) rotateZ(${cam.rotZ}deg)`,
            transformOrigin: `${cam.cx}px ${cam.cy}px`,
            transformStyle: "preserve-3d",
            willChange: "transform",
          }}
        >
          {/* 背后的光：贴着主体的轮廓往外晕一圈 */}
          {halo > 0.01 ? (
            <div
              style={{
                ...FILL,
                borderRadius: radius * 2,
                transform: "translateZ(-70px)",
                opacity: Math.min(1, halo),
                background: "rgba(120,130,235,.5)",
                boxShadow: "0 0 90px 30px rgba(150,165,255,.42), 0 0 260px 90px rgba(120,112,240,.36), 0 0 520px 200px rgba(170,100,210,.16)",
              }}
            />
          ) : null}
          {/* 厚度：往后叠几片，斜着看是一圈侧壁 */}
          {THICKNESS.map((d, i) => (
            <div
              key={d}
              style={{
                ...FILL,
                borderRadius: radius,
                transform: `translateZ(${-d}px)`,
                background: "#0b0c11",
                boxShadow:
                  i === THICKNESS.length - 1
                    ? `0 0 0 1.5px rgba(205,218,255,${0.2 + rim * 0.5}), 0 60px 140px rgba(0,0,0,.7)`
                    : `0 0 0 1.5px rgba(150,165,205,${0.07 + rim * 0.16})`,
              }}
            />
          ))}
          <div
            style={{
              ...FILL,
              borderRadius: radius,
              overflow: "hidden",
              background: C.base,
              boxShadow: `0 0 0 1.5px rgba(255,255,255,${0.18 + rim * 0.6})`,
            }}
          >
            {picture}
            {focus && fa > 0.02 ? (
              <>
                <div style={{ ...FILL, filter: `blur(${focus.blur * 0.36 * fa}px)`, maskImage: near, WebkitMaskImage: near }}>{picture}</div>
                <div style={{ ...FILL, filter: `blur(${focus.blur * fa}px)`, maskImage: far, WebkitMaskImage: far }}>{picture}</div>
                <div
                  style={{
                    ...FILL,
                    background: `radial-gradient(ellipse ${focus.rx * 3.2}px ${focus.ry * 3.4}px ${at}, transparent 30%, rgba(4,4,8,${(focus.dim ?? 0.62) * fa}) 100%)`,
                  }}
                />
              </>
            ) : null}
            {shade > 0 ? <div style={{ ...FILL, background: `rgba(5,5,9,${shade})` }} /> : null}
            {lights}
            {sheen && sheen.strength > 0.005 ? (
              <div
                style={{
                  ...FILL,
                  opacity: sheen.strength,
                  mixBlendMode: "screen",
                  background: `linear-gradient(${sheen.angle ?? 112}deg, transparent ${sp - 16}%, rgba(170,195,255,.10) ${sp - 9}%, rgba(214,226,255,.42) ${sp - 3}%, rgba(246,249,255,.92) ${sp}%, rgba(214,226,255,.36) ${sp + 2.5}%, rgba(170,195,255,.08) ${sp + 7}%, transparent ${sp + 13}%)`,
                }}
              />
            ) : null}
            {/* 玻璃面：左上角一点漫反射，上沿一行高光 */}
            <div style={{ ...FILL, background: "linear-gradient(118deg, rgba(255,255,255,.05), transparent 26%)" }} />
            <div
              style={{
                ...FILL,
                borderRadius: radius,
                boxShadow: `inset 0 1.5px 0 rgba(255,255,255,${0.24 + rim * 0.6}), inset 0 0 0 1.5px rgba(255,255,255,${0.1 + rim * 0.3})`,
              }}
            />
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
};

/** 从整页截图里裁一块，放到页面坐标 (x, y)（默认原位）。 */
const Cut: React.FC<{ src: string; sx: number; sy: number; w: number; h: number; x?: number; y?: number; radius?: number; style?: CSSProperties }> = ({
  src,
  sx,
  sy,
  w,
  h,
  x = sx,
  y = sy,
  radius,
  style,
}) => (
  <div style={{ position: "absolute", left: x, top: y, width: w, height: h, overflow: "hidden", borderRadius: radius, ...style }}>
    <Img src={staticFile(src)} style={{ position: "absolute", left: -sx, top: -sy, width: PW, height: PH, maxWidth: "none" }} />
  </div>
);

/** 压在画面一侧、给字垫底的暗场（屏幕坐标）。 */
const Scrim: React.FC<{ side: "bottom" | "left" | "right"; amt?: number; reach?: number }> = ({ side, amt = 1, reach = 58 }) => {
  if (amt <= 0.005) return null;
  const dir = side === "bottom" ? "to top" : side === "left" ? "to right" : "to left";
  return (
    <AbsoluteFill
      style={{
        opacity: amt,
        background: `linear-gradient(${dir}, rgba(5,5,8,.94) 0%, rgba(5,5,8,.8) ${reach * 0.42}%, rgba(5,5,8,.34) ${reach * 0.76}%, transparent ${reach}%)`,
      }}
    />
  );
};

// ═════════ 镜头一：主视觉 → 9.6 → 6.3（循环 1、2） ═════════

const OV = layout["overview-dark"];
const V96 = { x: 408, y: 184 }; // 「9.6 小时」的中心（页面 px）
const V63 = { x: 738, y: 184 }; // 「6.3 小时」的中心

const B1 = H(0, 1); // 33  编曲全进、音量最大的一下：窗口再顶一下，边缘和背光亮一下
const B2 = H(0, 2); // 65  换角度，光掠过
const B3 = H(0, 4); // 131 第 3 拍：扎到 9.6 到位，「今日记录」
const SUB1 = H(0, 5); // 164 强拍：副句
const B4 = H(0, 6); // 196 第 4 拍：读数上亮一下
const WHIP_FROM = H(0, 7); // 229 起甩
const C2 = H(1, 0); // 262 循环 2 起点：甩到 6.3 到位，「今日活跃」
const SUB2 = H(1, 2); // 327 第 2 拍：副句
const PUNCH_IN = H(1, 4); // 393 第 3 拍：硬切贴近
const GLINT = H(1, 6); // 458 第 4 拍：光掠过 6.3
const T1_OUT = 246;

const overviewCam = (f: number): Cam => {
  if (f >= PUNCH_IN) {
    // 硬切贴近 6.3，换到另一侧；之后只剩慢绕转
    const u = (f - PUNCH_IN) / (CUT_DIAL - PUNCH_IN);
    return { cx: V63.x, cy: V63.y, zoom: 3.5 + 0.22 * u, rotX: 9 - 1.5 * u, rotY: 11 + 8 * u, rotZ: 1.4 + 0.5 * u, persp: 1300, ax: 820 - 30 * u, ay: 292 };
  }
  // 第 0 帧：窗口已经在面前，比落定大 10%，5 帧收回、过一点、稳住
  const k = punch(f);
  const k1 = f < B1 - 2 ? 0 : f < B1 ? (f - (B1 - 2)) / 2 : punch(f - B1); // 33 帧到峰值，之后和第 0 帧一样收回
  // 第 2 拍：提前 10 帧起转，65 帧转到位
  const turn = arrive(f, B2 - 10, B2, 0.07);
  const d = f / C2; // 余势：极慢地继续转
  const hero: Cam = {
    cx: 720,
    cy: 450,
    zoom: (0.86 + 0.035 * turn + 0.02 * d) * (1 + 0.1 * k + 0.04 * k1),
    rotX: 13.5 + 4 * k - 2.5 * turn,
    rotY: -19 - 5 * k + 7 * turn + 2 * d,
    rotZ: -3 - 1.2 * k + 1.0 * turn,
    persp: 1500,
    ax: 905 + 26 * turn,
    ay: 536,
  };
  // 扎向 9.6：98 帧起步，131 帧到位
  const dive = arrive(f, H(0, 3), B3, 0.035);
  const slow = seg(f, B3, C2, linear);
  const m96: Cam = { cx: 524 + 14 * slow, cy: 266, zoom: 2.58 + 0.12 * slow, rotX: 12, rotY: -25 + 3 * slow, rotZ: -2.6, persp: 1300, ax: 960, ay: 540 };
  // 甩到 6.3：229 帧起步，262 帧到位
  const whip = arrive(f, WHIP_FROM, C2, 0.03);
  const slow2 = seg(f, C2, PUNCH_IN, linear);
  const m63: Cam = { cx: 812 + 8 * slow2, cy: 264, zoom: 2.8 + 0.08 * slow2, rotX: 11.5, rotY: -21 + 3 * slow2, rotZ: -2.2, persp: 1300, ax: 960, ay: 540 };
  return mixCam(mixCam(hero, m96, dive), m63, whip);
};

/** 光打在玻璃上：at 帧最亮，光带从 p0 走到 p1，边走边暗。 */
const strike = (f: number, at: number, p0: number, p1: number, dur: number, strength: number, tau: number, angle?: number): Sheen | undefined => {
  const t = f - at;
  if (t < 0 || t > dur) return undefined;
  return { p: lerp(p0, p1, EASE.outCubic(t / dur)), strength: strength * Math.exp(-t / tau), angle };
};

const ShotOverview: React.FC<{ f: number }> = ({ f }) => {
  const cam = overviewCam(f);
  const dive = clamp01(arrive(f, H(0, 3), B3, 0));
  const whip = f >= PUNCH_IN ? 1 : clamp01(arrive(f, WHIP_FROM, C2, 0));

  // 全片唯一一次全画面的光，峰值在第 0 帧。大头在窗口背后（窗口本身看得见），前面只罩薄薄一层
  const burst = f < 44 ? Math.exp(-f / 5.5) : 0;
  const veil = f < 14 ? 0.17 * Math.exp(-f / 2.2) : 0;
  const sheen =
    strike(f, 0, 0.44, 0.6, 24, 0.95, 6.5) ??
    strike(f, B1, 0.5, 0.62, 22, 0.6, 7) ??
    strike(f, B2, 0.3, 1.02, 60, 0.9, 30) ??
    strike(f, GLINT, 0.545, 0.92, 46, 0.62, 16, 68); // 0.545：光带正压在 6.3 上
  const rim = Math.max(Math.exp(-f / 8), 0.85 * hit(f, B1, 9), 0.75 * hit(f, B2, 10));
  const halo = (0.55 + 1.4 * Math.exp(-f / 9) + 0.9 * hit(f, B1, 10) + 0.5 * hit(f, B2, 12)) * (1 - dive);
  const readGlow = 0.5 + 0.7 * Math.max(hit(f, B3, 9), hit(f, B4, 9), hit(f, C2, 9), hit(f, PUNCH_IN, 9), hit(f, GLINT, 9));
  const fx = lerp(V96.x, V63.x, whip);

  return (
    <AbsoluteFill style={{ background: "#07070a" }}>
      <Aurora intensity={0.5 + 1.2 * Math.exp(-f / 14) + 0.5 * hit(f, B1, 12) + 0.3 * hit(f, B2, 14) - 0.2 * dive} focus={{ x: 960, y: 520 }} base="#07070a" />
      {burst > 0.004 ? (
        <AbsoluteFill
          style={{
            opacity: Math.min(1, burst),
            background: "radial-gradient(ellipse 78% 88% at 50% 50%, #ffffff 0%, #f0f4ff 30%, #c2cfff 60%, rgba(128,138,240,.6) 100%)",
          }}
        />
      ) : null}
      <Glass
        src={TEX.overview}
        cam={cam}
        halo={halo}
        rim={rim}
        sheen={sheen}
        focus={{ x: fx + 6, y: V96.y, rx: 310, ry: 176, blur: 9, amt: dive, dim: 0.66 }}
        lights={
          dive > 0.02 ? (
            // 读数上的一点光：跟着焦点走，鼓点上亮一下
            <div
              style={{
                ...FILL,
                mixBlendMode: "screen",
                opacity: Math.min(1, readGlow) * dive,
                background: `radial-gradient(ellipse 250px 130px at ${fx}px ${V96.y - 6}px, rgba(150,170,255,.30), transparent 100%)`,
              }}
            />
          ) : null
        }
      />
      <Scrim side="bottom" amt={dive * 0.92} reach={54} />

      <div style={{ position: "absolute", left: 150, bottom: 124 }}>
        <Slam text="今日记录" at={B3} out={T1_OUT} size={152} gradient />
        <Slam text="电脑开着的时间" at={SUB1} out={T1_OUT} size={66} weight={500} color={SUB} soft style={{ marginTop: 16 }} />
      </div>
      <div style={{ position: "absolute", right: 150, bottom: 124, display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
        <Slam text="今日活跃" at={C2} size={152} gradient />
        <Slam text="只算 5 分钟内有操作的部分" at={SUB2} size={66} weight={500} color={SUB} soft style={{ marginTop: 16 }} />
      </div>

      {veil > 0.004 ? (
        <AbsoluteFill style={{ opacity: veil, mixBlendMode: "screen", background: "radial-gradient(ellipse 90% 90% at 50% 46%, #ffffff 0%, #eef2ff 45%, #cfd9ff 100%)" }} />
      ) : null}
    </AbsoluteFill>
  );
};

// ═════════ 镜头二：表盘（循环 3） ═════════

const DIAL = { x: OV.dial.x + OV.dial.w / 2, y: OV.dial.y + OV.dial.h / 2 };
const L1 = H(2, 0); // 524 循环 3 起点（硬切）
const L2 = H(2, 2); // 589
const L3 = H(2, 4); // 655
const L4 = H(2, 6); // 720 第 4 拍：表盘上再过一道光，没有新字

const ShotDial: React.FC<{ f: number }> = ({ f }) => {
  const u = (f - CUT_DIAL) / (CUT_TABLE - CUT_DIAL); // 匀速绕转，不停
  const zoom = lerp(2.94, 3.14, u);
  const cam: Cam = {
    cx: DIAL.x,
    cy: DIAL.y,
    zoom,
    rotX: lerp(15, 8, u),
    rotY: lerp(23, -7, u),
    rotZ: lerp(3.2, -0.4, u),
    persp: 1250,
    ax: 872 + DIAL.x * zoom * 0.985, // 玻璃的左边缘钉在屏幕 x≈870，字在它左边的黑场里
    ay: lerp(552, 540, u),
  };
  // 每句话落下，表盘上过一道光
  // 每个鼓点，光在那一帧打到表盘上（最亮），然后带着余光滑走
  const sweepAt = f < L2 ? L1 : f < L3 ? L2 : f < L4 ? L3 : L4;
  const st = f - sweepAt;
  const sp = seg(f, sweepAt, sweepAt + 44, EASE.outCubic);
  const strength = (sweepAt === L1 ? 0.75 : 0.55) * Math.exp(-st / 13);
  const glow = Math.max(hit(f, L1, 12), hit(f, L2, 12), hit(f, L3, 12), hit(f, L4, 12));
  return (
    <AbsoluteFill style={{ background: "#07070a" }}>
      <Aurora intensity={0.55} focus={{ x: 520, y: 560 }} base="#07070a" />
      <Glass
        src={TEX.overview}
        cam={cam}
        rim={0.25 + 0.5 * glow}
        // 光带只在表盘附近走：p 映射到表盘所在的那一段
        sheen={{ p: lerp(0.235, 0.44, sp), strength, angle: 104 }}
        focus={{ x: DIAL.x, y: DIAL.y, rx: 232, ry: 212, blur: 7, amt: 1, dim: 0.7 }}
        lights={
          <div
            style={{
              ...FILL,
              mixBlendMode: "screen",
              opacity: 0.3 + 0.55 * glow,
              background: `radial-gradient(circle 150px at ${DIAL.x}px ${DIAL.y}px, rgba(170,185,255,.34), rgba(150,140,255,.12) 62%, transparent 100%)`,
            }}
          />
        }
      />
      <Scrim side="left" reach={50} amt={0.8} />
      <div style={{ position: "absolute", left: 130, top: 0, bottom: 0, display: "flex", flexDirection: "column", justifyContent: "center", gap: 22 }}>
        <Slam text="后台自动记录" at={L1} size={110} gradient />
        <Slam text="不用点开始" at={L2} size={110} />
        <Slam text="不用点暂停" at={L3} size={110} />
      </div>
    </AbsoluteFill>
  );
};

// ═════════ 镜头三：特别关注表，三列点亮（循环 4 前半） ═════════

// 「今日窗口 / 今日后台 / 今日专注」三列：表头 + 四行（页面 px，从截图量的）
const COL_Y = 120;
const COL_H = 230;
const COLS = [
  { x: 468, w: 78, rgb: "111,180,255", color: BLUE, word: "窗口", at: H(3, 0) },
  { x: 624, w: 78, rgb: "154,140,255", color: VIOLET, word: "后台", at: H(3, 1) },
  { x: 764, w: 93, rgb: "240,122,184", color: PINK, word: "专注", at: H(3, 1.5) },
]; // 785 / 818 / 835：配乐后移一拍之后 0.5 拍没有鼓，三列落在 0、1、1.5 拍
const SPLIT_AT = H(3, 2); // 851

const ShotTable: React.FC<{ f: number }> = ({ f }) => {
  const u = (f - CUT_TABLE) / (CUT_SEARCH - CUT_TABLE);
  const cam: Cam = {
    cx: 566,
    cy: 242,
    zoom: lerp(2.24, 2.37, u),
    rotX: lerp(18, 15.5, u),
    rotY: lerp(-18, -12.5, u),
    rotZ: lerp(-2.4, -1.5, u),
    persp: 1300,
    ax: 960,
    ay: 432,
  };
  const together = hit(f, SPLIT_AT, 12);
  const size = 112;
  return (
    <AbsoluteFill style={{ background: "#07070a" }}>
      <Aurora intensity={0.5} focus={{ x: 960, y: 500 }} base="#07070a" />
      <Glass
        src={TEX.soft}
        cam={cam}
        rim={0.2}
        shade={0.46}
        focus={{ x: 560, y: 236, rx: 760, ry: 224, blur: 7, amt: 1, dim: 0.5 }}
        lights={COLS.map((c) => {
          const on = seg(f, c.at - 2, c.at, linear); // 鼓点那一帧已经全亮
          if (on <= 0) return null;
          const pop = Math.max(hit(f, c.at, 10), together * 0.8);
          return (
            <div key={c.word}>
              {/* 点亮 = 把这一列没压暗的原图放回来，再罩一层同色的光 */}
              <Cut src={TEX.soft} sx={c.x} sy={COL_Y} w={c.w} h={COL_H} radius={9} style={{ opacity: on }} />
              <div
                style={{
                  position: "absolute",
                  left: c.x,
                  top: COL_Y,
                  width: c.w,
                  height: COL_H,
                  borderRadius: 9,
                  boxSizing: "border-box",
                  mixBlendMode: "screen",
                  opacity: on,
                  border: `1px solid rgba(${c.rgb},${0.34 + 0.5 * pop})`,
                  background: `linear-gradient(to bottom, rgba(${c.rgb},${0.3 + 0.36 * pop}), rgba(${c.rgb},${0.09 + 0.2 * pop}) 34%, rgba(${c.rgb},${0.04 + 0.12 * pop}))`,
                  boxShadow: `0 0 ${26 + 30 * pop}px rgba(${c.rgb},${0.26 + 0.4 * pop})`,
                }}
              />
            </div>
          );
        })}
      />
      <Scrim side="bottom" reach={46} />
      <div style={{ position: "absolute", left: 0, right: 0, bottom: 112, display: "flex", justifyContent: "center", alignItems: "baseline" }}>
        {COLS.map((c, i) => (
          <div key={c.word} style={{ display: "flex", alignItems: "baseline" }}>
            {i > 0 ? <Slam text=" · " at={c.at} size={size} color="rgba(241,243,247,.42)" /> : null}
            <Slam text={c.word} at={c.at} size={size} color={c.color} />
          </div>
        ))}
        <Slam text="分开统计" at={SPLIT_AT} size={size} style={{ marginLeft: 72 }} />
      </div>
    </AbsoluteFill>
  );
};

// ═════════ 镜头四：搜索 wx（循环 4 后半，第 3 拍硬切进来） ═════════
// 四张真实状态截图：没点 → 点了搜索框 → 输入 w → 输入 wx。收敛的做法沿用第一版 S05Search：
// 消失的行按阅读序错峰淡出下沉，留下的行滑到新状态截图里的真实槽位。时间压进一拍以内。

const FOCUS_AT = H(3, 4.75); // 941 点进搜索框（切分的那一下，紧接着 949 按 w）
const W_KEY = H(3, 5); // 949
const X_KEY = H(3, 6); // 982
const CONFIRM = H(3, 7); // 1015
const DELAY = 3; // 字出现到列表开始动
const LEAVE = 9;
const LEAVE_GAP = 1;
const SLIDE = 18;
const STAY_GAP = 1.5;

const SOFT = layout["software-dark"];
const SEARCH = SOFT.search;
const ROW_H = SOFT.discoveredRows[0].h;
const slotY = (i: number) => SOFT.discoveredRows[0].y + i * ROW_H;
const PANEL = SOFT.discovered;
// 列表可视区：面板描边以内，底边圆角；最下面 16px 是应用自己的渐隐（从截图量的）
const LIST = { x: PANEL.x + 1, y: 592, w: PANEL.w - 2, h: PANEL.y + PANEL.h - 1 - 592 };
const FADE_FROM = 859.6 - LIST.y;
const FADE_TO = 875.8 - LIST.y;
// 换状态时只换面板这一块
const STATE = { x: 690, y: 540, w: 728, h: 340 };
const rowTop = (y: number) => y - LIST.y;
const LAP = 0.5; // 行的裁片向上多带 0.5px，相邻两片之间不露缝
const BLEND = "linear-gradient(to bottom, transparent, #000)";
const SLIDE_EASE = Easing.bezier(0.3, 0, 0.15, 1);

/** 把截图里 sy 处 1px 高的一条拉伸成 h 高（取面板空白处的底色用）。 */
const Strip: React.FC<{ src: string; sx: number; sy: number; w: number; h: number; x: number; y: number; style?: CSSProperties }> = ({
  src,
  sx,
  sy,
  w,
  h,
  x,
  y,
  style,
}) => (
  <div style={{ position: "absolute", left: x, top: y, width: w, height: h, overflow: "hidden", ...style }}>
    <Img
      src={staticFile(src)}
      style={{ position: "absolute", left: -sx, top: 0, width: PW, height: PH, maxWidth: "none", transformOrigin: "0 0", transform: `translateY(${-sy * h}px) scaleY(${h})` }}
    />
  </div>
);

/** 空列表的底色（列表可视区坐标系），全部取自 wx 那张截图。 */
const EmptyList: React.FC = () => (
  <>
    <Strip src={TEX.wx} sx={LIST.x} sy={596.4} w={LIST.w} h={slotY(2) - 599.5} x={0} y={rowTop(599.5)} />
    <Strip src={TEX.wx} sx={LIST.x} sy={695.4} w={LIST.w} h={slotY(2) - 599.5} x={0} y={rowTop(599.5)} style={{ maskImage: BLEND, WebkitMaskImage: BLEND }} />
    <Cut src={TEX.wx} sx={LIST.x} sy={slotY(2)} w={LIST.w} h={LIST.y + LIST.h - slotY(2)} x={0} y={rowTop(slotY(2))} />
  </>
);

type Stay = { from: number; to: number; oldH?: number; lift?: boolean };
type Filter = { key: number; from: string; to: string; leave: number[]; stay: Stay[] };
// 槽位编号 = 该状态截图里的第几行
const FILTERS: Filter[] = [
  {
    // 6 行 → 3 行：Excel、VS Code、Chrome 消失；Terminal、网易云音乐、微信上移
    key: W_KEY,
    from: TEX.focus,
    to: TEX.w,
    leave: [0, 2, 3],
    // 微信那行在旧状态里被面板底边渐隐掉一半，旧图只取没渐隐的上面一截
    stay: [{ from: 1, to: 0 }, { from: 4, to: 1 }, { from: 5, to: 2, oldH: 859.5 - slotY(5) }],
  },
  {
    // 3 行 → 2 行：网易云音乐消失；微信升到第一行，Terminal 让到第二行
    key: X_KEY,
    from: TEX.w,
    to: TEX.wx,
    leave: [1],
    stay: [{ from: 0, to: 1 }, { from: 2, to: 0, lift: true }],
  },
];

const FilterLayer: React.FC<{ flt: Filter; f: number }> = ({ flt, f }) => {
  const start = flt.key + DELAY;
  const end = start + (flt.stay.length - 1) * STAY_GAP + SLIDE;
  if (f < flt.key || f >= end) return null;
  const clip: CSSProperties = { position: "absolute", left: LIST.x, top: LIST.y, width: LIST.w, height: LIST.h, overflow: "hidden", borderRadius: "0 0 15px 15px" };
  if (f < start) {
    return (
      <div style={clip}>
        <Cut src={flt.from} sx={LIST.x} sy={LIST.y} w={LIST.w} h={LIST.h} x={0} y={0} />
      </div>
    );
  }
  const fade = `linear-gradient(to bottom, #000 ${FADE_FROM}px, transparent ${FADE_TO}px)`;
  return (
    <div style={clip}>
      <EmptyList />
      <div style={{ position: "absolute", inset: 0, maskImage: fade, WebkitMaskImage: fade }}>
        {flt.leave.map((slot, rank) => {
          const cue = start + rank * LEAVE_GAP;
          if (f >= cue + LEAVE) return null;
          const o = interpolate(f, [cue, cue + LEAVE], [0, 1], { ...clamp, easing: Easing.inOut(Easing.quad) });
          return (
            <Cut
              key={`leave-${slot}`}
              src={flt.from}
              sx={LIST.x}
              sy={slotY(slot) - LAP}
              w={LIST.w}
              h={ROW_H + LAP}
              x={0}
              y={rowTop(slotY(slot)) - LAP}
              style={{ opacity: 1 - o, transform: `translateY(${8 * o}px) scale(${1 - 0.015 * o})` }}
            />
          );
        })}
        {flt.stay.map((s, i) => {
          const p = interpolate(f, [start + i * STAY_GAP, start + i * STAY_GAP + SLIDE], [0, 1], { ...clamp, easing: SLIDE_EASE });
          const y = lerp(slotY(s.from), slotY(s.to), p);
          const float = s.lift ? Math.sin(p * Math.PI) : 0;
          return (
            <div
              key={`stay-${s.from}`}
              style={{
                position: "absolute",
                left: 0,
                top: rowTop(y) - LAP,
                width: LIST.w,
                height: ROW_H + LAP,
                zIndex: s.lift ? 2 : 1,
                isolation: "isolate",
                transform: `scale(${1 + 0.02 * float})`,
                boxShadow: s.lift
                  ? `0 ${1 + 2 * float}px ${2 + 4 * float}px rgba(0,0,0,${0.3 * float}), 0 ${4 + 14 * float}px ${12 + 26 * float}px -${4 + 6 * float}px rgba(0,0,0,${0.6 * float})`
                  : undefined,
              }}
            >
              <Cut src={flt.to} sx={LIST.x} sy={slotY(s.to) - LAP} w={LIST.w} h={ROW_H + LAP} x={0} y={0} />
              {/* 面板底色越往下越亮：把所在位置的真实底色用 lighten 叠回新图上 */}
              {p < 1 ? (
                <div style={{ position: "absolute", inset: 0, overflow: "hidden", mixBlendMode: "lighten", opacity: 1 - p }}>
                  <div style={{ position: "absolute", left: 0, top: LAP - rowTop(y), width: LIST.w, height: LIST.h }}>
                    <EmptyList />
                  </div>
                </div>
              ) : null}
              {p < 1 ? <Cut src={flt.from} sx={LIST.x} sy={slotY(s.from) - LAP} w={LIST.w} h={(s.oldH ?? ROW_H) + LAP} x={0} y={0} style={{ opacity: 1 - p }} /> : null}
            </div>
          );
        })}
      </div>
    </div>
  );
};

// 输入光标：字的右边 1px。截图里量的：空输入框的字从 x=745 起，w 到 755.3，wx 到 763
const caretX = (f: number) => (f < W_KEY ? 744.3 : f < X_KEY ? 756.6 : 764.3);

/** 字幕里会在按键那一拍亮起来的字：on 帧已经换成渐变色、最大，之后收回。 */
const Lit: React.FC<{ text: string; at: number; on: number; size: number; from: number; to: number }> = ({ text, at, on, size, from, to }) => {
  const f = useCurrentFrame();
  const chars = Array.from(text);
  const k = seg(f, on - 2, on, linear);
  const pop = hit(f, on, 8);
  return (
    <div style={{ position: "relative" }}>
      <div style={{ opacity: 1 - k }}>
        <Slam text={text} at={at} size={size} />
      </div>
      {k > 0 ? (
        <div
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            fontFamily: FONT.ui,
            fontSize: size,
            fontWeight: 600,
            lineHeight: 1.12,
            whiteSpace: "pre",
            letterSpacing: "0.01em",
            opacity: k,
            transform: `scale(${1 + 0.18 * pop})`,
            transformOrigin: "50% 62%",
            filter: pop > 0.02 ? `brightness(${1 + 0.45 * pop})` : undefined,
            textShadow: `0 4px 44px rgba(0,0,0,.6), 0 0 ${pop * size * 0.4}px rgba(200,215,255,${0.7 * pop})`,
          }}
        >
          {chars.map((ch, i) => (
            <span key={i} style={{ color: gradientColor(lerp(from, to, chars.length > 1 ? i / (chars.length - 1) : 0.5)) }}>
              {ch}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
};

const ShotSearch: React.FC<{ f: number }> = ({ f }) => {
  const u = (f - CUT_SEARCH) / (END - CUT_SEARCH);
  const zoom = lerp(3.22, 3.4, u);
  const cam: Cam = {
    cx: 800,
    cy: 645,
    zoom,
    rotX: lerp(9, 7, u),
    rotY: lerp(14, 10, u),
    rotZ: lerp(1.8, 1.0, u),
    persp: 1300,
    ax: 112 + (800 - 704) * zoom, // 面板的左边缘钉在屏幕左侧，字在右半边
    ay: 584,
  };
  const focusIn = seg(f, FOCUS_AT - 2, FOCUS_AT, linear); // 941 帧描边已经全亮
  const caretOn = f >= FOCUS_AT; // 一小节里不闪，常亮
  const confirm = interpolate(f, [CONFIRM - 2, CONFIRM, END], [0, 1, 0.8], clamp);
  const confirmPop = hit(f, CONFIRM, 8);
  const key = Math.max(0.8 * hit(f, FOCUS_AT, 8), hit(f, W_KEY, 9), hit(f, X_KEY, 9));
  const size = 106;
  const at = CUT_SEARCH;
  return (
    <AbsoluteFill style={{ background: "#07070a" }}>
      <Aurora intensity={0.5} focus={{ x: 700, y: 520 }} base="#07070a" />
      <Glass
        src={TEX.soft}
        cam={cam}
        rim={0.2}
        focus={{ x: 800, y: 632, rx: 330, ry: 216, blur: 6.5, amt: 1, dim: 0.6 }}
        overlay={
          <>
            {f >= FOCUS_AT - 2 && f < W_KEY + 1 ? <Cut src={TEX.focus} sx={STATE.x} sy={STATE.y} w={STATE.w} h={STATE.h} style={{ opacity: focusIn }} /> : null}
            {f >= W_KEY && f < X_KEY + 1 ? <Cut src={TEX.w} sx={STATE.x} sy={STATE.y} w={STATE.w} h={STATE.h} /> : null}
            {f >= X_KEY ? <Cut src={TEX.wx} sx={STATE.x} sy={STATE.y} w={STATE.w} h={STATE.h} /> : null}
            {FILTERS.map((flt) => (
              <FilterLayer key={flt.key} flt={flt} f={f} />
            ))}
            {/* 微信到了第一行：行内一圈描边确认 */}
            {confirm > 0.001 ? (
              <div
                style={{
                  position: "absolute",
                  left: PANEL.x + 5,
                  top: slotY(0) + 3.5,
                  width: PANEL.w - 10,
                  height: ROW_H - 6,
                  borderRadius: 9,
                  boxSizing: "border-box",
                  border: `1.2px solid rgba(${90 + 120 * confirmPop},${169 + 60 * confirmPop},255,${0.9 * confirm})`,
                  background: `rgba(90,169,255,${(0.08 + 0.16 * confirmPop) * confirm})`,
                  boxShadow: `inset 0 0 ${12 + 14 * confirmPop}px rgba(90,169,255,${(0.24 + 0.4 * confirmPop) * confirm})`,
                }}
              />
            ) : null}
            {caretOn ? (
              <div
                style={{
                  position: "absolute",
                  left: caretX(f),
                  top: SEARCH.y + SEARCH.h / 2 - 8,
                  width: 1.2,
                  height: 16,
                  borderRadius: 0.6,
                  background: C.ink,
                  opacity: Math.min(1, focusIn * 1.5),
                }}
              />
            ) : null}
          </>
        }
        lights={
          // 每按一下，输入框的描边亮一下
          key > 0.01 ? (
            <div
              style={{
                position: "absolute",
                left: SEARCH.x - 2,
                top: SEARCH.y - 2,
                width: SEARCH.w + 4,
                height: SEARCH.h + 4,
                borderRadius: 11,
                boxSizing: "border-box",
                mixBlendMode: "screen",
                border: `1.5px solid rgba(120,185,255,${0.8 * key})`,
                boxShadow: `0 0 ${18 * key}px rgba(90,169,255,${0.55 * key}), inset 0 0 ${14 * key}px rgba(90,169,255,${0.3 * key})`,
              }}
            />
          ) : null
        }
      />
      <Scrim side="right" reach={60} />
      <div style={{ position: "absolute", right: 140, top: 0, bottom: 0, display: "flex", flexDirection: "column", justifyContent: "center", alignItems: "flex-end", gap: 14, transform: "translateY(92px)" }}>
        <div style={{ display: "flex", alignItems: "baseline" }}>
          <Slam text="输入 " at={at} size={size} />
          <Lit text="w" at={at} on={W_KEY} size={size} from={0} to={0} />
          <Lit text="x" at={at} on={X_KEY} size={size} from={0.4} to={0.4} />
          <Slam text="，" at={at} size={size} />
        </div>
        <div style={{ display: "flex", alignItems: "baseline" }}>
          <Slam text="就能找到" at={at} size={size} />
          <Lit text="微信" at={at} on={CONFIRM} size={size} from={0.55} to={1} />
        </div>
      </div>
    </AbsoluteFill>
  );
};

export const A2DropA: React.FC = () => {
  const f = useCurrentFrame();
  if (f < CUT_DIAL) return <ShotOverview f={f} />;
  if (f < CUT_TABLE) return <ShotDial f={f} />;
  if (f < CUT_SEARCH) return <ShotTable f={f} />;
  return <ShotSearch f={f} />;
};
