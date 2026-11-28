/**
 * The timeline page's numbers, as pure functions over one day of `get_timeline_summary`. No DOM, no React.
 * Instants are epoch milliseconds; durations in the ledger and summaries are seconds, taken from the segments'
 * credited `seconds` (never from start/end differences), in proportion when the window cuts a segment.
 * Wording follows `docs/time-naming.md`.
 */
import { formatClock } from "../i18n";
import type { DayBounds, Viewport } from "./geometry";
import type { TimelineSummary } from "../api";

export type DayStatus = "before_collection" | "collection_started" | "collected";

export interface Interval {
  start: number;
  end: number;
}

export interface Segment extends Interval {
  seconds: number;
  focusKey: string | null;
  focusHidden: boolean;
  isActive: boolean;
  startReason: string;
}

export interface FocusSegment extends Interval {
  seconds: number;
  focusKey: string | null;
  focusHidden: boolean;
}

export interface ActiveSegment extends Interval {
  seconds: number;
  isActive: boolean;
}

/** `running` is time before per-segment collection, where 窗口 and 后台 cannot be told apart. */
export type RunPieceKind = "window" | "background" | "running";

export interface RunPiece extends Interval {
  kind: RunPieceKind;
}

export interface RunningSoftware {
  key: string;
  /** 运行: sessions ∪ window spans, joined within 1 s. */
  run: Interval[];
  /** 窗口: the window spans. */
  windows: Interval[];
  /** 运行 cut into 窗口, 后台 and (before per-segment collection) undivided pieces, in time order. */
  pieces: RunPiece[];
}

export interface SoftwareInfo {
  key: string;
  name: string;
  iconUrl: string | null;
  isHidden: boolean;
}

export interface TimelineDay extends DayBounds {
  date: string;
  generatedAt: number;
  status: DayStatus;
  collectionStartedAt: number | null;
  firstRecordedDate: string | null;
  /** `generated_at` falls inside the day. */
  isToday: boolean;
  /** Per-segment data (专注, 窗口) exists from this instant on: −∞, `collection_started_at`, or +∞. */
  segmentsFrom: number;
  /** Sorted by start; overlaps from a clock rollback stay in the command's order. */
  segments: Segment[];
  focusSegments: FocusSegment[];
  activeSegments: ActiveSegment[];
  running: Map<string, RunningSoftware>;
  software: Map<string, SoftwareInfo>;
  /** The whole day's 专注 seconds per software. */
  focusSeconds: Map<string, number>;
  /** Every software of the day, by the day's 专注 (then 运行, then key): lanes, dock tiers and colours. */
  order: string[];
  /** The `--mix-N` custom property of the top 7; other software is neutral (absent). */
  colors: Map<string, string>;
  rank: Map<string, number>;
  focusByKey: Map<string, Interval[]>;
  segmentMaxEnd: number[];
  focusMaxEnd: number[];
}

/** Adjacent spans and segments this close together read as touching (v0.3.1 spec). */
const JOIN_TOLERANCE_MS = 1000;
/** Today, the last tick may be up to one tracker gap behind `generated_at`; that is still recording. */
const LIVE_EDGE_MS = 10_000;
const DAY_MS = 86_400_000;
const MIX_COLORS = 7;

/** Spans longer than this list only the top lanes. */
export const LANE_COLLAPSE_SPAN_MS = 8 * 3_600_000;
export const LANE_TOP_COUNT = 6;
/** Spans up to this mark focus segments with their start and end. */
export const SEGMENT_LABEL_MAX_SPAN_MS = 1.5 * 3_600_000;
export const DOCK_MAX_ICONS = 9;

// ---------------------------------------------------------------------------------------------------------------
// Parsing

const instant = (value: string) => Date.parse(value);
const parseSpan = (span: { start: string; end: string }): Interval => ({
  start: instant(span.start),
  end: instant(span.end),
});

function byStart<T extends Interval>(items: T[]): T[] {
  return items.slice().sort((left, right) => left.start - right.start);
}

/** Sorted union, joining spans that touch within the tolerance. */
function union(intervals: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const { start, end } of byStart(intervals)) {
    const last = out[out.length - 1];
    if (last && start <= last.end + JOIN_TOLERANCE_MS) {
      last.end = Math.max(last.end, end);
    } else {
      out.push({ start, end });
    }
  }
  return out;
}

function splitPieces(run: Interval[], windows: Interval[], from: number): RunPiece[] {
  const pieces: RunPiece[] = [];
  const push = (start: number, end: number, kind: RunPieceKind) => {
    if (end > start) pieces.push({ start, end, kind });
  };
  for (const span of run) {
    if (span.start < from) push(span.start, Math.min(span.end, from), "running");
    let cursor = Math.max(span.start, from);
    if (cursor >= span.end) continue;
    for (const window of windows) {
      const start = Math.max(window.start, cursor);
      const end = Math.min(window.end, span.end);
      if (end <= start) continue;
      push(cursor, start, "background");
      push(start, end, "window");
      cursor = end;
    }
    push(cursor, span.end, "background");
  }
  return pieces;
}

function prefixMaxEnd(items: Interval[]): number[] {
  let max = -Infinity;
  return items.map((item) => (max = Math.max(max, item.end)));
}

const totalSeconds = (intervals: Interval[]) =>
  intervals.reduce((sum, span) => sum + Math.max(0, span.end - span.start), 0) / 1000;

function parseStatus(value: string): DayStatus {
  return value === "before_collection" || value === "collection_started" ? value : "collected";
}

export function parseTimeline(raw: TimelineSummary): TimelineDay {
  const dayStart = instant(raw.day_start);
  const dayEnd = instant(raw.day_end);
  const generatedAt = instant(raw.generated_at);
  const status = parseStatus(raw.day_status);
  const collectionStartedAt = raw.collection_started_at === null ? null : instant(raw.collection_started_at);
  const segmentsFrom =
    status === "before_collection"
      ? Infinity
      : status === "collection_started"
        ? (collectionStartedAt ?? dayStart)
        : -Infinity;

  const segments = byStart(
    raw.segments.map((row) => ({
      start: instant(row.start),
      end: instant(row.end),
      seconds: row.seconds,
      focusKey: row.focus_identity_key,
      focusHidden: row.focus_hidden,
      isActive: row.is_active,
      startReason: row.start_reason,
    })),
  );
  const focusSegments = byStart(
    raw.focus_segments.map((row) => ({
      start: instant(row.start),
      end: instant(row.end),
      seconds: row.seconds,
      focusKey: row.focus_identity_key,
      focusHidden: row.focus_hidden,
    })),
  );
  const activeSegments = byStart(
    raw.active_segments.map((row) => ({
      start: instant(row.start),
      end: instant(row.end),
      seconds: row.seconds,
      isActive: row.is_active,
    })),
  );

  const running = new Map<string, RunningSoftware>();
  const runSeconds = new Map<string, number>();
  for (const entry of raw.running) {
    const windows = union(entry.window_intervals.map(parseSpan));
    const run = union([...entry.intervals.map(parseSpan), ...windows]);
    const pieces = splitPieces(run, windows, segmentsFrom);
    running.set(entry.identity_key, { key: entry.identity_key, run, windows, pieces });
    runSeconds.set(entry.identity_key, totalSeconds(run));
  }

  const software = new Map<string, SoftwareInfo>();
  for (const entry of raw.software) {
    software.set(entry.identity_key, {
      key: entry.identity_key,
      name: entry.display_name,
      iconUrl: entry.icon_url,
      isHidden: entry.is_hidden,
    });
  }

  const focusSeconds = new Map<string, number>();
  for (const row of segments) {
    if (row.focusKey !== null) focusSeconds.set(row.focusKey, (focusSeconds.get(row.focusKey) ?? 0) + row.seconds);
  }
  const focusByKey = new Map<string, Interval[]>();
  for (const row of focusSegments) {
    if (row.focusKey === null) continue;
    const list = focusByKey.get(row.focusKey) ?? [];
    list.push({ start: row.start, end: row.end });
    focusByKey.set(row.focusKey, list);
  }

  const keys = new Set([...running.keys(), ...focusSeconds.keys(), ...software.keys()]);
  const order = [...keys].sort(
    (left, right) =>
      (focusSeconds.get(right) ?? 0) - (focusSeconds.get(left) ?? 0) ||
      (runSeconds.get(right) ?? 0) - (runSeconds.get(left) ?? 0) ||
      (left < right ? -1 : left > right ? 1 : 0),
  );
  const rank = new Map(order.map((key, index) => [key, index]));
  // Colours go by 专注; a day before per-segment collection has none, so its 运行 order stands in.
  const coloured = order.filter((key) =>
    status === "before_collection" ? (runSeconds.get(key) ?? 0) > 0 : (focusSeconds.get(key) ?? 0) > 0,
  );
  const colors = new Map(coloured.slice(0, MIX_COLORS).map((key, index) => [key, `--mix-${index + 1}`]));

  return {
    date: raw.date,
    dayStart,
    dayEnd,
    generatedAt,
    status,
    collectionStartedAt,
    firstRecordedDate: raw.first_recorded_date,
    isToday: dayStart <= generatedAt && generatedAt < dayEnd,
    segmentsFrom,
    segments,
    focusSegments,
    activeSegments,
    running,
    software,
    focusSeconds,
    order,
    colors,
    rank,
    focusByKey,
    segmentMaxEnd: prefixMaxEnd(segments),
    focusMaxEnd: prefixMaxEnd(focusSegments),
  };
}

/** A day without any record (no segments and nothing running): the page shows 这一天没有记录. */
export function isEmptyDay(day: TimelineDay): boolean {
  return day.segments.length === 0 && day.running.size === 0;
}

/** A software's display name on the day, or its key when the day does not name it. */
export function softwareName(day: TimelineDay, key: string): string {
  return day.software.get(key)?.name ?? key;
}

// ---------------------------------------------------------------------------------------------------------------
// Lookups

/** How many items start at or before t. */
function upperBound(items: Interval[], t: number): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (items[middle].start <= t) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The last item (in array order) covering t, or −1; the prefix max of ends stops the walk back early. */
function lastCovering(items: Interval[], maxEnd: number[], t: number): number {
  for (let index = upperBound(items, t) - 1; index >= 0 && maxEnd[index] > t; index -= 1) {
    if (items[index].end > t) return index;
  }
  return -1;
}

/** The segment under the playhead; after a clock rollback, the last one covering it. */
export function segmentAt(day: TimelineDay, t: number): Segment | null {
  const index = lastCovering(day.segments, day.segmentMaxEnd, t);
  return index < 0 ? null : day.segments[index];
}

const covers = (intervals: Interval[], t: number) => intervals.some((span) => span.start <= t && t < span.end);
const intersects = (intervals: Interval[] | undefined, a: number, b: number) =>
  intervals?.some((span) => span.start < b && span.end > a) ?? false;

function overlapSeconds(intervals: Interval[], a: number, b: number): number {
  let total = 0;
  for (const span of intervals) {
    const overlap = Math.min(span.end, b) - Math.max(span.start, a);
    if (overlap > 0) total += overlap;
  }
  return total / 1000;
}

/**
 * A segment's credited seconds inside [a, b), in proportion to the part of its span inside. A window edge at the
 * day's edge is open, so a segment the command returns whole across midnight (a time-zone change) counts in full.
 */
function shareOf(segment: Interval & { seconds: number }, a: number, b: number, day: TimelineDay): number {
  if (a <= day.dayStart) a = -Infinity;
  if (b >= day.dayEnd) b = Infinity;
  const length = segment.end - segment.start;
  if (length <= 0) return segment.start >= a && segment.start < b ? segment.seconds : 0;
  const overlap = Math.min(segment.end, b) - Math.max(segment.start, a);
  return overlap > 0 ? (segment.seconds * overlap) / length : 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Clocks

/** `HH:MM:SS`, `24:00:00` at the day's end, and the UTC offset on a wall-clock time a 25-hour day repeats. */
export function formatReadoutClock(day: TimelineDay, t: number): string {
  if (t === day.dayEnd) return "24:00:00";
  const text = formatClock(t, true);
  const repeat = day.dayEnd - day.dayStart - DAY_MS;
  const repeated =
    repeat > 0 &&
    ((t - repeat >= day.dayStart && formatClock(t - repeat, true) === text) ||
      (t + repeat < day.dayEnd && formatClock(t + repeat, true) === text));
  if (!repeated) return text;
  const offset = -new Date(t).getTimezoneOffset();
  const sign = offset < 0 ? "−" : "+";
  const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0");
  const minutes = String(Math.abs(offset) % 60).padStart(2, "0");
  return `${text} (UTC${sign}${hours}:${minutes})`;
}

/** The ledger title's range, `09:00 – 15:00`; the day's end reads 24:00. */
export function windowRangeLabel(day: TimelineDay, a: number, b: number): string {
  return `${clockLabel(day, a)} – ${clockLabel(day, b)}`;
}

/** `HH:MM` of an instant in the day; the day's end reads 24:00. */
export function clockLabel(day: TimelineDay, t: number): string {
  return t >= day.dayEnd ? "24:00" : formatClock(t, false);
}

const collectionStartLabel = (day: TimelineDay) => formatClock(day.segmentsFrom, false);

// ---------------------------------------------------------------------------------------------------------------
// Running, lanes and the waveform

export interface RunStep extends Interval {
  count: number;
}

/** How many software run at each moment, as steps; `max` normalises the waveform. */
export function runningSteps(day: TimelineDay): { steps: RunStep[]; max: number } {
  const deltas = new Map<number, number>();
  for (const entry of day.running.values()) {
    for (const span of entry.run) {
      if (span.end <= span.start) continue;
      deltas.set(span.start, (deltas.get(span.start) ?? 0) + 1);
      deltas.set(span.end, (deltas.get(span.end) ?? 0) - 1);
    }
  }
  const times = [...deltas.keys()].sort((left, right) => left - right);
  const steps: RunStep[] = [];
  let count = 0;
  let max = 0;
  times.forEach((time, index) => {
    count += deltas.get(time) ?? 0;
    const next = times[index + 1];
    if (count <= 0 || next === undefined) return;
    max = Math.max(max, count);
    const last = steps[steps.length - 1];
    if (last && last.count === count && last.end === time) last.end = next;
    else steps.push({ start: time, end: next, count });
  });
  return { steps, max };
}

export interface LaneSelection {
  keys: string[];
  /** Software in view left out of the lanes (spans over 8 hours). */
  more: number;
  /** `+N 个`, or null when nothing is left out. */
  moreLabel: string | null;
  collapsed: boolean;
}

/**
 * The lanes for a window: every software running (or focused) in view, by the day's 专注; above 8 hours only
 * the top 6 of those, the rest counted as `+N 个`.
 */
export function lanesForView(day: TimelineDay, view: Viewport): LaneSelection {
  const inView = day.order.filter(
    (key) =>
      intersects(day.running.get(key)?.run, view.start, view.end) ||
      intersects(day.focusByKey.get(key), view.start, view.end),
  );
  const collapsed = view.end - view.start > LANE_COLLAPSE_SPAN_MS;
  const keys = collapsed ? inView.slice(0, LANE_TOP_COUNT) : inView;
  const more = inView.length - keys.length;
  return { keys, more, moreLabel: more > 0 ? `+${more} 个` : null, collapsed };
}

/** Whether focus segments carry `HH:MM:SS` start and end labels at this span (when they fit). */
export function segmentLabelsShown(spanMs: number): boolean {
  return spanMs <= SEGMENT_LABEL_MAX_SPAN_MS;
}

// ---------------------------------------------------------------------------------------------------------------
// Ledger and summaries

export interface LedgerRow {
  key: string;
  name: string;
  iconUrl: string | null;
  focusSeconds: number;
  /** 其中活跃. */
  activeSeconds: number;
  windowSeconds: number;
  /** 切换进入: segments starting in the window with `focus_changed`. */
  switchIns: number;
  /** 运行 in the window, the only figure on a day before per-segment collection. */
  runSeconds: number;
}

export interface Ledger {
  /** `run_only`: a day before per-segment collection lists only 软件 and 运行. */
  columns: "full" | "run_only";
  rows: LedgerRow[];
  /** `15:20 之前没有逐段记录` when the window reaches before collection started that day. */
  note: string | null;
}

export function ledgerForWindow(day: TimelineDay, a: number, b: number): Ledger {
  const rows = new Map<string, LedgerRow>();
  const rowFor = (key: string): LedgerRow => {
    let row = rows.get(key);
    if (!row) {
      const info = day.software.get(key);
      row = {
        key,
        name: info?.name ?? key,
        iconUrl: info?.iconUrl ?? null,
        focusSeconds: 0,
        activeSeconds: 0,
        windowSeconds: 0,
        switchIns: 0,
        runSeconds: 0,
      };
      rows.set(key, row);
    }
    return row;
  };
  const byRank = (left: LedgerRow, right: LedgerRow) => (day.rank.get(left.key) ?? 0) - (day.rank.get(right.key) ?? 0);

  if (day.status === "before_collection") {
    for (const entry of day.running.values()) {
      const seconds = overlapSeconds(entry.run, a, b);
      if (seconds > 0) rowFor(entry.key).runSeconds = seconds;
    }
    const list = [...rows.values()].sort((left, right) => right.runSeconds - left.runSeconds || byRank(left, right));
    return { columns: "run_only", rows: list, note: null };
  }

  for (const segment of day.segments) {
    if (segment.focusKey === null) continue;
    const seconds = shareOf(segment, a, b, day);
    const switchIn = segment.startReason === "focus_changed" && segment.start >= a && segment.start < b;
    if (seconds <= 0 && !switchIn) continue;
    const row = rowFor(segment.focusKey);
    row.focusSeconds += seconds;
    if (segment.isActive) row.activeSeconds += seconds;
    if (switchIn) row.switchIns += 1;
  }
  for (const entry of day.running.values()) {
    const windowSeconds = overlapSeconds(entry.windows, a, b);
    const row = windowSeconds > 0 ? rowFor(entry.key) : rows.get(entry.key);
    if (!row) continue;
    row.windowSeconds = windowSeconds;
    row.runSeconds = overlapSeconds(entry.run, a, b);
  }
  const list = [...rows.values()]
    .filter((row) => row.focusSeconds > 0 || row.windowSeconds > 0)
    .sort(
      (left, right) =>
        right.focusSeconds - left.focusSeconds || right.windowSeconds - left.windowSeconds || byRank(left, right),
    );
  const note = a < day.segmentsFrom ? `${collectionStartLabel(day)} 之前没有逐段记录` : null;
  return { columns: "full", rows: list, note };
}

export interface WindowSummary {
  focusSeconds: number;
  activeSeconds: number;
  /** 挂机: idle seconds while a software (hidden ones too) had focus; the desktop's idle time is not 挂机. */
  idleSeconds: number;
  switches: number;
}

/** The panel head's `专注 · 其中活跃 · 挂机 · 切换` for the window; null before per-segment collection. */
export function windowSummary(day: TimelineDay, a: number, b: number): WindowSummary | null {
  if (day.status === "before_collection") return null;
  const summary: WindowSummary = { focusSeconds: 0, activeSeconds: 0, idleSeconds: 0, switches: 0 };
  for (const segment of day.segments) {
    if (segment.startReason === "focus_changed" && segment.start >= a && segment.start < b) summary.switches += 1;
    const seconds = shareOf(segment, a, b, day);
    if (seconds <= 0) continue;
    if (segment.focusKey !== null) {
      summary.focusSeconds += seconds;
      if (segment.isActive) summary.activeSeconds += seconds;
    }
    if (!segment.isActive && (segment.focusKey !== null || segment.focusHidden)) summary.idleSeconds += seconds;
  }
  return summary;
}

export interface SwitchPair {
  /** Unordered; listed by the day's 专注. */
  keys: [string, string];
  count: number;
}

/**
 * 切换: segments starting in the window with `focus_changed` (switching to or from the desktop counts), and the
 * top 3 unordered pairs of such a segment and the one before it, leaving out pairs with a null end.
 */
export function switchSummary(day: TimelineDay, a: number, b: number): { count: number; pairs: SwitchPair[] } | null {
  if (day.status === "before_collection") return null;
  let count = 0;
  const pairs = new Map<string, SwitchPair>();
  day.segments.forEach((segment, index) => {
    if (segment.startReason !== "focus_changed" || segment.start < a || segment.start >= b) return;
    count += 1;
    const previous = day.segments[index - 1]?.focusKey ?? null;
    const current = segment.focusKey;
    if (previous === null || current === null || previous === current) return;
    const keys: [string, string] =
      (day.rank.get(previous) ?? 0) <= (day.rank.get(current) ?? 0) ? [previous, current] : [current, previous];
    const id = keys.join("\u0000");
    const pair = pairs.get(id) ?? { keys, count: 0 };
    pair.count += 1;
    pairs.set(id, pair);
  });
  const top = [...pairs.values()]
    .sort(
      (left, right) =>
        right.count - left.count ||
        (day.rank.get(left.keys[0]) ?? 0) - (day.rank.get(right.keys[0]) ?? 0) ||
        (day.rank.get(left.keys[1]) ?? 0) - (day.rank.get(right.keys[1]) ?? 0),
    )
    .slice(0, 3);
  return { count, pairs: top };
}

export interface ActiveBlock extends Interval {
  key: string;
  seconds: number;
}

/**
 * The 3 longest continuous active stretches in the window: one segment row each (a software, active, no gap),
 * clipped to the window. Null before per-segment collection.
 */
export function longestActiveBlocks(day: TimelineDay, a: number, b: number): ActiveBlock[] | null {
  if (day.status === "before_collection") return null;
  const blocks: ActiveBlock[] = [];
  for (const segment of day.segments) {
    if (segment.focusKey === null || !segment.isActive) continue;
    const seconds = shareOf(segment, a, b, day);
    if (seconds <= 0) continue;
    blocks.push({ key: segment.focusKey, start: Math.max(segment.start, a), end: Math.min(segment.end, b), seconds });
  }
  return blocks.sort((left, right) => right.seconds - left.seconds || left.start - right.start).slice(0, 3);
}

// ---------------------------------------------------------------------------------------------------------------
// Blanks

export type BlankKind = "future" | "powered_off" | "sleep" | "clock_changed" | "not_recording" | "before_segments";

export interface Blank extends Interval {
  kind: BlankKind;
  label: string;
  /** The hover text, where the spec gives one. */
  hint: string | null;
}

const GAP_BY_REASON: Record<string, Pick<Blank, "kind" | "label" | "hint">> = {
  tracker_started: { kind: "powered_off", label: "未开机 · 不记录", hint: "关机或计时器没在运行" },
  scan_gap: { kind: "sleep", label: "休眠或睡眠", hint: "电脑睡眠、休眠或计时器卡住" },
  clock_rollback: { kind: "clock_changed", label: "系统时钟被调过", hint: null },
};
const NOT_RECORDING = { kind: "not_recording", label: "没在记录", hint: null } as const;

const blankCache = new WeakMap<TimelineDay, Blank[]>();

/**
 * Every stretch of the day without a segment, explained by the `start_reason` of the segment after it; the
 * part before per-segment collection; and on today, the future. Seams under 1 s are no blank, and nothing
 * comes before a `day_changed` segment that continues yesterday.
 */
export function blanksForDay(day: TimelineDay): Blank[] {
  const cached = blankCache.get(day);
  if (cached) return cached;
  const blanks: Blank[] = [];
  const limit = Math.min(Math.max(day.generatedAt, day.dayStart), day.dayEnd);
  let cursor = day.dayStart;

  if (day.segmentsFrom > day.dayStart) {
    const end = Math.min(day.segmentsFrom, limit);
    if (end > day.dayStart) {
      const label =
        day.status === "before_collection"
          ? "这一天还没有逐段记录，只显示哪些软件在运行"
          : `逐段记录从 ${collectionStartLabel(day)} 开始`;
      blanks.push({ kind: "before_segments", start: day.dayStart, end, label, hint: null });
    }
    cursor = day.segmentsFrom;
  }

  if (Number.isFinite(cursor)) {
    for (const segment of day.segments) {
      if (segment.start - cursor > JOIN_TOLERANCE_MS && cursor < limit) {
        const continuesYesterday = segment.startReason === "day_changed" && cursor === day.dayStart;
        if (!continuesYesterday) {
          const kind = GAP_BY_REASON[segment.startReason] ?? NOT_RECORDING;
          blanks.push({ ...kind, start: cursor, end: Math.min(segment.start, limit) });
        }
      }
      cursor = Math.max(cursor, segment.end);
    }
    const tolerance = day.isToday ? LIVE_EDGE_MS : JOIN_TOLERANCE_MS;
    if (limit - cursor > tolerance) blanks.push({ ...NOT_RECORDING, start: cursor, end: limit });
  }

  if (limit < day.dayEnd) blanks.push({ kind: "future", start: limit, end: day.dayEnd, label: "还没到", hint: null });
  blankCache.set(day, blanks);
  return blanks;
}

/** The blanks worth drawing: at least one physical pixel wide inside the view. */
export function visibleBlanks(blanks: Blank[], view: Viewport, cssWidth: number, dpr: number): Blank[] {
  const span = view.end - view.start;
  return blanks.filter((blank) => {
    const visible = Math.min(blank.end, view.end) - Math.max(blank.start, view.start);
    return visible > 0 && (visible * cssWidth * dpr) / span >= 1;
  });
}

// ---------------------------------------------------------------------------------------------------------------
// The dock 「这一刻」

export type DockTier = "focus" | "window" | "background" | "running";

export interface DockItem {
  key: string;
  name: string;
  iconUrl: string | null;
  /** focus 40px; window 28px; background 22px; running (before per-segment collection) 28px. */
  tier: DockTier;
  /** The focused software is in 挂机 (drawn half transparent). */
  idle: boolean;
}

export type DockStatus = "future" | "before_segments" | "blank" | "focus" | "idle" | "desktop" | "hidden";

export interface DockState {
  status: DockStatus;
  /** At most 9, focus → window → background, each by the day's 专注. */
  items: DockItem[];
  /** Icons left out, shown as `+N`. */
  overflow: number;
  runningCount: number;
  /** Null where 窗口 cannot be told (before per-segment collection). */
  windowCount: number | null;
  line1: string;
  line2: string;
}

/**
 * Today, between the last tick and `generated_at` (at most one tracker gap), read the last recorded instant so
 * the playhead at 此刻 shows what is running rather than a sliver of blank.
 */
const recordedEnds = new WeakMap<TimelineDay, number>();

/** The last instant anything was recorded on the day: the end of the last segment or of the last run. */
function lastRecordedEnd(day: TimelineDay): number {
  let end = recordedEnds.get(day);
  if (end === undefined) {
    end = day.segmentMaxEnd[day.segmentMaxEnd.length - 1] ?? -Infinity;
    for (const entry of day.running.values()) {
      for (const span of entry.run) end = Math.max(end, span.end);
    }
    recordedEnds.set(day, end);
  }
  return end;
}

/**
 * The instant the dock reads for t. Intervals are [start, end), so on the day's last recorded instant (a past day's
 * initial playhead) nothing would be running; read the millisecond before. Today, the few seconds between the last
 * tick and 此刻 read the last tick.
 */
function liveInstant(day: TimelineDay, t: number): number {
  if (!day.isToday) return t === lastRecordedEnd(day) ? t - 1 : t;
  const lastEnd = day.segmentMaxEnd[day.segmentMaxEnd.length - 1];
  if (lastEnd === undefined) return t;
  const live = day.generatedAt - lastEnd <= LIVE_EDGE_MS && t >= lastEnd && t <= day.generatedAt;
  return live ? lastEnd - 1 : t;
}

function runningItems(day: TimelineDay, t: number, focusKey: string | null, idle: boolean) {
  const split = t >= day.segmentsFrom;
  const focus: DockItem[] = [];
  const windows: DockItem[] = [];
  const background: DockItem[] = [];
  let runningCount = 0;
  let windowCount = 0;
  for (const key of day.order) {
    const entry = day.running.get(key);
    const isRunning = entry ? covers(entry.run, t) : false;
    const isFocus = key === focusKey;
    if (!isRunning && !isFocus) continue;
    runningCount += 1;
    const hasWindow = split && entry !== undefined && covers(entry.windows, t);
    if (hasWindow) windowCount += 1;
    const info = day.software.get(key);
    const item = (tier: DockTier): DockItem => ({
      key,
      name: info?.name ?? key,
      iconUrl: info?.iconUrl ?? null,
      tier,
      idle: isFocus && idle,
    });
    if (isFocus) focus.push(item("focus"));
    else if (!split) windows.push(item("running"));
    else if (hasWindow) windows.push(item("window"));
    else background.push(item("background"));
  }
  const all = [...focus, ...windows, ...background];
  return {
    items: all.slice(0, DOCK_MAX_ICONS),
    overflow: Math.max(0, all.length - DOCK_MAX_ICONS),
    runningCount,
    windowCount: split ? windowCount : null,
  };
}

/** The last row (by start, at most 64 back) ending within 1 s before t, else the last row starting at or before t. */
function endingAt(items: Interval[], t: number): number {
  const last = upperBound(items, t) - 1;
  for (let index = last; index >= 0 && index > last - 64; index -= 1) {
    if (items[index].end >= t - 1000) return index;
  }
  return last;
}

/** The last answer, so the track's slider text and the dock read the playhead once per move. */
let lastDock: { day: TimelineDay; t: number; state: DockState } | null = null;

/** What the dock shows at t: icons by tier and the two readout lines. Asked twice in a row, the same object. */
export function dockAt(day: TimelineDay, t: number): DockState {
  if (lastDock && lastDock.day === day && lastDock.t === t) return lastDock.state;
  const state = computeDock(day, t);
  lastDock = { day, t, state };
  return state;
}

function computeDock(day: TimelineDay, t: number): DockState {
  if (t > day.generatedAt) {
    return {
      status: "future",
      items: [],
      overflow: 0,
      runningCount: 0,
      windowCount: null,
      line1: "还没到这个时刻",
      line2: "—",
    };
  }

  if (t < day.segmentsFrom) {
    const running = runningItems(day, liveInstant(day, t), null, false);
    const line1 =
      day.status === "before_collection" ? "这一天还没有逐段记录" : `逐段记录从 ${collectionStartLabel(day)} 开始`;
    return { status: "before_segments", ...running, line1, line2: `运行 ${running.runningCount} 个` };
  }

  const lookup = liveInstant(day, t);
  let index = lastCovering(day.segments, day.segmentMaxEnd, lookup);
  if (index < 0) {
    // Blanks are (start, end]: an instant on a segment's end belongs to that segment. The day's first instant has
    // nothing before it, so a blank starting there includes it.
    const blank = blanksForDay(day).find((item) => (item.start < t || t === day.dayStart) && t <= item.end);
    if (blank) {
      const range = `${formatReadoutClock(day, blank.start)}–${formatReadoutClock(day, blank.end)}`;
      return { status: "blank", ...runningItems(day, t, null, false), line1: blank.label, line2: range };
    }
    // A seam under 1 s, or the end of the last segment: read the segment that ends there, or else the one just
    // before. After a clock rollback the last row by start may end earlier than one before it.
    index = endingAt(day.segments, lookup);
    if (index < 0) {
      return { status: "blank", ...runningItems(day, t, null, false), line1: NOT_RECORDING.label, line2: "—" };
    }
  }

  const segment = day.segments[index];
  let focusIndex = lastCovering(day.focusSegments, day.focusMaxEnd, lookup);
  if (focusIndex < 0) focusIndex = endingAt(day.focusSegments, lookup);
  const band: Interval = day.focusSegments[focusIndex] ?? segment;
  const range = `本段 ${formatReadoutClock(day, band.start)}–${formatReadoutClock(day, band.end)}`;
  const focusKey = segment.focusHidden ? null : segment.focusKey;
  const running = runningItems(day, lookup, focusKey, !segment.isActive);

  if (segment.focusHidden) return { status: "hidden", ...running, line1: "已隐藏软件", line2: range };
  if (focusKey === null) return { status: "desktop", ...running, line1: "桌面或未识别软件", line2: range };
  if (!segment.isActive) {
    return { status: "idle", ...running, line1: `挂机 · ${softwareName(day, focusKey)}`, line2: range };
  }
  return {
    status: "focus",
    ...running,
    line1: softwareName(day, focusKey),
    line2: `${range} · 运行 ${running.runningCount} 个 · 窗口 ${running.windowCount ?? 0} 个`,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The initial playhead

/**
 * Today: 此刻. Other days: the end of the day's last segment; without segments, the end of the last run, else
 * the day's start.
 */
export function initialPlayhead(day: TimelineDay): number {
  if (day.isToday) return day.generatedAt;
  const clamp = (t: number) => Math.min(Math.max(t, day.dayStart), day.dayEnd);
  const lastSegmentEnd = day.segmentMaxEnd[day.segmentMaxEnd.length - 1];
  if (lastSegmentEnd !== undefined) return clamp(lastSegmentEnd);
  let lastRun = -Infinity;
  for (const entry of day.running.values()) {
    for (const span of entry.run) lastRun = Math.max(lastRun, span.end);
  }
  return Number.isFinite(lastRun) ? clamp(lastRun) : day.dayStart;
}
