// 动效工作台的接入清单：把成片拆成可以单独挪动的片段（五幕 / 音效 / 配乐）。
// video-shotcraft 的工作台（node workbench/scripts/open.mjs <本目录>）读这个 WORKBENCH。
// 所有时间都从 timeline.ts、Main.tsx、sfx.ts 导入，没有第二份时间表。
// 幕内的动作和节拍是对着配乐逐帧排的，不开放参数，只能整段挪动、裁切、变速。
import { createElement, type FC } from "react";
import { ACT_LIST, BGM_SRC, BGM_VOLUME, Main } from "./Main";
import { useFonts } from "./lib/fonts";
import { SFX } from "./sfx";
import { ACTS, FPS, HEIGHT, TOTAL, WIDTH } from "./timeline";

/** 单幕上轨时自己加载字体（主合成里是外层加载的）。 */
const withFonts = (Act: FC, name: string): FC => {
  const Unit: FC = () => {
    useFonts();
    return createElement(Act);
  };
  Unit.displayName = name;
  return Unit;
};

export const WORKBENCH = {
  name: "全局软件计时器 · B 站宣传片",
  fps: FPS,
  width: WIDTH,
  height: HEIGHT,
  total: TOTAL,
  background: "#09090c",
  shots: ACT_LIST.map(({ id, label, component }) => ({
    id,
    label,
    from: ACTS[id].from,
    duration: ACTS[id].to - ACTS[id].from,
    component: withFonts(component, `act-${id}`),
  })),
  transitions: [],
  captions: [],
  overlays: [],
  sfx: SFX.map((s) => ({ from: s.from, duration: s.durationInFrames, src: s.src, volume: s.volume })),
  bgm: [{ from: 0, duration: TOTAL, src: BGM_SRC, volume: BGM_VOLUME }],
  original: Main,
};
