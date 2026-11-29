// 2.5D 页面相机，改自 video-shotcraft 的 assets/lib/PageCam.tsx。
// 改动：页面是 1440×900 的应用窗口（圆角 + 描边 + 投影）浮在光晕舞台上；关键帧用逻辑帧 t；
// 对准点落在屏幕 (960, centerY)，centerY 默认 470，给底部字幕留位置。
import type { CSSProperties, ReactNode } from "react";
import { AbsoluteFill, Img, interpolate, staticFile } from "remotion";
import { C, WINDOW_SHADOW } from "./theme";
import { EASE, lerp, useT } from "./time";

export const PAGE_W = 1440;
export const PAGE_H = 900;

export type CamKey = {
  t: number; // 逻辑帧
  cx: number; // 对准点，页面 CSS px
  cy: number;
  zoom: number; // 1 = 页面 1 CSS px 对应成片 1 px
  rotX?: number;
  rotY?: number;
  rotZ?: number;
  persp?: number;
};

export type CamState = Required<Omit<CamKey, "t">>;

/** 关键帧插值。相邻两个关键帧之间走同一条缓动（x/y/zoom 共用一个进度）。 */
export const camAt = (keys: CamKey[], t: number, ease: (v: number) => number = EASE.smooth): CamState => {
  let a = keys[0];
  let b = keys[keys.length - 1];
  if (t <= keys[0].t) b = a;
  else if (t >= b.t) a = b;
  else {
    for (let i = 0; i < keys.length - 1; i++) {
      if (t >= keys[i].t && t <= keys[i + 1].t) {
        a = keys[i];
        b = keys[i + 1];
        break;
      }
    }
  }
  const p =
    a.t === b.t ? 1 : interpolate(t, [a.t, b.t], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: ease });
  return {
    cx: lerp(a.cx, b.cx, p),
    cy: lerp(a.cy, b.cy, p),
    zoom: lerp(a.zoom, b.zoom, p),
    rotX: lerp(a.rotX ?? 0, b.rotX ?? 0, p),
    rotY: lerp(a.rotY ?? 0, b.rotY ?? 0, p),
    rotZ: lerp(a.rotZ ?? 0, b.rotZ ?? 0, p),
    persp: lerp(a.persp ?? 1400, b.persp ?? 1400, p),
  };
};

/** 页面坐标 → 屏幕坐标（平面模式）。画屏幕空间的光标、涟漪时用。 */
export const pageToScreen = (cam: { cx: number; cy: number; zoom: number }, x: number, y: number, centerY = 470) => ({
  x: 960 + (x - cam.cx) * cam.zoom,
  y: centerY + (y - cam.cy) * cam.zoom,
});

export const PageCam: React.FC<{
  src: string; // public/ 下的整页截图，例如 "textures/overview-dark.png"
  keys?: CamKey[];
  cam?: CamState | { cx: number; cy: number; zoom: number }; // 直接给相机状态（自己算好时用），优先于 keys
  t?: number; // 逻辑帧，默认取当前镜头的 useT()
  ease?: (v: number) => number;
  centerY?: number;
  radius?: number; // 窗口圆角，页面 CSS px
  window?: boolean; // 画窗口描边和投影
  layers?: ReactNode; // 叠在底图上、被窗口圆角裁掉的层（换图、压暗、扫场）
  children?: ReactNode; // 页面坐标系里的覆盖层，不裁切（飞入的行可以越出窗口）
  pageStyle?: CSSProperties;
}> = ({ src, keys, cam: camProp, t: tProp, ease, centerY = 470, radius = 22, window = true, layers, children, pageStyle }) => {
  const own = useT();
  const t = tProp ?? own;
  const cam = { rotX: 0, rotY: 0, rotZ: 0, persp: 1400, ...(camProp ?? camAt(keys ?? [{ t: 0, cx: 720, cy: 450, zoom: 1 }], t, ease)) };
  const has3D =
    cam.rotX !== 0 || cam.rotY !== 0 || cam.rotZ !== 0 || (keys ?? []).some((k) => k.rotX !== undefined || k.rotY !== undefined || k.rotZ !== undefined);

  const page = (
    <>
      <div
        style={{
          position: "absolute",
          inset: 0,
          borderRadius: radius,
          overflow: "hidden",
          background: C.base,
          boxShadow: window ? WINDOW_SHADOW : undefined,
        }}
      >
        <Img src={staticFile(src)} style={{ position: "absolute", left: 0, top: 0, width: PAGE_W, height: PAGE_H }} />
        {layers}
      </div>
      {children}
    </>
  );

  if (!has3D) {
    return (
      <AbsoluteFill style={{ overflow: "hidden" }}>
        <div
          style={{
            position: "absolute",
            width: PAGE_W,
            height: PAGE_H,
            transform: `translate(${960 - cam.cx * cam.zoom}px, ${centerY - cam.cy * cam.zoom}px) scale(${cam.zoom})`,
            transformOrigin: "0 0",
            ...pageStyle,
          }}
        >
          {page}
        </div>
      </AbsoluteFill>
    );
  }

  // 3D：放大走 CSS zoom（布局级），不走 transform scale，透视下文字才不糊（审美准则 Q2）。
  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      <div style={{ position: "absolute", inset: 0, perspective: `${cam.persp * cam.zoom}px`, perspectiveOrigin: `960px ${centerY}px` }}>
        <div
          style={{
            position: "absolute",
            width: PAGE_W,
            height: PAGE_H,
            zoom: cam.zoom,
            transform: `translate(${960 / cam.zoom - cam.cx}px, ${centerY / cam.zoom - cam.cy}px) rotateY(${cam.rotY}deg) rotateX(${cam.rotX}deg) rotateZ(${cam.rotZ}deg)`,
            transformOrigin: `${cam.cx}px ${cam.cy}px`,
            transformStyle: "preserve-3d",
            ...pageStyle,
          }}
        >
          {page}
        </div>
      </div>
    </AbsoluteFill>
  );
};
