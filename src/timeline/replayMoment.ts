/**
 * What the replay page (回放页) says about one instant: the software in 专注 and what else was running (the dial's
 * hub and orbit), and the e-ink readout's figures up to that instant. Pure: no DOM, no React. The page renders
 * again only when `momentKey` changes, so everything it shows must be in the key.
 */
import type { DurationFormat } from "../api";
import { formatDurationZh } from "../i18n";
import {
  blanksForDay,
  dockAt,
  formatReadoutClock,
  windowSummary,
  type DockItem,
  type DockStatus,
  type Interval,
  type TimelineDay,
  type WindowSummary,
} from "./model";

export interface Moment {
  /** The instant described. */
  t: number;
  status: DockStatus;
  /** The software in 专注, when it is one the page shows (not hidden software, not the desktop). */
  focus: DockItem | null;
  /** 挂机: it has the 专注, but nobody is at the keyboard. */
  idle: boolean;
  /** The hub's line and the readout's title: the software, or what else this instant is. */
  title: string;
  /** 本段: the stretch of 专注 around the instant, or the stretch nothing was recorded in. */
  range: Interval | null;
  /** Nothing was recorded here: playback fast-forwards through it. */
  blank: boolean;
  /** Everything running, by the day's 专注 (the one in 专注 among them), at most DOCK_MAX_ICONS. */
  items: DockItem[];
  overflow: number;
  runningCount: number;
  /** Null where 窗口 cannot be told (before per-segment collection). */
  windowCount: number | null;
  /** 截至这一刻: from the day's start to the instant; null before per-segment collection. */
  sofar: WindowSummary | null;
}

/** The 专注 stretch (挂机 included) around `t`. */
function bandAt(day: TimelineDay, t: number): Interval | null {
  const list = day.focusSegments;
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (list[middle].start <= t) low = middle + 1;
    else high = middle;
  }
  for (let index = low - 1; index >= 0 && index > low - 65; index -= 1) {
    if (list[index].end > t) return list[index];
  }
  // On a seam, or in the few seconds between the last tick and 此刻: the stretch that just ended.
  return list[low - 1] ?? null;
}

export function momentAt(day: TimelineDay, t: number): Moment {
  const dock = dockAt(day, t);
  const focus = dock.items.find((item) => item.tier === "focus") ?? null;
  const blank = dock.status === "blank";
  const rank = (item: DockItem) => day.rank.get(item.key) ?? Number.MAX_SAFE_INTEGER;
  let range: Interval | null = null;
  if (blank) {
    const hole = blanksForDay(day).find((item) => (item.start < t || t === day.dayStart) && t <= item.end);
    range = hole ? { start: hole.start, end: hole.end } : null;
  } else if (dock.status !== "future" && dock.status !== "before_segments") {
    const band = bandAt(day, t);
    range = band ? { start: band.start, end: band.end } : null;
  }
  return {
    t,
    status: dock.status,
    focus,
    idle: focus?.idle ?? false,
    title: focus ? focus.name : dock.line1,
    range,
    blank,
    // By the day's 专注 alone, so an icon keeps its place on the orbit when the 专注 or a window changes hands.
    items: dock.items.slice().sort((left, right) => rank(left) - rank(right)),
    overflow: dock.overflow,
    runningCount: dock.runningCount,
    windowCount: dock.windowCount,
    sofar: windowSummary(day, day.dayStart, t),
  };
}

/**
 * Everything the page shows for a moment, as one string: two moments with the same key look the same (the clock,
 * which follows the hand frame by frame, aside).
 */
export function momentKey(day: TimelineDay, moment: Moment, format: DurationFormat): string {
  const sofar = moment.sofar;
  return [
    moment.status,
    moment.focus?.key ?? "",
    moment.idle ? 1 : 0,
    moment.title,
    moment.blank ? 1 : 0,
    moment.range ? `${formatReadoutClock(day, moment.range.start)}-${formatReadoutClock(day, moment.range.end)}` : "",
    moment.items.map((item) => `${item.key}:${item.tier}`).join(","),
    moment.overflow,
    moment.runningCount,
    moment.windowCount ?? "",
    sofar ? `${formatDurationZh(sofar.focusSeconds, format)}|${formatDurationZh(sofar.idleSeconds, format)}|${sofar.switches}` : "",
  ].join("\u0001");
}
