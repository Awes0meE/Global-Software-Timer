import { describe, expect, it } from "vitest";
import {
  activePreset,
  centeredView,
  clampView,
  dayLength,
  fullDayView,
  MIN_SPAN_MS,
  panBy,
  physicalPixels,
  presetView,
  timeToX,
  wheelZoom,
  xToTime,
  ZOOM_PRESETS,
  zoomAround,
} from "../timeline/geometry";

const HOUR = 3_600_000;
const MINUTE = 60_000;
const day = { dayStart: Date.UTC(2026, 10, 27, 16), dayEnd: Date.UTC(2026, 10, 28, 16) };
const at = (hours: number) => day.dayStart + hours * HOUR;

describe("time and x", () => {
  it("maps instants to x and back across the view", () => {
    const view = { start: at(9), end: at(15) };
    expect(timeToX(at(9), view, 600)).toBe(0);
    expect(timeToX(at(12), view, 600)).toBe(300);
    expect(timeToX(at(15), view, 600)).toBe(600);
    expect(xToTime(0, view, 600)).toBe(at(9));
    expect(xToTime(150, view, 600)).toBe(at(10.5));
    expect(xToTime(timeToX(at(13.25), view, 600), view, 600)).toBe(at(13.25));
  });

  it("measures a duration in physical pixels", () => {
    const view = fullDayView(day);
    expect(physicalPixels(HOUR, view, 960, 1)).toBe(40);
    expect(physicalPixels(HOUR, view, 960, 1.5)).toBe(60);
  });
});

describe("zoom", () => {
  it("keeps the instant under the anchor in place when zooming", () => {
    const view = { start: at(6), end: at(18) };
    const anchor = at(9);
    const width = 1200;
    const anchorX = timeToX(anchor, view, width);
    const zoomed = wheelZoom(view, anchor, -400, day);
    expect(zoomed.end - zoomed.start).toBeCloseTo(12 * HOUR * 1.0015 ** -400, 0);
    expect(xToTime(anchorX, zoomed, width)).toBeCloseTo(anchor, 0);

    const halved = zoomAround(view, anchor, 0.5, day);
    expect(halved).toEqual({ start: at(7.5), end: at(13.5) });
  });

  it("clamps the span to [600 s, the day's length]", () => {
    const tiny = zoomAround({ start: at(12), end: at(12) + 20 * MINUTE }, at(12) + 10 * MINUTE, 0.01, day);
    expect(tiny.end - tiny.start).toBe(MIN_SPAN_MS);
    expect(tiny.start).toBe(at(12) + 5 * MINUTE);

    const huge = zoomAround({ start: at(6), end: at(18) }, at(12), 50, day);
    expect(huge).toEqual({ start: day.dayStart, end: day.dayEnd });

    expect(clampView({ start: at(3), end: at(3) + 1000 }, day)).toEqual({ start: at(3), end: at(3) + MIN_SPAN_MS });
    expect(clampView({ start: at(-5), end: at(30) }, day)).toEqual(fullDayView(day));
  });

  it("pans without leaving the day", () => {
    const view = { start: at(20), end: at(23) };
    expect(panBy(view, 2 * HOUR, day)).toEqual({ start: at(21), end: at(24) });
    expect(panBy(view, -30 * HOUR, day)).toEqual({ start: at(0), end: at(3) });
    expect(panBy(view, -HOUR, day)).toEqual({ start: at(19), end: at(22) });
  });

  it("shifts an anchored zoom back inside the day at the edges", () => {
    const view = { start: at(22), end: at(24) };
    expect(zoomAround(view, at(24), 2, day)).toEqual({ start: at(20), end: at(24) });
  });
});

describe("day length", () => {
  it("uses the real length of 23- and 25-hour days for the whole-day view", () => {
    const short = { dayStart: Date.UTC(2026, 2, 8, 5), dayEnd: Date.UTC(2026, 2, 8, 5) + 23 * HOUR };
    const long = { dayStart: Date.UTC(2026, 10, 1, 4), dayEnd: Date.UTC(2026, 10, 1, 4) + 25 * HOUR };
    expect(dayLength(short)).toBe(23 * HOUR);
    expect(dayLength(long)).toBe(25 * HOUR);
    expect(fullDayView(short)).toEqual({ start: short.dayStart, end: short.dayEnd });
    expect(zoomAround(fullDayView(long), long.dayStart + HOUR, 3, long)).toEqual(fullDayView(long));
    expect(presetView("24h", long.dayStart + HOUR, long)).toEqual(fullDayView(long));
    expect(activePreset(fullDayView(short), short)).toBe("24h");
    expect(activePreset(fullDayView(long), long)).toBe("24h");
  });
});

describe("presets", () => {
  it("lists 24小时 / 6小时 / 1小时 / 10分钟", () => {
    expect(ZOOM_PRESETS.map((preset) => preset.label)).toEqual(["24小时", "6小时", "1小时", "10分钟"]);
  });

  it("centres the shorter presets on the playhead, clamped to the day", () => {
    expect(presetView("6h", at(12), day)).toEqual({ start: at(9), end: at(15) });
    expect(presetView("1h", at(0.25), day)).toEqual({ start: at(0), end: at(1) });
    expect(presetView("10m", at(24), day)).toEqual({ start: at(24) - 10 * MINUTE, end: at(24) });
    expect(centeredView(at(12), 2 * HOUR, day)).toEqual({ start: at(11), end: at(13) });
  });

  it("highlights a preset only when the span equals it", () => {
    expect(activePreset({ start: at(9), end: at(15) }, day)).toBe("6h");
    expect(activePreset({ start: at(1), end: at(2) }, day)).toBe("1h");
    expect(activePreset({ start: at(1), end: at(1) + 10 * MINUTE }, day)).toBe("10m");
    expect(activePreset(fullDayView(day), day)).toBe("24h");
    expect(activePreset({ start: at(9), end: at(14) }, day)).toBeNull();
    expect(activePreset(wheelZoom({ start: at(9), end: at(15) }, at(12), 1, day), day)).toBeNull();
  });
});
