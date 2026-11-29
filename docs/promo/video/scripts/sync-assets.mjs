// 把 GST 仓库里的字体和图标复制进 public/（这些副本不进仓库，源文件在 src/assets/）。
// 用法：node scripts/sync-assets.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../../..");
const pub = path.resolve(here, "../public");
const COPY = [
  ["src/assets/fonts/ark-pixel-12px-zh_hans.woff2", "fonts/ark-pixel-12px-zh_hans.woff2"],
  ["src/assets/fonts/poster/InterVariable-latin.woff2", "fonts/InterVariable-latin.woff2"],
  ["src/assets/fonts/poster/NotoSansSC-VF-gb2312.woff2", "fonts/NotoSansSC-VF-gb2312.woff2"],
  ["src/assets/fonts/oxanium/Oxanium-Variable.woff2", "fonts/Oxanium-Variable.woff2"],
  ["src/assets/gst-clock.svg", "brand/gst-clock.svg"],
];
for (const [from, to] of COPY) {
  const target = path.join(pub, to);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(repo, from), target);
  console.log("copied", to);
}
