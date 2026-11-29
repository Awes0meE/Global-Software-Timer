/**
 * The shape of a day, as the 专注 band, the 自动 zoom, the replay key and the replay dial read it. Pure: no DOM, no
 * React. Instants are epoch ms; names follow docs/time-naming.md.
 *
 * Where a stretch of 专注 has no software key, it is named by one of two ids that can never be a key: DESKTOP (the
 * desktop or an unrecognised window) and HIDDEN (a hidden software the command masked).
 */
import type { Viewport } from "./geometry";
import { blanksForDay, type FocusSegment, type Interval, type TimelineDay } from "./model";

export const DESKTOP = "\u0000desktop";
export const HIDDEN = "\u0000hidden";

const MINUTE = 60_000;
const HOUR = 3_600_000;
/** Stretches this close together read as touching (the model's own tolerance). */
const TOUCH_MS = 1000;

/** A cell's or stretch's id as a software key; null for the desktop, hidden software and an empty cell. */
export const softwareKey = (id: string | null): string | null => (id === null || id === DESKTOP || id === HIDDEN ? null : id);

/** The last instant the day has anything for: 此刻 today, the day's end on a past day, its start on a future one. */
export const nowOf = (day: TimelineDay): number => Math.min(Math.max(day.generatedAt, day.dayStart), day.dayEnd);

/** The day's recorded stretches: everything that is not a blank (`blanksForDay`). */
export function recordedBlocks(day: TimelineDay): Interval[] {
  const blanks = blanksForDay(day)
    .slice()
    .sort((left, right) => left.start - right.start);
  const out: Interval[] = [];
  let cursor = day.dayStart;
  for (const blank of blanks) {
    if (blank.start - cursor > TOUCH_MS) out.push({ start: cursor, end: blank.start });
    cursor = Math.max(cursor, blank.end);
  }
  if (day.dayEnd - cursor > TOUCH_MS) out.push({ start: cursor, end: day.dayEnd });
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Fixed cells

export interface Cell extends Interval {
  /** A software key, DESKTOP or HIDDEN; null where too little of the cell was recorded. */
  id: string | null;
  /** Most of that software's time in the cell was 挂机. */
  idle: boolean;
  /** The recorded part of the cell (from = to = start for an empty cell). */
  from: number;
  to: number;
  /**
   * How much of the cell was 活跃 (the whole machine, from `activeSegments`), 0..1 of the cell's length: the dial's
   * bar is as long as this. Capped at 1 where a clock change records the same time twice.
   */
  activeShare: number;
}

/**
 * The 专注 of the day in fixed cells of `cellMs`, counted from the day's start: ceil(day length / cellMs) cells, so a
 * fixed 15 minutes gives 92 or 100 cells on a 23- or 25-hour day. The dial and the replay key always have 96 cells
 * and read `dialCells` instead. A cell takes the software that held most of it, and is 挂机 when most of that was; a
 * cell with less than a quarter of what it could hold recorded (up to 此刻) has no software. No cells without a
 * positive `cellMs`.
 */
export function focusCells(day: TimelineDay, cellMs: number): Cell[] {
  if (!(cellMs > 0)) return [];
  const now = nowOf(day);
  const count = Math.max(0, Math.ceil((day.dayEnd - day.dayStart) / cellMs));
  const cellOf = (t: number) => Math.floor((t - day.dayStart) / cellMs);
  const tallies = Array.from({ length: count }, () => ({
    by: new Map<string, { ms: number; idle: number }>(),
    from: Infinity,
    to: -Infinity,
  }));
  for (const segment of day.segments) {
    const s = Math.max(segment.start, day.dayStart);
    const e = Math.min(segment.end, now);
    if (e <= s) continue;
    const id = segment.focusHidden ? HIDDEN : (segment.focusKey ?? DESKTOP);
    const last = Math.min(count - 1, cellOf(e - 1));
    for (let index = cellOf(s); index <= last; index += 1) {
      const left = day.dayStart + index * cellMs;
      const a = Math.max(s, left);
      const b = Math.min(e, left + cellMs);
      if (b <= a) continue;
      const tally = tallies[index];
      const entry = tally.by.get(id) ?? { ms: 0, idle: 0 };
      entry.ms += b - a;
      if (!segment.isActive) entry.idle += b - a;
      tally.by.set(id, entry);
      tally.from = Math.min(tally.from, a);
      tally.to = Math.max(tally.to, b);
    }
  }

  const activeMs = new Array<number>(count).fill(0);
  for (const segment of day.activeSegments) {
    if (!segment.isActive) continue;
    const s = Math.max(segment.start, day.dayStart);
    const e = Math.min(segment.end, day.dayEnd);
    if (e <= s) continue;
    const last = Math.min(count - 1, cellOf(e - 1));
    for (let index = cellOf(s); index <= last; index += 1) {
      const left = day.dayStart + index * cellMs;
      activeMs[index] += Math.max(0, Math.min(e, left + cellMs) - Math.max(s, left));
    }
  }

  return tallies.map((tally, index) => {
    const start = day.dayStart + index * cellMs;
    const end = start + cellMs;
    const activeShare = Math.min(1, activeMs[index] / cellMs);
    let total = 0;
    let best: string | null = null;
    let bestEntry = { ms: 0, idle: 0 };
    for (const [id, entry] of tally.by) {
      total += entry.ms;
      if (entry.ms > bestEntry.ms) {
        best = id;
        bestEntry = entry;
      }
    }
    const room = Math.max(1, Math.min(end, now) - start);
    if (best === null || total < Math.min(cellMs, room) * 0.25) {
      return { start, end, id: null, idle: false, from: start, to: start, activeShare };
    }
    return { start, end, id: best, idle: bestEntry.idle > bestEntry.ms / 2, from: tally.from, to: tally.to, activeShare };
  });
}

/** The dial's and the replay key's cells in a day: a quarter hour on a 24-hour day. */
export const DIAL_CELLS = 96;

/** `focusCells` in DIAL_CELLS cells of a 96th of the day each, whatever the day's length (23, 24 or 25 hours). */
export const dialCells = (day: TimelineDay): Cell[] => focusCells(day, (day.dayEnd - day.dayStart) / DIAL_CELLS);

// ---------------------------------------------------------------------------------------------------------------
// 专注 seen from afar: stretches of work

export interface Stretch extends Interval {
  /** The software that held the most 专注 around here: a software key, or HIDDEN. */
  id: string;
  /** How much of the stretch was 挂机, 0..1. */
  idleShare: number;
  /** The 挂机 inside it. */
  idleParts: Interval[];
}

const STRETCH_CELLS = [1, 2, 5, 10, 15, 30].map((minutes) => minutes * MINUTE);

/**
 * The day's 专注 as stretches at least `minPx` wide at `msPerPx`: the day is counted in cells about 5px wide,
 * every cell takes the software with the most 专注 around it (a weighted neighbourhood of about 25px, never across
 * a break in the record), neighbours of one software join, and a stretch too short to read joins a neighbour, the
 * two taking the software with the most 专注 between them. Seen from afar the band shows what the time mostly went
 * to, not every switch; the lanes keep those. The desktop is never a stretch.
 */
export function focusStretches(day: TimelineDay, msPerPx: number, minPx: number): Stretch[] {
  if (!(msPerPx > 0)) return [];
  const now = nowOf(day);
  const cellMs = STRETCH_CELLS.find((ms) => ms / msPerPx >= 5) ?? STRETCH_CELLS[STRETCH_CELLS.length - 1];
  const count = Math.max(0, Math.ceil((day.dayEnd - day.dayStart) / cellMs));
  const tallies = Array.from({ length: count }, () => ({
    by: new Map<string, number>(),
    idle: 0,
    total: 0,
    from: Infinity,
    to: -Infinity,
  }));
  for (const segment of day.segments) {
    const s = Math.max(segment.start, day.dayStart);
    const e = Math.min(segment.end, now);
    if (e <= s) continue;
    const id = segment.focusHidden ? HIDDEN : (segment.focusKey ?? DESKTOP);
    const lastIndex = Math.min(count - 1, Math.floor((e - 1 - day.dayStart) / cellMs));
    for (let index = Math.floor((s - day.dayStart) / cellMs); index <= lastIndex; index += 1) {
      const left = day.dayStart + index * cellMs;
      const a = Math.max(s, left);
      const b = Math.min(e, left + cellMs);
      if (b <= a) continue;
      const tally = tallies[index];
      tally.by.set(id, (tally.by.get(id) ?? 0) + (b - a));
      tally.total += b - a;
      if (!segment.isActive && id !== DESKTOP) tally.idle += b - a;
      tally.from = Math.min(tally.from, a);
      tally.to = Math.max(tally.to, b);
    }
  }
  const valid = tallies.map((tally, index) => {
    const start = day.dayStart + index * cellMs;
    const room = Math.max(1, Math.min(start + cellMs, now) - start);
    return tally.total >= Math.min(cellMs, room) * 0.25;
  });

  // Every cell's software: the most 专注 in its neighbourhood.
  const reach = Math.min(4, Math.max(1, Math.round(10 / (cellMs / msPerPx))));
  const winners: (string | null)[] = tallies.map((tally, index) => {
    if (!valid[index]) return null;
    if ((tally.by.get(DESKTOP) ?? 0) > tally.total * 0.7) return DESKTOP;
    const scores = new Map<string, number>();
    const add = (at: number, weight: number) => {
      for (const [id, ms] of tallies[at].by) scores.set(id, (scores.get(id) ?? 0) + ms * weight);
    };
    add(index, reach + 1);
    for (let step = 1; step <= reach && valid[index - step]; step += 1) add(index - step, reach + 1 - step);
    for (let step = 1; step <= reach && valid[index + step]; step += 1) add(index + step, reach + 1 - step);
    let best: string | null = null;
    let bestScore = 0;
    for (const [id, score] of scores) {
      if (id === DESKTOP) continue;
      if (score > bestScore || (score === bestScore && best !== null && (day.rank.get(id) ?? 0) < (day.rank.get(best) ?? 0))) {
        best = id;
        bestScore = score;
      }
    }
    return best ?? DESKTOP;
  });

  type RunOf = { i0: number; i1: number; id: string };
  const runs: RunOf[] = [];
  winners.forEach((id, index) => {
    if (id === null) return;
    const last = runs[runs.length - 1];
    if (last && last.i1 === index - 1 && last.id === id) last.i1 = index;
    else runs.push({ i0: index, i1: index, id });
  });
  // A run too short to read joins a neighbour, and the joined run is named again after the software with the most
  // 专注 inside it; so no long stretch grows by swallowing everything around it.
  const widthOf = (run: RunOf) => (tallies[run.i1].to - tallies[run.i0].from) / msPerPx;
  const touching = (left: RunOf | undefined, right: RunOf | undefined) => left !== undefined && right !== undefined && left.i1 + 1 === right.i0;
  /** How much of what was recorded in cells i0..i1 is `id`'s, 0..1. */
  const shareIn = (i0: number, i1: number, id: string): number => {
    let own = 0;
    let all = 0;
    for (let index = i0; index <= i1; index += 1) {
      own += tallies[index].by.get(id) ?? 0;
      all += tallies[index].total;
    }
    return all > 0 ? own / all : 0;
  };
  /** The software with the most 专注 in cells i0..i1. */
  const mostIn = (i0: number, i1: number): string => {
    const sums = new Map<string, number>();
    let all = 0;
    for (let index = i0; index <= i1; index += 1) {
      all += tallies[index].total;
      for (const [id, ms] of tallies[index].by) sums.set(id, (sums.get(id) ?? 0) + ms);
    }
    if ((sums.get(DESKTOP) ?? 0) > all * 0.7) return DESKTOP;
    let best = DESKTOP;
    let bestMs = 0;
    for (const [id, ms] of sums) {
      if (id === DESKTOP) continue;
      if (ms > bestMs || (ms === bestMs && (day.rank.get(id) ?? 0) < (day.rank.get(best) ?? Infinity))) {
        best = id;
        bestMs = ms;
      }
    }
    return best;
  };
  for (;;) {
    let pick = -1;
    let least = minPx;
    runs.forEach((run, index) => {
      const width = widthOf(run);
      if (width < least && (touching(runs[index - 1], run) || touching(run, runs[index + 1]))) {
        least = width;
        pick = index;
      }
    });
    if (pick < 0) break;
    const run = runs[pick];
    const prev = touching(runs[pick - 1], run) ? runs[pick - 1] : null;
    const next = touching(run, runs[pick + 1]) ? runs[pick + 1] : null;
    // Into the shorter side, so stretches stay about the same size instead of one swallowing the rest.
    const into = prev && next ? (widthOf(prev) <= widthOf(next) ? prev : next) : (prev ?? next);
    if (!into) break;
    into.i0 = Math.min(into.i0, run.i0);
    into.i1 = Math.max(into.i1, run.i1);
    into.id = mostIn(into.i0, into.i1);
    runs.splice(pick, 1);
    // Neighbours of one software are one stretch, as long as that software really holds most of it: a long
    // unbroken pill always means more than half of that time.
    for (let index = runs.length - 1; index > 0; index -= 1) {
      if (
        runs[index].id === runs[index - 1].id &&
        touching(runs[index - 1], runs[index]) &&
        shareIn(runs[index - 1].i0, runs[index].i1, runs[index].id) >= 0.5
      ) {
        runs[index - 1].i1 = runs[index].i1;
        runs.splice(index, 1);
      }
    }
  }

  return runs
    .filter((run) => run.id !== DESKTOP)
    .map((run) => {
      let idle = 0;
      let total = 0;
      const idleParts: Interval[] = [];
      for (let index = run.i0; index <= run.i1; index += 1) {
        const tally = tallies[index];
        idle += tally.idle;
        total += tally.total;
        if (tally.idle <= tally.total / 2) continue;
        const last = idleParts[idleParts.length - 1];
        if (last && tally.from - last.end < TOUCH_MS) last.end = tally.to;
        else idleParts.push({ start: tally.from, end: tally.to });
      }
      return { start: tallies[run.i0].from, end: tallies[run.i1].to, id: run.id, idleShare: total > 0 ? idle / total : 0, idleParts };
    });
}

// ---------------------------------------------------------------------------------------------------------------
// 自动: the 视窗 that fits what the day holds

/** What the day holds: its recorded stretches up to 此刻 and, before per-segment collection, the time anything ran. */
export function daySpans(day: TimelineDay): Interval[] {
  const now = nowOf(day);
  const spans: Interval[] = recordedBlocks(day)
    .map((block) => ({ start: block.start, end: Math.min(block.end, now) }))
    .filter((block) => block.end > block.start);
  const untilSegments = Math.min(day.segmentsFrom, now);
  if (untilSegments > day.dayStart) {
    for (const entry of day.running.values()) {
      for (const run of entry.run) {
        const start = Math.max(run.start, day.dayStart);
        const end = Math.min(run.end, untilSegments);
        if (end > start) spans.push({ start, end });
      }
    }
  }
  spans.sort((left, right) => left.start - right.start);
  const out: Interval[] = [];
  for (const span of spans) {
    const last = out[out.length - 1];
    if (last && span.start <= last.end + TOUCH_MS) last.end = Math.max(last.end, span.end);
    else out.push({ ...span });
  }
  return out;
}

export interface AutoFit {
  view: Viewport;
  /** A short lone stretch at the start of the day left outside the 视窗 (it gets a chip at that end of the axis). */
  before: Interval | null;
  /** The same at the end of a past day. */
  after: Interval | null;
}

/** A stretch at the day's edge shorter than this, and at least EDGE_APART from the rest, stays outside 自动. */
const EDGE_SHORT = HOUR;
const EDGE_APART = 3 * HOUR;
const FIT_STEP = HOUR / 2;
const FIT_AIR = 5 * MINUTE;
/** 自动 never shows less than this. */
const FIT_LEAST = 2 * HOUR;

/**
 * 自动: from the day's first record to 此刻 (today) or its last record, each end moved out to the next half hour
 * with at least 5 minutes of air, never less than 2 hours, inside the day. A short lone stretch at an edge of the
 * day is left out and reported instead; today the stretch that holds 此刻 always stays in. A day that holds nothing
 * is the whole day.
 */
export function autoFit(day: TimelineDay): AutoFit {
  const whole: AutoFit = { view: { start: day.dayStart, end: day.dayEnd }, before: null, after: null };
  const spans = daySpans(day);
  if (spans.length === 0) return whole;
  let first = 0;
  let last = spans.length - 1;
  const short = (span: Interval) => span.end - span.start < EDGE_SHORT;
  let before: Interval | null = null;
  let after: Interval | null = null;
  if (last > first && short(spans[first]) && spans[first + 1].start - spans[first].end >= EDGE_APART) {
    before = spans[first];
    first += 1;
  }
  if (!day.isToday && last > first && short(spans[last]) && spans[last].start - spans[last - 1].end >= EDGE_APART) {
    after = spans[last];
    last -= 1;
  }
  const from = spans[first].start;
  const to = day.isToday && after === null ? nowOf(day) : spans[last].end;
  // Inside the day first, then at least FIT_LEAST: widening first would let the clamp take the half hour back.
  let start = Math.max(day.dayStart, day.dayStart + Math.floor((from - FIT_AIR - day.dayStart) / FIT_STEP) * FIT_STEP);
  let end = Math.min(day.dayEnd, day.dayStart + Math.ceil((to + FIT_AIR - day.dayStart) / FIT_STEP) * FIT_STEP);
  if (end - start < FIT_LEAST) {
    end = Math.min(day.dayEnd, start + FIT_LEAST);
    start = Math.max(day.dayStart, end - FIT_LEAST);
  }
  if (before && before.end > start) before = null;
  if (after && after.start < end) after = null;
  return { view: { start, end }, before, after };
}

// ---------------------------------------------------------------------------------------------------------------
// The hero's figures

/**
 * The longest stretch one software held the 专注 without a break (挂机 inside it counts: it is still 专注), by its
 * credited seconds; the earlier of two as long. Never the desktop or a masked hidden software; null without one.
 *
 * A band is taken whole, even one the command returns reaching past the day's bounds (written under another time
 * zone): the day's own 专注 counts such a segment in full too (`shareOf` in model.ts opens a window edge at the
 * day's edge), so the longest stretch never holds more than the day's 专注 says it does.
 */
export function longestFocus(day: TimelineDay): FocusSegment | null {
  let best: FocusSegment | null = null;
  for (const band of day.focusSegments) {
    if (band.focusKey === null || band.focusHidden) continue;
    if (best === null || band.seconds > best.seconds) best = band;
  }
  return best;
}
