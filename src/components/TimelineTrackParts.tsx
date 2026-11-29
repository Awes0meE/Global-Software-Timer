// What the 全天轨迹 track, its hover and the 这一刻 card share: a software's colour as a custom property, an icon
// at any size, the edge chip's glyph, the ruler's tick plan, the close-in 专注 runs and a few small measures.
import { useSyncExternalStore, type CSSProperties } from "react";
import { formatDurationZh } from "../i18n";
import { DESKTOP, HIDDEN } from "../timeline/dayShape";
import { colorProperty } from "../timeline/palette";
import type { Segment, TimelineDay } from "../timeline/model";
import { SoftwareIcon } from "./SoftwareIcon";
// .tl-ico lives with the track's styles; the 这一刻 card uses it too.
import "./TimelineTrack.css";

export const MINUTE = 60_000;
export const HOUR = 3_600_000;

/**
 * `--tl-c`: a software's colour for the CSS of whatever is drawn in it. The page sets the `--tl-sw-<index>` values
 * on its root (palette.ts `paletteProperties`); until it does, and for hidden software and the desktop, it is the
 * neutral --faint.
 */
export function tintStyle(day: TimelineDay, key: string | null): CSSProperties {
  const property = colorProperty(day, key);
  return { "--tl-c": property === null ? "var(--faint)" : `var(${property}, var(--faint))` } as CSSProperties;
}

/** Software without a colour of its own: hidden software and the desktop. */
export const isPlain = (day: TimelineDay, key: string | null) => colorProperty(day, key) === null;

/** A software's icon at `size` px. */
export function TrackIcon({ day, id, size }: { day: TimelineDay; id: string; size: number }) {
  const info = day.software.get(id);
  return (
    <span className="tl-ico" style={{ "--tl-ico": `${size}px` } as CSSProperties}>
      <SoftwareIcon app={{ display_name: info?.name ?? id, icon_url: info?.iconUrl ?? null }} size="sm" />
    </span>
  );
}

/** The edge chip's chevron; `flip` points it right. */
export const EdgeGlyph = ({ flip }: { flip?: boolean }) => (
  <svg viewBox="0 0 8 10" width="7" height="9" aria-hidden="true" style={flip ? { transform: "scaleX(-1)" } : undefined}>
    <path d="M5.6 1.4 2.2 5l3.4 3.6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** The ruler's labelled and plain tick steps for a span of the 视窗. */
export function tickPlan(span: number): { major: number; minor: number } {
  if (span > 18 * HOUR) return { major: 2 * HOUR, minor: HOUR };
  if (span > 8 * HOUR) return { major: HOUR, minor: HOUR / 2 };
  if (span > 3 * HOUR) return { major: HOUR / 2, minor: HOUR / 6 };
  // 自动 on a short day (2 to 3 hours): a label every 5 minutes would run into the next one.
  if (span > 1.5 * HOUR) return { major: HOUR / 4, minor: HOUR / 12 };
  if (span > HOUR / 2) return { major: HOUR / 12, minor: HOUR / 60 };
  return { major: HOUR / 60, minor: HOUR / 360 };
}

export interface Tick {
  time: number;
  major: boolean;
}

/**
 * The ruler's ticks in [from, to], on local wall-clock boundaries: real time is walked in steps of at most an hour
 * and an instant is kept when its local minute of the day is a multiple of the step. On a 25-hour day the repeated
 * hour is ticked twice, on a 23-hour day the skipped one not at all.
 */
export function ticksIn(day: TimelineDay, from: number, to: number, plan: { major: number; minor: number }): Tick[] {
  const ticks: Tick[] = [];
  const walk = Math.min(plan.minor, HOUR);
  const minorSeconds = Math.round(plan.minor / 1000);
  const majorSeconds = Math.round(plan.major / 1000);
  const first = day.dayStart + Math.ceil((Math.max(from, day.dayStart) - day.dayStart) / walk) * walk;
  const last = Math.min(to, day.dayEnd);
  for (let time = first; time <= last + 1; time += walk) {
    const date = new Date(time);
    const seconds = time >= day.dayEnd ? 0 : date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds();
    if (seconds % minorSeconds !== 0) continue;
    ticks.push({ time, major: seconds % majorSeconds === 0 });
  }
  return ticks;
}

export interface Run {
  x0: number;
  x1: number;
  /** A software key, DESKTOP or HIDDEN. */
  id: string;
  idle: boolean;
  /** The run's own time, epoch ms: it may reach past [a, b). */
  start: number;
  end: number;
}

/**
 * Close in: the 专注 of [a, b) as it was recorded, one run per stretch of one software in one state, side by side.
 * After a clock set back two records cover the same instants: there the one that starts later is shown, as the
 * 这一刻 card reads it (model.ts, `dockAt`), and the one under it shows again where the later one ends. So no two
 * runs overlap, and a run's own time is only the part of its record that is shown.
 */
export function focusRuns(day: TimelineDay, a: number, b: number, scale: (t: number) => number): Run[] {
  const runs: Run[] = [];
  const show = (segment: Segment, start: number, end: number) => {
    if (end <= a || start >= b || end <= start) return;
    const x0 = scale(Math.max(start, a));
    const x1 = scale(Math.min(end, b));
    const id = segment.focusHidden ? HIDDEN : (segment.focusKey ?? DESKTOP);
    const idle = !segment.isActive;
    const last = runs[runs.length - 1];
    if (last && last.id === id && last.idle === idle && x0 - last.x1 < 1) {
      last.x1 = Math.max(last.x1, x1);
      last.end = Math.max(last.end, end);
    } else {
      runs.push({ x0, x1, id, idle, start, end });
    }
  };
  // The records still covering `cursor`, by start: the last one is shown. Every record is pushed and popped once.
  const open: Segment[] = [];
  let cursor = -Infinity;
  /** Shows what is open from `cursor` up to `until`. */
  const showUntil = (until: number) => {
    while (open.length > 0 && cursor < until) {
      const top = open[open.length - 1];
      if (top.end <= cursor) {
        open.pop();
        continue;
      }
      const end = Math.min(top.end, until);
      show(top, cursor, end);
      cursor = end;
    }
  };
  // The records before the first one that reaches past a all end by a: nothing of theirs is shown, and a record
  // is only ever covered by later ones. Skip them.
  const { segments, segmentMaxEnd } = day;
  let low = 0;
  let high = segments.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (segmentMaxEnd[middle] > a) high = middle;
    else low = middle + 1;
  }
  for (let index = low; index < segments.length; index += 1) {
    const segment = segments[index];
    showUntil(segment.start);
    // Records past b only cut the one shown before them.
    if (segment.start >= b) return runs;
    cursor = Math.max(cursor, segment.start);
    open.push(segment);
  }
  showUntil(Infinity);
  return runs;
}

/** How long a stretch was, as the band's hover card writes it: seconds under a minute, else hours and minutes. */
export function lengthText(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds}秒` : formatDurationZh(seconds, "hours_minutes");
}

let measure: OffscreenCanvasRenderingContext2D | null | undefined;

/** The width of a tile's name in the UI font at 12px / 500, so a name is printed whole only where it fits. */
export function labelWidth(text: string): number {
  if (measure === undefined) {
    measure = null;
    if (typeof OffscreenCanvas === "function") {
      measure = new OffscreenCanvas(1, 1).getContext("2d");
      if (measure) measure.font = `500 12px ${getComputedStyle(document.body).fontFamily || "sans-serif"}`;
    }
  }
  return measure ? measure.measureText(text).width : text.length * 8;
}

/** A short window (down to 1180×760): fewer software rows and a tighter band (the CSS has the same query). */
const SHORT_WINDOW = "(max-height: 820px)";

function subscribeShort(onChange: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => {};
  const media = window.matchMedia(SHORT_WINDOW);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

const isShort = () => typeof window.matchMedia === "function" && window.matchMedia(SHORT_WINDOW).matches === true;

/** Whether the window is short, followed live. */
export function useShortWindow(): boolean {
  return useSyncExternalStore(subscribeShort, isShort, () => false);
}
