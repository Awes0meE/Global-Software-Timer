import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { TimelineSegment, TimelineSummary } from "../api";
import { comeAndGo, type RawDay } from "../../scripts/ui-preview/mock-timeline";
import { invoke } from "../../scripts/ui-preview/tauri-core";

// The preview's `get_timeline_summary` on a fixed virtual day, 2026-11-28 22:01 local. The preview
// mock hides OneDrive and Snipaste by default; Snipaste takes the focus now and then.
const HIDDEN = ["onedrive", "snipaste"];
/** A game-streaming client: in the tray, takes the 专注 in a fullscreen window without a taskbar button. */
const TRAY_FOCUS = "parsec";
const NOW = new Date(2026, 10, 28, 22, 1, 30, 250);
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+00:00$/;

const ms = (instant: string) => Date.parse(instant);
const iso = (date: Date) => date.toISOString().replace("Z", "+00:00");
const local = (day: number, hours = 0, minutes = 0) => new Date(2026, 10, day, hours, minutes);

function read(date: string, includeHidden = false) {
  return invoke<TimelineSummary>("get_timeline_summary", { date, includeHidden });
}

/** Instants of the shape the command writes, everything ordered and inside the day. */
function expectWellFormed(summary: TimelineSummary) {
  const instants = [
    summary.day_start,
    summary.day_end,
    summary.generated_at,
    ...summary.segments.flatMap((row) => [row.start, row.end]),
    ...summary.focus_segments.flatMap((row) => [row.start, row.end]),
    ...summary.active_segments.flatMap((row) => [row.start, row.end]),
    ...summary.running.flatMap((entry) => [
      ...entry.intervals.flatMap((row) => [row.start, row.end]),
      ...entry.window_intervals.flatMap((row) => [row.start, row.end]),
    ]),
  ];
  instants.forEach((instant) => expect(instant).toMatch(INSTANT));

  const [dayStart, dayEnd] = [ms(summary.day_start), ms(summary.day_end)];
  const lastTick = Math.min(dayEnd, ms(summary.generated_at));
  for (const rows of [summary.segments, summary.focus_segments, summary.active_segments]) {
    rows.forEach((row, index) => {
      expect(ms(row.end)).toBeGreaterThan(ms(row.start));
      expect(ms(row.start)).toBeGreaterThanOrEqual(dayStart);
      expect(ms(row.end)).toBeLessThanOrEqual(lastTick);
      expect(Math.abs(row.seconds - (ms(row.end) - ms(row.start)) / 1000)).toBeLessThan(1);
      if (index > 0) expect(ms(row.start)).toBeGreaterThanOrEqual(ms(rows[index - 1].start));
    });
  }

  const total = (rows: { seconds: number }[]) => rows.reduce((sum, row) => sum + row.seconds, 0);
  expect(total(summary.focus_segments)).toBe(total(summary.segments));
  expect(total(summary.active_segments)).toBe(total(summary.segments));
  expect(total(summary.active_segments.filter((row) => row.is_active))).toBe(
    total(summary.segments.filter((row) => row.is_active)),
  );

  const keys = summary.running.map((entry) => entry.identity_key);
  expect(keys).toEqual([...keys].sort());
  for (const entry of summary.running) {
    expect(entry.intervals.length + entry.window_intervals.length).toBeGreaterThan(0);
    for (const list of [entry.intervals, entry.window_intervals]) {
      list.forEach((row, index) => {
        expect(ms(row.end)).toBeGreaterThanOrEqual(ms(row.start));
        expect(ms(row.start)).toBeGreaterThanOrEqual(dayStart);
        expect(ms(row.end)).toBeLessThanOrEqual(lastTick);
        if (index > 0) expect(ms(row.start)).toBeGreaterThan(ms(list[index - 1].end));
      });
    }
    // Window ⊂ running.
    for (const window of entry.window_intervals) {
      expect(entry.intervals.some((row) => ms(row.start) <= ms(window.start) && ms(window.end) <= ms(row.end))).toBe(true);
    }
    const windowed = entry.window_intervals.reduce((sum, row) => sum + (ms(row.end) - ms(row.start)) / 1000, 0);
    expect(entry.window_seconds).toBeGreaterThanOrEqual(windowed);
  }

  // Focus ⊂ window: the focused software has a window for the whole segment, except the tray-only one (its
  // fullscreen window has no taskbar button), which runs for the whole segment.
  const windows = new Map(summary.running.map((entry) => [entry.identity_key, entry.window_intervals]));
  const sessions = new Map(summary.running.map((entry) => [entry.identity_key, entry.intervals]));
  for (const row of summary.segments.filter((segment) => segment.focus_identity_key !== null)) {
    const key = row.focus_identity_key ?? "";
    const spans = (key === TRAY_FOCUS ? sessions : windows).get(key) ?? [];
    expect(spans.some((span) => ms(span.start) <= ms(row.start) && ms(row.end) <= ms(span.end))).toBe(true);
  }

  const softwareKeys = summary.software.map((row) => row.identity_key);
  const named = new Set([
    ...keys,
    ...summary.segments.flatMap((row) => (row.focus_identity_key === null ? [] : [row.focus_identity_key])),
  ]);
  expect(softwareKeys).toEqual([...named].sort());
  summary.software.forEach((row) => expect(row.display_name).not.toBe(""));
}

/** Uncovered stretches inside the recorded part of the day, with the reason of the row after each. */
function blanks(segments: TimelineSegment[]) {
  const found: { start: number; end: number; next: string }[] = [];
  let covered = -Infinity;
  for (const row of segments) {
    if (covered !== -Infinity && ms(row.start) > covered) {
      found.push({ start: covered, end: ms(row.start), next: row.start_reason });
    }
    covered = Math.max(covered, ms(row.end));
  }
  return found;
}

/** Overlapping pairs in start order (only a clock rollback makes them). */
function overlaps(segments: TimelineSegment[]) {
  const found: { start: number; end: number }[] = [];
  let reach = -Infinity;
  for (const row of segments) {
    if (ms(row.start) < reach) found.push({ start: ms(row.start), end: Math.min(reach, ms(row.end)) });
    reach = Math.max(reach, ms(row.end));
  }
  return found;
}

/** The recorded stretches: the segments joined where they touch. */
function recorded(summary: TimelineSummary) {
  const out: { start: number; end: number }[] = [];
  for (const row of [...summary.segments].sort((left, right) => ms(left.start) - ms(right.start))) {
    const last = out[out.length - 1];
    if (last && ms(row.start) <= last.end + 1000) last.end = Math.max(last.end, ms(row.end));
    else out.push({ start: ms(row.start), end: ms(row.end) });
  }
  return out;
}

/** The longest time inside a recorded stretch a software is not running (未运行), ms. */
function longestPause(entry: TimelineSummary["running"][number], blocks: { start: number; end: number }[]) {
  let longest = 0;
  for (const block of blocks) {
    let cursor = block.start;
    const inside = entry.intervals
      .map((row) => ({ start: Math.max(ms(row.start), block.start), end: Math.min(ms(row.end), block.end) }))
      .filter((row) => row.end > row.start);
    for (const row of inside) {
      longest = Math.max(longest, row.start - cursor);
      cursor = Math.max(cursor, row.end);
    }
    longest = Math.max(longest, block.end - cursor);
  }
  return longest;
}

function runningAt(summary: TimelineSummary, instant: number) {
  return summary.running.filter((entry) =>
    [...entry.intervals, ...entry.window_intervals].some((row) => ms(row.start) <= instant && instant < ms(row.end)),
  ).length;
}

describe("preview mock timeline", () => {
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });

  afterAll(() => {
    vi.useRealTimers();
  });

  it("records today up to now from the 0 o'clock day change", async () => {
    const today = await read("2026-11-28");
    expectWellFormed(today);

    expect(today).toMatchObject({
      date: "2026-11-28",
      day_start: iso(local(28)),
      day_end: iso(local(29)),
      generated_at: iso(NOW),
      day_status: "collected",
      collection_started_at: iso(local(26, 15, 20)),
      first_recorded_date: "2026-09-03",
    });
    expect(today.segments[0]).toMatchObject({ start: today.day_start, start_reason: "day_changed" });
    const lastEnd = Math.max(...today.segments.map((row) => ms(row.end)));
    expect(ms(today.generated_at) - lastEnd).toBeLessThan(5000);
    expect(today.segments.length).toBeGreaterThan(100);
  });

  it("has one gap of each reason, and the rollback overlaps the rows before it", async () => {
    const today = await read("2026-11-28");
    const reasons = today.segments.map((row) => row.start_reason);
    const count = (reason: string) => reasons.filter((value) => value === reason).length;

    expect(count("day_changed")).toBe(1);
    expect(count("tracker_started")).toBe(1);
    expect(count("clock_rollback")).toBe(1);
    expect(count("scan_gap")).toBe(2);
    expect(count("focus_changed")).toBeGreaterThan(50);
    expect(count("activity_changed")).toBeGreaterThan(5);
    // A blank is followed by each of the three gap reasons; none comes before the 0 o'clock row.
    expect(new Set(blanks(today.segments).map((blank) => blank.next))).toEqual(
      new Set(["tracker_started", "scan_gap", "clock_rollback"]),
    );

    const rollback = today.segments.find((row) => row.start_reason === "clock_rollback");
    const found = overlaps(today.segments);
    expect(found.length).toBeGreaterThan(0);
    found.forEach((overlap) => {
      expect(overlap.start).toBeGreaterThanOrEqual(ms(rollback!.start));
      expect(overlap.end).toBeLessThanOrEqual(ms(rollback!.start) + 3600_000);
    });
  });

  it("has idle focus, the desktop and over 30 software running at once", async () => {
    const today = await read("2026-11-28");

    expect(today.segments.some((row) => row.focus_identity_key !== null && !row.is_active)).toBe(true);
    expect(today.segments.some((row) => row.focus_identity_key === null && !row.focus_hidden)).toBe(true);
    expect(today.active_segments.some((row) => !row.is_active)).toBe(true);

    const [start, end] = [ms(today.day_start), ms(today.generated_at)];
    let peak = 0;
    for (let instant = start; instant < end; instant += 60_000) peak = Math.max(peak, runningAt(today, instant));
    expect(peak).toBeGreaterThanOrEqual(30);

    // Software still running now has an open interval ending at the last tick.
    const lastEnd = Math.max(...today.segments.map((row) => ms(row.end)));
    const open = today.running.flatMap((entry) => entry.intervals.filter((row) => row.open));
    expect(open.length).toBeGreaterThan(0);
    open.forEach((row) => expect(ms(row.end)).toBe(lastEnd));
  });

  it("lets software start and stop, so 未运行 shows on the lanes", async () => {
    const today = await read("2026-11-28", true);
    const blocks = recorded(today);
    const focus = new Map<string, number>();
    for (const row of today.segments) {
      if (row.focus_identity_key) focus.set(row.focus_identity_key, (focus.get(row.focus_identity_key) ?? 0) + row.seconds);
    }
    const top = [...focus.entries()].sort((left, right) => right[1] - left[1]).slice(0, 2).map(([key]) => key);
    const entries = new Map(today.running.map((entry) => [entry.identity_key, entry]));

    // Everything runs only inside the recorded stretches.
    for (const entry of today.running) {
      for (const row of entry.intervals) {
        expect(blocks.some((block) => block.start <= ms(row.start) && ms(row.end) <= block.end)).toBe(true);
      }
    }
    // The two software with the most 专注 run through every recorded stretch.
    for (const key of top) expect(longestPause(entries.get(key)!, blocks)).toBeLessThan(1000);
    // Most other software with a 窗口 is closed for a while in between.
    const windowed = today.running.filter((entry) => entry.window_intervals.length > 0 && !top.includes(entry.identity_key));
    const paused = windowed.filter((entry) => longestPause(entry, blocks) >= 30 * 60_000);
    expect(paused.length).toBeGreaterThanOrEqual(windowed.length / 2);
    // So is some of the software that never has one, and some of it stays on all along.
    const background = today.running.filter((entry) => entry.window_intervals.length === 0);
    expect(background.some((entry) => longestPause(entry, blocks) >= 30 * 60_000)).toBe(true);
    expect(background.some((entry) => longestPause(entry, blocks) < 1000)).toBe(true);
  });

  it("masks hidden software like the command", async () => {
    const shown = await read("2026-11-28", true);
    const masked = await read("2026-11-28", false);
    expectWellFormed(shown);

    expect(shown.segments.some((row) => row.focus_identity_key === "snipaste")).toBe(true);
    expect(shown.segments.every((row) => !row.focus_hidden)).toBe(true);
    expect(shown.software.filter((row) => row.is_hidden).map((row) => row.identity_key)).toEqual(HIDDEN);

    expect(masked.segments).toHaveLength(shown.segments.length);
    masked.segments.forEach((row, index) => {
      const original = shown.segments[index];
      if (HIDDEN.includes(original.focus_identity_key ?? "")) {
        expect(row).toEqual({ ...original, focus_identity_key: null, focus_hidden: true });
      } else {
        expect(row).toEqual(original);
      }
    });
    expect(masked.focus_segments.some((row) => row.focus_hidden && row.focus_identity_key === null)).toBe(true);
    expect(masked.active_segments).toEqual(shown.active_segments);
    expect(masked.running).toEqual(shown.running.filter((entry) => !HIDDEN.includes(entry.identity_key)));
    expect(masked.software).toEqual(shown.software.filter((row) => !HIDDEN.includes(row.identity_key)));
  });

  it("ends yesterday at midnight with no overlap", async () => {
    const yesterday = await read("2026-11-27");
    expectWellFormed(yesterday);

    expect(yesterday).toMatchObject({ day_status: "collected", day_end: iso(local(28)) });
    expect(yesterday.segments[0].start_reason).toBe("tracker_started");
    expect(yesterday.segments[yesterday.segments.length - 1].end).toBe(yesterday.day_end);
    expect(overlaps(yesterday.segments)).toEqual([]);
    expect(yesterday.running.every((entry) => entry.intervals.every((row) => !row.open))).toBe(true);
    for (const entry of yesterday.running) {
      const windowed = entry.window_intervals.reduce((sum, row) => sum + (ms(row.end) - ms(row.start)) / 1000, 0);
      expect(entry.window_seconds).toBe(windowed);
    }
  });

  it("has a tray-only software with 专注 and no window span, today and yesterday", async () => {
    for (const date of ["2026-11-28", "2026-11-27"]) {
      const summary = await read(date);
      expectWellFormed(summary);
      const focus = summary.segments.filter((row) => row.focus_identity_key === TRAY_FOCUS);
      expect(focus.length).toBeGreaterThan(0);
      const entry = summary.running.find((item) => item.identity_key === TRAY_FOCUS)!;
      expect(entry.window_intervals).toEqual([]);
      expect(summary.software.find((row) => row.identity_key === TRAY_FOCUS)?.display_name).toBe("Parsec");
    }
  });

  it("opens and closes the focused software's windows, so 窗口 differs from software to software", async () => {
    const yesterday = await read("2026-11-27");
    const focused = new Set(yesterday.segments.flatMap((row) => (row.focus_identity_key ? [row.focus_identity_key] : [])));
    const seconds = (rows: { start: string; end: string }[]) =>
      rows.reduce((sum, row) => sum + (ms(row.end) - ms(row.start)) / 1000, 0);
    const entries = yesterday.running.filter((entry) => focused.has(entry.identity_key));
    const windowed = entries.map((entry) => Math.round(seconds(entry.window_intervals) / 600));
    expect(new Set(windowed).size).toBeGreaterThanOrEqual(5);
    // Some focused software runs well past its windows (minimised or closed to the background).
    expect(entries.some((entry) => seconds(entry.intervals) - seconds(entry.window_intervals) > 3600)).toBe(true);
  });

  it("starts collecting at 15:20 the day before yesterday", async () => {
    const day = await read("2026-11-26");
    expectWellFormed(day);
    const started = ms(iso(local(26, 15, 20)));

    expect(day).toMatchObject({ day_status: "collection_started", collection_started_at: iso(local(26, 15, 20)) });
    expect(day.segments[0]).toMatchObject({ start: day.collection_started_at, start_reason: "tracker_started" });
    expect(overlaps(day.segments)).toEqual([]);
    // Running before the start, but no window record before it.
    expect(day.running.some((entry) => entry.intervals.some((row) => ms(row.start) < started))).toBe(true);
    expect(day.running.every((entry) => entry.window_intervals.every((row) => ms(row.start) >= started))).toBe(true);
  });

  it("has only running intervals before collection", async () => {
    const day = await read("2026-11-25");
    expectWellFormed(day);

    expect(day).toMatchObject({
      day_status: "before_collection",
      collection_started_at: iso(local(26, 15, 20)),
      first_recorded_date: "2026-09-03",
      segments: [],
      focus_segments: [],
      active_segments: [],
    });
    expect(day.running.length).toBeGreaterThan(5);
    expect(day.running.every((entry) => entry.window_intervals.length === 0 && entry.window_seconds === 0)).toBe(true);
    expect(day.running.every((entry) => entry.intervals.every((row) => !row.open))).toBe(true);
  });

  it("has empty days: an earlier day, before the data start and the future", async () => {
    const empty = { segments: [], focus_segments: [], active_segments: [], running: [], software: [] };

    await expect(read("2026-11-24")).resolves.toMatchObject({ day_status: "before_collection", ...empty });
    await expect(read("2026-09-02")).resolves.toMatchObject({ day_status: "before_collection", ...empty });
    await expect(read("2026-11-29")).resolves.toMatchObject({ day_status: "collected", ...empty });
    await expect(read("2026-2-30")).rejects.toBe("timeline_invalid_date");
    await expect(read("2026-02-30")).rejects.toBe("timeline_invalid_date");
  });

  it("cuts today at now early in the morning", async () => {
    const early = new Date(2026, 10, 28, 3, 10, 5);
    vi.setSystemTime(early);
    try {
      const today = await read("2026-11-28", true);
      expectWellFormed(today);
      expect(today.generated_at).toBe(iso(early));
      expect(today.segments[0].start_reason).toBe("day_changed");
      expect(Math.max(...today.segments.map((row) => ms(row.end)))).toBeLessThanOrEqual(early.getTime());
    } finally {
      vi.setSystemTime(NOW);
    }
  });

  it("is deterministic", async () => {
    const first = await read("2026-11-28", true);
    vi.resetModules();
    const fresh = (await import("../../scripts/ui-preview/tauri-core")).invoke;
    const second = await fresh<TimelineSummary>("get_timeline_summary", { date: "2026-11-28", includeHidden: true });

    expect(second).toEqual(first);
    expect(await read("2026-11-25")).toEqual(await read("2026-11-25"));
  });
});

describe("software that starts and stops (comeAndGo)", () => {
  const MINUTE = 60_000;
  const T = Date.UTC(2026, 10, 27);
  const at = (hours: number, minutes = 0) => T + (hours * 60 + minutes) * MINUTE;
  const span = (key: string, start: number, end: number, open = false) => ({ key, start, end, open });
  const segment = (focus: string | null, start: number, end: number) => ({
    start,
    end,
    seconds: (end - start) / 1000,
    focus,
    active: true,
    reason: "focus_changed" as const,
  });

  /** Two recorded stretches, 08:00–12:00 and 13:00–20:00; `from` cuts per-segment records at 09:00. */
  function rawDay(): RawDay {
    const keys = ["editor", "browser", "chat", "notes", "sync", "music", "vpn"];
    return {
      segments: [
        segment("editor", at(9), at(11)),
        segment("browser", at(11), at(12)),
        segment("chat", at(13), at(13, 20)),
        segment("editor", at(13, 20), at(16)),
        segment("notes", at(16), at(16, 30)),
        segment("browser", at(16, 30), at(20)),
      ],
      sessions: keys.flatMap((key) => [span(key, at(8), at(12)), span(key, at(13), at(20), key !== "vpn")]),
      windows: [
        span("editor", at(9), at(12)),
        span("editor", at(13), at(20)),
        span("browser", at(11), at(12)),
        span("browser", at(16, 30), at(20)),
        span("chat", at(13), at(13, 25)),
        span("chat", at(19), at(19, 10)),
        span("notes", at(16), at(16, 40)),
      ],
    };
  }

  it("only ever shortens runs, and leaves 窗口, 专注 and the time before per-segment records alone", () => {
    const raw = rawDay();
    const from = at(9);
    const next = comeAndGo(raw, from);
    expect(next.segments).toBe(raw.segments);
    expect(next.windows).toBe(raw.windows);
    for (const row of next.sessions) {
      expect(raw.sessions.some((old) => old.key === row.key && old.start <= row.start && row.end <= old.end)).toBe(true);
      // Open only where it still runs at the last tick.
      expect(row.open).toBe(raw.sessions.some((old) => old.key === row.key && old.open && old.end === row.end));
    }
    for (const window of raw.windows) {
      expect(next.sessions.some((row) => row.key === window.key && row.start <= window.start && window.end <= row.end)).toBe(true);
    }
    const keys = [...new Set(raw.sessions.map((row) => row.key))];
    for (const key of keys) {
      expect(next.sessions.some((row) => row.key === key && row.start === at(8) && row.end >= from)).toBe(true);
    }
    // The two software with the most 专注 keep their sessions.
    for (const key of ["editor", "browser"]) {
      expect(next.sessions.filter((row) => row.key === key)).toEqual(raw.sessions.filter((row) => row.key === key));
    }
    // chat is closed between its two windows: from 13:25 plus at most 40 minutes to 19:00 less at most 4.
    const chat = next.sessions.filter((row) => row.key === "chat" && row.start >= at(13));
    expect(chat).toHaveLength(2);
    expect(chat[1].start - chat[0].end).toBeGreaterThan(4 * 60 * MINUTE);
    expect(comeAndGo(rawDay(), from)).toEqual(next);
  });

  it("keeps the busiest moment busy only when asked, with edges that do not line up", () => {
    // Ten software start a minute apart from 08:00 and each opens one window at 15:00; editor and browser hold the 专注.
    const apps = Array.from({ length: 10 }, (_, index) => `app${index}`);
    const raw: RawDay = {
      segments: [segment("editor", at(8), at(14)), segment("browser", at(14), at(20))],
      sessions: [
        span("editor", at(8), at(20)),
        span("browser", at(8), at(20)),
        ...apps.map((key, index) => span(key, at(8, index), at(20))),
      ],
      windows: [
        span("editor", at(8), at(14)),
        span("browser", at(14), at(20)),
        ...apps.map((key) => span(key, at(15), at(15, 10))),
      ],
    };
    const rushAt = at(8, 9);
    const runningAt = (day: RawDay, t: number) => new Set(day.sessions.filter((row) => row.start <= t && t < row.end).map((row) => row.key)).size;

    expect(runningAt(comeAndGo(raw, at(8)), rushAt)).toBe(2);
    const kept = comeAndGo(raw, at(8), true);
    expect(runningAt(kept, rushAt)).toBe(12);
    const rushEnds = apps.map((key) => kept.sessions.find((row) => row.key === key && row.start <= rushAt)!.end);
    for (const end of rushEnds) {
      expect(end - rushAt).toBeGreaterThanOrEqual(5 * MINUTE);
      expect(end - rushAt).toBeLessThanOrEqual(20 * MINUTE);
    }
    expect(new Set(rushEnds).size).toBeGreaterThan(5);
  });

  it("returns the same day when nothing runs", () => {
    const raw: RawDay = { segments: [], sessions: [], windows: [] };
    expect(comeAndGo(raw, 0)).toBe(raw);
  });
});

// The preview mock reads its query string once, at import: load a fresh copy per URL.
describe("preview mock timeline switches", () => {
  async function mockAt(search: string) {
    window.history.replaceState(null, "", `/${search}`);
    vi.resetModules();
    return (await import("../../scripts/ui-preview/tauri-core")).invoke;
  }

  beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  afterAll(() => {
    vi.useRealTimers();
  });

  it("?stress makes today a 5000-row day", async () => {
    const invokeAt = await mockAt("?stress");
    const today = await invokeAt<TimelineSummary>("get_timeline_summary", { date: "2026-11-28", includeHidden: true });

    expectWellFormed(today);
    expect(today.segments).toHaveLength(5000);
    expect(overlaps(today.segments)).toEqual([]);
  });

  it("?empty has no record at all", async () => {
    const invokeAt = await mockAt("?empty");
    const today = await invokeAt<TimelineSummary>("get_timeline_summary", { date: "2026-11-28", includeHidden: false });

    expect(today).toMatchObject({
      day_status: "before_collection",
      collection_started_at: null,
      first_recorded_date: null,
      segments: [],
      running: [],
      software: [],
    });
  });
});
