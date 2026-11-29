// 第五幕（蓄力）那一摞玻璃用的缩小版截图。
// 蓄力段同时有十几张整页截图在场，全用 3 倍原图（4320×2700）解码后占内存太多；
// 它们在画面里最大只到 0.8 倍左右，所以另存一份 1.5 倍（2160×1350）的，内容和原图完全一样，只是缩小。
// 先跑 scripts/capture.mjs 生成原图，再跑这个：node scripts/capture-a5.mjs
// 依赖 macOS 自带的 sips。
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "textures");

const PAGES = [
  "achievements-dark-90d",
  "statistics-dark-month",
  "statistics-dark-7d",
  "software-dark",
  "overview-light-violet",
  "overview-dark-amber",
  "overview-dark-blue",
  "overview-dark-cyan",
  "overview-dark-graphite",
  "overview-dark-green",
  "overview-dark-rose",
  "overview-dark-violet",
];

for (const name of PAGES) {
  const src = join(DIR, `${name}.png`);
  if (!existsSync(src)) throw new Error(`缺原图：${src}（先跑 scripts/capture.mjs）`);
  const dst = join(DIR, `a5-${name}.png`);
  execFileSync("sips", ["-z", "1350", "2160", src, "--out", dst], { stdio: "ignore" });
  console.log(`a5-${name}.png`);
}
