// The band on the days the clocks change, in New York (a file of its own: the zone is read by every local clock here).
// Hand-built days, not real usage records; every instant is UTC.
import { cleanup, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TimelineTrack, type TimelineTrackProps } from "../components/TimelineTrack";
import { fullDayView } from "../timeline/geometry";
import { parseTimeline, type TimelineDay } from "../timeline/model";
import { buildSummary, HOUR, MINUTE, sequence, type SegmentSpec } from "./support/timelineDayBuilder";

// The lanes are their own component; only the band is read here.
vi.mock("../components/TimelineLanes", () => ({ TimelineLanes: () => <div data-testid="lanes" /> }));

const PLOT_WIDTH = 1000;

beforeAll(() => {
  // Node re-reads the zone when TZ changes.
  vi.stubEnv("TZ", "America/New_York");
});

afterAll(() => {
  vi.unstubAllEnvs();
});

beforeEach(() => {
  // jsdom lays nothing out: every box is the plot, 1000px wide from x = 0.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: PLOT_WIDTH,
    bottom: 400,
    width: PLOT_WIDTH,
    height: 400,
    toJSON: () => ({}),
  } as DOMRect);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** 2026-11-01: 25 hours, 01:00–02:00 comes round twice (EDT, then EST). */
const FALL_START = Date.UTC(2026, 10, 1, 4);
const FALL_END = Date.UTC(2026, 10, 2, 5);
/** 2026-03-08: 23 hours, 02:00–03:00 never comes. */
const SPRING_START = Date.UTC(2026, 2, 8, 5);
const SPRING_END = Date.UTC(2026, 2, 9, 4);

/**
 * A past New York day from `start` to `end` (UTC ms) recorded end to end: stretches from a few seconds to half an
 * hour among six software (with the desktop, a hidden one and 挂机 rows), so the hour the clocks change is covered.
 */
function newYorkDay(date: string, start: number, end: number): TimelineDay {
  const random = sequence(date.length * 977 + start / HOUR);
  const keys = ["app:a", "app:b", "app:c", "app:d", "app:e", "app:f"];
  const segments: SegmentSpec[] = [];
  let previous: string | null = null;
  for (let t = start; t < end; ) {
    const roll = random();
    const length = Math.min(end - t, Math.round(roll < 0.4 ? 3000 + random() * 60_000 : MINUTE + random() * 30 * MINUTE));
    const pick = random();
    const key = pick < 0.08 ? null : keys[Math.floor(random() * keys.length)];
    segments.push({
      start: t,
      end: t + length,
      key,
      hidden: key === null && pick < 0.03,
      active: random() > 0.2,
      reason: t === start ? "tracker_started" : key === previous ? "activity_changed" : "focus_changed",
    });
    previous = key;
    t += length;
  }
  const raw = buildSummary({ segments, running: keys.map((key) => ({ key, run: [[start, end]] as [number, number][] })) });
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

/** Every pair of laid-out band marks that overlap, as text (none is the invariant). */
function overlapping(container: HTMLElement, label: string): string[] {
  const marks = [...container.querySelectorAll<HTMLElement>(".tl-track-band [data-mark]")]
    .map((node) => ({
      left: Number.parseFloat(node.style.left),
      right: Number.parseFloat(node.style.left) + Number.parseFloat(node.style.width),
      key: node.dataset.key,
    }))
    .sort((left, right) => left.left - right.left);
  const out: string[] = [];
  marks.forEach((mark, index) => {
    for (const other of marks.slice(index + 1)) {
      if (other.left >= mark.right - 1e-6) break;
      out.push(`${label}: ${mark.key} ${mark.left.toFixed(1)}–${mark.right.toFixed(1)} under ${other.key} ${other.left.toFixed(1)}–${other.right.toFixed(1)}`);
    }
  });
  return out;
}

/** The whole day, then close in and from afar with the 视窗 slid across it in steps of 0.7 of its span. */
function sweep(day: TimelineDay, label: string): string[] {
  const props: TimelineTrackProps = {
    day,
    view: fullDayView(day),
    playhead: day.dayStart,
    onViewChange: vi.fn(),
    onPlayheadChange: vi.fn(),
  };
  const { container, rerender, unmount } = render(<TimelineTrack {...props} />);
  const out = overlapping(container, `${label} 全天`);
  let views = 0;
  let tiles = 0;
  for (const span of [10 * MINUTE, 45 * MINUTE, HOUR, 2 * HOUR, 6 * HOUR]) {
    for (let start = day.dayStart - span / 3; start < day.dayEnd; start += span * 0.7) {
      rerender(<TimelineTrack {...props} view={{ start, end: start + span }} />);
      views += 1;
      tiles += container.querySelectorAll(".tl-track-band .tl-tile").length;
      out.push(...overlapping(container, `${label} ${span / MINUTE}分钟 from ${new Date(start).toISOString()}`));
    }
  }
  unmount();
  expect(views).toBeGreaterThan(100);
  expect(tiles).toBeGreaterThan(500);
  return out;
}

describe("the band on a day the clocks change", () => {
  it("is in New York, where the two days are 25 and 23 hours", () => {
    expect(new Date(FALL_START).getHours()).toBe(0);
    expect(new Date(FALL_END).getHours()).toBe(0);
    expect(new Date(SPRING_START).getHours()).toBe(0);
    expect(new Date(SPRING_END).getHours()).toBe(0);
  });

  it("never lays one mark over another across the hour that comes round twice", () => {
    const fall = newYorkDay("2026-11-01", FALL_START, FALL_END);
    // The repeated 01:00–02:00 is recorded both times round.
    expect(fall.segments.some((row) => row.start < Date.UTC(2026, 10, 1, 6) && row.end > Date.UTC(2026, 10, 1, 5))).toBe(true);
    expect(fall.segments.some((row) => row.start < Date.UTC(2026, 10, 1, 7) && row.end > Date.UTC(2026, 10, 1, 6))).toBe(true);
    expect(sweep(fall, "fall")).toEqual([]);
  }, 30_000);

  it("never lays one mark over another across the hour that never comes", () => {
    expect(sweep(newYorkDay("2026-03-08", SPRING_START, SPRING_END), "spring")).toEqual([]);
  }, 30_000);
});
