/**
 * What a software lane shows: at every instant exactly one of four levels, the highest one that holds.
 *
 *   0  未运行              nothing (no segment at all)
 *   1  运行, not 专注      kind 窗口 (it had a taskbar window), 后台 (it did not), or 运行 before per-segment
 *                          collection, where the two cannot be told apart
 *   2  专注, not 活跃      kind 挂机
 *   3  专注 and 活跃       kind 活跃
 *
 * `levelsOf` is the day in time (epoch ms), `toPx` the same for one 视窗 in whole pixels, ready to draw.
 * Pure: no DOM, no React. Names follow docs/time-naming.md.
 */
import type { Viewport } from "./geometry";
import type { Interval, TimelineDay } from "./model";

export type Level = 1 | 2 | 3;
export type LevelKind = "后台" | "窗口" | "运行" | "挂机" | "活跃";

export interface LevelSeg extends Interval {
  level: Level;
  kind: LevelKind;
}

/** A segment in px inside the plot: whole numbers, 0 <= x0 < x1 <= width, never overlapping another one. */
export interface PxSeg {
  x0: number;
  x1: number;
  level: Level;
  /** The kind that holds most of it (a level-1 segment may join 窗口 and 后台). */
  kind: LevelKind;
  /** The level-2/3 neighbour on that side starts exactly where this one ends: one stretch of 专注 in two states. */
  joinL: boolean;
  joinR: boolean;
  /** The time it stands for, epoch ms, and how much of that time each kind really holds. */
  from: number;
  to: number;
  ms: number;
  byKind: Partial<Record<LevelKind, number>>;
}

/** Stretches this close together read as touching (the model's own tolerance). */
const TOUCH_MS = 1000;
/** A level-2/3 block is at least this wide, a level-1 line at least 1px. */
const BLOCK_MIN = 2;

function joined(spans: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const span of spans.slice().sort((left, right) => left.start - right.start)) {
    const last = out[out.length - 1];
    if (last && span.start <= last.end + TOUCH_MS) last.end = Math.max(last.end, span.end);
    else out.push({ start: span.start, end: span.end });
  }
  return out;
}

/** `base` without what `top` covers. Both sorted by start and free of overlaps. */
function without<T extends Interval>(base: T[], top: Interval[]): T[] {
  const out: T[] = [];
  let first = 0;
  for (const item of base) {
    while (first < top.length && top[first].end <= item.start) first += 1;
    let cursor = item.start;
    for (let index = first; index < top.length && top[index].start < item.end; index += 1) {
      if (top[index].start > cursor) out.push({ ...item, start: cursor, end: top[index].start });
      cursor = Math.max(cursor, top[index].end);
    }
    if (cursor < item.end) out.push({ ...item, start: cursor, end: item.end });
  }
  return out;
}

const cache = new WeakMap<TimelineDay, Map<string, LevelSeg[]>>();
const focusCache = new WeakMap<TimelineDay, Map<string, { active: Interval[]; idle: Interval[] }>>();

/** A span cut to the day and to 此刻; null when nothing is left. */
function clipFor(day: TimelineDay): (span: Interval) => Interval | null {
  const until = Math.min(Math.max(day.generatedAt, day.dayStart), day.dayEnd);
  return (span) => {
    const start = Math.max(span.start, day.dayStart);
    const end = Math.min(span.end, until);
    return end > start ? { start, end } : null;
  };
}

/** Every software's 专注 of the day, 活跃 and 挂机 apart, cut like `clipFor`: one pass over the segments for all lanes. */
function focusByKey(day: TimelineDay) {
  let byKey = focusCache.get(day);
  if (!byKey) {
    const clip = clipFor(day);
    byKey = new Map();
    for (const segment of day.segments) {
      if (segment.focusKey === null || segment.focusHidden) continue;
      const span = clip(segment);
      if (!span) continue;
      let entry = byKey.get(segment.focusKey);
      if (!entry) {
        entry = { active: [], idle: [] };
        byKey.set(segment.focusKey, entry);
      }
      (segment.isActive ? entry.active : entry.idle).push(span);
    }
    focusCache.set(day, byKey);
  }
  return byKey;
}

/**
 * One software's day as level segments: sorted, never overlapping, nothing where it was not running, cut at 此刻.
 * Where two records overlap (a clock set back), the higher level wins. The same array each time.
 */
export function levelsOf(day: TimelineDay, key: string): LevelSeg[] {
  let byKey = cache.get(day);
  if (!byKey) {
    byKey = new Map();
    cache.set(day, byKey);
  }
  const known = byKey.get(key);
  if (known) return known;

  const clip = clipFor(day);
  const own = focusByKey(day).get(key);
  const top = joined(own?.active ?? []);
  const middle = without(joined(own?.idle ?? []), top);
  const focus = joined([...top, ...middle]);

  const lines: LevelSeg[] = [];
  for (const piece of day.running.get(key)?.pieces ?? []) {
    const span = clip(piece);
    if (!span) continue;
    const kind: LevelKind = piece.kind === "window" ? "窗口" : piece.kind === "background" ? "后台" : "运行";
    const last = lines[lines.length - 1];
    if (last && last.kind === kind && span.start <= last.end + TOUCH_MS) last.end = Math.max(last.end, span.end);
    else lines.push({ ...span, level: 1, kind });
  }

  const out: LevelSeg[] = [
    ...without(lines, focus).filter((line) => line.end - line.start >= TOUCH_MS),
    ...middle.map((span): LevelSeg => ({ ...span, level: 2, kind: "挂机" })),
    ...top.map((span): LevelSeg => ({ ...span, level: 3, kind: "活跃" })),
  ].sort((left, right) => left.start - right.start);
  byKey.set(key, out);
  return out;
}

interface Draft {
  x0: number;
  x1: number;
  level: Level;
  from: number;
  to: number;
  ms: number;
  byKind: Partial<Record<LevelKind, number>>;
}

function absorb(into: Draft, item: Draft) {
  into.x1 = Math.max(into.x1, item.x1);
  into.to = Math.max(into.to, item.to);
  into.ms += item.ms;
  for (const kind in item.byKind) {
    const name = kind as LevelKind;
    into.byKind[name] = (into.byKind[name] ?? 0) + (item.byKind[name] ?? 0);
  }
}

/**
 * The segments of one 视窗 in pixels. `scale` maps time to x (scale(view.start) = 0, scale(view.end) = width).
 *   - clipped to the 视窗;
 *   - neighbours of one level closer than 1px are one segment;
 *   - a sliver under 0.5px is dropped (and what it separated joins);
 *   - edges are whole pixels; a level-2/3 block is at least 2px wide, a level-1 line at least 1px;
 *   - where rounding or that minimum makes two segments overlap, the higher level keeps its place and the lower
 *     one is cut back (and dropped when less than its minimum is left).
 * The result is sorted by x0 and free of overlaps.
 */
export function toPx(segs: LevelSeg[], view: Viewport, scale: (t: number) => number, width: number): PxSeg[] {
  if (!(width > 0) || !(view.end > view.start)) return [];
  const limit = Math.floor(width);
  const push = (list: Draft[], item: Draft) => {
    const last = list[list.length - 1];
    if (last && last.level === item.level && item.x0 - last.x1 < 1) absorb(last, item);
    else list.push(item);
  };

  const raw: Draft[] = [];
  for (const seg of segs) {
    if (seg.end <= view.start || seg.start >= view.end) continue;
    const from = Math.max(seg.start, view.start);
    const to = Math.min(seg.end, view.end);
    push(raw, { x0: scale(from), x1: scale(to), level: seg.level, from, to, ms: to - from, byKind: { [seg.kind]: to - from } });
  }
  const kept: Draft[] = [];
  for (const item of raw) if (item.x1 - item.x0 >= 0.5) push(kept, item);

  for (const item of kept) {
    const least = item.level === 1 ? 1 : BLOCK_MIN;
    let x0 = Math.round(item.x0);
    let x1 = Math.round(item.x1);
    if (x1 - x0 < least) {
      x0 = Math.round((item.x0 + item.x1) / 2 - least / 2);
      x1 = x0 + least;
    }
    if (x0 < 0) {
      x1 = Math.max(x1 - x0, least);
      x0 = 0;
    }
    if (x1 > limit) {
      x0 = Math.max(0, Math.min(x0, limit - least));
      x1 = limit;
    }
    item.x0 = x0;
    item.x1 = x1;
  }

  // Highest level first: what is placed is never moved by a lower one.
  const placed: Draft[] = [];
  for (const level of [3, 2, 1] as const) {
    const least = level === 1 ? 1 : BLOCK_MIN;
    const taken = placed.slice().sort((left, right) => left.x0 - right.x0);
    const mine: Draft[] = [];
    for (const item of kept) {
      if (item.level !== level || item.x1 <= item.x0) continue;
      const whole = item.x1 - item.x0;
      let cursor = item.x0;
      const parts: { x0: number; x1: number }[] = [];
      // What is placed never overlaps, so its ends are sorted too: skip to the first one past x0.
      let low = 0;
      let high = taken.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (taken[middle].x1 <= cursor) low = middle + 1;
        else high = middle;
      }
      for (let index = low; index < taken.length; index += 1) {
        const other = taken[index];
        if (other.x1 <= cursor) continue;
        if (other.x0 >= item.x1) break;
        if (other.x0 > cursor) parts.push({ x0: cursor, x1: other.x0 });
        cursor = Math.max(cursor, other.x1);
      }
      if (cursor < item.x1) parts.push({ x0: cursor, x1: item.x1 });
      for (const part of parts) {
        if (part.x1 - part.x0 < least) continue;
        // A cut piece stands for its share of the time.
        const share = (part.x1 - part.x0) / whole;
        const span = item.to - item.from;
        const piece: Draft =
          share >= 1
            ? item
            : {
                ...part,
                level,
                from: item.from + (span * (part.x0 - item.x0)) / whole,
                to: item.from + (span * (part.x1 - item.x0)) / whole,
                ms: item.ms * share,
                byKind: Object.fromEntries(Object.entries(item.byKind).map(([kind, ms]) => [kind, (ms as number) * share])),
              };
        const last = mine[mine.length - 1];
        if (last && piece.x0 <= last.x1) absorb(last, piece);
        else mine.push(piece === item ? { ...item, byKind: { ...item.byKind } } : piece);
      }
    }
    placed.push(...mine);
  }

  placed.sort((left, right) => left.x0 - right.x0);
  return placed.map((item, index) => {
    const before = placed[index - 1];
    const after = placed[index + 1];
    let kind: LevelKind = item.level === 3 ? "活跃" : item.level === 2 ? "挂机" : "后台";
    let most = -1;
    for (const [name, ms] of Object.entries(item.byKind) as [LevelKind, number][]) {
      if (ms > most) {
        most = ms;
        kind = name;
      }
    }
    return {
      x0: item.x0,
      x1: item.x1,
      level: item.level,
      kind,
      joinL: item.level > 1 && before !== undefined && before.level > 1 && before.x1 === item.x0,
      joinR: item.level > 1 && after !== undefined && after.level > 1 && after.x0 === item.x1,
      from: item.from,
      to: item.to,
      ms: item.ms,
      byKind: item.byKind,
    };
  });
}

/**
 * The corner radius of a block `w` × `h` px. A block is a rounded RECTANGLE at every zoom, never a pill or a bead:
 * at most 3px and never more than a quarter of the shorter side; 1px at most under 6px wide; square under 3px.
 */
export function rectRadius(w: number, h: number): number {
  if (w < 3 || h < 3) return 0;
  const quarter = Math.min(w, h) / 4;
  return Math.min(w < 6 ? 1 : 3, quarter);
}

/** Where anything is drawn at all: the segments joined wherever they touch. For a line that runs under the blocks. */
export function runsOf(segs: { x0: number; x1: number }[]): { x0: number; x1: number }[] {
  const out: { x0: number; x1: number }[] = [];
  for (const seg of segs) {
    const last = out[out.length - 1];
    if (last && seg.x0 <= last.x1) last.x1 = Math.max(last.x1, seg.x1);
    else out.push({ x0: seg.x0, x1: seg.x1 });
  }
  return out;
}
