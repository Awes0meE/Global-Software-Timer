// 「一块玻璃」：把整页截图当成悬在黑场里的实物来拍。在 PageCam 的 3D 相机上加了三样东西：
//   sheen 掠过表面的一道光；dof 浅景深（离焦点远的一侧虚掉）；dim 整体压暗。
// 相机状态直接传 cam（cx/cy 对准点、zoom、rotX/rotY/rotZ、persp），自己按帧算。
import type { ReactNode } from "react";
import { Img, staticFile } from "remotion";
import { PAGE_H, PAGE_W, PageCam, type CamState } from "./PageCam";

export type SlabCam = { cx: number; cy: number; zoom: number; rotX?: number; rotY?: number; rotZ?: number; persp?: number };

export type Dof = {
  axis: "x" | "y"; // 景深沿页面的哪个方向变化
  focus: number; // 清晰处的页面坐标（px）
  range: number; // 清晰带的半宽（px），再往外逐渐虚
  blur: number; // 最虚处的模糊半径（页面 px）
};

export const Slab: React.FC<{
  src: string;
  cam: SlabCam;
  centerY?: number;
  radius?: number;
  sheen?: number; // 0–1：光带从左上扫到右下的进度；不给就没有
  sheenStrength?: number;
  dof?: Dof;
  dim?: number; // 0–1 压暗
  layers?: ReactNode; // 被窗口圆角裁掉的层（换图、局部压暗）
  children?: ReactNode; // 页面坐标系里的覆盖层，不裁切
}> = ({ src, cam, centerY = 540, radius = 22, sheen, sheenStrength = 0.4, dof, dim = 0, layers, children }) => {
  const full: CamState = { rotX: 0, rotY: 0, rotZ: 0, persp: 1400, ...cam };
  const dir = dof?.axis === "x" ? "to right" : "to bottom";
  const size = dof?.axis === "x" ? PAGE_W : PAGE_H;
  const pct = (v: number) => `${Math.max(0, Math.min(100, (v / size) * 100))}%`;
  const mask = dof
    ? `linear-gradient(${dir}, #000 0%, #000 ${pct(dof.focus - dof.range * 2.2)}, transparent ${pct(dof.focus - dof.range)}, transparent ${pct(dof.focus + dof.range)}, #000 ${pct(dof.focus + dof.range * 2.2)}, #000 100%)`
    : undefined;
  return (
    <PageCam
      src={src}
      cam={full}
      centerY={centerY}
      radius={radius}
      pageStyle={{ willChange: "transform" }}
      layers={
        <>
          {layers}
          {dof ? (
            <Img
              src={staticFile(src)}
              style={{
                position: "absolute",
                left: 0,
                top: 0,
                width: PAGE_W,
                height: PAGE_H,
                filter: `blur(${dof.blur}px)`,
                maskImage: mask,
                WebkitMaskImage: mask,
              }}
            />
          ) : null}
          {dim > 0 ? <div style={{ position: "absolute", inset: 0, background: `rgba(6,6,9,${dim})` }} /> : null}
          {sheen !== undefined ? (
            <div
              style={{
                position: "absolute",
                inset: 0,
                opacity: sheenStrength,
                mixBlendMode: "screen",
                background: `linear-gradient(112deg, transparent ${sheen * 140 - 30}%, rgba(200,218,255,.18) ${sheen * 140 - 24}%, rgba(235,242,255,.7) ${sheen * 140 - 20.5}%, rgba(200,218,255,.16) ${sheen * 140 - 17}%, transparent ${sheen * 140 - 10}%)`,
              }}
            />
          ) : null}
          {/* 玻璃边缘：上沿一行高光、整圈细描边 */}
          <div
            style={{
              position: "absolute",
              inset: 0,
              borderRadius: radius,
              boxShadow: "inset 0 1.5px 0 rgba(255,255,255,.22), inset 0 0 0 1.5px rgba(255,255,255,.10)",
              pointerEvents: "none",
            }}
          />
        </>
      }
    >
      {children}
    </PageCam>
  );
};

/** 从整页截图里裁一块（页面 CSS px），可以单独做 3D 运动。用 <Img>，Remotion 会等它加载完。 */
export const Crop: React.FC<{ src: string; box: { x: number; y: number; w: number; h: number }; radius?: number; style?: React.CSSProperties; children?: ReactNode }> = ({
  src,
  box,
  radius = 0,
  style,
  children,
}) => (
  <div style={{ position: "absolute", left: box.x, top: box.y, width: box.w, height: box.h, overflow: "hidden", borderRadius: radius, ...style }}>
    <Img src={staticFile(src)} style={{ position: "absolute", left: -box.x, top: -box.y, width: PAGE_W, height: PAGE_H, maxWidth: "none" }} />
    {children}
  </div>
);
