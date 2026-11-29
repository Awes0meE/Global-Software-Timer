// 回放 on the days the clocks change, in New York (a file of its own: the zone is read by every local clock here).
// Hand-built days, not real usage records; every instant is UTC.
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TimelineReplay } from "../components/TimelineReplay";
import { DIAL_CELLS, R_LABEL, angleAt, dialMarks, dialNumerals, polar } from "../timeline/dial";
import { parseTimeline, type TimelineDay } from "../timeline/model";
import { buildSummary, HOUR, MINUTE } from "./support/timelineDayBuilder";

beforeAll(() => {
  // Node re-reads the zone when TZ changes.
  vi.stubEnv("TZ", "America/New_York");
});

afterAll(() => {
  vi.unstubAllEnvs();
});

/** A past New York day from `start` to `end` (UTC ms), 编辑器 in 专注 from 00:30 to 03:30 local. */
function newYorkDay(date: string, start: number, end: number): TimelineDay {
  const raw = buildSummary({
    segments: [{ start: start + 30 * MINUTE, end: start + 3.5 * HOUR, key: "app:editor", reason: "tracker_started" }],
    running: [{ key: "app:editor", run: [[start + 20 * MINUTE, start + 4 * HOUR]], windows: [[start + 20 * MINUTE, start + 4 * HOUR]] }],
  });
  const iso = (ms: number) => new Date(ms).toISOString().replace("Z", "+00:00");
  return parseTimeline({
    ...raw,
    date,
    day_start: iso(start),
    day_end: iso(end),
    generated_at: iso(end + 9 * HOUR),
    collection_started_at: iso(start - 30 * 24 * HOUR),
  });
}

/** 2026-11-01: 25 hours, 01:00–02:00 comes round twice (EDT, then EST). */
const FALL_START = Date.UTC(2026, 10, 1, 4);
const FALL_END = Date.UTC(2026, 10, 2, 5);
/** 2026-03-08: 23 hours, 02:00–03:00 never comes. */
const SPRING_START = Date.UTC(2026, 2, 8, 5);
const SPRING_END = Date.UTC(2026, 2, 9, 4);

describe("the dial's scale on a day the clocks change", () => {
  it("has a tick for every local quarter hour, and the numerals where those hours are", () => {
    const fall = newYorkDay("2026-11-01", FALL_START, FALL_END);
    expect(dialMarks(fall)).toHaveLength(100);
    const numerals = dialNumerals(fall);
    expect(numerals.map((mark) => mark.hour)).toEqual([0, 3, 6, 9, 12, 15, 18, 21]);
    // 12:00 EST is 13 hours into the day: past the half turn, where the hand is at 12:00.
    const noon = numerals.find((mark) => mark.hour === 12)!;
    expect(noon.t).toBe(Date.UTC(2026, 10, 1, 17));
    expect(noon.deg).toBeCloseTo((13 / 25) * 360, 9);
    expect(noon.deg).toBe(angleAt(fall, noon.t));
    // 01:00 has two hour ticks, an hour apart.
    expect(dialMarks(fall).filter((mark) => mark.hour === 1 && mark.minute === 0).map((mark) => mark.t)).toEqual([
      Date.UTC(2026, 10, 1, 5),
      Date.UTC(2026, 10, 1, 6),
    ]);

    const spring = newYorkDay("2026-03-08", SPRING_START, SPRING_END);
    expect(dialMarks(spring)).toHaveLength(92);
    expect(dialMarks(spring).some((mark) => mark.hour === 2)).toBe(false);
    const three = dialNumerals(spring).find((mark) => mark.hour === 3)!;
    expect(three.deg).toBeCloseTo((2 / 23) * 360, 9);
  });

  it("keeps the 96 bars, one per cell of the day's own length", () => {
    const fall = newYorkDay("2026-11-01", FALL_START, FALL_END);
    expect(DIAL_CELLS).toBe(96);
    expect(angleAt(fall, FALL_START + (25 * HOUR) / 2)).toBe(180);
  });
});

describe("TimelineReplay on a day the clocks change", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame", "performance"],
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const square = this.hasAttribute("data-replay-dial");
      const size = square ? 720 : 0;
      return { x: 0, y: 0, left: 0, top: 0, width: size, height: size, right: size, bottom: size, toJSON: () => ({}) } as DOMRect;
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const settle = () => act(() => vi.advanceTimersByTime(4000));
  const clock = () => document.querySelector(".tl-rp-s-time")?.textContent;
  const zone = () => document.querySelector(".tl-rp-s-zone")?.textContent;

  it("prints the repeated hour's UTC offset beside the date, never in the big clock", () => {
    const day = newYorkDay("2026-11-01", FALL_START, FALL_END);
    render(<TimelineReplay day={day} durationFormat="decimal_hours" initialT={Date.UTC(2026, 10, 1, 5, 30)} onClose={vi.fn()} />);
    settle();
    expect(clock()).toBe("01:30:00");
    expect(zone()).toBe("UTC−04:00");
    // A quarter hour of the clock on, twice: into the second 01:00–02:00.
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    settle();
    expect(clock()).toBe("01:30:00");
    expect(zone()).toBe("UTC−05:00");
    // Out of the repeated hour the offset goes.
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    settle();
    expect(clock()).toBe("02:00:00");
    expect(zone()).toBe("");
  });

  it("puts the numerals at the hours of the local clock", () => {
    const day = newYorkDay("2026-11-01", FALL_START, FALL_END);
    render(<TimelineReplay day={day} durationFormat="decimal_hours" initialT={FALL_START + 3 * HOUR} onClose={vi.fn()} />);
    settle();
    const noon = Array.from(document.querySelectorAll<HTMLElement>(".tl-rp-hour")).find((node) => node.textContent === "12")!;
    const [x, y] = polar(R_LABEL, (13 / 25) * 360);
    expect(Number.parseFloat(noon.style.left)).toBeCloseTo((x / 720) * 100, 6);
    expect(Number.parseFloat(noon.style.top)).toBeCloseTo((y / 720) * 100, 6);
    expect(document.querySelectorAll(".tl-rp-tick:not(.is-past)")).toHaveLength(100);
  });
});
