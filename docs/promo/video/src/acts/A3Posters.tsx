// 高潮 B · 循环 3（幕内 524–785）：海报。
// 5 张真实导出的海报（1080×1440）立在黑场里，排成一圈转台，一个循环正好转一整圈：
// 循环起点主角（11 月 28 日的每日海报）正对镜头冲出来；第 2、4 拍各转过两张，落在成就浅色、每日浅色上；
// 第 6 拍再转一张，主角回到正面定住。每一步都在前一拍出发、带着速度在这一拍到位，之后一点回弹。
// 卡片是实物：有圆角和边缘高光，离镜头远的虚、暗，脚下有一截倒影。卡面上不加任何字。
import { Fragment } from "react";
import { AbsoluteFill, Img, staticFile, useCurrentFrame } from "remotion";
import { Aurora } from "../lib/Aurora";
import { Vignette } from "../lib/surfaces";
import { E, hit, lerp, loopStart, ramp, Slam, Streak, type Part } from "./A3Kit";

export const POSTER_FROM = loopStart(2);
/** 本循环第 pos 拍的鼓点（段内帧）。 */
const at = (pos: number) => hit(2, pos);
const END = 261;
/** 鼓点那一帧为 1，之后指数落下。 */
const decay = (f: number, t: number, tau: number) => (f >= t ? Math.exp(-(f - t) / tau) : 0);

// 转台上的次序（转的方向是下标递增的那张转到正面）。主角右边是深色的 11-26，左边那张在字后面、会被压暗。
const RING = [
  "textures/poster-achievement-dark.png",
  "textures/poster-daily-light.png", // 第 4 拍落在正面
  "textures/poster-daily-dark.png", // 主角：循环起点、第 6 拍
  "textures/poster-daily-dark-1126.png",
  "textures/poster-achievement-light.png", // 第 2 拍落在正面
];
const N = RING.length;
const HERO = 2;
const FIRST = HERO; // 切进来时正对镜头的就是主角
const SLOT = 360 / N;

const CW = 560;
const CH = (CW * 1440) / 1080;
const CORNER = 26;
const R = 640; // 转台半径
const CX = 1372;
const CY = 498;
const PERSP = 1800;

// 转台的三步：前一拍出发，这一拍到位。d 是这一步转过几张。
const STEPS = [
  { dep: at(1), land: at(2), d: 2 },
  { dep: at(3), land: at(4), d: 2 },
  { dep: at(5), land: at(6), d: 1 },
];
const LANDS = [0, ...STEPS.map((s) => s.land)]; // 0 / 65 / 131 / 196：正面那张提亮一下的帧
const TAU = 4.5;
/** 转台位置（单位：张）。到位那一帧还带着速度（E.whip 末端斜率 0.3），之后冲过去一点再回来，速度连续。 */
const ringPos = (f: number) => {
  let p = 0;
  for (const s of STEPS) {
    if (f <= s.dep) break;
    if (f < s.land) {
      p += s.d * E.whip((f - s.dep) / (s.land - s.dep));
      break;
    }
    const v = (0.3 * s.d) / (s.land - s.dep);
    const t = f - s.land;
    p += s.d + v * t * Math.exp(-t / TAU);
  }
  return p;
};

const TEXT: Part[][] = [[{ t: "某一天的屏幕时间，" }], [{ t: "存成一张" }, { t: "竖版海报", g: true }]];
const SIZE = 92;

export const A3Posters: React.FC = () => {
  const f = useCurrentFrame();
  const p = ringPos(f);
  const land = at(6);
  const settle = ramp(f, 0, land, E.sine); // 机位从俯斜慢慢摆正，主角回到正面时摆正
  const hold = ramp(f, land, END, E.out);
  const tilt = lerp(7, 0, settle);
  const roll = lerp(-2.5, 0, settle);
  const orbit = lerp(-9, -3, settle) + 3 * hold;
  // 切进来那一帧主角最靠前，20 帧内退回原位；最后定住时再慢慢推近
  const push = 80 * (1 - ramp(f, 0, 20, E.out)) + lerp(-40, 0, settle) + 60 * ramp(f, land, END, E.lin);
  const heroUp = Math.max(1 - ramp(f, at(1), at(1) + 14, E.inOut), ramp(f, land - 8, land, E.out));
  const landFlash = Math.max(...LANDS.map((t) => decay(f, t, 8)));
  const heroStreak = f < at(3) ? ramp(f, 2, 52, E.sine) : ramp(f, land + 2, land + 56, E.sine);
  const camT = `translateZ(${push.toFixed(2)}px) rotateX(${tilt.toFixed(3)}deg) rotateZ(${roll.toFixed(3)}deg) rotateY(${orbit.toFixed(3)}deg)`;

  return (
    <AbsoluteFill style={{ background: "#09090c" }}>
      <Aurora intensity={0.34} focus={{ x: CX, y: 470 }} />
      {/* 地面上一摊很淡的光，托住主角 */}
      <div
        style={{
          position: "absolute",
          left: CX - 620,
          top: 800,
          width: 1240,
          height: 300,
          background: "radial-gradient(ellipse at 50% 40%, rgba(130,140,255,.16), transparent 68%)",
        }}
      />
      {/* 每张卡各自带着完整的机位变换，叠放次序按离镜头的远近自己排（不靠浏览器的 3D 排序，侧对镜头的卡会排错） */}
      <AbsoluteFill style={{ perspective: PERSP, perspectiveOrigin: `${CX}px ${CY - 20}px` }}>
        {RING.map((src, i) => {
          let th = ((((i - FIRST - p) * SLOT) % 360) + 540) % 360 - 180; // −180…180，0 是正面
          if (Object.is(th, -0)) th = 0;
          const rad = (th * Math.PI) / 180;
          const depth = (1 - Math.cos(rad)) / 2; // 0 正面，1 正背后
          const isHero = i === HERO;
          const x = R * Math.sin(rad);
          const z = R * (Math.cos(rad) - 1) + (isHero ? 46 * heroUp : -70 * heroUp * Math.min(1, depth * 3));
          const rot = th * 0.5;
          // 转到背面、或者快要侧对镜头时淡掉
          const fade = Math.min(1, Math.max(0, (168 - Math.abs(th)) / 22)) * Math.min(1, Math.max(0, (82 - Math.abs(rot + orbit)) / 10));
          if (fade <= 0) return null;
          const oRad = (orbit * Math.PI) / 180;
          const zCam = -x * Math.sin(oRad) + z * Math.cos(oRad);
          // 光从右前方来：转到左边（字的那一侧）的卡更快暗下去
          const shade = th < 0 ? 1 - 0.72 * Math.min(1, -th / 56) : 1;
          const front = Math.max(0, 1 - depth * 40); // 只有正对镜头的那张吃到落位的一下提亮
          const bright = Math.max(0.08, (1 - 0.74 * Math.min(1, depth * 1.7) - (isHero ? 0 : 0.1 * heroUp)) * shade) + 0.12 * landFlash * front;
          const blur = 11 * Math.min(1, depth * 1.5);
          const place = `${camT} translate3d(${x.toFixed(2)}px, 0px, ${z.toFixed(2)}px) rotateY(${rot.toFixed(3)}deg)`;
          const card = { position: "absolute", left: CX - CW / 2, top: CY - CH / 2, width: CW, height: CH, borderRadius: CORNER, overflow: "hidden" } as const;
          return (
            <Fragment key={src}>
              {/* 倒影 */}
              <div
                style={{
                  ...card,
                  zIndex: 100 + Math.round(zCam / 10),
                  transform: `${place} translateY(${CH + 12}px) scaleY(-1)`,
                  opacity: fade * 0.5,
                  filter: `brightness(${bright.toFixed(3)}) blur(${(3 + blur).toFixed(2)}px)`,
                  maskImage: "linear-gradient(to top, rgba(0,0,0,.6), transparent 30%)",
                  WebkitMaskImage: "linear-gradient(to top, rgba(0,0,0,.6), transparent 30%)",
                }}
              >
                <Img src={staticFile(src)} style={{ position: "absolute", inset: 0, width: CW, height: CH }} />
              </div>
              <div
                style={{
                  ...card,
                  zIndex: 1000 + Math.round(zCam / 10),
                  transform: place,
                  opacity: fade,
                  filter: `brightness(${bright.toFixed(3)})${blur > 0.2 ? ` blur(${blur.toFixed(2)}px)` : ""}`,
                  boxShadow: "0 50px 90px rgba(0,0,0,.6), 0 8px 20px rgba(0,0,0,.45)",
                }}
              >
                <Img src={staticFile(src)} style={{ position: "absolute", inset: 0, width: CW, height: CH }} />
                {isHero ? <Streak p={heroStreak} strength={0.3} /> : null}
                <div
                  style={{
                    position: "absolute",
                    inset: 0,
                    borderRadius: CORNER,
                    background: "linear-gradient(135deg, rgba(255,255,255,.07), transparent 34%)",
                    boxShadow: "inset 0 1.5px 0 rgba(255,255,255,.34), inset 0 0 0 1.5px rgba(255,255,255,.13)",
                  }}
                />
              </div>
            </Fragment>
          );
        })}
      </AbsoluteFill>
      <Vignette opacity={0.7} />
      <AbsoluteFill style={{ background: "linear-gradient(to right, rgba(5,5,8,.95) 0%, rgba(5,5,8,.95) 38%, rgba(5,5,8,.62) 47%, transparent 55.5%)" }} />
      <div style={{ position: "absolute", left: 132, top: 392 }}>
        <Slam lines={TEXT} at={0} size={SIZE} gap={10} />
      </div>
    </AbsoluteFill>
  );
};
