// A hand-built timeline day for the dock, ledger and panel tests. Not real usage records. Local wall-clock
// instants, so the clock texts hold in any zone. Not a test file itself (no `.test`).
//
//   09:00–10:00  编辑器 active      tracker_started (the machine was off before)
//   10:00–10:30  浏览器 active      focus_changed
//   10:30–11:00  浏览器 挂机        activity_changed
//   11:00–11:20  编辑器 active      focus_changed
//   11:20–11:30  浏览器 active      focus_changed
//   11:30–12:00  desktop active     focus_changed
//   12:00–12:30  聊天 active        focus_changed
//
// 运行: 编辑器 08:50–12:30 with a window all along; 浏览器 09:30–12:30 with a window; 聊天 11:00–12:30, a
// window only from 12:00; 音乐 09:00–12:30 in the background; `extra` more background software 09:00–12:30.
import type { TimelineDayStatus, TimelineSummary } from "../../api";
import { parseTimeline, type TimelineDay } from "../../timeline/model";

export const at = (h: number, m = 0, s = 0) => new Date(2026, 10, 27, h, m, s).getTime();
export const DAY_START = at(0);
export const DAY_END = new Date(2026, 10, 28).getTime();
const iso = (ms: number) => new Date(ms).toISOString().replace("Z", "+00:00");

type Row = [start: number, end: number, key: string | null, active: boolean, reason: string];

const ROWS: Row[] = [
  [at(9), at(10), "app:editor", true, "tracker_started"],
  [at(10), at(10, 30), "app:browser", true, "focus_changed"],
  [at(10, 30), at(11), "app:browser", false, "activity_changed"],
  [at(11), at(11, 20), "app:editor", true, "focus_changed"],
  [at(11, 20), at(11, 30), "app:browser", true, "focus_changed"],
  [at(11, 30), at(12), null, true, "focus_changed"],
  [at(12), at(12, 30), "app:chat", true, "focus_changed"],
];

const NAMES: Record<string, string> = {
  "app:editor": "编辑器",
  "app:browser": "浏览器",
  "app:chat": "聊天",
  "app:music": "音乐",
};

export interface FixtureOptions {
  status?: TimelineDayStatus;
  /** With `collection_started`: segments and windows only from here. */
  collectionStartedAt?: number;
  /** Today: the day is read at this instant. Defaults to the next morning (a past day). */
  generatedAt?: number;
  /** Background software running 09:00–12:30, beyond the four named ones. */
  extra?: number;
  date?: string;
  empty?: boolean;
}

export function timelineFixture(options: FixtureOptions = {}): TimelineDay {
  const status = options.status ?? "collected";
  const from =
    status === "before_collection"
      ? Infinity
      : status === "collection_started"
        ? (options.collectionStartedAt ?? at(10))
        : -Infinity;
  const rows = options.empty ? [] : ROWS.filter(([start]) => start >= from);
  const segments = rows.map(([start, end, key, active, reason]) => ({
    start: iso(start),
    end: iso(end),
    seconds: (end - start) / 1000,
    focus_identity_key: key,
    focus_hidden: false,
    is_active: active,
    start_reason: reason as TimelineSummary["segments"][number]["start_reason"],
  }));
  // The focus band joins consecutive rows of the same software.
  const focus: TimelineSummary["focus_segments"] = [];
  for (const row of segments) {
    const last = focus[focus.length - 1];
    if (last && last.focus_identity_key === row.focus_identity_key && last.end === row.start) {
      last.end = row.end;
      last.seconds += row.seconds;
    } else {
      focus.push({
        start: row.start,
        end: row.end,
        seconds: row.seconds,
        focus_identity_key: row.focus_identity_key,
        focus_hidden: false,
      });
    }
  }

  const extra = Array.from({ length: options.extra ?? 0 }, (_, index) => `app:extra${String(index).padStart(2, "0")}`);
  const running: { key: string; run: [number, number]; window: [number, number] | null }[] = [
    { key: "app:editor", run: [at(8, 50), at(12, 30)], window: [at(8, 50), at(12, 30)] },
    { key: "app:browser", run: [at(9, 30), at(12, 30)], window: [at(9, 30), at(12, 30)] },
    { key: "app:chat", run: [at(11), at(12, 30)], window: [at(12), at(12, 30)] },
    { key: "app:music", run: [at(9), at(12, 30)], window: null },
    ...extra.map((key) => ({ key, run: [at(9), at(12, 30)] as [number, number], window: null })),
  ];
  const clip = ([start, end]: [number, number]): [number, number] | null =>
    end > Math.max(start, from) ? [Math.max(start, from), end] : null;

  const raw: TimelineSummary = {
    date: options.date ?? "2026-11-27",
    day_start: iso(DAY_START),
    day_end: iso(DAY_END),
    generated_at: iso(options.generatedAt ?? new Date(2026, 10, 28, 9).getTime()),
    day_status: status,
    collection_started_at:
      status === "collection_started" ? iso(options.collectionStartedAt ?? at(10)) : iso(DAY_START - 30 * 86_400_000),
    first_recorded_date: "2026-10-01",
    segments,
    focus_segments: focus,
    active_segments: segments.map(({ start, end, seconds, is_active }) => ({ start, end, seconds, is_active })),
    running: options.empty
      ? []
      : running.map(({ key, run, window }) => {
          const windowSpan = window ? clip(window) : null;
          return {
            identity_key: key,
            intervals: [{ start: iso(run[0]), end: iso(run[1]), open: false }],
            window_intervals: windowSpan ? [{ start: iso(windowSpan[0]), end: iso(windowSpan[1]) }] : [],
            window_seconds: 0,
          };
        }),
    software: options.empty
      ? []
      : [...Object.keys(NAMES), ...extra].map((key) => ({
          identity_key: key,
          display_name: NAMES[key] ?? key,
          icon_url: null,
          is_hidden: false,
        })),
  };
  return parseTimeline(raw);
}

/** Words the timeline page never shows (docs/time-naming.md, spec 用词). */
export const BANNED_WORDS = ["达标", "目标", "得分", "还差", "焦点", "托盘", "离开", "开着", "前台", "共计", "状态栏"];
