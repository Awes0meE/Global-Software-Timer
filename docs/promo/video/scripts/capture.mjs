// 宣传片素材采集：从 GST 的浏览器 UI 预览（npm run preview:ui，全是示例数据）截真实页面。
// 改自 video-shotcraft 的 assets/scripts/capture-template.mjs，另加了三件事：
//   1. 固定时钟（同 scripts/ui-preview/probe.mjs 的 --date/--time），读数和表盘不随截图时刻变；
//   2. 侧栏收成图标条（片子里不出现「时间轴 未开放」这行字）；
//   3. 每张图都能带一段页内交互（打字、点分段按钮）再截。
//
// 用法（先在仓库根目录另开一个终端跑 npm run preview:ui）：
//   node scripts/capture.mjs                # 采全部
//   node scripts/capture.mjs overview stats # 只采名字里含这些词的
//   SCALE=2 node scripts/capture.mjs        # 换设备像素比（默认 3，即 4320×2700；个别特写图单独 4x）
//
// 产出：public/textures/<name>.png + src/layout.json（各元素在视口里的 bbox，CSS px）。
// 只连 localhost 的预览，不碰真实应用和数据库。

import puppeteer from "puppeteer";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE ?? "http://localhost:1421";
const SCALE = Number(process.env.SCALE ?? 3);
const VIEW = { width: 1440, height: 900 };
// OUT_DIR / LAYOUT_FILE 可以临时改输出位置（试采时不覆盖正式素材）
const OUT = process.env.OUT_DIR ?? path.resolve(here, "../public/textures");
const LAYOUT = process.env.LAYOUT_FILE ?? path.resolve(here, "../src/layout.json");
const CLOCK = { date: "2026-11-28", time: "22:01" };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 点一个按文字找到的按钮 / 分段项。 */
const clickText = (text, selector = "button, [role='radio'], [role='tab']") => async (page) => {
  const ok = await page.evaluate(
    (text, selector) => {
      const el = [...document.querySelectorAll(selector)].find((e) => (e.textContent ?? "").trim() === text);
      if (!el) return false;
      el.click();
      return true;
    },
    text,
    selector,
  );
  if (!ok) throw new Error(`找不到「${text}」`);
};

const typeSearch = (text) => async (page) => {
  await page.click("input[aria-label='搜索已发现软件']");
  if (text) await page.keyboard.type(text, { delay: 40 });
};

/** 往页面里塞一段样式（截图前）。 */
const addCss = (css) => async (page) => {
  await page.addStyleTag({ content: css });
};
const all = (selector, max = 99) => ({ selector, all: true, max });

/** 采集清单。query 是预览的查询参数；steps 依次执行后再截；boxes 记 bbox 进 layout.json；scale 可单独覆盖。 */
const SHOTS = [
  // —— 概览（镜头 3 升降臂、镜头 9 主题） ——
  {
    name: "overview-dark",
    query: "theme=dark",
    boxes: {
      readout: ".readout",
      lcd: ".readout .lcd",
      dial: ".lcd-dial",
      cells: all(".readout .lcd-cell"),
      values: all(".readout .lcd-value"),
      panels: all("main .panel, main .software-panel"),
    },
  },
  { name: "overview-dark-4x", query: "theme=dark", scale: 4 },
  ...["blue", "cyan", "green", "violet", "rose", "amber", "graphite"].map((accent) => ({
    name: `overview-dark-${accent}`,
    query: `theme=dark&accent=${accent}`,
  })),
  { name: "overview-light-violet", query: "theme=light&accent=violet" },
  // —— 软件（镜头 4 行嵌入、镜头 5 搜索） ——
  {
    name: "software-dark",
    query: "theme=dark&page=software",
    boxes: {
      focused: ".software-panel-focused",
      focusedHead: ".focused-table-head",
      rows: all(".software-panel-focused .software-managed-row"),
      hidden: ".software-panel-hidden",
      discovered: ".discovered-panel",
      search: ".discovered-search",
      discoveredRows: all(".discovered-row", 8),
    },
  },
  {
    // 同一页，把「特别关注」的四行藏起来：行嵌入镜头的空槽底图
    name: "software-dark-empty",
    query: "theme=dark&page=software",
    steps: [addCss(".software-panel-focused .software-managed-row{visibility:hidden!important}")],
  },
  { name: "software-dark-search-focus", query: "theme=dark&page=software", steps: [typeSearch("")] },
  {
    name: "software-dark-search-w",
    query: "theme=dark&page=software",
    steps: [typeSearch("w")],
    boxes: { discoveredRows: all(".discovered-row", 8) },
  },
  {
    name: "software-dark-search-wx",
    query: "theme=dark&page=software",
    steps: [typeSearch("wx")],
    boxes: { discoveredRows: all(".discovered-row", 8) },
  },
  // —— 统计（镜头 6 光标巡览） ——
  ...[
    ["statistics-dark-7d", []],
    ["statistics-dark-month", [clickText("本月")]],
  ].map(([name, steps]) => ({
    name,
    query: "theme=dark&page=statistics",
    steps,
    boxes: {
      segmented: ".stats-range .segmented",
      options: all(".stats-range .segmented-option"),
      trend: ".trend-panel",
      panels: all("main .stats-panel"),
      rank: ".stats-two > .stats-panel:first-child",
      idle: ".idle-panel",
    },
  })),
  // —— 成就（镜头 7 逐格点亮） ——
  {
    name: "achievements-dark-90d",
    query: "theme=dark&page=achievements",
    boxes: {
      readout: ".ach-readout",
      dial: ".ach-dial",
      months: all(".ach-month"),
      cells: all(".ach-readings .lcd-cell"),
      records: ".ach-records",
      recordCells: all(".ach-record"),
      milestones: ".ach-milestones",
      plates: all(".ach-plate"),
    },
  },
];

/** 海报：用预览的 __renderPoster() 出图，和应用里「导出」写出的 PNG 是同一条路径（1080×1440）。 */
const POSTERS = [
  { name: "poster-daily-dark", query: "poster=daily&theme=dark" },
  { name: "poster-daily-light", query: "poster=daily&theme=light" },
  { name: "poster-achievement-dark", query: "poster=achievement&theme=dark" },
  { name: "poster-achievement-light", query: "poster=achievement&theme=light&software=code" },
  { name: "poster-daily-dark-1126", query: "poster=daily&theme=dark&date=2026-11-26" },
];

function dateOverride({ date, time }) {
  const [hours, minutes] = time.split(":").map(Number);
  const [year, month, day] = date.split("-").map(Number);
  return `(() => {
    const RealDate = Date;
    const realNow = RealDate.now.bind(RealDate);
    const start = new RealDate();
    start.setFullYear(${year}, ${month - 1}, ${day});
    start.setHours(${hours}, ${minutes}, 0, 0);
    const offset = start.getTime() - realNow();
    function FakeDate(...args) {
      if (!new.target) return new RealDate(realNow() + offset).toString();
      return Reflect.construct(RealDate, args.length ? args : [realNow() + offset], new.target);
    }
    Object.defineProperty(FakeDate, "name", { value: "Date" });
    Object.defineProperty(FakeDate, "length", { value: 7 });
    FakeDate.prototype = RealDate.prototype;
    FakeDate.now = () => realNow() + offset;
    FakeDate.parse = RealDate.parse;
    FakeDate.UTC = RealDate.UTC;
    globalThis.Date = FakeDate;
    try { localStorage.setItem("gst.sidebar-collapsed", "1"); } catch {}
  })();`;
}

const filters = process.argv.slice(2);
const wanted = (name) => filters.length === 0 || filters.some((f) => name.includes(f));

fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(path.dirname(LAYOUT), { recursive: true });
const layout = fs.existsSync(LAYOUT) ? JSON.parse(fs.readFileSync(LAYOUT, "utf8")) : {};
layout.view = VIEW;

const browser = await puppeteer.launch();
try {
  const page = await browser.newPage();
  await page.setViewport({ ...VIEW, deviceScaleFactor: SCALE });
  await page.evaluateOnNewDocument(dateOverride(CLOCK));

  const settle = async (ms = 700) => {
    await page.evaluate(() => document.fonts.ready);
    await sleep(ms);
  };

  for (const shot of SHOTS.filter((s) => wanted(s.name))) {
    await page.setViewport({ ...VIEW, deviceScaleFactor: shot.scale ?? SCALE });
    await page.goto(`${BASE}/?${shot.query}`, { waitUntil: "networkidle0" });
    await page.addStyleTag({ content: "*{caret-color:transparent!important}" });
    await settle();
    for (const step of shot.steps ?? []) {
      await step(page);
      await settle(500);
    }
    await page.screenshot({ path: path.join(OUT, `${shot.name}.png`) });
    if (shot.boxes) {
      const entry = {};
      for (const [key, spec] of Object.entries(shot.boxes)) {
        const { selector, all = false, max = 99 } = typeof spec === "string" ? { selector: spec } : spec;
        const found = await page.evaluate(
          (selector, max) =>
            [...document.querySelectorAll(selector)].slice(0, max).map((el) => {
              const r = el.getBoundingClientRect();
              return { x: r.x, y: r.y, w: r.width, h: r.height };
            }),
          selector,
          max,
        );
        entry[key] = all ? found : (found[0] ?? null);
      }
      layout[shot.name] = entry;
    }
    console.log("captured", shot.name);
  }

  await page.setViewport({ ...VIEW, deviceScaleFactor: 1 });
  for (const poster of POSTERS.filter((p) => wanted(p.name))) {
    await page.goto(`${BASE}/?${poster.query}`, { waitUntil: "networkidle0" });
    await page.waitForFunction(() => window.__posterReady === true, { timeout: 20000 });
    const dataUrl = await page.evaluate(() => window.__renderPoster());
    fs.writeFileSync(path.join(OUT, `${poster.name}.png`), Buffer.from(dataUrl.split(",")[1], "base64"));
    console.log("rendered", poster.name);
  }
} finally {
  await browser.close();
}

fs.writeFileSync(LAYOUT, `${JSON.stringify(layout, null, 1)}\n`);
console.log("wrote", LAYOUT);
