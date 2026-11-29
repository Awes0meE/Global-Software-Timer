import { useEffect, useState } from "react";
import { continueRender, delayRender, staticFile } from "remotion";

// 字体都在 GST 仓库里（SIL OFL 1.1），scripts/sync-assets.mjs 复制到 public/fonts/。
const FACES: [string, string, FontFaceDescriptors][] = [
  ["GST Pixel", "fonts/ark-pixel-12px-zh_hans.woff2", {}],
  ["GST Inter", "fonts/InterVariable-latin.woff2", { weight: "100 900" }],
  ["GST Noto Sans SC", "fonts/NotoSansSC-VF-gb2312.woff2", { weight: "100 900" }],
  ["GST Num", "fonts/Oxanium-Variable.woff2", { weight: "200 800" }],
];

let loading: Promise<void> | null = null;
const loadAll = () => {
  loading ??= Promise.all(
    FACES.map(async ([family, file, descriptors]) => {
      const face = new FontFace(family, `url(${staticFile(file)}) format("woff2")`, descriptors);
      document.fonts.add(await face.load());
    }),
  ).then(() => undefined);
  return loading;
};

/** 字体全部就绪之前不出帧。 */
export const useFonts = () => {
  const [handle] = useState(() => delayRender("加载字体"));
  useEffect(() => {
    void loadAll().then(() => continueRender(handle));
  }, [handle]);
};
