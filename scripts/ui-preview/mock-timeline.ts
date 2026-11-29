// Synthetic timeline days for the browser-only UI preview. Not real usage records.
//
// `get_timeline_summary` for a day counted back from today, from a fixed seed per kind of day:
//   today        collected up to now: a 0 o'clock `day_changed` row, the machine off overnight
//                (`tracker_started`), a lunch sleep (`scan_gap`) after which the clock is set back
//                30 minutes (`clock_rollback`: a blank before it, rows overlapping after it), an
//                evening sleep (`scan_gap`), idle focus, the desktop, hidden software, a tray-only
//                software in 专注 without a window span (Parsec), and over 30 software running at
//                once in the afternoon. The plan is one 24-hour day squeezed
//                into the time that has passed (at least 6 hours of it, cut at now).
//   yesterday    collected, ending at midnight (today's first row continues it)
//   2 days ago   collection_started at 15:20: running intervals only before that
//   3 days ago   before_collection: running intervals only
//   4 days ago   empty
//   older        before_collection with running intervals on the calendar's recorded days, else empty
//   ?stress      today is 5000 rows, for performance checks only
// On collected days software also starts and stops (`comeAndGo`), so 未运行 shows on the lanes.
// The summary is built from raw rows the way src-tauri/src/commands.rs builds it: hidden focus
// masked, rows ordered by start, bands merged by write order, sessions and windows unioned.
import type {
  TimelineActiveSegment,
  TimelineDayStatus,
  TimelineFocusSegment,
  TimelineRunningInterval,
  TimelineRunningSoftware,
  TimelineSegment,
  TimelineSoftware,
  TimelineStartReason,
  TimelineSummary,
  TimelineWindowInterval,
} from "../../src/api";
import { calendarDay, calendarStart, DAY_MS, dateOf, icon, identity, noise, parseDay, tile, todayNumber } from "./mock-data";

// Same string as TIMELINE_INVALID_DATE in src/api.ts (only types may be imported from there).
const TIMELINE_INVALID_DATE = "timeline_invalid_date";

const PLAN_DAY = 86400; // plan seconds: one 24-hour day, mapped onto the real day
const MIN_TODAY_PLAN = 6 * 3600; // early in the day the plan is squeezed into 6 hours and cut at now
const COLLECTION_START_OFFSET = 2;
const COLLECTION_START = hm(15, 20);
const EMPTY_DAY_OFFSET = 4;
const STRESS_ROWS = 5000;
const WINDOW_JOIN_TOLERANCE_MS = 1000;
const HIDDEN_FOCUS = "snipaste"; // hidden in the preview by default; takes the focus now and then
// A game-streaming client: runs in the tray and takes the 专注 in a fullscreen window without a taskbar button, so
// it has 专注 and no window span (on the timeline its 专注 counts as 窗口). Kept out of `apps` so the other
// software's random draws stay as they were.
const TRAY_FOCUS = "parsec";

function hm(hours: number, minutes: number): number {
  return hours * 3600 + minutes * 60;
}

// --- Software --------------------------------------------------------------

type Role = "focus" | "tray" | "partial";

/** focus: runs all along, takes the focus and has a window around it (focusWindows); tray: runs all along without a window; partial: comes and goes. */
const apps: { key: string; role: Role; weight?: number }[] = [
  { key: "code", role: "focus", weight: 30 },
  { key: "chrome", role: "focus", weight: 22 },
  { key: "excel", role: "focus", weight: 12 },
  { key: "wechat", role: "focus", weight: 8 },
  { key: "typora", role: "focus", weight: 6 },
  { key: "notion", role: "focus", weight: 6 },
  { key: "terminal", role: "focus", weight: 6 },
  { key: "edge", role: "focus", weight: 4 },
  { key: "word", role: "focus", weight: 4 },
  { key: "zotero", role: "focus", weight: 3 },
  { key: "obsidian", role: "focus", weight: 3 },
  { key: "qq", role: "focus", weight: 3 },
  { key: "pycharm", role: "focus", weight: 3 },
  { key: HIDDEN_FOCUS, role: "focus", weight: 0 },
  { key: "onedrive", role: "tray" },
  { key: "powertoys", role: "tray" },
  { key: "everything", role: "tray" },
  { key: "docker", role: "tray" },
  { key: "ghub", role: "tray" },
  { key: "baidunetdisk", role: "tray" },
  { key: "steam", role: "partial" },
  { key: "matlab", role: "partial" },
  { key: "cloudmusic", role: "partial" },
  { key: "teams", role: "partial" },
  { key: "outlook", role: "partial" },
  { key: "dingtalk", role: "partial" },
  { key: "tencentmeeting", role: "partial" },
  { key: "powerpoint", role: "partial" },
  { key: "figma", role: "partial" },
  { key: "wps", role: "partial" },
  { key: "youdao", role: "partial" },
  { key: "qqmusic", role: "partial" },
  { key: "postman", role: "partial" },
  { key: "githubdesktop", role: "partial" },
  { key: "acrobat", role: "partial" },
  { key: "obs", role: "partial" },
];

/** Software only the timeline shows; the rest are mock-data seeds. Letter tiles unless a demo icon exists. */
const extraLabels: Record<string, { name: string; letter: string; color: string; foreground?: string }> = {
  edge: { name: "Microsoft Edge", letter: "E", color: "#0c59a4" },
  word: { name: "Microsoft Word", letter: "W", color: "#185abd" },
  zotero: { name: "Zotero", letter: "Z", color: "#cc2936" },
  obsidian: { name: "Obsidian", letter: "O", color: "#7c3aed" },
  qq: { name: "QQ", letter: "Q", color: "#12b7f5" },
  pycharm: { name: "PyCharm", letter: "PC", color: "#21d789", foreground: "#000000" },
  powertoys: { name: "PowerToys", letter: "P", color: "#2b2b2b" },
  everything: { name: "Everything", letter: "E", color: "#f7a400" },
  docker: { name: "Docker Desktop", letter: "D", color: "#1d63ed" },
  ghub: { name: "Logitech G HUB", letter: "G", color: "#00b8fc" },
  baidunetdisk: { name: "百度网盘", letter: "百", color: "#06a7ff" },
  teams: { name: "Microsoft Teams", letter: "T", color: "#5b5fc7" },
  outlook: { name: "Microsoft Outlook", letter: "O", color: "#0f6cbd" },
  dingtalk: { name: "钉钉", letter: "钉", color: "#1677ff" },
  tencentmeeting: { name: "腾讯会议", letter: "会", color: "#006eff" },
  powerpoint: { name: "Microsoft PowerPoint", letter: "P", color: "#c43e1c" },
  figma: { name: "Figma", letter: "F", color: "#1e1e1e" },
  wps: { name: "WPS Office", letter: "W", color: "#d9312a" },
  youdao: { name: "网易有道翻译", letter: "有", color: "#e93d34" },
  qqmusic: { name: "QQ音乐", letter: "音", color: "#31c27c" },
  postman: { name: "Postman", letter: "P", color: "#ff6c37" },
  githubdesktop: { name: "GitHub Desktop", letter: "G", color: "#6e40c9" },
  acrobat: { name: "Adobe Acrobat", letter: "A", color: "#b30b00" },
  obs: { name: "OBS Studio", letter: "O", color: "#302e31" },
  [TRAY_FOCUS]: { name: "Parsec", letter: "P", color: "#16161d" },
};

function softwareLabel(key: string): { display_name: string; icon_url: string | null } {
  const extra = extraLabels[key];
  if (extra) return { display_name: extra.name, icon_url: icon(key, tile(extra.letter, extra.color, extra.foreground)) };
  const seed = identity(key);
  return { display_name: seed.display_name, icon_url: seed.icon_url };
}

// --- Plan: one day in plan seconds -------------------------------------------

interface PlanBlock {
  start: number;
  end: number;
  reason: TimelineStartReason;
  peak?: boolean; // every partial software runs through the middle of it
}

interface PlanSegment {
  start: number;
  end: number;
  focus: string | null;
  active: boolean;
  reason: TimelineStartReason;
}

interface PlanSpan {
  key: string;
  start: number;
  end: number;
}

interface PlanDay {
  segments: PlanSegment[]; // in write order
  sessions: PlanSpan[];
  windows: PlanSpan[];
}

/** mulberry32 seeded from a label, so each kind of day has its own fixed sequence. */
function seeded(label: string): () => number {
  let state = Math.floor(noise(label) * 4294967296) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const between = (random: () => number, low: number, high: number) => Math.round(low + random() * (high - low));

function pickApp(random: () => number, except: string | null): string {
  const pool = apps.filter((app) => app.role === "focus" && (app.weight ?? 0) > 0 && app.key !== except);
  let roll = random() * pool.reduce((sum, app) => sum + (app.weight ?? 0), 0);
  for (const app of pool) {
    roll -= app.weight ?? 0;
    if (roll < 0) return app.key;
  }
  return pool[pool.length - 1].key;
}

/** The next focus and activity; always differs from the previous row, or the tracker would have extended it. */
function nextState(random: () => number, previous: PlanSegment | null): { focus: string | null; active: boolean; length: number } {
  if (previous && !previous.active) {
    // Back from idle: same software (activity change) or another one.
    const focus = previous.focus !== null && random() < 0.6 ? previous.focus : pickApp(random, previous.focus);
    return { focus, active: true, length: between(random, 40, 1000) };
  }
  const roll = random();
  if (previous && previous.focus !== null && roll < 0.14) {
    return { focus: previous.focus, active: false, length: between(random, 300, 1800) }; // 挂机
  }
  if (previous?.focus !== null && roll < 0.24) return { focus: null, active: true, length: between(random, 20, 180) };
  if (previous?.focus !== HIDDEN_FOCUS && roll < 0.3) {
    return { focus: HIDDEN_FOCUS, active: true, length: between(random, 30, 120) };
  }
  return { focus: pickApp(random, previous?.focus ?? null), active: true, length: between(random, 40, 1000) };
}

/** Rows filling a block; `rows` fixes their count (the stress day), otherwise lengths are random. */
function chain(random: () => number, block: PlanBlock, rows?: number): PlanSegment[] {
  const segments: PlanSegment[] = [];
  let start = block.start;
  while (start < block.end) {
    const previous = segments.length > 0 ? segments[segments.length - 1] : null;
    const state = nextState(random, previous);
    let end: number;
    if (rows) {
      end = block.start + Math.round(((segments.length + 1) * (block.end - block.start)) / rows);
    } else {
      end = Math.min(block.end, start + state.length);
      if (block.end - end < 20) end = block.end;
    }
    const reason: TimelineStartReason = !previous
      ? block.reason
      : previous.focus !== state.focus
        ? "focus_changed"
        : "activity_changed";
    segments.push({ start, end, focus: state.focus, active: state.active, reason });
    start = end;
  }
  return segments;
}

/**
 * Window spans of a focus app in one block: some keep a window all along; the others open one a while before each
 * stretch of focus and minimise or close it a while after (spans close together join), so the app has a window
 * whenever it has the focus, and runs in the background in between. An app not focused in the block may still
 * have a window open for part of it.
 */
function focusWindows(random: () => number, key: string, block: PlanBlock, segments: PlanSegment[]): PlanSpan[] {
  const { start: blockStart, end: blockEnd } = block;
  if (random() < 0.2) return [{ key, start: blockStart, end: blockEnd }];
  const spans: PlanSpan[] = [];
  for (const segment of segments) {
    if (segment.focus !== key) continue;
    const start = Math.max(blockStart, segment.start - between(random, 0, 900));
    const end = Math.min(blockEnd, segment.end + between(random, 60, 2400));
    const last = spans[spans.length - 1];
    if (last && start <= last.end + 600) last.end = Math.max(last.end, end);
    else spans.push({ key, start, end });
  }
  if (spans.length === 0 && random() < 0.35) {
    const length = blockEnd - blockStart;
    const start = blockStart + Math.round(random() * 0.6 * length);
    const end = Math.min(blockEnd, start + Math.round((0.1 + 0.3 * random()) * length));
    if (end > start) spans.push({ key, start, end });
  }
  return spans;
}

/** Sessions and window spans of one recorded block (the tracker closes sessions at every break). */
function blockRunning(random: () => number, block: PlanBlock, day: PlanDay, segments: PlanSegment[]) {
  for (const app of apps) {
    const { start, end } = block;
    if (app.role === "focus") {
      day.sessions.push({ key: app.key, start, end });
      day.windows.push(...focusWindows(random, app.key, block, segments));
    } else if (app.role === "tray") {
      day.sessions.push({ key: app.key, start, end });
    } else if (block.peak || random() < 0.4) {
      const length = end - start;
      const from = block.peak ? start + Math.round(random() * 0.3 * length) : start + Math.round(random() * 0.6 * length);
      const to = block.peak ? end - Math.round(random() * 0.3 * length) : from + Math.round((0.15 + 0.85 * random()) * (end - from));
      if (to <= from) continue;
      day.sessions.push({ key: app.key, start: from, end: to });
      if (random() < 0.75) {
        const windowStart = from + Math.round(random() * 0.25 * (to - from));
        const windowEnd = to - Math.round(random() * 0.25 * (to - from));
        if (windowEnd > windowStart) day.windows.push({ key: app.key, start: windowStart, end: windowEnd });
      }
    }
  }
}

/** Running software where nothing was recorded per segment: sessions only, some apps twice. */
function untrackedRunning(random: () => number, from: number, to: number, day: PlanDay) {
  const length = to - from;
  for (const app of apps) {
    const chance = app.role === "tray" ? 1 : app.role === "focus" ? 0.75 : 0.3;
    if (random() >= chance) continue;
    const start = app.role === "tray" ? from : from + Math.round(random() * 0.3 * length);
    const end = app.role === "tray" ? to : to - Math.round(random() * 0.3 * length);
    if (end <= start) continue;
    if (app.role !== "tray" && random() < 0.3) {
      // Closed for a while in the middle.
      const pause = start + Math.round((0.3 + 0.2 * random()) * (end - start));
      const resume = pause + Math.round(0.15 * (end - start));
      day.sessions.push({ key: app.key, start, end: pause }, { key: app.key, start: resume, end });
    } else {
      day.sessions.push({ key: app.key, start, end });
    }
  }
}

/**
 * TRAY_FOCUS in one block: planned to run all along (comeAndGo then trims it to visits around its 专注), and now and then takes over a stretch of another software's 专注 (that
 * software keeps the window it had). Only a stretch entered and left with `focus_changed` is taken, and never two
 * in a row, so every row still differs from the one before it. Its own draws, after the block's others.
 */
function trayFocus(random: () => number, block: PlanBlock, day: PlanDay, segments: PlanSegment[]) {
  day.sessions.push({ key: TRAY_FOCUS, start: block.start, end: block.end });
  segments.forEach((segment, index) => {
    const next = segments[index + 1];
    const eligible =
      segment.focus !== null &&
      segment.focus !== HIDDEN_FOCUS &&
      segment.active &&
      segment.reason === "focus_changed" &&
      segment.end - segment.start >= 300 &&
      (!next || next.reason === "focus_changed") &&
      segments[index - 1]?.focus !== TRAY_FOCUS;
    if (eligible && random() < 0.08) segment.focus = TRAY_FOCUS;
  });
}

function collectedPlan(label: string, blocks: PlanBlock[], rows?: number): PlanDay {
  const random = seeded(label);
  const trayRandom = seeded(`${label}:tray-focus`);
  const day: PlanDay = { segments: [], sessions: [], windows: [] };
  for (const block of blocks) {
    const segments = chain(random, block, rows);
    day.segments.push(...segments);
    blockRunning(random, block, day, segments);
    trayFocus(trayRandom, block, day, segments);
  }
  return day;
}

function todayPlan(): PlanDay {
  return collectedPlan("timeline:today", [
    { start: 0, end: hm(0, 42), reason: "day_changed" }, // continues yesterday's last row
    { start: hm(8, 16), end: hm(11, 58), reason: "tracker_started" }, // off overnight
    { start: hm(12, 46), end: hm(12, 58), reason: "scan_gap" }, // woke from the lunch sleep
    // The clock is set back 30 minutes: a blank before it, rows overlapping 12:46-12:58 after it.
    { start: hm(12, 28), end: hm(17, 35), reason: "clock_rollback", peak: true },
    { start: hm(18, 10), end: PLAN_DAY, reason: "scan_gap" }, // woke from the evening sleep, on until now
  ]);
}

function stressPlan(): PlanDay {
  return collectedPlan("timeline:stress", [{ start: 0, end: PLAN_DAY, reason: "day_changed", peak: true }], STRESS_ROWS);
}

function yesterdayPlan(): PlanDay {
  return collectedPlan("timeline:yesterday", [
    { start: hm(7, 52), end: hm(12, 6), reason: "tracker_started" },
    { start: hm(13, 14), end: PLAN_DAY, reason: "scan_gap", peak: true }, // on past midnight
  ]);
}

function collectionStartPlan(): PlanDay {
  const random = seeded("timeline:collection-start");
  const day: PlanDay = { segments: [], sessions: [], windows: [] };
  // The upgrade restarts the app at 15:20: sessions closed at the last heartbeat before it.
  untrackedRunning(random, hm(9, 5), COLLECTION_START - 5, day);
  const block: PlanBlock = { start: COLLECTION_START, end: hm(22, 47), reason: "tracker_started" };
  const segments = chain(random, block);
  day.segments.push(...segments);
  blockRunning(random, block, day, segments);
  trayFocus(seeded("timeline:collection-start:tray-focus"), block, day, segments);
  return day;
}

function beforeCollectionPlan(day: number, recordedSeconds: number): PlanDay {
  const random = seeded(`timeline:before:${day}`);
  const plan: PlanDay = { segments: [], sessions: [], windows: [] };
  const from = hm(8, 0) + Math.round(random() * 90) * 60;
  const to = Math.min(PLAN_DAY - 600, from + Math.max(2 * 3600, Math.min(14 * 3600, recordedSeconds)));
  untrackedRunning(random, from, to, plan);
  return plan;
}

// --- Raw rows in milliseconds, then the command's summary ----------------------

export interface RawSegment {
  start: number;
  end: number;
  seconds: number;
  focus: string | null;
  active: boolean;
  reason: TimelineStartReason;
}

export interface RawSpan {
  key: string;
  start: number;
  end: number;
  open: boolean;
}

export interface RawDay {
  segments: RawSegment[];
  sessions: RawSpan[];
  windows: RawSpan[];
}

const EMPTY_DAY: RawDay = { segments: [], sessions: [], windows: [] };

/** Maps plan seconds onto the day from `dayStart`, `scale` real seconds per plan second, cut at `cut`. */
function materialize(plan: PlanDay, dayStart: number, scale: number, cut: number, live: boolean): RawDay {
  const at = (planSeconds: number) => dayStart + Math.round(planSeconds * scale) * 1000;
  const clip = <T extends { start: number; end: number }>(item: T) => {
    const start = at(item.start);
    const end = Math.min(at(item.end), cut);
    return end > start ? { start, end } : null;
  };
  const segments: RawSegment[] = [];
  for (const segment of plan.segments) {
    const span = clip(segment);
    if (span) segments.push({ ...span, seconds: (span.end - span.start) / 1000, focus: segment.focus, active: segment.active, reason: segment.reason });
  }
  // Software running at the last tick of a day still in progress has an open session.
  const lastTick = segments.reduce((latest, segment) => Math.max(latest, segment.end), -Infinity);
  const spans = (items: PlanSpan[]) =>
    items.flatMap((item) => {
      const span = clip(item);
      return span ? [{ key: item.key, ...span, open: live && span.end >= lastTick }] : [];
    });
  return { segments, sessions: spans(plan.sessions), windows: spans(plan.windows) };
}

// --- Software that starts and stops ---------------------------------------------
//
// The plan keeps every software that ever takes the 专注 running through each whole recorded stretch, and every
// background software running all along: a lane would be one unbroken ribbon from morning to night and 未运行 would
// never show. Real days are not like that, so on a collected day (and after the start on the collection day):
//   - the two software with the most 专注 stay running all along (an editor and a browser usually do);
//   - every other software with a 窗口 or 专注 runs from a little before each of its windows and stretches of 专注
//     to a while after (a fixed lead and tail per software, 1 to 4 and 4 to 40 minutes), and is 未运行 in between
//     when the pause is long;
//   - of the software that never has a 窗口, about a third stay on all along; the others start late, stop early or
//     skip one of the recorded stretches;
//   - except today around its busiest moment: whatever runs then keeps running from 5 to 20 minutes before it to 5
//     to 20 minutes after it (per software, so the edges do not line up), and today still has over 30 software
//     running at once (the 2026-11-22 spec's full collected day, for the dock and the lanes). The mock's demo.ts has
//     no such rule, and the other days follow it.
// Nothing is invented: runs are only ever shortened; 窗口 and 专注 are untouched.

const MINUTE_MS = 60_000;
/** Two windows closer than this are one visit: the software keeps running in between. */
const VISIT_JOIN_MS = 25 * MINUTE_MS;
/** Around today's busiest moment nothing stops for at least this long, and at most RUSH_MOST, either side. */
const RUSH_LEAST = 5 * MINUTE_MS;
const RUSH_MOST = 20 * MINUTE_MS;

/** FNV-1a of a label as a number in [0, 1): the same software gets the same day every time. */
function roll(label: string): number {
  let hash = 2166136261;
  for (let index = 0; index < label.length; index += 1) {
    hash ^= label.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 4294967296;
}

interface OpenSpan {
  start: number;
  end: number;
  /** Still running at the last tick of a day in progress. */
  open: boolean;
}

/** Sorted union, joining spans closer than `within`. */
function joinSpans(spans: OpenSpan[], within: number): OpenSpan[] {
  const out: OpenSpan[] = [];
  for (const span of [...spans].sort((left, right) => left.start - right.start)) {
    const last = out[out.length - 1];
    if (last && span.start <= last.end + within) {
      // Only a span ending at the last tick is open, and nothing ends later.
      last.open ||= span.open;
      last.end = Math.max(last.end, span.end);
    } else {
      out.push({ ...span });
    }
  }
  return out;
}

/** The first instant the most software run at once, or null when nothing runs. */
function busiest(runs: OpenSpan[][]): number | null {
  const edges = runs.flat().flatMap((span) => [
    { at: span.start, step: 1 },
    { at: span.end, step: -1 },
  ]);
  // Ends before starts at the same instant: intervals are [start, end).
  edges.sort((left, right) => left.at - right.at || left.step - right.step);
  let count = 0;
  let most = 0;
  let at: number | null = null;
  for (const edge of edges) {
    count += edge.step;
    if (count > most) {
      most = count;
      at = edge.at;
    }
  }
  return at;
}

/**
 * The raw day with software that starts and stops (see above). `from` is where per-segment records begin: what
 * ran before it stays as it was. `keepRush` keeps the busiest moment busy (today only). The same day comes back
 * when nothing runs.
 */
export function comeAndGo(raw: RawDay, from: number, keepRush = false): RawDay {
  if (raw.sessions.length === 0) return raw;
  const keys = [...new Set([...raw.sessions, ...raw.windows].map((span) => span.key))].sort(byKey);
  const windowsOf = new Map(keys.map((key) => [key, raw.windows.filter((span) => span.key === key)]));
  // 运行 as the model reads it: sessions and windows, joined within 1 s.
  const runOf = new Map(
    keys.map((key) => [
      key,
      joinSpans(
        [...raw.sessions.filter((span) => span.key === key), ...(windowsOf.get(key) ?? []).map((span) => ({ ...span, open: false }))],
        WINDOW_JOIN_TOLERANCE_MS,
      ),
    ]),
  );
  const focusSeconds = new Map<string, number>();
  const focusSpans = new Map<string, { start: number; end: number }[]>();
  for (const segment of raw.segments) {
    if (segment.focus === null) continue;
    focusSeconds.set(segment.focus, (focusSeconds.get(segment.focus) ?? 0) + segment.seconds);
    const list = focusSpans.get(segment.focus) ?? [];
    list.push({ start: segment.start, end: segment.end });
    focusSpans.set(segment.focus, list);
  }
  const length = (spans: { start: number; end: number }[]) => spans.reduce((sum, span) => sum + span.end - span.start, 0);
  // The model's order: by the day's 专注, then 运行, then key.
  const order = [...keys].sort(
    (left, right) =>
      (focusSeconds.get(right) ?? 0) - (focusSeconds.get(left) ?? 0) ||
      length(runOf.get(right) ?? []) - length(runOf.get(left) ?? []) ||
      byKey(left, right),
  );
  const always = new Set(order.filter((key) => (windowsOf.get(key)?.length ?? 0) > 0).slice(0, 2));
  const rushAt = keepRush ? busiest([...runOf.values()]) : null;
  const rushOf = (key: string) => {
    if (rushAt === null) return null;
    const before = RUSH_LEAST + Math.round((RUSH_MOST - RUSH_LEAST) * roll(`${key}:rush-in`));
    const after = RUSH_LEAST + Math.round((RUSH_MOST - RUSH_LEAST) * roll(`${key}:rush-out`));
    return { start: Math.max(rushAt - before, from), end: rushAt + after };
  };

  const sessions: RawSpan[] = [];
  for (const key of keys) {
    if (always.has(key)) {
      sessions.push(...raw.sessions.filter((span) => span.key === key));
      continue;
    }
    const windows = windowsOf.get(key) ?? [];
    const run: OpenSpan[] = [];
    const piece = (span: OpenSpan, start: number, end: number) => {
      if (end > start) run.push({ start, end, open: span.open && end === span.end });
    };
    const spans = runOf.get(key) ?? [];
    const rush = rushOf(key);
    if (rush) for (const span of spans) piece(span, Math.max(span.start, rush.start), Math.min(span.end, rush.end));
    if (windows.length > 0 || focusSpans.has(key)) {
      const lead = (1 + 3 * roll(`${key}:lead`)) * MINUTE_MS;
      const tail = (4 + 36 * roll(`${key}:tail`)) * MINUTE_MS;
      const visits = joinSpans(
        [...windows, ...(focusSpans.get(key) ?? [])].map((span) => ({ start: span.start - lead, end: span.end + tail, open: false })),
        VISIT_JOIN_MS,
      );
      for (const span of spans) {
        // What ran before per-segment records stays as it was.
        if (span.start < from) piece(span, span.start, Math.min(span.end, from));
        for (const visit of visits) piece(span, Math.max(visit.start, span.start, from), Math.min(visit.end, span.end));
      }
    } else if (roll(`${key}:on`) < 0.34) {
      run.push(...spans);
    } else {
      spans.forEach((span, index) => {
        const spanLength = span.end - span.start;
        if (spanLength < 40 * MINUTE_MS || span.start < from) {
          run.push(span);
          return;
        }
        // One recorded stretch in three is skipped; the others start late and stop early.
        if (spans.length > 1 && roll(`${key}:skip:${index}`) < 0.34) return;
        const start = span.start + Math.round(roll(`${key}:late:${index}`) * 0.5 * spanLength);
        const end = span.end - Math.round(roll(`${key}:early:${index}`) * 0.35 * spanLength);
        piece(span, start, end);
      });
    }
    sessions.push(...joinSpans(run, WINDOW_JOIN_TOLERANCE_MS).map((span) => ({ key, ...span })));
  }
  return { ...raw, sessions };
}

function localDayStart(day: number): number {
  const utc = new Date(day * DAY_MS);
  return new Date(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate()).getTime();
}

const instant = (milliseconds: number) => new Date(milliseconds).toISOString().replace("Z", "+00:00");
const byKey = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

/** The command's `merge_segments`: fold rows into the group before them by write order, then order by start. */
function mergeByWriteOrder<T extends RawSegment>(rows: T[], joins: (first: T, next: T) => boolean) {
  const groups: { first: T; id: number; end: number; seconds: number }[] = [];
  rows.forEach((row, id) => {
    const last = groups[groups.length - 1];
    if (last && joins(last.first, row)) {
      last.end = row.end;
      last.seconds += row.seconds;
    } else {
      groups.push({ first: row, id, end: row.end, seconds: row.seconds });
    }
  });
  return groups.sort((left, right) => left.first.start - right.first.start || left.id - right.id);
}

function sessionUnion(sessions: RawSpan[], dayStart: number, dayEnd: number): TimelineRunningInterval[] {
  const clipped = sessions
    .map((session) => {
      const start = Math.max(session.start, dayStart);
      return { start, end: Math.max(start, Math.min(session.end, dayEnd)), open: session.open };
    })
    .filter((session) => session.end > session.start || session.open)
    .sort((left, right) => left.start - right.start);
  const union: { start: number; end: number; open: boolean }[] = [];
  for (const session of clipped) {
    const last = union[union.length - 1];
    if (last && session.start <= last.end) {
      last.end = Math.max(last.end, session.end);
      last.open ||= session.open;
    } else {
      union.push({ ...session });
    }
  }
  return union.map((row) => ({ start: instant(row.start), end: instant(row.end), open: row.open }));
}

function windowUnion(windows: RawSpan[], dayStart: number, dayEnd: number): TimelineWindowInterval[] {
  const union: { start: number; end: number }[] = [];
  for (const span of [...windows].sort((left, right) => left.start - right.start)) {
    const last = union[union.length - 1];
    if (last && span.start <= last.end + WINDOW_JOIN_TOLERANCE_MS) {
      last.end = Math.max(last.end, span.end);
    } else {
      union.push({ start: span.start, end: span.end });
    }
  }
  return union.flatMap((row) => {
    const [start, end] = [Math.max(row.start, dayStart), Math.min(row.end, dayEnd)];
    return end > start ? [{ start: instant(start), end: instant(end) }] : [];
  });
}

function summarize(
  header: Pick<TimelineSummary, "date" | "day_start" | "day_end" | "generated_at" | "collection_started_at" | "first_recorded_date">,
  dayStatus: TimelineDayStatus,
  raw: RawDay,
  includeHidden: boolean,
  hidden: Set<string>,
): TimelineSummary {
  const [dayStart, dayEnd] = [Date.parse(header.day_start), Date.parse(header.day_end)];
  const masked = raw.segments.map((segment) => {
    const focusHidden = !includeHidden && segment.focus !== null && hidden.has(segment.focus);
    return { ...segment, focus: focusHidden ? null : segment.focus, focusHidden };
  });
  const segments: TimelineSegment[] = masked
    .map((segment, id) => ({ segment, id }))
    .sort((left, right) => left.segment.start - right.segment.start || left.id - right.id)
    .map(({ segment }) => ({
      start: instant(segment.start),
      end: instant(segment.end),
      seconds: segment.seconds,
      focus_identity_key: segment.focus,
      focus_hidden: segment.focusHidden,
      is_active: segment.active,
      start_reason: segment.reason,
    }));
  const focusSegments: TimelineFocusSegment[] = mergeByWriteOrder(masked, (_, next) => next.reason === "activity_changed").map(
    (group) => ({
      start: instant(group.first.start),
      end: instant(group.end),
      seconds: group.seconds,
      focus_identity_key: group.first.focus,
      focus_hidden: group.first.focusHidden,
    }),
  );
  const activeSegments: TimelineActiveSegment[] = mergeByWriteOrder(
    masked,
    (first, next) => next.reason === "focus_changed" && next.active === first.active,
  ).map((group) => ({
    start: instant(group.first.start),
    end: instant(group.end),
    seconds: group.seconds,
    is_active: group.first.active,
  }));

  const keys = [...new Set([...raw.sessions, ...raw.windows].map((span) => span.key))]
    .filter((key) => includeHidden || !hidden.has(key))
    .sort(byKey);
  const running: TimelineRunningSoftware[] = keys
    .map((key) => {
      const windows = raw.windows.filter((span) => span.key === key);
      return {
        identity_key: key,
        intervals: sessionUnion(raw.sessions.filter((span) => span.key === key), dayStart, dayEnd),
        window_intervals: windowUnion(windows, dayStart, dayEnd),
        window_seconds: windows.reduce((sum, span) => sum + (span.end - span.start) / 1000, 0),
      };
    })
    .filter((entry) => entry.intervals.length > 0 || entry.window_seconds > 0);

  const softwareKeys = [
    ...new Set([
      ...masked.flatMap((segment) => (segment.focus === null ? [] : [segment.focus])),
      ...running.map((entry) => entry.identity_key),
    ]),
  ].sort(byKey);
  const software: TimelineSoftware[] = softwareKeys.map((key) => ({
    identity_key: key,
    ...softwareLabel(key),
    is_hidden: hidden.has(key),
  }));

  return {
    ...header,
    day_status: dayStatus,
    segments,
    focus_segments: focusSegments,
    active_segments: activeSegments,
    running,
    software,
  };
}

/**
 * The preview's `get_timeline_summary`. `empty` is the preview's ?empty switch (a database with no
 * record at all); `stress` is ?stress. Like the command, a malformed date rejects with the plain
 * string `timeline_invalid_date`, and any other date answers (a future one is an empty day).
 */
export function timelineSummary(
  date: unknown,
  includeHidden: boolean,
  hidden: Set<string>,
  options: { empty: boolean; stress: boolean },
): TimelineSummary {
  const day = typeof date === "string" ? parseDay(date) : null;
  if (day === null) throw TIMELINE_INVALID_DATE;
  const today = todayNumber();
  const offset = today - day;
  const [dayStart, dayEnd] = [localDayStart(day), localDayStart(day + 1)];
  const now = Date.now();
  const header = { date: dateOf(day), day_start: instant(dayStart), day_end: instant(dayEnd), generated_at: instant(now) };
  if (options.empty) {
    return summarize({ ...header, collection_started_at: null, first_recorded_date: null }, "before_collection", EMPTY_DAY, includeHidden, hidden);
  }

  const collectionDay = today - COLLECTION_START_OFFSET;
  const collectionDayStart = localDayStart(collectionDay);
  const collectionScale = (localDayStart(collectionDay + 1) - collectionDayStart) / 1000 / PLAN_DAY;
  const collectionStartedAt = collectionDayStart + Math.round(COLLECTION_START * collectionScale) * 1000;
  const dayStatus: TimelineDayStatus = day > collectionDay ? "collected" : day === collectionDay ? "collection_started" : "before_collection";

  const pastScale = (dayEnd - dayStart) / 1000 / PLAN_DAY;
  const past = (plan: PlanDay) => materialize(plan, dayStart, pastScale, dayEnd, false);
  let raw = EMPTY_DAY;
  if (offset === 0) {
    const elapsed = Math.max(0, Math.floor((now - dayStart) / 1000));
    raw = materialize(options.stress ? stressPlan() : todayPlan(), dayStart, Math.max(elapsed, MIN_TODAY_PLAN) / PLAN_DAY, dayStart + elapsed * 1000, true);
  } else if (offset === 1) {
    raw = past(yesterdayPlan());
  } else if (offset === COLLECTION_START_OFFSET) {
    raw = past(collectionStartPlan());
  } else if (offset > COLLECTION_START_OFFSET && offset !== EMPTY_DAY_OFFSET && day >= calendarStart(today)) {
    // The day before collection began always has running software; older days follow the calendar.
    const recorded = calendarDay(today, day)?.recorded ?? (offset === COLLECTION_START_OFFSET + 1 ? 6 * 3600 : null);
    if (recorded !== null) raw = past(beforeCollectionPlan(day, recorded));
  }
  // Days before collection already come and go.
  if (dayStatus !== "before_collection") raw = comeAndGo(raw, dayStatus === "collection_started" ? collectionStartedAt : dayStart, offset === 0);

  return summarize(
    {
      ...header,
      collection_started_at: instant(collectionStartedAt),
      first_recorded_date: dateOf(calendarStart(today)),
    },
    dayStatus,
    raw,
    includeHidden,
    hidden,
  );
}
