/**
 * Time ↔ x and the visible window of the timeline. All instants are epoch milliseconds; a day is
 * [dayStart, dayEnd) from the command, so 23- and 25-hour days keep their real length.
 */

export interface DayBounds {
  dayStart: number;
  dayEnd: number;
}

/** The visible window [start, end). */
export interface Viewport {
  start: number;
  end: number;
}

/** The shortest visible span: 10 minutes. */
export const MIN_SPAN_MS = 600_000;

/** Wheel zoom multiplies the span by WHEEL_ZOOM_BASE^Δy. */
export const WHEEL_ZOOM_BASE = 1.0015;

export type ZoomPresetId = "24h" | "6h" | "1h" | "10m";

/** The header's zoom presets; `spanMs: null` is the whole day. */
export const ZOOM_PRESETS: readonly { id: ZoomPresetId; label: string; spanMs: number | null }[] = [
  { id: "24h", label: "24小时", spanMs: null },
  { id: "6h", label: "6小时", spanMs: 6 * 3_600_000 },
  { id: "1h", label: "1小时", spanMs: 3_600_000 },
  { id: "10m", label: "10分钟", spanMs: MIN_SPAN_MS },
];

/** A span this close to a preset's counts as it, so float drift from smoothing still highlights the preset. */
const PRESET_TOLERANCE_MS = 1;

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

export function dayLength(day: DayBounds): number {
  return day.dayEnd - day.dayStart;
}

export function fullDayView(day: DayBounds): Viewport {
  return { start: day.dayStart, end: day.dayEnd };
}

export function clampTime(t: number, day: DayBounds): number {
  return clamp(t, day.dayStart, day.dayEnd);
}

export function timeToX(t: number, view: Viewport, width: number): number {
  return ((t - view.start) / (view.end - view.start)) * width;
}

export function xToTime(x: number, view: Viewport, width: number): number {
  return view.start + (x / width) * (view.end - view.start);
}

/** How many physical pixels a duration covers at this zoom. */
export function physicalPixels(durationMs: number, view: Viewport, cssWidth: number, dpr: number): number {
  return (durationMs / (view.end - view.start)) * cssWidth * dpr;
}

function clampSpan(span: number, day: DayBounds): number {
  const length = dayLength(day);
  return clamp(span, Math.min(MIN_SPAN_MS, length), length);
}

/** A window of `span` starting at `start`, slid back inside the day. */
function placed(start: number, span: number, day: DayBounds): Viewport {
  const clampedStart = clamp(start, day.dayStart, day.dayEnd - span);
  return { start: clampedStart, end: clampedStart + span };
}

/** The span clamped to [10 minutes, the day], then the window kept inside the day. */
export function clampView(view: Viewport, day: DayBounds): Viewport {
  return placed(view.start, clampSpan(view.end - view.start, day), day);
}

/** Scales the span by `factor` keeping `anchor` at the same x, unless the day's edge pushes the window back. */
export function zoomAround(view: Viewport, anchor: number, factor: number, day: DayBounds): Viewport {
  const span = view.end - view.start;
  const nextSpan = clampSpan(span * factor, day);
  const fraction = span > 0 ? (anchor - view.start) / span : 0.5;
  return placed(anchor - fraction * nextSpan, nextSpan, day);
}

/** The wheel: span × 1.0015^Δy around the instant under the pointer. */
export function wheelZoom(view: Viewport, anchor: number, deltaY: number, day: DayBounds): Viewport {
  return zoomAround(view, anchor, WHEEL_ZOOM_BASE ** deltaY, day);
}

export function panBy(view: Viewport, deltaMs: number, day: DayBounds): Viewport {
  return placed(view.start + deltaMs, view.end - view.start, day);
}

/** A window of `spanMs` centred on `center`, clamped to the day (the shorter presets and + / −). */
export function centeredView(center: number, spanMs: number, day: DayBounds): Viewport {
  const span = clampSpan(spanMs, day);
  return placed(center - span / 2, span, day);
}

export function presetView(preset: ZoomPresetId, playhead: number, day: DayBounds): Viewport {
  const spanMs = ZOOM_PRESETS.find((item) => item.id === preset)?.spanMs ?? null;
  return spanMs === null ? fullDayView(day) : centeredView(playhead, spanMs, day);
}

/** The preset whose span the view has, or null so the selector highlights nothing. */
export function activePreset(view: Viewport, day: DayBounds): ZoomPresetId | null {
  const span = view.end - view.start;
  const match = ZOOM_PRESETS.find(
    (preset) => Math.abs((preset.spanMs ?? dayLength(day)) - span) <= PRESET_TOLERANCE_MS,
  );
  return match?.id ?? null;
}
