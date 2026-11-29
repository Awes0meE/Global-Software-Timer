// 把 styleframes/index.html 的每一帧截成 1920×1080 PNG（styleframes/shots/，不进仓库）。
// 用法：node styleframes/shoot.mjs [帧号...]
import puppeteer from "puppeteer";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, "shots");
fs.mkdirSync(out, { recursive: true });
const page_url = pathToFileURL(path.join(here, "index.html")).href;
const frames = process.argv.slice(2).length ? process.argv.slice(2) : Array.from({ length: 15 }, (_, i) => String(i + 1));

const browser = await puppeteer.launch({ args: ["--allow-file-access-from-files"] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
  for (const f of frames) {
    await page.goto(`${page_url}?f=${f}`, { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode().catch(() => {}))));
    await new Promise((resolve) => setTimeout(resolve, 300));
    await page.screenshot({ path: path.join(out, `k${f.padStart(2, "0")}.png`) });
    console.log("shot", f);
  }
} finally {
  await browser.close();
}
