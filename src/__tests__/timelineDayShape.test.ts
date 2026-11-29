import { describe, expect, it } from "vitest";
import {
  autoFit,
  DESKTOP,
  DIAL_CELLS,
  dialCells,
  daySpans,
  focusCells,
  focusStretches,
  HIDDEN,
  longestFocus,
  nowOf,
  recordedBlocks,
  softwareKey,
} from "../timeline/dayShape";
import { buildDay, h, HOUR, MINUTE, stressSpec, T0, T_END } from "./support/timelineDayBuilder";

const QUARTER = 15 * MINUTE;
const span = (start: number, end: number) => ({ start, end });

describe("nowOf", () => {
  it("is 此刻 today, the day's end on a past day and its start on a future one", () => {
    expect(nowOf(buildDay({ generatedAt: h(14) }))).toBe(h(14));
    expect(nowOf(buildDay({}))).toBe(T_END);
    expect(nowOf(buildDay({ generatedAt: T0 - HOUR }))).toBe(T0);
  });
});

describe("recordedBlocks", () => {
  it("is everything that is not a blank", () => {
    const day = buildDay({
      segments: [
        { start: h(9), end: h(12), key: "app:a", reason: "tracker_started" },
        { start: h(13), end: h(14), key: "app:a", reason: "scan_gap" },
      ],
    });
    expect(recordedBlocks(day)).toEqual([span(h(9), h(12)), span(h(13), h(14))]);
  });

  it("is empty on an empty day and before per-segment collection", () => {
    expect(recordedBlocks(buildDay({}))).toEqual([]);
    expect(recordedBlocks(buildDay({ status: "before_collection", running: [{ key: "app:a", run: [[h(8), h(9)]] }] }))).toEqual([]);
  });

  it("reads overlapping rows after a clock change as one stretch", () => {
    const day = buildDay({
      segments: [
        { start: h(10), end: h(11), key: "app:a", reason: "tracker_started" },
        { start: h(10, 30), end: h(10, 45), key: "app:a", active: false, reason: "clock_rollback" },
        { start: h(10, 45), end: h(11, 15), key: "app:b" },
      ],
    });
    expect(recordedBlocks(day)).toEqual([span(h(10), h(11, 15))]);
  });
});

describe("focusCells", () => {
  const day = buildDay({
    segments: [
      { start: h(9), end: h(9, 10), key: "app:a", reason: "tracker_started" },
      { start: h(9, 10), end: h(9, 25), key: "app:a", active: false, reason: "activity_changed" },
      { start: h(9, 25), end: h(9, 30), key: "app:b" },
      { start: h(9, 30), end: h(9, 45), key: null },
      // 3 minutes of 15: under a quarter of the cell, no software.
      { start: h(9, 45), end: h(9, 48), key: "app:secret", hidden: true },
      { start: h(10), end: h(10, 15), key: "app:secret", hidden: true, reason: "scan_gap" },
    ],
  });

  it("gives each quarter hour the software with the most 专注, 挂机 when most of that was, and its 活跃 share", () => {
    const cells = focusCells(day, QUARTER);
    expect(cells).toHaveLength(96);
    const pick = (index: number) => {
      const { start, end, id, idle, from, to, activeShare } = cells[index];
      return { start, end, id, idle, from, to, activeShare };
    };
    expect(pick(36)).toEqual({ start: h(9), end: h(9, 15), id: "app:a", idle: false, from: h(9), to: h(9, 15), activeShare: 10 / 15 });
    expect(pick(37)).toMatchObject({ id: "app:a", idle: true, activeShare: 5 / 15 });
    expect(pick(38)).toMatchObject({ id: DESKTOP, idle: false, activeShare: 1 });
    expect(pick(39)).toMatchObject({ id: null, idle: false, activeShare: 3 / 15 });
    expect(pick(40)).toMatchObject({ id: HIDDEN, activeShare: 1 });
    expect(pick(0)).toEqual({ start: T0, end: T0 + QUARTER, id: null, idle: false, from: T0, to: T0, activeShare: 0 });
  });

  it("caps the 活跃 share at a whole cell where a clock change doubles the record", () => {
    const rollback = buildDay({
      segments: [
        { start: h(10), end: h(11), key: "app:a", reason: "tracker_started" },
        { start: h(10, 30), end: h(10, 45), key: "app:a", active: false, reason: "clock_rollback" },
        { start: h(10, 45), end: h(11, 15), key: "app:b" },
      ],
    });
    const cells = focusCells(rollback, QUARTER);
    expect(cells[42]).toMatchObject({ id: "app:a", idle: false, activeShare: 1 });
    expect(cells[43]).toMatchObject({ id: "app:a", activeShare: 1 });
  });

  it("counts a cell cut by 此刻 by what it could hold", () => {
    const today = buildDay({ generatedAt: h(9, 5), segments: [{ start: h(9), end: h(9, 5), key: "app:a", reason: "tracker_started" }] });
    expect(focusCells(today, QUARTER)[36]).toMatchObject({ id: "app:a", from: h(9), to: h(9, 5) });
  });

  it("is empty everywhere on an empty day", () => {
    expect(focusCells(buildDay({}), QUARTER).every((cell) => cell.id === null && cell.activeShare === 0)).toBe(true);
  });

  it("has no cells without a positive cell length", () => {
    for (const cellMs of [0, -QUARTER, Number.NaN]) expect(focusCells(day, cellMs)).toEqual([]);
  });

  it("counts quarter hours on a 23- and a 25-hour day, and the dial always has 96 cells", () => {
    for (const dayHours of [23, 25]) {
      const dayEnd = T0 + dayHours * HOUR;
      const odd = buildDay({ dayHours, segments: [{ start: h(22), end: dayEnd, key: "app:a", reason: "tracker_started" }] });
      expect(focusCells(odd, QUARTER)).toHaveLength(dayHours * 4);
      const dial = dialCells(odd);
      expect(dial).toHaveLength(DIAL_CELLS);
      expect(dial[0].start).toBe(T0);
      expect(dial[DIAL_CELLS - 1].end).toBe(dayEnd);
      expect(dial[DIAL_CELLS - 1]).toMatchObject({ id: "app:a", to: dayEnd });
    }
    expect(dialCells(day).map(({ start, end, id }) => ({ start, end, id }))).toEqual(
      focusCells(day, QUARTER).map(({ start, end, id }) => ({ start, end, id })),
    );
  });
});

describe("softwareKey", () => {
  it("is null for the desktop, hidden software and an empty cell", () => {
    expect(softwareKey("app:a")).toBe("app:a");
    expect([softwareKey(null), softwareKey(DESKTOP), softwareKey(HIDDEN)]).toEqual([null, null, null]);
  });
});

describe("focusStretches", () => {
  it("reads a short switch inside a long stretch as part of it", () => {
    const day = buildDay({
      segments: [
        { start: h(9), end: h(11), key: "app:a", reason: "tracker_started" },
        { start: h(11), end: h(11, 2), key: "app:b" },
        { start: h(11, 2), end: h(12), key: "app:a" },
        { start: h(12), end: h(13), key: "app:a", active: false, reason: "activity_changed" },
      ],
    });
    expect(focusStretches(day, MINUTE, 8)).toEqual([
      { start: h(9), end: h(13), id: "app:a", idleShare: 0.25, idleParts: [span(h(12), h(13))] },
    ]);
  });

  it("keeps two long stretches apart and names hidden 专注 HIDDEN", () => {
    const day = buildDay({
      segments: [
        { start: h(9), end: h(11), key: "app:a", reason: "tracker_started" },
        { start: h(11), end: h(13), key: "app:secret", hidden: true },
      ],
    });
    expect(focusStretches(day, MINUTE, 8).map(({ start, end, id }) => ({ start, end, id }))).toEqual([
      { start: h(9), end: h(11), id: "app:a" },
      { start: h(11), end: h(13), id: HIDDEN },
    ]);
  });

  it("draws nothing without a scale or a record", () => {
    expect(focusStretches(buildDay({}), MINUTE, 8)).toEqual([]);
    expect(focusStretches(buildDay({ segments: [{ start: h(9), end: h(10), key: "app:a" }] }), 0, 8)).toEqual([]);
  });

  it("is the same for the ?stress-sized day read twice", () => {
    const msPerPx = (T_END - T0) / 1400;
    expect(focusStretches(buildDay(stressSpec()), msPerPx, 18)).toEqual(focusStretches(buildDay(stressSpec()), msPerPx, 18));
  });
});

describe("daySpans", () => {
  it("is what ran on a day before per-segment collection", () => {
    const day = buildDay({
      status: "before_collection",
      running: [
        { key: "app:a", run: [[h(8), h(10)], [h(14), h(15)]] },
        { key: "app:b", run: [[h(9, 30), h(12)]] },
      ],
    });
    expect(daySpans(day)).toEqual([span(h(8), h(12)), span(h(14), h(15))]);
  });

  it("is what ran before collection started, then the recorded stretches", () => {
    const day = buildDay({
      status: "collection_started",
      collectionStartedAt: h(12),
      segments: [{ start: h(12), end: h(14), key: "app:a", reason: "tracker_started" }],
      running: [{ key: "app:a", run: [[h(9), h(11)], [h(12), h(14)]], windows: [[h(12), h(14)]] }],
    });
    expect(daySpans(day)).toEqual([span(h(9), h(11)), span(h(12), h(14))]);
  });
});

describe("autoFit", () => {
  const fit = (segments: [number, number][], generatedAt?: number) =>
    autoFit(
      buildDay({
        generatedAt,
        segments: segments.map(([start, end], index) => ({
          start,
          end,
          key: "app:a",
          reason: index === 0 ? (start === T0 ? "day_changed" : "tracker_started") : "scan_gap",
        })),
      }),
    );

  it("is the whole day when the day holds nothing", () => {
    expect(autoFit(buildDay({}))).toEqual({ view: { start: T0, end: T_END }, before: null, after: null });
  });

  it("leaves a short lone stretch at the start of the day out, as the edge chip", () => {
    expect(fit([[T0, h(0, 38)], [h(9), h(18)]])).toEqual({
      view: { start: h(8, 30), end: h(18, 30) },
      before: span(T0, h(0, 38)),
      after: null,
    });
  });

  it("keeps an early stretch in that is long or close to the rest", () => {
    expect(fit([[h(7), h(7, 30)], [h(9), h(18)]])).toMatchObject({ view: { start: h(6, 30), end: h(18, 30) }, before: null });
    expect(fit([[h(1), h(2)], [h(9), h(18)]])).toMatchObject({ view: { start: h(0, 30), end: h(18, 30) }, before: null });
  });

  it("leaves a short lone stretch at the end of a past day out, but never today's last one", () => {
    expect(fit([[h(9), h(18)], [h(22), h(22, 20)]])).toEqual({
      view: { start: h(8, 30), end: h(18, 30) },
      before: null,
      after: span(h(22), h(22, 20)),
    });
    expect(fit([[h(9), h(18)], [h(22), h(22, 10)]], h(22, 10))).toEqual({
      view: { start: h(8, 30), end: h(22, 30) },
      before: null,
      after: null,
    });
  });

  it("is never closer than 2 hours, and stays inside the day", () => {
    expect(fit([[h(10), h(10, 20)]]).view).toEqual({ start: h(9, 30), end: h(11, 30) });
    expect(fit([[h(23, 30), h(23, 50)]]).view).toEqual({ start: h(22), end: T_END });
    expect(fit([[T0, h(0, 20)]]).view).toEqual({ start: T0, end: h(2) });
    // Exactly 2 hours before the day's edge takes its half hour back: still 2 hours inside the day.
    expect(fit([[h(0, 2), h(1, 20)]]).view).toEqual({ start: T0, end: h(2) });
    expect(fit([[h(22, 40), h(23, 58)]]).view).toEqual({ start: h(22), end: T_END });
  });

  it("stays inside a 23- and a 25-hour day", () => {
    for (const dayHours of [23, 25]) {
      const dayEnd = T0 + dayHours * HOUR;
      const late = buildDay({ dayHours, segments: [{ start: dayEnd - 70 * MINUTE, end: dayEnd - 2 * MINUTE, key: "app:a", reason: "tracker_started" }] });
      expect(autoFit(late).view).toEqual({ start: dayEnd - 2 * HOUR, end: dayEnd });
      const whole = buildDay({ dayHours, segments: [{ start: T0, end: dayEnd, key: "app:a", reason: "day_changed" }] });
      expect(autoFit(whole).view).toEqual({ start: T0, end: dayEnd });
    }
  });

  it("fits what ran on a day before per-segment collection", () => {
    const day = buildDay({ status: "before_collection", running: [{ key: "app:a", run: [[h(8, 10), h(17, 40)]] }] });
    expect(autoFit(day).view).toEqual({ start: h(8), end: h(18) });
  });
});

describe("longestFocus", () => {
  it("is the longest stretch one software held the 专注, 挂机 included, never the desktop or hidden software", () => {
    const day = buildDay({
      segments: [
        { start: h(9), end: h(10), key: "app:a", reason: "tracker_started" },
        { start: h(10), end: h(11), key: "app:b" },
        { start: h(11), end: h(12), key: "app:b", active: false, reason: "activity_changed" },
        { start: h(12), end: h(15), key: "app:secret", hidden: true },
        { start: h(15), end: h(18), key: null },
      ],
    });
    expect(longestFocus(day)).toMatchObject({ start: h(10), end: h(12), seconds: 7200, focusKey: "app:b" });
  });

  it("takes the earlier of two as long, and is null on a day without 专注", () => {
    const day = buildDay({
      segments: [
        { start: h(9), end: h(10), key: "app:a", reason: "tracker_started" },
        { start: h(10), end: h(11), key: "app:b" },
      ],
    });
    expect(longestFocus(day)?.focusKey).toBe("app:a");
    expect(longestFocus(buildDay({}))).toBeNull();
    expect(longestFocus(buildDay({ status: "before_collection", running: [{ key: "app:a", run: [[h(8), h(9)]] }] }))).toBeNull();
    expect(longestFocus(buildDay({ segments: [{ start: h(9), end: h(10), key: "app:secret", hidden: true }] }))).toBeNull();
  });

  it("takes a band reaching past the day's start whole, as the day's 专注 counts it", () => {
    const day = buildDay({
      segments: [
        { start: T0 - HOUR, end: h(2), key: "app:a", reason: "tracker_started" },
        { start: h(9), end: h(11, 30), key: "app:b" },
      ],
    });
    expect(longestFocus(day)).toMatchObject({ start: T0 - HOUR, end: h(2), seconds: 3 * 3600, focusKey: "app:a" });
  });
});
