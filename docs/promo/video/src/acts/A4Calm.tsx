// 第四幕 静场 + 间奏（片内小节 24–29，幕内 0–654 帧）。
//
// 时间表（幕内实际帧，60 fps；小节线 = round(barf(n))）
//   0        硬切全黑，「数据只存本机」跟着曲子最后一下重鼓（0–12 帧）到位：第 0 帧已经在，13 帧内收紧落定
//   14–128   配乐静音（实测）。字一动不动停到 106，106–128 退场
//   129–221  窗口从黑里显出来：退在远处、压暗，收在玻璃柜里，立在反光的台面上，全程缓慢转动（−40° → +28°）
//   131      小节 1：「不要账号」
//   262      小节 2：「没有遥测」，上一句上移一格并暗下去（246–282）
//   393      小节 3：「不读窗口标题」，前两句再上移一格（377–413）
//   500–522  三句一起退场
//   524      小节 4：「安装包不到」；557（第 2 拍）「10 MB」落下，10 用像素体 + 渐变；窗口同时再退远一些
//   654      硬切到下一幕
import { AbsoluteFill, Easing, Img, interpolate, staticFile, useCurrentFrame } from "remotion";
import { barf, bf } from "../lib/beat";
import { C, FONT } from "../lib/theme";
import { lerp } from "../lib/time";
import { Line } from "./A14Type";

const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;
const BLACK = "#030304";
const PAGE = "textures/overview-dark.png";

const B = (n: number) => Math.round(barf(n));
const B1 = B(1); // 131
const B4 = B(4); // 524
const END = B(5); // 655

// ---------------------------------------------------------------- 远处的窗口，收在玻璃柜里

const W = 640;
const H = (W * 900) / 1440; // 400
const CX = 1416;
const CY = 486;
const RADIUS = 10;
// 玻璃柜（和窗口同一个 3D 空间，柜子不转，窗口在里面转）
const BW = 744; // 宽
const BD = 470; // 进深
const TOP = -118; // 柜顶比窗口上沿高多少
const FLOOR = H + 8; // 台面
const BH = FLOOR - TOP;
const BX = -(BW - W) / 2;

const Vitrine: React.FC<{ frame: number }> = ({ frame }) => {
  const appear = interpolate(frame, [B1 - 2, B1 + 90], [0, 1], { ...clamp, easing: Easing.out(Easing.cubic) });
  if (appear <= 0) return null;
  const turnP = interpolate(frame, [B1 - 12, END], [0, 1], { ...clamp, easing: Easing.bezier(0.3, 0.1, 0.5, 0.95) });
  const turn = lerp(-40, 28, turnP);
  const away = interpolate(frame, [B4 - 14, END], [0, 1], { ...clamp, easing: Easing.bezier(0.3, 0, 0.3, 1) });
  const scale = lerp(1.05, 1, appear) * lerp(1, 0.8, away);
  const dim = lerp(1, 0.3, appear);
  // 掠光：每两小节在窗口上慢慢走一趟
  const sheen = (((frame - B1) / barf(2)) % 1 + 1) % 1;
  const sheenAt = -30 + sheen * 170;
  const sheenK = Math.sin(Math.PI * sheen) * appear;
  // 机位极慢地绕一点
  const orbit = lerp(-13, -9, turnP);

  const face = (
    <>
      <Img src={staticFile(PAGE)} style={{ position: "absolute", inset: 0, width: W, height: H }} />
      <div style={{ position: "absolute", inset: 0, background: `rgba(4,4,7,${dim})` }} />
    </>
  );

  return (
    <>
      {/* 柜顶打下来的一点光，只落在主体背后 */}
      <AbsoluteFill
        style={{
          opacity: appear,
          background: `radial-gradient(ellipse 560px 460px at ${CX}px ${CY - 60}px, rgba(104,128,255,.16), transparent 72%)`,
        }}
      />
      <div
        style={{
          position: "absolute",
          left: CX - W / 2,
          top: CY - H / 2,
          width: W,
          height: H,
          perspective: 2300,
          perspectiveOrigin: "50% 30%",
          transform: `translateY(${lerp(0, -20, away)}px) scale(${scale})`,
        }}
      >
        <div style={{ position: "absolute", inset: 0, transformStyle: "preserve-3d", transform: `rotateX(5deg) rotateY(${orbit}deg)` }}>
          {/* 台面：一圈光落在上面 */}
          <div
            style={{
              position: "absolute",
              left: BX,
              top: FLOOR - BD / 2,
              width: BW,
              height: BD,
              transform: "rotateX(90deg)",
              background: "radial-gradient(ellipse 46% 42% at 50% 50%, rgba(150,150,255,.20), transparent 100%)",
            }}
          />
          {/* 四根竖棱（上亮下暗），左右两面玻璃各带一点反光 */}
          {[
            [BX, -BD / 2, 0.55],
            [BX + BW, -BD / 2, 0.55],
            [BX, BD / 2, 1],
            [BX + BW, BD / 2, 1],
          ].map(([x, z, k], i) => (
            <div
              key={i}
              style={{
                position: "absolute",
                left: x - 1,
                top: TOP,
                width: 2,
                height: BH,
                transform: `translateZ(${z}px)`,
                background: `linear-gradient(to bottom, rgba(220,230,255,${0.34 * k * appear}), rgba(220,230,255,${0.12 * k * appear}) 55%, rgba(220,230,255,${0.03 * appear}))`,
              }}
            />
          ))}
          <div
            style={{
              position: "absolute",
              left: BX - BD / 2,
              top: TOP,
              width: BD,
              height: BH,
              transform: "rotateY(90deg)",
              background: "linear-gradient(100deg, rgba(210,222,255,.026), transparent 40%)",
            }}
          />
          <div
            style={{
              position: "absolute",
              left: BX + BW - BD / 2,
              top: TOP,
              width: BD,
              height: BH,
              transform: "rotateY(90deg)",
              background: "linear-gradient(260deg, rgba(210,222,255,.03), transparent 40%)",
            }}
          />
                    {/* 柜顶的四条棱：前后两条正对镜头，左右两条沿进深走（竖着放的窄条，斜看也不会细到断线） */}
          {[-BD / 2, BD / 2].map((z, i) => (
            <div
              key={`h${i}`}
              style={{
                position: "absolute",
                left: BX,
                top: TOP - 1,
                width: BW,
                height: 2,
                transform: `translateZ(${z}px)`,
                background: `rgba(220,230,255,${(i ? 0.32 : 0.15) * appear})`,
              }}
            />
          ))}
          {[BX, BX + BW].map((x, i) => (
            <div
              key={`d${i}`}
              style={{
                position: "absolute",
                left: x - BD / 2,
                top: TOP - 1,
                width: BD,
                height: 2,
                transform: "rotateY(90deg)",
                background: `linear-gradient(${i ? 90 : 270}deg, rgba(220,230,255,${0.32 * appear}), rgba(220,230,255,${0.15 * appear}))`,
              }}
            />
          ))}

          {/* 转动的窗口和它在台面上的倒影 */}
          <div style={{ position: "absolute", inset: 0, transformStyle: "preserve-3d", transform: `rotateY(${turn}deg)` }}>
            <div
              style={{
                position: "absolute",
                left: 0,
                top: FLOOR + (FLOOR - H),
                width: W,
                height: H,
                borderRadius: RADIUS,
                overflow: "hidden",
                transform: "scaleY(-1)",
                opacity: 0.55,
                filter: "blur(1.4px)",
                maskImage: "linear-gradient(to top, rgba(0,0,0,.8), transparent 50%)",
                WebkitMaskImage: "linear-gradient(to top, rgba(0,0,0,.8), transparent 50%)",
              }}
            >
              {face}
            </div>
            <div
              style={{
                position: "absolute",
                inset: 0,
                borderRadius: RADIUS,
                overflow: "hidden",
                background: C.base,
                boxShadow: `0 0 0 1px rgba(255,255,255,${0.16 * appear})`,
              }}
            >
              {face}
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  background: `linear-gradient(112deg, transparent ${sheenAt - 16}%, rgba(200,218,255,${0.07 * sheenK}) ${sheenAt - 8}%, rgba(236,243,255,${0.3 * sheenK}) ${sheenAt}%, rgba(200,218,255,${0.07 * sheenK}) ${sheenAt + 7}%, transparent ${sheenAt + 15}%)`,
                }}
              />
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  borderRadius: RADIUS,
                  boxShadow: `inset 0 1px 0 rgba(255,255,255,${0.3 * appear}), inset 0 0 0 1px rgba(255,255,255,${0.08 * appear})`,
                }}
              />
            </div>
          </div>

          {/* 前面那块玻璃：一道很淡的斜向反光 */}
          <div
            style={{
              position: "absolute",
              left: BX,
              top: TOP,
              width: BW,
              height: BH,
              transform: `translateZ(${BD / 2}px)`,
              background: `linear-gradient(118deg, transparent 6%, rgba(214,226,255,${0.075 * appear}) 15%, rgba(214,226,255,${0.02 * appear}) 27%, transparent 36%, transparent 72%, rgba(214,226,255,${0.04 * appear}) 83%, transparent 91%)`,
            }}
          />
        </div>
      </div>
    </>
  );
};

// ---------------------------------------------------------------- 字

const SIZE = 116;
const PITCH = 160;
const LEFT = 150;
const Y0 = 506; // 当前这一句的顶
const NOS = ["不要账号", "没有遥测", "不读窗口标题"];
const INK = "#f1f3f7";
const SHIFT = Easing.bezier(0.5, 0, 0.2, 1);

const Statements: React.FC<{ frame: number }> = ({ frame }) => (
  <>
    {NOS.map((text, i) => {
      // 后面每来一句，这一句上移一格、暗一档
      let up = 0;
      for (let j = i + 1; j < NOS.length; j++) up += interpolate(frame, [B(1 + j) - 16, B(1 + j) + 20], [0, 1], { ...clamp, easing: SHIFT });
      const opacity = up <= 1 ? lerp(1, 0.36, up) : lerp(0.36, 0.2, up - 1);
      return (
        <div key={i} style={{ position: "absolute", left: LEFT, top: Y0 - up * PITCH, opacity }}>
          <Line segs={text} at={B(1 + i)} out={B4 - 24} outDur={22} size={SIZE} stagger={4} dur={36} color={INK} />
        </div>
      );
    })}
    <div style={{ position: "absolute", left: LEFT, top: 300 }}>
      <Line segs="安装包不到" at={B4} size={SIZE} stagger={4} dur={36} color={INK} />
    </div>
    <div style={{ position: "absolute", left: LEFT - 16, top: 440 }}>
      <Line
        segs={[
          { text: "10", font: FONT.pixel, weight: 400, scale: 2.7, gradient: true, unit: true, tracking: 0 },
          { text: " MB", weight: 600 },
        ]}
        at={B4 + Math.round(bf(1))}
        size={SIZE}
        stagger={7}
        dur={34}
        rise={0.16}
        color={INK}
      />
    </div>
  </>
);

// ----------------------------------------------------------------

export const A4Calm: React.FC = () => {
  const frame = useCurrentFrame();
  // 上一幕最后那下重鼓落在这一幕第 0–12 帧：字跟着这一下到位，之后在静音里一动不动
  const land = interpolate(frame, [0, 13], [0, 1], { ...clamp, easing: Easing.bezier(0.16, 1, 0.3, 1) });
  return (
    <AbsoluteFill style={{ background: BLACK, color: C.ink, overflow: "hidden" }}>
      <Vitrine frame={frame} />
      {/* 静场：只有一行字 */}
      <AbsoluteFill style={{ display: "flex", alignItems: "center", justifyContent: "center", transform: `scale(${1 + 0.045 * (1 - land)})` }}>
        <Line segs="数据只存本机" at={-5} out={106} outDur={22} exit="through" size={184} stagger={0} dur={15} rise={0} soft={0.03} tracking={0.04} trackFrom={0.04} />
      </AbsoluteFill>
      {/* 左侧的字压在一片更深的黑上，和右边的主体分开 */}
      <AbsoluteFill style={{ background: "linear-gradient(90deg, rgba(3,3,4,.9) 0%, rgba(3,3,4,.9) 36%, transparent 49%)", opacity: frame >= B1 - 2 ? 1 : 0 }} />
      <Statements frame={frame} />
    </AbsoluteFill>
  );
};
