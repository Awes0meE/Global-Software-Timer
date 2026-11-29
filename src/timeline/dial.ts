/**
 * The replay dial (回放页) as pure geometry and arithmetic: no DOM, no React. The dial is drawn in a square of
 * DIAL_UNITS units whatever its size in px; angles are degrees clockwise from 12 o'clock and one turn is the whole
 * day, 00:00 at the top. A transition that draws the dial's ring outside the dial (the train into 回放) reads the
 * same functions, so its ring and the dial's agree bar for bar.
 *
 * The 专注 ring is one bar per DIAL_CELLS cell (a quarter hour on a 24-hour day), standing on a fine rail: as long
 * as that cell was 活跃 (BAR_MIN when all of it was 挂机, BAR_MIN + BAR_RISE when all of it was 活跃), hollow where
 * 挂机 held most of it, absent where nothing had the 专注. Under the hand, and under the pointer, the bars swell like
 * the icons of a dock: SWELL_OUT further out and SWELL_IN further in at the very place, a little wider (SWELL_W),
 * falling off over a few neighbours (SWELL_SIGMA, in bars).
 */
import { DESKTOP, DIAL_CELLS, dialCells, nowOf, softwareKey } from "./dayShape";
import { blanksForDay, type TimelineDay } from "./model";
import { colorProperty } from "./palette";

export { DIAL_CELLS };

export const DIAL_UNITS = 720;
/** The centre, in dial units. */
export const DIAL_C = DIAL_UNITS / 2;
const C = DIAL_C;

/** The 专注 ring: the radius of its centre line and its thickness. The bars stand on its inner edge. */
export const R_RING = 276;
export const RING_W = 26;
export const RING_IN = R_RING - RING_W / 2;
export const RING_OUT = R_RING + RING_W / 2;
/** The fine rail under the bars. */
export const R_RAIL = RING_IN - 5.5;
/** Just inside the bars: where the click zone and the inner card start. */
export const R_ACTIVE = 253;
export const R_FACE = 240;
export const R_TICK_IN = 313;
export const R_TICK_OUT = 323;
export const R_LABEL = 345;
/** The ring of running software's icons round the hub. */
export const R_ORBIT = 176;
export const R_HUB = 104;
export const CELL_DEG = 360 / DIAL_CELLS;

export const BAR_W = 13.4;
export const BAR_RX = 3;
export const BAR_MIN = 12;
export const BAR_RISE = 12;
export const SWELL_OUT = 21;
export const SWELL_IN = 3;
export const SWELL_W = 2.8;
export const SWELL_SIGMA = 2.3;
/** Bars further than this from a swell's centre stay at rest. */
export const SWELL_REACH = 7;
/** How much of the hand's swell the pointer's has. */
export const SWELL_POINTER = 0.82;

/** The hand (TowerHand at the dial's size): its stem starts at the hub disc's edge, its spade stops short of the bars. */
export const HAND_ROOT = R_HUB - 1;
export const HAND_REACH = RING_IN - 4;
export const HAND_HEAD = 2;
export const HAND_STEM: readonly [number, number] = [6.8, 4.8];

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** 0..1: how much bar `index` swells with the swell's centre `cells` cells into the day. */
export const swellAt = (index: number, cells: number): number => Math.exp(-(((index + 0.5 - cells) / SWELL_SIGMA) ** 2));

/** A bar's length at rest, in dial units outward from the ring's inner edge, for the cell's 活跃 share (0..1). */
export const barLength = (activeShare: number): number => BAR_MIN + BAR_RISE * clamp01(activeShare);

/** A bar drawn pointing up from the centre (the dial turns it to its cell), swollen by `swell` (0..1). */
export function barRect(length: number, swell: number): { x: number; y: number; width: number; height: number } {
  const width = BAR_W + swell * SWELL_W;
  return {
    x: C - width / 2,
    y: C - RING_IN - length - swell * SWELL_OUT,
    width,
    height: length + swell * (SWELL_OUT + SWELL_IN),
  };
}

/** How much bar `index` swells with the hand at `hand` cells (risen `handUp`, 0..1) and the pointer at `pointer`. */
export function swellFor(index: number, hand: number, handUp: number, pointer: number, pointerUp: number): number {
  const fromHand = handUp * swellAt(index, hand);
  const fromPointer = pointerUp > 0.002 ? SWELL_POINTER * pointerUp * swellAt(index, pointer) : 0;
  return Math.max(fromHand, fromPointer);
}

/** The bars a swell centred `cells` cells into the day reaches, first and last index. */
export function swellRange(cells: number): [number, number] {
  return [Math.max(0, Math.floor(cells - SWELL_REACH)), Math.min(DIAL_CELLS - 1, Math.ceil(cells + SWELL_REACH))];
}

export interface DialBar {
  index: number;
  /** The cell, epoch ms. */
  start: number;
  end: number;
  /** The software that held most of the cell; null for hidden software. */
  key: string | null;
  /** Most of that was 挂机: the bar is hollow. */
  idle: boolean;
  /** No colour of its own (hidden software): a clear glass bar. */
  plain: boolean;
  /** How much of the cell was 活跃, 0..1. */
  activeShare: number;
  /** barLength(activeShare). */
  length: number;
}

const barsCache = new WeakMap<TimelineDay, DialBar[]>();

/** The day's bars, 00:00 first: one for every cell something (a software, or hidden software) had the 专注 in. */
export function dialBars(day: TimelineDay): DialBar[] {
  const cached = barsCache.get(day);
  if (cached) return cached;
  const bars: DialBar[] = [];
  dialCells(day).forEach((cell, index) => {
    if (cell.id === null || cell.id === DESKTOP) return;
    const key = softwareKey(cell.id);
    bars.push({
      index,
      start: cell.start,
      end: cell.end,
      key,
      idle: cell.idle,
      plain: key === null || colorProperty(day, key) === null,
      activeShare: cell.activeShare,
      length: barLength(cell.activeShare),
    });
  });
  barsCache.set(day, bars);
  return bars;
}

// ---------------------------------------------------------------------------------------------------------------
// Time and angle

/** How many cells of the day lie before `t`, 0..DIAL_CELLS (never before 00:00 or after 24:00). */
export function cellsAt(day: TimelineDay, t: number): number {
  const span = day.dayEnd - day.dayStart;
  if (!(span > 0)) return 0;
  return Math.min(DIAL_CELLS, Math.max(0, ((t - day.dayStart) / span) * DIAL_CELLS));
}

/** The angle of `t`, degrees clockwise from 00:00 at the top. */
export const angleAt = (day: TimelineDay, t: number): number => cellsAt(day, t) * CELL_DEG;

/** A quarter hour of the local clock on the dial: a tick of the scale, and on every third hour a numeral. */
export interface DialMark {
  t: number;
  deg: number;
  /** The local wall clock there. */
  hour: number;
  minute: number;
}

const QUARTER_MS = 15 * 60_000;
/** The keys step the hand a quarter hour of the clock (Shift: a minute), whatever the day's length. */
export const KEY_STEP_MS = QUARTER_MS;
const marksCache = new WeakMap<TimelineDay, DialMark[]>();

/**
 * The scale: every local quarter hour of the day, where the hand points at it. 96 on a 24-hour day (exactly every
 * CELL_DEG); 92 or 100 on a day the clocks change, so the numerals agree with the readout's clock.
 */
export function dialMarks(day: TimelineDay): DialMark[] {
  const cached = marksCache.get(day);
  if (cached) return cached;
  const marks: DialMark[] = [];
  for (let t = day.dayStart; t < day.dayEnd; t += QUARTER_MS) {
    const clock = new Date(t);
    marks.push({ t, deg: angleAt(day, t), hour: clock.getHours(), minute: clock.getMinutes() });
  }
  marksCache.set(day, marks);
  return marks;
}

/** The dial's numerals: 00, 03 … 21 where that local hour first comes round (a day the clocks skip it has none). */
export function dialNumerals(day: TimelineDay): DialMark[] {
  const seen = new Set<number>();
  return dialMarks(day).filter((mark) => {
    if (mark.minute !== 0 || mark.hour % 3 !== 0 || seen.has(mark.hour)) return false;
    seen.add(mark.hour);
    return true;
  });
}

/** The instant at an angle (0..360). */
export const timeAtAngle = (day: TimelineDay, deg: number): number =>
  day.dayStart + (Math.min(360, Math.max(0, deg)) / 360) * (day.dayEnd - day.dayStart);

/** A point of the dial, in dial units. */
export function polar(r: number, deg: number): [number, number] {
  const rad = (deg * Math.PI) / 180;
  return [C + r * Math.sin(rad), C - r * Math.cos(rad)];
}

/** Where a pointer `dx`, `dy` px from the centre of a dial `size` px wide is: its radius in dial units and angle. */
export function locate(dx: number, dy: number, size: number): { radius: number; deg: number } {
  const radius = size > 0 ? (Math.hypot(dx, dy) / (size / 2)) * C : 0;
  const deg = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
  return { radius, deg };
}

/** A press here seeks: the ring, its scale and its numerals. */
export const inSeekZone = (radius: number): boolean => radius >= R_ACTIVE - 10 && radius <= R_LABEL + 12;

/** The pointer reads a cell and swells the bars here: over the bars. */
export const inBarBand = (radius: number): boolean => radius >= RING_IN - 8 && radius <= RING_OUT + 22;

/** A press here takes the hand: within 12 units of its line, between the hub and the bars. */
export function onHand(radius: number, deg: number, handDeg: number): boolean {
  if (radius <= R_HUB || radius >= R_RING + 20) return false;
  const off = Math.abs(((deg - handDeg + 540) % 360) - 180);
  return (off * Math.PI * radius) / 180 < 12;
}

/** The cell under an angle. */
export const cellAtAngle = (deg: number): number => Math.min(DIAL_CELLS - 1, Math.max(0, Math.floor(deg / CELL_DEG)));

/** A drag across 00:00 does not wrap: the hand stops at the end of the day it came from. */
export function dragAngle(previous: number, deg: number): number {
  if (Math.abs(deg - previous) > 180) return previous > 180 ? 360 : 0;
  return deg;
}

/** A jump of more than this many degrees (a click on the ring, 从头开始) is a sweep: the hand eases off and in. */
export const SWEEP_FROM = 16;
/** How long the hand sweeps over `deg` degrees, ms before 动画速度: a short hop is quick, a long way takes its time. */
export const sweepMs = (deg: number): number => Math.round(480 + 560 * Math.min(1, Math.abs(deg) / 240));

// ---------------------------------------------------------------------------------------------------------------
// Playback

/** Nothing was recorded here: playback runs through it this many times faster. */
export const BLANK_PACE = 8;

/** The last instant playback goes to: 此刻 today, the day's end on a past day. */
export const playbackEnd = (day: TimelineDay): number => nowOf(day);

/** Where 从头开始 goes: the day's first record, else the day's start. */
export const playbackStart = (day: TimelineDay): number => Math.max(day.dayStart, day.segments[0]?.start ?? day.dayStart);

/** `t` lies in a stretch without a record (the future aside). */
export function inBlank(day: TimelineDay, t: number): boolean {
  return blanksForDay(day).some((blank) => blank.kind !== "future" && blank.start <= t && t < blank.end);
}

/**
 * The playhead `dt` ms of real time after `t`, playing `minutesPerSecond` minutes of the day a second (BLANK_PACE
 * times that where nothing was recorded), never past playbackEnd.
 */
export function playStep(day: TimelineDay, t: number, dt: number, minutesPerSecond: number): number {
  const pace = minutesPerSecond * 60 * (inBlank(day, t) ? BLANK_PACE : 1);
  return Math.min(playbackEnd(day), t + Math.max(0, dt) * pace);
}

// ---------------------------------------------------------------------------------------------------------------
// The ring in px, for whoever draws it outside the dial

export interface RingGeometry {
  /** The dial's drawn size in px (it is square). */
  size: number;
  /** Px per dial unit. */
  unit: number;
  /** The centre, in px from the dial's top-left corner. */
  cx: number;
  cy: number;
  /** The 专注 ring in px: the bars stand on rInner; rOuter is RING_W units further out. */
  rInner: number;
  rOuter: number;
}

/** Where the 专注 ring sits in a dial drawn `size` px wide. */
export function ringGeometry(size: number): RingGeometry {
  const unit = size / DIAL_UNITS;
  return { size, unit, cx: size / 2, cy: size / 2, rInner: RING_IN * unit, rOuter: RING_OUT * unit };
}

export interface ViewportRing {
  cx: number;
  cy: number;
  rInner: number;
  rOuter: number;
}

/** The 专注 ring in viewport px, from the bounding rect of the dial (`[data-replay-dial]`, a square). */
export function ringInViewport(dial: { left: number; top: number; width: number }): ViewportRing {
  const ring = ringGeometry(dial.width);
  return { cx: dial.left + ring.cx, cy: dial.top + ring.cy, rInner: ring.rInner, rOuter: ring.rOuter };
}
