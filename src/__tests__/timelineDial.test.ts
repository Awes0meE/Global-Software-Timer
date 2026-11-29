import { describe, expect, it } from "vitest";
import {
  BAR_MIN,
  BAR_RISE,
  BAR_W,
  BLANK_PACE,
  CELL_DEG,
  DIAL_C,
  DIAL_CELLS,
  HAND_REACH,
  HAND_ROOT,
  R_HUB,
  RING_IN,
  RING_OUT,
  SWELL_IN,
  SWELL_OUT,
  SWELL_POINTER,
  SWELL_SIGMA,
  SWELL_W,
  angleAt,
  barLength,
  barRect,
  cellAtAngle,
  cellsAt,
  dialBars,
  dialMarks,
  dialNumerals,
  dragAngle,
  inBarBand,
  inBlank,
  inSeekZone,
  locate,
  onHand,
  playbackEnd,
  playbackStart,
  playStep,
  polar,
  ringGeometry,
  ringInViewport,
  swellAt,
  swellFor,
  swellRange,
  sweepMs,
  timeAtAngle,
} from "../timeline/dial";
import { momentAt, momentKey } from "../timeline/replayMoment";
import { buildDay, h, T_END } from "./support/timelineDayBuilder";
import { at, DAY_END, DAY_START, timelineFixture } from "./support/timelineFixture";

const MINUTE = 60_000;
const HOUR = 3_600_000;

describe("the mock's constants", () => {
  it("keeps the approved bar and swell sizes", () => {
    expect({ BAR_W, BAR_MIN, BAR_RISE, SWELL_OUT, SWELL_IN, SWELL_W, SWELL_SIGMA }).toEqual({
      BAR_W: 13.4,
      BAR_MIN: 12,
      BAR_RISE: 12,
      SWELL_OUT: 21,
      SWELL_IN: 3,
      SWELL_W: 2.8,
      SWELL_SIGMA: 2.3,
    });
    expect(DIAL_CELLS).toBe(96);
    expect(CELL_DEG).toBe(3.75);
  });

  it("puts the hand's root on the hub's edge and its tip just short of the bars", () => {
    expect(HAND_ROOT).toBeLessThanOrEqual(R_HUB);
    expect(HAND_ROOT).toBeGreaterThan(R_HUB - 2);
    expect(HAND_REACH).toBeLessThan(RING_IN);
    expect(RING_IN - HAND_REACH).toBeLessThanOrEqual(6);
  });
});

describe("swellAt", () => {
  it("is 1 right under the centre and falls off symmetrically, a Gaussian of SWELL_SIGMA bars", () => {
    expect(swellAt(10, 10.5)).toBe(1);
    expect(swellAt(9, 10.5)).toBeCloseTo(swellAt(11, 10.5), 12);
    expect(swellAt(10, 10.5 + SWELL_SIGMA)).toBeCloseTo(Math.exp(-1), 12);
    expect(swellAt(10, 10.5 + 7)).toBeLessThan(0.0001);
  });

  it("reaches SWELL_REACH bars either side, inside the dial", () => {
    expect(swellRange(10.5)).toEqual([3, 18]);
    expect(swellRange(1)).toEqual([0, 8]);
    expect(swellRange(95.5)).toEqual([88, 95]);
  });

  it("takes the larger of the hand's and the pointer's, the pointer at SWELL_POINTER", () => {
    expect(swellFor(10, 10.5, 1, 40, 1)).toBe(1);
    expect(swellFor(40, 10.5, 1, 40.5, 1)).toBeCloseTo(SWELL_POINTER, 12);
    // A pointer swell that has all but sunk counts for nothing.
    expect(swellFor(40, 10.5, 1, 40.5, 0.001)).toBeCloseTo(swellAt(40, 10.5), 12);
    // The hand's swell is not up yet (the entrance): only the pointer's.
    expect(swellFor(10, 10.5, 0, 10.5, 0.5)).toBeCloseTo(SWELL_POINTER * 0.5, 12);
  });
});

describe("bars", () => {
  it("are BAR_MIN long when all 挂机 and BAR_MIN + BAR_RISE when all 活跃", () => {
    expect(barLength(0)).toBe(12);
    expect(barLength(0.5)).toBe(18);
    expect(barLength(1)).toBe(24);
    expect(barLength(1.4)).toBe(24);
    expect(barLength(-1)).toBe(12);
  });

  it("stand on the ring's inner edge and swell out by SWELL_OUT, in by SWELL_IN and wider by SWELL_W", () => {
    expect(barRect(18, 0)).toEqual({ x: DIAL_C - BAR_W / 2, y: DIAL_C - RING_IN - 18, width: BAR_W, height: 18 });
    const swollen = barRect(18, 1);
    expect(swollen.width).toBeCloseTo(BAR_W + SWELL_W, 12);
    expect(swollen.x).toBeCloseTo(DIAL_C - (BAR_W + SWELL_W) / 2, 12);
    expect(swollen.y).toBeCloseTo(DIAL_C - RING_IN - 18 - SWELL_OUT, 12);
    // Its foot goes SWELL_IN units inside the ring's inner edge.
    expect(swollen.y + swollen.height).toBeCloseTo(DIAL_C - RING_IN + SWELL_IN, 12);
    // Fully swollen, the longest bar still stays inside the scale.
    expect(RING_IN + 24 + SWELL_OUT).toBeLessThan(313);
  });

  it("are one per quarter hour something had the 专注 in: none for the desktop, hollow for 挂机", () => {
    const day = timelineFixture();
    const bars = dialBars(day);
    // 09:00–11:30 (cells 36–45) and 12:00–12:30 (48, 49); 11:30–12:00 was the desktop.
    expect(bars.map((bar) => bar.index)).toEqual([36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 48, 49]);
    const byIndex = new Map(bars.map((bar) => [bar.index, bar]));
    expect(byIndex.get(36)).toMatchObject({ key: "app:editor", idle: false, plain: false, activeShare: 1, length: 24 });
    expect(byIndex.get(40)).toMatchObject({ key: "app:browser", idle: false, length: 24 });
    // 10:30–11:00: 浏览器 挂机.
    expect(byIndex.get(42)).toMatchObject({ key: "app:browser", idle: true, activeShare: 0, length: 12 });
    // 11:15–11:30: 5 minutes of 编辑器, 10 of 浏览器.
    expect(byIndex.get(45)?.key).toBe("app:browser");
    expect(byIndex.get(48)).toMatchObject({ key: "app:chat", start: at(12), end: at(12, 15) });
    // The same object for the same day.
    expect(dialBars(day)).toBe(bars);
  });

  it("has no bars on an empty day", () => {
    expect(dialBars(timelineFixture({ empty: true }))).toEqual([]);
  });
});

describe("time and angle", () => {
  const day = timelineFixture();

  it("turns once a day, 00:00 at the top, clockwise, never past either end", () => {
    expect(angleAt(day, DAY_START)).toBe(0);
    expect(angleAt(day, at(6))).toBe(90);
    expect(angleAt(day, at(18))).toBe(270);
    expect(angleAt(day, DAY_START - HOUR)).toBe(0);
    expect(angleAt(day, DAY_END + HOUR)).toBe(360);
    expect(cellsAt(day, at(9, 7, 30))).toBeCloseTo(36.5, 12);
    expect(timeAtAngle(day, 90)).toBe(at(6));
    expect(timeAtAngle(day, -5)).toBe(DAY_START);
    expect(timeAtAngle(day, 400)).toBe(DAY_END);
  });

  it("locates a pointer by radius in dial units and angle", () => {
    const right = locate(276 / 2, 0, 360);
    expect(right.radius).toBeCloseTo(276, 12);
    expect(right.deg).toBeCloseTo(90, 12);
    expect(locate(0, -10, 720).deg).toBe(0);
    expect(locate(-10, 0, 720).deg).toBeCloseTo(270, 12);
    expect(locate(0, 10, 0).radius).toBe(0);
    const [x, y] = polar(276, 180);
    expect(x).toBeCloseTo(DIAL_C, 9);
    expect(y).toBeCloseTo(DIAL_C + 276, 9);
  });

  it("seeks from the bars out to the numerals, reads cells over the bars, takes the hand along its line", () => {
    expect(inSeekZone(RING_IN)).toBe(true);
    expect(inSeekZone(340)).toBe(true);
    expect(inSeekZone(200)).toBe(false);
    expect(inSeekZone(400)).toBe(false);
    expect(inBarBand(RING_OUT)).toBe(true);
    expect(inBarBand(240)).toBe(false);
    expect(onHand(200, 92, 90)).toBe(true);
    expect(onHand(200, 100, 90)).toBe(false);
    expect(onHand(90, 90, 90)).toBe(false);
    // Across 00:00 the angle distance is the short way round.
    expect(onHand(200, 359, 1)).toBe(true);
    expect(cellAtAngle(0)).toBe(0);
    expect(cellAtAngle(3.74)).toBe(0);
    expect(cellAtAngle(3.75)).toBe(1);
    expect(cellAtAngle(360)).toBe(95);
  });

  it("does not wrap a drag across 00:00", () => {
    expect(dragAngle(350, 355)).toBe(355);
    expect(dragAngle(350, 5)).toBe(360);
    expect(dragAngle(10, 355)).toBe(0);
  });

  it("sweeps a short hop quickly and a long way slowly", () => {
    expect(sweepMs(0)).toBe(480);
    expect(sweepMs(120)).toBe(760);
    expect(sweepMs(240)).toBe(1040);
    expect(sweepMs(330)).toBe(1040);
  });
});

describe("playback", () => {
  it("runs the day's minutes per second, BLANK_PACE times faster where nothing was recorded", () => {
    const day = timelineFixture();
    expect(playStep(day, at(9), 1000, 10)).toBe(at(9, 10));
    expect(playStep(day, at(9), 500, 60)).toBe(at(9, 30));
    // 08:00 is before the first record (the machine was off).
    expect(inBlank(day, at(8))).toBe(true);
    expect(playStep(day, at(8), 1000, 10)).toBe(at(8) + 10 * MINUTE * BLANK_PACE);
    expect(inBlank(day, at(9, 30))).toBe(false);
  });

  it("stops at the day's end on a past day and at 此刻 today", () => {
    const past = timelineFixture();
    expect(playbackEnd(past)).toBe(DAY_END);
    expect(playStep(past, DAY_END - MINUTE, 10_000, 60)).toBe(DAY_END);
    const today = timelineFixture({ generatedAt: at(12, 10) });
    expect(playbackEnd(today)).toBe(at(12, 10));
    expect(playStep(today, at(12), 10_000, 60)).toBe(at(12, 10));
  });

  it("starts over at the day's first record", () => {
    expect(playbackStart(timelineFixture())).toBe(at(9));
    expect(playbackStart(timelineFixture({ empty: true }))).toBe(DAY_START);
  });
});

describe("the ring for a transition", () => {
  it("scales the ring's radii with the dial's size and places it in the viewport", () => {
    expect(ringGeometry(720)).toEqual({ size: 720, unit: 1, cx: 360, cy: 360, rInner: RING_IN, rOuter: RING_OUT });
    expect(ringInViewport({ left: 100, top: 50, width: 360 })).toEqual({ cx: 280, cy: 230, rInner: RING_IN / 2, rOuter: RING_OUT / 2 });
  });
});

describe("momentAt", () => {
  const day = timelineFixture();

  it("says what had the 专注, what ran, and the figures up to the instant", () => {
    const moment = momentAt(day, at(10, 48));
    expect(moment).toMatchObject({ status: "idle", idle: true, title: "浏览器", blank: false, runningCount: 3, windowCount: 2 });
    expect(moment.focus?.key).toBe("app:browser");
    expect(moment.range).toEqual({ start: at(10), end: at(11) });
    // By the day's 专注: 编辑器 (1.3 h), 浏览器 (1.2 h), then 音乐 in the background.
    expect(moment.items.map((item) => [item.key, item.tier])).toEqual([
      ["app:editor", "window"],
      ["app:browser", "focus"],
      ["app:music", "background"],
    ]);
    expect(moment.sofar).toEqual({ focusSeconds: 1.8 * 3600, activeSeconds: 1.5 * 3600, idleSeconds: 0.3 * 3600, switches: 1 });
  });

  it("names the stretch nothing was recorded in", () => {
    const moment = momentAt(day, at(8));
    expect(moment).toMatchObject({ status: "blank", blank: true, focus: null, title: "未开机 · 不记录" });
    expect(moment.range).toEqual({ start: DAY_START, end: at(9) });
  });

  it("keys two instants alike only when everything shown is alike", () => {
    const key = (t: number) => momentKey(day, momentAt(day, t), "decimal_hours");
    // 09:10 and 09:11: the same software, and 专注 so far reads 0.2 小时 both times.
    expect(key(at(9, 10))).toBe(key(at(9, 11)));
    // 09:10 and 09:20: 0.2 and 0.3 小时.
    expect(key(at(9, 10))).not.toBe(key(at(9, 20)));
    expect(momentKey(day, momentAt(day, at(9, 10)), "hours_minutes")).not.toBe(key(at(9, 10)));
  });
});

describe("the scale", () => {
  it("is a tick every CELL_DEG on a 24-hour day, the numerals every third hour", () => {
    const day = timelineFixture();
    const marks = dialMarks(day);
    expect(marks).toHaveLength(96);
    marks.forEach((mark, index) => expect(mark.deg).toBeCloseTo(index * CELL_DEG, 9));
    expect(marks[37]).toMatchObject({ hour: 9, minute: 15 });
    expect(dialNumerals(day).map((mark) => [mark.hour, mark.deg])).toEqual([0, 3, 6, 9, 12, 15, 18, 21].map((hour) => [hour, hour * 15]));
    // The day the clocks change has tests of its own (replayClockChange.test.tsx).
  });
});

describe("momentAt at the edges", () => {
  it("says hidden software without its name or colour, and its bars are plain", () => {
    const day = buildDay({
      segments: [
        { start: h(9), end: h(10), key: "app:a", reason: "tracker_started" },
        { start: h(10), end: h(11), key: null, hidden: true },
      ],
      running: [{ key: "app:a", run: [[h(9), h(11)]], windows: [[h(9), h(11)]] }],
    });
    const moment = momentAt(day, h(10, 30));
    expect(moment).toMatchObject({ status: "hidden", focus: null, idle: false, title: "已隐藏软件", blank: false });
    expect(moment.range).toEqual({ start: h(10), end: h(11) });
    const hidden = dialBars(day).filter((bar) => bar.start >= h(10));
    expect(hidden).toHaveLength(4);
    for (const bar of hidden) expect(bar).toMatchObject({ key: null, plain: true });
  });

  it("has no 本段 and no figures so far on a day before per-segment collection", () => {
    const day = buildDay({ status: "before_collection", running: [{ key: "app:a", run: [[h(8), h(17)]] }] });
    const moment = momentAt(day, h(12));
    expect(moment.status).toBe("before_segments");
    expect(moment.range).toBeNull();
    expect(moment.sofar).toBeNull();
    expect(moment.windowCount).toBeNull();
    expect(moment.runningCount).toBe(1);
  });

  it("reads the day's end on a past day, and 此刻 today", () => {
    const past = buildDay({ segments: [{ start: h(22), end: T_END, key: "app:a", reason: "tracker_started" }] });
    const end = momentAt(past, T_END);
    expect(end).toMatchObject({ t: T_END, status: "focus", title: "app:a" });
    expect(end.range).toEqual({ start: h(22), end: T_END });
    expect(end.sofar?.focusSeconds).toBe(2 * 3600);

    const today = buildDay({ segments: [{ start: h(9), end: h(12, 10), key: "app:a", reason: "tracker_started" }], generatedAt: h(12, 10) });
    expect(playbackEnd(today)).toBe(h(12, 10));
    const now = momentAt(today, h(12, 10));
    expect(now).toMatchObject({ status: "focus", title: "app:a" });
    expect(now.range).toEqual({ start: h(9), end: h(12, 10) });
    // A moment past 此刻 has not come yet.
    expect(momentAt(today, h(13)).status).toBe("future");
  });
});
