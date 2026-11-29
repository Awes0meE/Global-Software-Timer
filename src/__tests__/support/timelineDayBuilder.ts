// Hand-built timeline days for the pure timeline helpers (palette, levels, day shape). Not real usage records.
// Not a test file itself (no `.test`).
//
// Instants are UTC and the day's bounds are passed explicitly: timelineModel.test.ts switches TZ to New York and
// cannot switch it back, and nothing here reads a wall clock.
import type { TimelineDayStatus, TimelineStartReason, TimelineSummary } from "../../api";
import { parseTimeline, type TimelineDay } from "../../timeline/model";

export const MINUTE = 60_000;
export const HOUR = 3_600_000;
/** 2026-11-27 00:00 UTC, the fixtures' day. */
export const T0 = Date.UTC(2026, 10, 27);
export const T_END = T0 + 24 * HOUR;
/** An instant of the fixtures' day. */
export const h = (hours: number, minutes = 0, seconds = 0) => T0 + hours * HOUR + minutes * MINUTE + seconds * 1000;

const iso = (ms: number) => new Date(ms).toISOString().replace("Z", "+00:00");

export interface SegmentSpec {
  start: number;
  end: number;
  /** null: the desktop, or (with `hidden`) a hidden software the command masked. */
  key: string | null;
  active?: boolean;
  hidden?: boolean;
  reason?: TimelineStartReason;
  seconds?: number;
}

export interface RunningSpec {
  key: string;
  run: [number, number][];
  windows?: [number, number][];
}

export interface DaySpec {
  segments?: SegmentSpec[];
  running?: RunningSpec[];
  status?: TimelineDayStatus;
  collectionStartedAt?: number;
  /** Defaults to the next morning: a past day. */
  generatedAt?: number;
  /** Keys marked `is_hidden` (shown, as with 包含隐藏软件 on). */
  hiddenKeys?: string[];
  /** The day's length: 23 or 25 on a clock-change day. Defaults to 24, ending at T_END. */
  dayHours?: number;
}

export function buildSummary(spec: DaySpec): TimelineSummary {
  const segments = (spec.segments ?? []).map((row) => ({
    start: iso(row.start),
    end: iso(row.end),
    seconds: row.seconds ?? Math.round((row.end - row.start) / 1000),
    focus_identity_key: row.hidden ? null : row.key,
    focus_hidden: row.hidden ?? false,
    is_active: row.active ?? true,
    start_reason: row.reason ?? ("focus_changed" as TimelineStartReason),
  }));
  // The command's merges, in array order: a focus band folds `activity_changed` rows into the one before.
  const focus: TimelineSummary["focus_segments"] = [];
  for (const row of segments) {
    const last = focus[focus.length - 1];
    if (last && row.start_reason === "activity_changed") {
      last.end = row.end;
      last.seconds += row.seconds;
    } else {
      focus.push({
        start: row.start,
        end: row.end,
        seconds: row.seconds,
        focus_identity_key: row.focus_identity_key,
        focus_hidden: row.focus_hidden,
      });
    }
  }
  const running = spec.running ?? [];
  const hidden = new Set(spec.hiddenKeys ?? []);
  const keys = new Set<string>([
    ...running.map((entry) => entry.key),
    ...segments.flatMap((row) => (row.focus_identity_key === null ? [] : [row.focus_identity_key])),
  ]);
  const status = spec.status ?? "collected";
  const dayEnd = T0 + (spec.dayHours ?? 24) * HOUR;
  return {
    date: "2026-11-27",
    day_start: iso(T0),
    day_end: iso(dayEnd),
    generated_at: iso(spec.generatedAt ?? dayEnd + 9 * HOUR),
    day_status: status,
    collection_started_at:
      status === "collection_started" ? iso(spec.collectionStartedAt ?? h(12)) : iso(T0 - 30 * 24 * HOUR),
    first_recorded_date: "2026-10-01",
    segments,
    focus_segments: focus,
    active_segments: segments.map(({ start, end, seconds, is_active }) => ({ start, end, seconds, is_active })),
    running: running.map((entry) => ({
      identity_key: entry.key,
      intervals: entry.run.map(([start, end]) => ({ start: iso(start), end: iso(end), open: false })),
      window_intervals: (entry.windows ?? []).map(([start, end]) => ({ start: iso(start), end: iso(end) })),
      window_seconds: (entry.windows ?? []).reduce((sum, [start, end]) => sum + (end - start) / 1000, 0),
    })),
    software: [...keys].sort().map((key) => ({
      identity_key: key,
      display_name: key,
      icon_url: null,
      is_hidden: hidden.has(key),
    })),
  };
}

export const buildDay = (spec: DaySpec): TimelineDay => parseTimeline(buildSummary(spec));

/** A deterministic sequence in [0, 1) (mulberry32). */
export function sequence(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The size of the preview's ?stress day: `rows` segments over the whole day among 14 software (with the desktop,
 * idle rows and a hidden one), 14 more software in the background, every focused software with windows around
 * its 专注.
 */
export function stressSpec(rows = 5000): DaySpec {
  const random = sequence(5000);
  const focusKeys = Array.from({ length: 14 }, (_, index) => `app:f${String(index).padStart(2, "0")}`);
  const segments: SegmentSpec[] = [];
  const step = (24 * HOUR) / rows;
  let previous: string | null = null;
  for (let index = 0; index < rows; index += 1) {
    const roll = random();
    const key = roll < 0.08 ? null : focusKeys[Math.floor(random() * random() * focusKeys.length)];
    const active = random() > 0.15;
    const same = key === previous;
    segments.push({
      start: T0 + Math.round(index * step),
      end: T0 + Math.round((index + 1) * step),
      key,
      active,
      hidden: key === null && roll < 0.02,
      reason: index === 0 ? "day_changed" : same ? "activity_changed" : "focus_changed",
    });
    previous = key;
  }
  const running: RunningSpec[] = focusKeys.map((key) => {
    const windows: [number, number][] = [];
    for (const row of segments) {
      if (row.key !== key || row.hidden) continue;
      const last = windows[windows.length - 1];
      const start = Math.max(T0, row.start - 2 * MINUTE);
      const end = Math.min(T_END, row.end + 3 * MINUTE);
      if (last && start <= last[1]) last[1] = Math.max(last[1], end);
      else windows.push([start, end]);
    }
    return { key, run: [[T0, T_END]], windows };
  });
  for (let index = 0; index < 14; index += 1) {
    const start = T0 + Math.floor(random() * 12) * HOUR;
    running.push({ key: `app:b${String(index).padStart(2, "0")}`, run: [[start, Math.min(T_END, start + (2 + Math.floor(random() * 10)) * HOUR)]] });
  }
  return { segments, running };
}
