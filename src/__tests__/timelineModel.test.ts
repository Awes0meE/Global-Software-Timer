import { afterEach, describe, expect, it, vi } from "vitest";
import {
  blanksForDay,
  clockLabel,
  dockAt,
  formatReadoutClock,
  initialPlayhead,
  isEmptyDay,
  ledgerForWindow,
  longestActiveBlocks,
  parseTimeline,
  runningSteps,
  softwareName,
  switchSummary,
  windowRangeLabel,
  windowSummary,
  type Blank,
  type TimelineDay,
} from "../timeline/model";
import type { TimelineDayStatus, TimelineSegment as TimelineSegmentDto, TimelineStartReason, TimelineSummary } from "../api";

// Hand-built fixtures, not real usage records. Instants are built from local wall-clock times so the readout
// texts (local 24-hour clocks) hold in any time zone without a DST change on 2026-11-27.

const HOUR = 3_600_000;
const MINUTE = 60_000;
const at = (h: number, m = 0, s = 0, ms = 0) => new Date(2026, 10, 27, h, m, s, ms).getTime();
const DAY_END = new Date(2026, 10, 28).getTime();
const iso = (ms: number) => new Date(ms).toISOString().replace("Z", "+00:00");

interface SegmentSpec {
  start: number;
  end: number;
  seconds?: number;
  key: string | null;
  active?: boolean;
  reason?: TimelineStartReason;
  hidden?: boolean;
}

function segment(spec: SegmentSpec): TimelineSegmentDto {
  return {
    start: iso(spec.start),
    end: iso(spec.end),
    seconds: spec.seconds ?? Math.round((spec.end - spec.start) / 1000),
    focus_identity_key: spec.key,
    focus_hidden: spec.hidden ?? false,
    is_active: spec.active ?? true,
    start_reason: spec.reason ?? "focus_changed",
  };
}

/** The command's merges, with array order standing in for row id order. */
function focusSegments(segments: TimelineSegmentDto[]) {
  const out: TimelineSummary["focus_segments"] = [];
  for (const row of segments) {
    const last = out[out.length - 1];
    if (last && row.start_reason === "activity_changed") {
      last.end = row.end;
      last.seconds += row.seconds;
    } else {
      out.push({
        start: row.start,
        end: row.end,
        seconds: row.seconds,
        focus_identity_key: row.focus_identity_key,
        focus_hidden: row.focus_hidden,
      });
    }
  }
  return out;
}

function activeSegments(segments: TimelineSegmentDto[]) {
  const out: TimelineSummary["active_segments"] = [];
  for (const row of segments) {
    const last = out[out.length - 1];
    if (last && row.start_reason === "focus_changed" && last.is_active === row.is_active) {
      last.end = row.end;
      last.seconds += row.seconds;
    } else {
      out.push({ start: row.start, end: row.end, seconds: row.seconds, is_active: row.is_active });
    }
  }
  return out;
}

type Span = [number, number];

interface RunningSpec {
  key: string;
  intervals: Span[];
  windows?: Span[];
}

function summary(options: {
  segments?: SegmentSpec[];
  running?: RunningSpec[];
  names?: Record<string, string>;
  status?: TimelineDayStatus;
  generatedAt?: number;
  collectionStartedAt?: number | null;
  dayStart?: number;
  dayEnd?: number;
}): TimelineSummary {
  const segments = (options.segments ?? []).map(segment);
  const running = options.running ?? [];
  const names = options.names ?? {};
  const keys = new Set<string>([...running.map((entry) => entry.key), ...Object.keys(names)]);
  return {
    date: "2026-11-27",
    day_start: iso(options.dayStart ?? at(0)),
    day_end: iso(options.dayEnd ?? DAY_END),
    generated_at: iso(options.generatedAt ?? new Date(2026, 10, 28, 9).getTime()),
    day_status: options.status ?? "collected",
    collection_started_at:
      options.collectionStartedAt === null ? null : iso(options.collectionStartedAt ?? at(0) - 30 * 24 * HOUR),
    first_recorded_date: "2026-10-01",
    segments,
    focus_segments: focusSegments(segments),
    active_segments: activeSegments(segments),
    running: running.map((entry) => ({
      identity_key: entry.key,
      intervals: entry.intervals.map(([start, end]) => ({ start: iso(start), end: iso(end), open: false })),
      window_intervals: (entry.windows ?? []).map(([start, end]) => ({ start: iso(start), end: iso(end) })),
      window_seconds: (entry.windows ?? []).reduce((sum, [start, end]) => sum + (end - start) / 1000, 0),
    })),
    software: [...keys].sort().map((key) => ({
      identity_key: key,
      display_name: names[key] ?? key,
      icon_url: `icon://${key}`,
      is_hidden: false,
    })),
  };
}

const NAMES = {
  "app:editor": "编辑器",
  "app:browser": "浏览器",
  "app:chat": "聊天",
  "app:music": "音乐",
  "app:notes": "笔记",
};

/**
 * One collected day. Blanks: 01:00–08:00 powered off, 11:00–12:00 sleep, 13:00–13:30 clock change, a 0.4 s
 * seam at 14:00:30 that is no blank, and 15:00–24:00 not recording. The 00:00 segment continues yesterday.
 */
const MAIN_SEGMENTS: SegmentSpec[] = [
  { start: at(0), end: at(0, 30), key: "app:browser", reason: "day_changed" },
  { start: at(0, 30), end: at(1), key: "app:browser", active: false, reason: "activity_changed" },
  { start: at(8), end: at(9), key: "app:editor", reason: "tracker_started" },
  { start: at(9), end: at(9, 10), key: "app:chat" },
  { start: at(9, 10), end: at(10), key: "app:editor" },
  { start: at(10), end: at(10, 5), key: null },
  { start: at(10, 5), end: at(11), key: "app:browser" },
  { start: at(12), end: at(12, 30), key: "app:editor", reason: "scan_gap" },
  { start: at(12, 30), end: at(13), key: "app:editor", active: false, reason: "activity_changed" },
  { start: at(13, 30), end: at(14), key: "app:chat", reason: "clock_rollback" },
  // 30 s on the clock, 31 credited seconds.
  { start: at(14), end: at(14, 0, 30), seconds: 31, key: "app:editor" },
  { start: at(14, 0, 30, 400), end: at(15), seconds: 3570, key: "app:chat" },
];

const MAIN_RUNNING: RunningSpec[] = [
  {
    key: "app:editor",
    // The session starts 2 s after the window span: 运行 takes the union.
    intervals: [
      [at(8, 0, 2), at(11)],
      [at(12), at(15)],
    ],
    windows: [
      [at(8), at(10, 30)],
      [at(12), at(15)],
    ],
  },
  {
    key: "app:browser",
    intervals: [
      [at(0), at(1)],
      [at(8), at(11)],
    ],
    windows: [
      [at(0), at(1)],
      [at(10), at(11)],
    ],
  },
  {
    key: "app:chat",
    intervals: [
      [at(8, 30), at(11)],
      [at(12), at(15)],
    ],
    windows: [
      [at(9), at(9, 10)],
      [at(13, 30), at(14, 30)],
    ],
  },
  {
    key: "app:music",
    // Overlapping sessions of one identity, and one that starts 0.8 s after the last ends.
    intervals: [
      [at(8), at(9, 30)],
      [at(9), at(10)],
      [at(10, 0, 0, 800), at(10, 20)],
    ],
  },
  { key: "app:notes", intervals: [[at(9), at(9, 20)]], windows: [[at(9), at(9, 20)]] },
];

const mainDay = (overrides: Parameters<typeof summary>[0] = {}) =>
  parseTimeline(summary({ segments: MAIN_SEGMENTS, running: MAIN_RUNNING, names: NAMES, ...overrides }));

function rowsOf(day: TimelineDay, a: number, b: number) {
  return ledgerForWindow(day, a, b).rows.map((row) => ({
    name: row.name,
    focus: row.focusSeconds,
    active: row.activeSeconds,
    window: row.windowSeconds,
    switchIns: row.switchIns,
  }));
}

describe("parseTimeline", () => {
  it("turns the command result into millisecond numbers sorted by start", () => {
    const raw = summary({ segments: MAIN_SEGMENTS, running: MAIN_RUNNING, names: NAMES });
    raw.segments = [...raw.segments].reverse();
    const day = parseTimeline(raw);
    expect(day.dayStart).toBe(at(0));
    expect(day.dayEnd).toBe(DAY_END);
    expect(day.segments.map((row) => row.start)).toEqual(MAIN_SEGMENTS.map((row) => row.start));
    expect(day.segments[10]).toEqual({
      start: at(14),
      end: at(14, 0, 30),
      seconds: 31,
      focusKey: "app:editor",
      focusHidden: false,
      isActive: true,
      startReason: "focus_changed",
    });
    expect(day.isToday).toBe(false);
    expect(day.software.get("app:chat")).toEqual({ key: "app:chat", name: "聊天", iconUrl: "icon://app:chat", isHidden: false });
  });

  it("ranks software by the day's focus and hands --mix-1…7 to the top 7", () => {
    const day = mainDay();
    expect(day.order).toEqual(["app:editor", "app:browser", "app:chat", "app:music", "app:notes"]);
    expect(day.focusSeconds.get("app:editor")).toBe(10231);
    expect(day.focusSeconds.get("app:browser")).toBe(6900);
    expect(day.focusSeconds.get("app:chat")).toBe(5970);
    expect(day.colors.get("app:editor")).toBe("--mix-1");
    expect(day.colors.get("app:browser")).toBe("--mix-2");
    expect(day.colors.get("app:chat")).toBe("--mix-3");
    expect(day.colors.get("app:music")).toBeUndefined();

    const many = parseTimeline(
      summary({
        segments: Array.from({ length: 9 }, (_, index) => ({
          start: at(index + 1),
          end: at(index + 1) + (9 - index) * MINUTE,
          key: `app:s${index + 1}`,
        })),
      }),
    );
    expect([...many.colors.entries()]).toEqual([
      ["app:s1", "--mix-1"],
      ["app:s2", "--mix-2"],
      ["app:s3", "--mix-3"],
      ["app:s4", "--mix-4"],
      ["app:s5", "--mix-5"],
      ["app:s6", "--mix-6"],
      ["app:s7", "--mix-7"],
    ]);
  });
});

describe("运行, 窗口 and 后台", () => {
  it("unions intervals and window intervals within 1 s into 运行", () => {
    const day = mainDay();
    const run = (key: string) => day.running.get(key)!.run;
    expect(run("app:editor")).toEqual([
      { start: at(8), end: at(11) },
      { start: at(12), end: at(15) },
    ]);
    expect(run("app:music")).toEqual([{ start: at(8), end: at(10, 20) }]);
  });

  it("splits 运行 into 窗口 and 后台 pieces", () => {
    const day = mainDay();
    expect(day.running.get("app:editor")!.pieces).toEqual([
      { start: at(8), end: at(10, 30), kind: "window" },
      { start: at(10, 30), end: at(11), kind: "background" },
      { start: at(12), end: at(15), kind: "window" },
    ]);
    expect(day.running.get("app:music")!.pieces).toEqual([{ start: at(8), end: at(10, 20), kind: "background" }]);
  });

  it("does not split before per-segment collection", () => {
    const before = parseTimeline(
      summary({ status: "before_collection", running: [{ key: "app:p", intervals: [[at(9), at(12)]] }] }),
    );
    expect(before.running.get("app:p")!.pieces).toEqual([{ start: at(9), end: at(12), kind: "running" }]);

    const started = parseTimeline(
      summary({
        status: "collection_started",
        collectionStartedAt: at(15, 20),
        running: [{ key: "app:p", intervals: [[at(14), at(16)]], windows: [[at(15, 20), at(15, 50)]] }],
      }),
    );
    expect(started.running.get("app:p")!.pieces).toEqual([
      { start: at(14), end: at(15, 20), kind: "running" },
      { start: at(15, 20), end: at(15, 50), kind: "window" },
      { start: at(15, 50), end: at(16), kind: "background" },
    ]);
  });

  it("counts running software as steps for the waveform", () => {
    const day = parseTimeline(
      summary({
        running: [
          { key: "app:a", intervals: [[at(1), at(3)]] },
          { key: "app:b", intervals: [[at(2), at(4)]] },
        ],
      }),
    );
    expect(runningSteps(day)).toEqual({
      max: 2,
      steps: [
        { start: at(1), end: at(2), count: 1 },
        { start: at(2), end: at(3), count: 2 },
        { start: at(3), end: at(4), count: 1 },
      ],
    });
  });
});

// On the timeline 窗口 is a taskbar window or 专注 (user decision 2026-11-30): a tray-only software (a fullscreen
// window without a taskbar button) still has 窗口 ⊇ 专注.
describe("专注 counts as 窗口", () => {
  const STREAM_SEGMENTS: SegmentSpec[] = [
    { start: at(8), end: at(9), key: "app:editor", reason: "tracker_started" },
    { start: at(9), end: at(10), key: "app:stream" },
    { start: at(10), end: at(11), key: "app:editor" },
    { start: at(11), end: at(11, 20), key: "app:stream" },
    { start: at(11, 20), end: at(11, 30), key: "app:stream", active: false, reason: "activity_changed" },
    { start: at(11, 30), end: at(12), key: "app:editor" },
  ];
  const STREAM_RUNNING: RunningSpec[] = [
    { key: "app:editor", intervals: [[at(8), at(12)]], windows: [[at(8), at(12)]] },
    // Tray-only: it runs all morning and never has a taskbar window.
    { key: "app:stream", intervals: [[at(8), at(12)]] },
    { key: "app:tray", intervals: [[at(8), at(12)]] },
  ];
  const streamDay = () => parseTimeline(summary({ segments: STREAM_SEGMENTS, running: STREAM_RUNNING }));

  it("makes a tray-only software's 专注 its 窗口, inside its 运行", () => {
    const stream = streamDay().running.get("app:stream")!;
    expect(stream.windows).toEqual([
      { start: at(9), end: at(10) },
      { start: at(11), end: at(11, 30) },
    ]);
    expect(stream.run).toEqual([{ start: at(8), end: at(12) }]);
    expect(stream.pieces).toEqual([
      { start: at(8), end: at(9), kind: "background" },
      { start: at(9), end: at(10), kind: "window" },
      { start: at(10), end: at(11), kind: "background" },
      { start: at(11), end: at(11, 30), kind: "window" },
      { start: at(11, 30), end: at(12), kind: "background" },
    ]);
    expect(streamDay().running.get("app:tray")!.windows).toEqual([]);
  });

  it("lists its 专注 under 窗口 in the ledger, so 后台 = 运行 − 窗口 leaves the 专注 out", () => {
    const rows = ledgerForWindow(streamDay(), at(0), DAY_END).rows;
    const stream = rows.find((row) => row.key === "app:stream")!;
    expect(stream).toMatchObject({ focusSeconds: 5400, windowSeconds: 5400, runSeconds: 14400 });
    expect(stream.runSeconds - stream.windowSeconds).toBe(9000);
    expect(rows.map((row) => row.key)).toEqual(["app:editor", "app:stream"]);
    for (const row of rows) {
      expect(row.windowSeconds).toBeGreaterThanOrEqual(row.focusSeconds);
      expect(row.runSeconds).toBeGreaterThanOrEqual(row.windowSeconds);
    }
  });

  it("counts it in the dock's 窗口 while it has the 专注, and as 后台 when it does not", () => {
    const day = streamDay();
    const during = dockAt(day, at(9, 30));
    expect(during.items.map((item) => [item.key, item.tier])).toEqual([
      ["app:stream", "focus"],
      ["app:editor", "window"],
      ["app:tray", "background"],
    ]);
    expect(during.runningCount).toBe(3);
    expect(during.windowCount).toBe(2);
    expect(during.line2).toBe("本段 09:00:00–10:00:00 · 运行 3 个 · 窗口 2 个");

    const after = dockAt(day, at(10, 30));
    expect(after.items.map((item) => [item.key, item.tier])).toEqual([
      ["app:editor", "focus"],
      ["app:stream", "background"],
      ["app:tray", "background"],
    ]);
    expect(after.windowCount).toBe(1);
  });

  it("gives a software in 专注 without a running entry 运行 and 窗口 over its 专注", () => {
    const day = parseTimeline(
      summary({ segments: [{ start: at(9), end: at(10), key: "app:ghost", reason: "tracker_started" }] }),
    );
    expect(day.running.get("app:ghost")).toMatchObject({
      run: [{ start: at(9), end: at(10) }],
      windows: [{ start: at(9), end: at(10) }],
    });
    expect(ledgerForWindow(day, at(0), DAY_END).rows[0]).toMatchObject({ focusSeconds: 3600, windowSeconds: 3600, runSeconds: 3600 });
  });

  it("keeps hidden software hidden: its masked 专注 makes no 窗口", () => {
    const day = parseTimeline(
      summary({
        segments: [
          { start: at(9), end: at(10), key: null, hidden: true, reason: "tracker_started" },
          { start: at(10), end: at(11), key: null },
        ],
        running: [{ key: "app:tray", intervals: [[at(8), at(12)]] }],
      }),
    );
    expect([...day.running.keys()]).toEqual(["app:tray"]);
    expect(day.running.get("app:tray")!.windows).toEqual([]);
    expect(dockAt(day, at(9, 30)).windowCount).toBe(0);
  });

  it("leaves the time before per-segment collection without 窗口", () => {
    const day = parseTimeline(
      summary({
        status: "collection_started",
        collectionStartedAt: at(15, 20),
        segments: [{ start: at(15, 20), end: at(16), key: "app:stream", reason: "tracker_started" }],
        running: [{ key: "app:stream", intervals: [[at(14), at(17)]] }],
      }),
    );
    expect(day.running.get("app:stream")!.pieces).toEqual([
      { start: at(14), end: at(15, 20), kind: "running" },
      { start: at(15, 20), end: at(16), kind: "window" },
      { start: at(16), end: at(17), kind: "background" },
    ]);
  });
});

describe("ledgerForWindow", () => {
  it("fills every cell over the whole day", () => {
    const day = mainDay();
    expect(rowsOf(day, at(0), DAY_END)).toEqual([
      { name: "编辑器", focus: 10231, active: 8431, window: 19800, switchIns: 2 },
      { name: "浏览器", focus: 6900, active: 5100, window: 7200, switchIns: 1 },
      // 窗口 includes 专注: 14:30–15:00 has the 专注 without a window span.
      { name: "聊天", focus: 5970, active: 5970, window: 6000, switchIns: 2 },
      { name: "笔记", focus: 0, active: 0, window: 1200, switchIns: 0 },
    ]);
    const ledger = ledgerForWindow(day, at(0), DAY_END);
    expect(ledger.columns).toBe("full");
    expect(ledger.note).toBeNull();
  });

  it("sums to the fixture's seconds over the whole day, whatever the span of each segment", () => {
    const day = mainDay();
    const rows = ledgerForWindow(day, at(0), DAY_END).rows;
    const desktop = 300;
    const total = MAIN_SEGMENTS.reduce((sum, row) => sum + (row.seconds ?? (row.end - row.start) / 1000), 0);
    expect(total).toBe(23401);
    expect(rows.reduce((sum, row) => sum + row.focusSeconds, 0) + desktop).toBe(total);
  });

  it("clips to the window, ordering by focus then window", () => {
    expect(rowsOf(mainDay(), at(9, 5), at(10, 2, 30))).toEqual([
      { name: "编辑器", focus: 3000, active: 3000, window: 3450, switchIns: 1 },
      { name: "聊天", focus: 300, active: 300, window: 300, switchIns: 0 },
      { name: "笔记", focus: 0, active: 0, window: 900, switchIns: 0 },
      { name: "浏览器", focus: 0, active: 0, window: 150, switchIns: 0 },
    ]);
  });

  it("takes a proportional share of credited seconds when the window cuts a segment", () => {
    const rows = rowsOf(mainDay(), at(14, 0, 15), at(14, 0, 30));
    expect(rows).toEqual([
      { name: "编辑器", focus: 15.5, active: 15.5, window: 15, switchIns: 0 },
      { name: "聊天", focus: 0, active: 0, window: 15, switchIns: 0 },
    ]);
  });

  it("leaves out software that only ran in the background", () => {
    expect(rowsOf(mainDay(), at(8), at(8, 30))).toEqual([
      { name: "编辑器", focus: 1800, active: 1800, window: 1800, switchIns: 0 },
    ]);
  });

  it("counts 切换进入 only for focus_changed", () => {
    const reasons: TimelineStartReason[] = ["activity_changed", "tracker_started", "scan_gap", "clock_rollback", "day_changed"];
    const day = parseTimeline(
      summary({
        segments: [
          { start: at(1), end: at(2), key: "app:a", reason: "focus_changed" },
          ...reasons.map((reason, index) => ({ start: at(index + 2), end: at(index + 3), key: "app:a", reason })),
        ],
      }),
    );
    expect(ledgerForWindow(day, at(0), DAY_END).rows[0].switchIns).toBe(1);
  });

  it("keeps hidden software out of every row when the toggle is off", () => {
    const segments: SegmentSpec[] = [
      { start: at(9), end: at(10), key: "app:x", reason: "tracker_started" },
      { start: at(10), end: at(10, 30), key: "app:y" },
      { start: at(10, 30), end: at(11), key: "app:y", active: false, reason: "activity_changed" },
      { start: at(11), end: at(11, 30), key: "app:x" },
    ];
    const shown = parseTimeline(summary({ segments, names: { "app:x": "可见软件", "app:y": "隐藏的软件" } }));
    const hidden = parseTimeline(
      summary({
        segments: segments.map((row) => (row.key === "app:y" ? { ...row, key: null, hidden: true } : row)),
        names: { "app:x": "可见软件" },
      }),
    );
    expect(rowsOf(shown, at(0), DAY_END)).toEqual([
      { name: "可见软件", focus: 5400, active: 5400, window: 5400, switchIns: 1 },
      { name: "隐藏的软件", focus: 3600, active: 1800, window: 3600, switchIns: 1 },
    ]);
    expect(rowsOf(hidden, at(0), DAY_END)).toEqual([
      { name: "可见软件", focus: 5400, active: 5400, window: 5400, switchIns: 1 },
    ]);
    expect(windowSummary(shown, at(0), DAY_END)).toEqual({ focusSeconds: 9000, activeSeconds: 7200, idleSeconds: 1800, switches: 2 });
    expect(windowSummary(hidden, at(0), DAY_END)).toEqual({ focusSeconds: 5400, activeSeconds: 5400, idleSeconds: 1800, switches: 2 });
    expect(switchSummary(shown, at(0), DAY_END)?.pairs).toEqual([{ keys: ["app:x", "app:y"], count: 2 }]);
    expect(switchSummary(hidden, at(0), DAY_END)?.pairs).toEqual([]);
    expect(dockAt(hidden, at(10, 15)).line1).toBe("已隐藏软件");
    expect(dockAt(hidden, at(10, 45)).line1).toBe("已隐藏软件");
    expect(dockAt(hidden, at(10, 45)).status).toBe("hidden");
  });

  it("counts overlapping segments from a clock rollback in full", () => {
    const day = parseTimeline(
      summary({
        segments: [
          { start: at(10), end: at(11), key: "app:a", reason: "tracker_started" },
          { start: at(10, 30), end: at(11, 30), key: "app:b", reason: "clock_rollback" },
        ],
      }),
    );
    expect(ledgerForWindow(day, at(0), DAY_END).rows.map((row) => [row.key, row.focusSeconds])).toEqual([
      ["app:a", 3600],
      ["app:b", 3600],
    ]);
  });

  it("lists only 软件 and 运行 on a day before per-segment collection", () => {
    const day = parseTimeline(
      summary({
        status: "before_collection",
        running: [
          { key: "app:p", intervals: [[at(9), at(12)]] },
          {
            key: "app:q",
            intervals: [
              [at(10), at(11)],
              [at(10, 30), at(13)],
            ],
          },
          { key: "app:r", intervals: [[at(20), at(21)]] },
        ],
      }),
    );
    const ledger = ledgerForWindow(day, at(9), at(12));
    expect(ledger.columns).toBe("run_only");
    expect(ledger.rows.map((row) => [row.key, row.runSeconds])).toEqual([
      ["app:p", 10800],
      ["app:q", 7200],
    ]);
    expect(windowSummary(day, at(9), at(12))).toBeNull();
    expect(switchSummary(day, at(9), at(12))).toBeNull();
    expect(longestActiveBlocks(day, at(9), at(12))).toBeNull();
  });

  it("notes when the window reaches before collection started that day", () => {
    const day = parseTimeline(
      summary({
        status: "collection_started",
        collectionStartedAt: at(15, 20),
        segments: [{ start: at(15, 20), end: at(16), key: "app:a", reason: "tracker_started" }],
      }),
    );
    expect(ledgerForWindow(day, at(9), DAY_END).note).toBe("15:20 之前没有逐段记录");
    expect(ledgerForWindow(day, at(9), DAY_END).columns).toBe("full");
    expect(ledgerForWindow(day, at(16), at(17)).note).toBeNull();
  });

  it("labels the window range", () => {
    const day = mainDay();
    expect(windowRangeLabel(day, at(9), at(15))).toBe("09:00 – 15:00");
    expect(windowRangeLabel(day, at(0), DAY_END)).toBe("00:00 – 24:00");
  });

  it("recalculates a 5000-segment day quickly", () => {
    const keys = Array.from({ length: 30 }, (_, index) => `app:k${index}`);
    const step = Math.floor((DAY_END - at(0)) / 5000);
    const segments: SegmentSpec[] = Array.from({ length: 5000 }, (_, index) => ({
      start: at(0) + index * step,
      end: at(0) + (index + 1) * step - 300,
      key: index % 11 === 0 ? null : keys[(index * 7) % keys.length],
      active: index % 5 !== 0,
      reason: index % 5 === 0 ? "activity_changed" : "focus_changed",
    }));
    const slots = (minutes: number) =>
      Array.from({ length: 40 }, (_, slot): Span => [at(0) + slot * 36 * MINUTE, at(0) + (slot * 36 + minutes) * MINUTE]);
    const running = keys.map((key, index) => ({ key, intervals: slots(20 + index), windows: slots(10) }));
    const day = parseTimeline(summary({ segments, running }));
    ledgerForWindow(day, at(0), DAY_END);
    const runs = 20;
    const started = performance.now();
    for (let index = 0; index < runs; index += 1) {
      ledgerForWindow(day, at(6) + index * MINUTE, at(18) + index * MINUTE);
    }
    const perRun = (performance.now() - started) / runs;
    console.info(`ledgerForWindow on 5000 segments: ${perRun.toFixed(2)} ms per run`);
    expect(perRun).toBeLessThan(50);
  });
});

describe("summaries", () => {
  it("counts switches and the top 3 unordered pairs, skipping null ends", () => {
    const sequence = ["a", "b", "a", "b", "c", "b", "a", "d", "a", "d", "e", null, "b"];
    const day = parseTimeline(
      summary({
        segments: sequence.map((key, index) => ({
          start: at(8) + index * 10 * MINUTE,
          end: at(8) + (index + 1) * 10 * MINUTE - (key === "a" ? 0 : 5 * MINUTE),
          key: key && `app:${key}`,
          reason: index === 0 ? "tracker_started" : "focus_changed",
        })),
      }),
    );
    expect(switchSummary(day, at(0), DAY_END)).toEqual({
      count: 12,
      pairs: [
        { keys: ["app:a", "app:b"], count: 4 },
        { keys: ["app:a", "app:d"], count: 3 },
        { keys: ["app:b", "app:c"], count: 2 },
      ],
    });
  });

  it("counts switches of the main day", () => {
    expect(switchSummary(mainDay(), at(0), DAY_END)).toEqual({
      count: 6,
      pairs: [{ keys: ["app:editor", "app:chat"], count: 4 }],
    });
    expect(windowSummary(mainDay(), at(0), DAY_END)).toEqual({
      focusSeconds: 23101,
      activeSeconds: 19501,
      idleSeconds: 3600,
      switches: 6,
    });
  });

  it("lists the 3 longest continuous active blocks, one segment row each", () => {
    const day = mainDay();
    expect(longestActiveBlocks(day, at(0), DAY_END)).toEqual([
      { key: "app:editor", start: at(8), end: at(9), seconds: 3600 },
      { key: "app:chat", start: at(14, 0, 30, 400), end: at(15), seconds: 3570 },
      { key: "app:browser", start: at(10, 5), end: at(11), seconds: 3300 },
    ]);
    expect(longestActiveBlocks(day, at(8, 30), at(10, 30))).toEqual([
      { key: "app:editor", start: at(9, 10), end: at(10), seconds: 3000 },
      { key: "app:editor", start: at(8, 30), end: at(9), seconds: 1800 },
      { key: "app:browser", start: at(10, 5), end: at(10, 30), seconds: 1500 },
    ]);
  });
});

describe("blanks", () => {
  const kinds = (blanks: Blank[]) => blanks.map((blank) => [blank.kind, blank.start, blank.end, blank.label]);

  it("classifies each gap by the reason of the segment after it", () => {
    expect(kinds(blanksForDay(mainDay()))).toEqual([
      ["powered_off", at(1), at(8), "未开机 · 不记录"],
      ["sleep", at(11), at(12), "休眠或睡眠"],
      ["clock_changed", at(13), at(13, 30), "系统时钟被调过"],
      ["not_recording", at(15), DAY_END, "没在记录"],
    ]);
    const [poweredOff, sleep] = blanksForDay(mainDay());
    expect(poweredOff.hint).toBe("关机或计时器没在运行");
    expect(sleep.hint).toBe("电脑睡眠、休眠或计时器卡住");
  });

  it("marks the future and the gap up to now on today", () => {
    const today = mainDay({ generatedAt: at(16) });
    expect(today.isToday).toBe(true);
    expect(kinds(blanksForDay(today)).slice(-2)).toEqual([
      ["not_recording", at(15), at(16), "没在记录"],
      ["future", at(16), DAY_END, "还没到"],
    ]);
  });

  it("does not open a blank between the last tick and now while recording", () => {
    const live = mainDay({ generatedAt: at(15, 0, 6) });
    expect(kinds(blanksForDay(live)).slice(-1)).toEqual([["future", at(15, 0, 6), DAY_END, "还没到"]]);
  });

  it("covers the time before per-segment collection", () => {
    const before = parseTimeline(summary({ status: "before_collection" }));
    expect(kinds(blanksForDay(before))).toEqual([
      ["before_segments", at(0), DAY_END, "这一天还没有逐段记录，只显示哪些软件在运行"],
    ]);
    const started = parseTimeline(
      summary({
        status: "collection_started",
        collectionStartedAt: at(15, 20),
        segments: [{ start: at(15, 20), end: at(16), key: "app:a", reason: "tracker_started" }],
      }),
    );
    expect(kinds(blanksForDay(started))).toEqual([
      ["before_segments", at(0), at(15, 20), "逐段记录从 15:20 开始"],
      ["not_recording", at(16), DAY_END, "没在记录"],
    ]);
  });
});

describe("the dock after a clock rollback", () => {
  const overlap = parseTimeline(
    summary({
      segments: [
        { start: at(10), end: at(12), key: "app:a", reason: "tracker_started" },
        { start: at(10, 30), end: at(10, 40), key: "app:b" },
        { start: at(11, 30), end: at(12, 30), key: "app:c", reason: "clock_rollback" },
      ],
    }),
  );

  it("takes the last segment covering the instant, without throwing", () => {
    const focusAt = (t: number) => dockAt(overlap, t).items.find((item) => item.tier === "focus")?.key ?? null;
    expect(focusAt(at(10, 15))).toBe("app:a");
    expect(focusAt(at(10, 35))).toBe("app:b");
    expect(focusAt(at(11))).toBe("app:a");
    expect(focusAt(at(11, 45))).toBe("app:c");
    expect(focusAt(at(12, 15))).toBe("app:c");
    expect(focusAt(at(9))).toBeNull();
    expect(() => dockAt(overlap, at(13))).not.toThrow();
  });

  it("reads 本段 from the band of the segment's own software, not another software's covering the instant", () => {
    // The preview's rows around 11:45 in the order written: after the lunch sleep, then after the clock was set back
    // 30 minutes (挂机 and back joining the Notion band from 11:26:11).
    const day = parseTimeline(
      summary({
        segments: [
          { start: at(11, 42, 42), end: at(11, 45, 48), key: "app:notion", reason: "scan_gap" },
          { start: at(11, 45, 48), end: at(11, 50, 53), key: "app:chat" },
          { start: at(11, 50, 53), end: at(11, 52, 28), key: null, hidden: true },
          { start: at(11, 52, 28), end: at(11, 53, 42), key: "app:excel" },
          { start: at(11, 26, 11), end: at(11, 35, 56), key: "app:notion", reason: "clock_rollback" },
          { start: at(11, 35, 56), end: at(11, 51, 10), key: "app:notion", active: false, reason: "activity_changed" },
          { start: at(11, 51, 10), end: at(11, 54, 20), key: "app:notion", reason: "activity_changed" },
          { start: at(11, 54, 20), end: at(12, 6, 49), key: "app:browser" },
        ],
      }),
    );
    const read = (t: number) => [dockAt(day, t).line1, dockAt(day, t).line2.split(" · ")[0]];
    // 11:51:30: the Notion row is the last covering; the hidden software's band starts later, but is not Notion's.
    expect(read(at(11, 51, 30))).toEqual(["app:notion", "本段 11:26:11–11:54:20"]);
    expect(read(at(11, 52))).toEqual(["app:notion", "本段 11:26:11–11:54:20"]);
    expect(read(at(11, 53, 50))).toEqual(["app:notion", "本段 11:26:11–11:54:20"]);
    // Where the rows written after the lunch sleep are the later ones, their own bands.
    expect(read(at(11, 44))).toEqual(["app:notion", "本段 11:42:42–11:45:48"]);
    expect(read(at(11, 47))).toEqual(["app:chat", "本段 11:45:48–11:50:53"]);
    expect(read(at(11, 51))).toEqual(["已隐藏软件", "本段 11:50:53–11:52:28"]);
    expect(read(at(11, 40))).toEqual(["挂机 · app:notion", "本段 11:26:11–11:54:20"]);
    // On a seam (the last row's end), the band that ends there.
    expect(read(at(12, 6, 49))).toEqual(["app:browser", "本段 11:54:20–12:06:49"]);
  });
});

describe("dockAt", () => {
  const day = mainDay();
  const items = (t: number, source = day) => dockAt(source, t).items.map((item) => [item.key, item.tier]);

  it("reads 这一天没有记录 on a day without any record, whatever its status, and the future as the future", () => {
    for (const status of ["collected", "collection_started", "before_collection"] as const) {
      const empty = parseTimeline(summary({ status, collectionStartedAt: at(10) }));
      expect(dockAt(empty, at(10, 30)).line1).toBe("这一天没有记录");
      expect(dockAt(empty, at(9)).line1).toBe("这一天没有记录");
    }
    const today = parseTimeline(summary({ generatedAt: at(12) }));
    expect(dockAt(today, at(11)).line1).toBe("这一天没有记录");
    expect(dockAt(today, at(13)).line1).toBe("还没到这个时刻");
  });

  it("orders focus, then window, then background, each by the day's focus", () => {
    const dock = dockAt(day, at(9, 5));
    expect(dock.status).toBe("focus");
    expect(items(at(9, 5))).toEqual([
      ["app:chat", "focus"],
      ["app:editor", "window"],
      ["app:notes", "window"],
      ["app:browser", "background"],
      ["app:music", "background"],
    ]);
    expect(dock.runningCount).toBe(5);
    expect(dock.windowCount).toBe(3);
    expect(dock.line1).toBe("聊天");
    expect(dock.line2).toBe("本段 09:00:00–09:10:00 · 运行 5 个 · 窗口 3 个");
    expect(dock.overflow).toBe(0);
  });

  it("puts focused software without a window span in the focus tier, counting its 专注 as 窗口", () => {
    const dock = dockAt(day, at(14, 45));
    expect(items(at(14, 45))).toEqual([
      ["app:chat", "focus"],
      ["app:editor", "window"],
    ]);
    expect(dock.line2).toBe("本段 14:00:30–15:00:00 · 运行 2 个 · 窗口 2 个");
  });

  it("reads 挂机 with the software's name", () => {
    const dock = dockAt(day, at(12, 45));
    expect(dock.status).toBe("idle");
    expect(dock.line1).toBe("挂机 · 编辑器");
    expect(dock.line2).toBe("本段 12:00:00–13:00:00");
    expect(dock.items[0]).toMatchObject({ key: "app:editor", tier: "focus", idle: true });
  });

  it("reads 桌面或未识别软件 without a focus icon", () => {
    const dock = dockAt(day, at(10, 2));
    expect(dock.status).toBe("desktop");
    expect(dock.line1).toBe("桌面或未识别软件");
    expect(dock.line2).toBe("本段 10:00:00–10:05:00");
    expect(dock.items.some((item) => item.tier === "focus")).toBe(false);
  });

  it("reads a blank's text and its start and end", () => {
    expect([dockAt(day, at(11, 30)).line1, dockAt(day, at(11, 30)).line2]).toEqual(["休眠或睡眠", "11:00:00–12:00:00"]);
    expect([dockAt(day, at(5)).line1, dockAt(day, at(5)).line2]).toEqual(["未开机 · 不记录", "01:00:00–08:00:00"]);
    expect([dockAt(day, at(20)).line1, dockAt(day, at(20)).line2]).toEqual(["没在记录", "15:00:00–24:00:00"]);
    expect(dockAt(day, at(20)).status).toBe("blank");
  });

  it("reads 还没到这个时刻 after now", () => {
    const today = mainDay({ generatedAt: at(16) });
    const dock = dockAt(today, at(17));
    expect(dock.status).toBe("future");
    expect([dock.line1, dock.line2]).toEqual(["还没到这个时刻", "—"]);
    expect(dock.items).toEqual([]);
  });

  it("keeps showing the last segment between the last tick and now", () => {
    const live = mainDay({ generatedAt: at(15, 0, 6) });
    const dock = dockAt(live, at(15, 0, 6));
    expect(dock.line1).toBe("聊天");
    expect(dock.line2).toBe("本段 14:00:30–15:00:00 · 运行 2 个 · 窗口 2 个");
  });

  it("does not split tiers before per-segment collection", () => {
    const before = parseTimeline(
      summary({
        status: "before_collection",
        running: [
          { key: "app:p", intervals: [[at(9), at(12)]] },
          { key: "app:q", intervals: [[at(10), at(11)]] },
        ],
      }),
    );
    const dock = dockAt(before, at(10, 30));
    expect(dock.status).toBe("before_segments");
    expect([dock.line1, dock.line2]).toEqual(["这一天还没有逐段记录", "运行 2 个"]);
    expect(dock.items.map((item) => item.tier)).toEqual(["running", "running"]);
    expect(dock.windowCount).toBeNull();

    const started = parseTimeline(
      summary({
        status: "collection_started",
        collectionStartedAt: at(15, 20),
        segments: [{ start: at(15, 20), end: at(16), key: "app:p", reason: "tracker_started" }],
        running: [{ key: "app:p", intervals: [[at(9), at(16)]], windows: [[at(15, 20), at(16)]] }],
        names: { "app:p": "软件P" },
      }),
    );
    expect([dockAt(started, at(10)).line1, dockAt(started, at(10)).line2]).toEqual(["逐段记录从 15:20 开始", "运行 1 个"]);
    expect(dockAt(started, at(10)).items).toMatchObject([{ key: "app:p", tier: "running" }]);
    expect(dockAt(started, at(15, 30)).line1).toBe("软件P");
  });

  it("shows at most 9 icons and counts the rest", () => {
    const crowded = parseTimeline(
      summary({
        segments: [{ start: at(9), end: at(10), key: "app:k0", reason: "tracker_started" }],
        running: Array.from({ length: 12 }, (_, index) => ({
          key: `app:k${index}`,
          intervals: [[at(8), at(11)]] as Span[],
          windows: index % 2 === 0 ? ([[at(8), at(11)]] as Span[]) : [],
        })),
      }),
    );
    const dock = dockAt(crowded, at(9, 30));
    expect(dock.items).toHaveLength(9);
    expect(dock.overflow).toBe(3);
    expect(dock.runningCount).toBe(12);
    expect(dock.windowCount).toBe(6);
    expect(dock.items.map((item) => item.tier)).toEqual([
      "focus",
      "window",
      "window",
      "window",
      "window",
      "window",
      "background",
      "background",
      "background",
    ]);
  });
});

describe("initialPlayhead", () => {
  it("starts at now on today and at the end of the last segment on other days", () => {
    expect(initialPlayhead(mainDay({ generatedAt: at(16) }))).toBe(at(16));
    const past = mainDay();
    expect(initialPlayhead(past)).toBe(at(15));
    expect(dockAt(past, initialPlayhead(past)).line1).toBe("聊天");
  });

  it("falls back to the last run on a day without segments, else the day's start", () => {
    const before = parseTimeline(
      summary({ status: "before_collection", running: [{ key: "app:p", intervals: [[at(9), at(12)]] }] }),
    );
    expect(initialPlayhead(before)).toBe(at(12));
    expect(initialPlayhead(parseTimeline(summary({})))).toBe(at(0));
  });
});

describe("labels", () => {
  it("reads HH:MM, and 24:00 at the day's end", () => {
    const day = mainDay();
    expect(clockLabel(day, at(9, 5, 30))).toBe("09:05");
    expect(clockLabel(day, DAY_END)).toBe("24:00");
  });

  it("names software by the day's display name, else by its key", () => {
    const day = parseTimeline(summary({ names: { "app:a": "示例A" } }));
    expect(softwareName(day, "app:a")).toBe("示例A");
    expect(softwareName(day, "app:gone")).toBe("app:gone");
  });

  it("answers the same dock state for the same day and instant", () => {
    const day = mainDay();
    expect(dockAt(day, at(10))).toBe(dockAt(day, at(10)));
    expect(dockAt(day, at(10, 1))).not.toBe(dockAt(day, at(10)));
  });
});

describe("isEmptyDay", () => {
  it("is a day with neither segments nor running software", () => {
    expect(isEmptyDay(parseTimeline(summary({})))).toBe(true);
    expect(isEmptyDay(mainDay())).toBe(false);
    const runningOnly = parseTimeline(
      summary({ status: "before_collection", running: [{ key: "app:p", intervals: [[at(9), at(12)]] }] }),
    );
    expect(isEmptyDay(runningOnly)).toBe(false);
    const desktopOnly = parseTimeline(summary({ segments: [{ start: at(9), end: at(10), key: null }] }));
    expect(isEmptyDay(desktopOnly)).toBe(false);
  });
});

describe("formatReadoutClock", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reads seconds and 24:00:00 at the day's end", () => {
    const day = mainDay();
    expect(formatReadoutClock(day, at(9, 5, 7))).toBe("09:05:07");
    expect(formatReadoutClock(day, DAY_END)).toBe("24:00:00");
  });

  it("adds the UTC offset to a wall-clock time a 25-hour day repeats", () => {
    // Node re-reads the zone when TZ changes; 2026-11-01 is a 25-hour day there.
    vi.stubEnv("TZ", "America/New_York");
    const dayStart = Date.UTC(2026, 10, 1, 4);
    const dayEnd = Date.UTC(2026, 10, 2, 5);
    const day = parseTimeline(
      summary({ dayStart, dayEnd, generatedAt: Date.UTC(2026, 10, 3), collectionStartedAt: dayStart }),
    );
    expect(formatReadoutClock(day, Date.UTC(2026, 10, 1, 5, 30))).toBe("01:30:00 (UTC−04:00)");
    expect(formatReadoutClock(day, Date.UTC(2026, 10, 1, 6, 30))).toBe("01:30:00 (UTC−05:00)");
    expect(formatReadoutClock(day, Date.UTC(2026, 10, 1, 17))).toBe("12:00:00");
  });
});

describe("review fixes", () => {
  it("reads the blank at the day's first instant", () => {
    const day = parseTimeline(
      summary({ segments: [{ start: at(8), end: at(9), key: "app:a", reason: "tracker_started" }] }),
    );
    const dock = dockAt(day, at(0));
    expect(dock.status).toBe("blank");
    expect(dock.line1).toBe(dockAt(day, at(0, 0, 1)).line1);
    expect(dock.line2).toBe("00:00:00–08:00:00");
  });

  it("counts a segment returned whole across midnight in full over the whole day", () => {
    const day = parseTimeline(
      summary({ segments: [{ start: at(0) - HOUR, end: at(1), seconds: 7200, key: "app:a", reason: "tracker_started" }] }),
    );
    const row = ledgerForWindow(day, at(0), DAY_END).rows[0];
    expect(row.focusSeconds).toBe(7200);
    expect(row.activeSeconds).toBe(7200);
  });

  it("reads the segment that ends at the playhead after a clock rollback", () => {
    const day = parseTimeline(
      summary({
        segments: [
          { start: at(22), end: at(23), key: "app:a", reason: "tracker_started" },
          { start: at(22, 10), end: at(22, 30), key: "app:b", reason: "clock_rollback" },
        ],
      }),
    );
    expect(dockAt(day, at(23)).line2).toContain("本段 22:00:00–23:00:00");
  });

  it("sums 其中活跃 over the whole day to the fixture's active seconds", () => {
    const day = mainDay();
    const rows = ledgerForWindow(day, at(0), DAY_END).rows;
    const desktopActive = MAIN_SEGMENTS.filter((row) => row.key === null && (row.active ?? true)).reduce(
      (sum, row) => sum + (row.seconds ?? (row.end - row.start) / 1000),
      0,
    );
    const active = MAIN_SEGMENTS.filter((row) => row.active ?? true).reduce(
      (sum, row) => sum + (row.seconds ?? (row.end - row.start) / 1000),
      0,
    );
    expect(rows.reduce((sum, row) => sum + row.activeSeconds, 0) + desktopActive).toBe(active);
  });
});

describe("the dock on a past day's last instant", () => {
  // Built inside each test, with the day's end: an earlier test changes TZ, and `at` reads the zone when called.
  const runningSpecs = (): RunningSpec[] => [
    { key: "app:a", intervals: [[at(20), at(22)]], windows: [[at(20), at(22)]] },
    { key: "app:b", intervals: [[at(20), at(22)]] },
  ];

  it("still counts what ran up to the end of the last segment", () => {
    const day = parseTimeline(
      summary({ segments: [{ start: at(20), end: at(22), key: "app:a", reason: "tracker_started" }], running: runningSpecs(), dayEnd: at(24) }),
    );
    const dock = dockAt(day, initialPlayhead(day));
    expect(initialPlayhead(day)).toBe(at(22));
    expect(dock.runningCount).toBe(2);
    expect(dock.windowCount).toBe(1);
  });

  it("still counts what ran up to the end of the last run before collection", () => {
    const day = parseTimeline(summary({ status: "before_collection", collectionStartedAt: null, running: runningSpecs(), dayEnd: at(24) }),
    );
    const dock = dockAt(day, initialPlayhead(day));
    expect(dock.line2).toBe("运行 2 个");
  });
});
