import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TimelineSummary } from "../api";
import { timelineSummary } from "../../scripts/ui-preview/mock-timeline";
import type { TimelineLanesProps } from "../components/TimelineLanes";
import { TimelineTrack, type TimelineTrackProps } from "../components/TimelineTrack";
import trackCss from "../components/TimelineTrack.css?raw";
import { focusStretches } from "../timeline/dayShape";
import { createHoverStore } from "../timeline/hoverStore";
import { fullDayView, type Viewport } from "../timeline/geometry";
import { parseTimeline, type TimelineDay } from "../timeline/model";
import { colorProperty, paletteProperties } from "../timeline/palette";
import { contrast, luminance, over, parseColor, parseRules, token, type Rgba, type Theme } from "./support/css";
import { buildDay, buildSummary, h as utc, HOUR as UTC_HOUR, stressSpec, T0, type SegmentSpec } from "./support/timelineDayBuilder";

// The lanes are their own component (TimelineLanes.test.tsx); here only what the track hands them.
const lanes = vi.hoisted(() => ({ last: null as TimelineLanesProps | null }));
vi.mock("../components/TimelineLanes", () => ({
  TimelineLanes: (props: TimelineLanesProps) => {
    lanes.last = props;
    return <div data-testid="lanes" />;
  },
}));

// How often an icon of the band, the card or the hover is rendered: a hover change must not build the band again.
const icons = vi.hoisted(() => ({ renders: 0 }));
vi.mock("../components/TimelineTrackParts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components/TimelineTrackParts")>();
  return {
    ...actual,
    TrackIcon: (props: Parameters<typeof actual.TrackIcon>[0]) => {
      icons.renders += 1;
      return actual.TrackIcon(props);
    },
  };
});

// Hand-built fixture, not real usage records. Local wall-clock instants so the clock texts hold in any zone.
const HOUR = 3_600_000;
const MINUTE = 60_000;
const at = (h: number, m = 0, s = 0) => new Date(2026, 10, 27, h, m, s).getTime();
const DAY_END = new Date(2026, 10, 28).getTime();
const iso = (ms: number) => new Date(ms).toISOString().replace("Z", "+00:00");
const PLOT_WIDTH = 1000;

function fixture(options: { generatedAt?: number; early?: boolean } = {}): TimelineDay {
  type Row = [number, number, string | null, boolean, string];
  const early: Row[] = options.early ? [[at(0, 5), at(0, 35), "app:editor", true, "tracker_started"]] : [];
  const rows: Row[] = [
    ...early,
    [at(9), at(10), "app:editor", true, "tracker_started"],
    [at(10), at(10, 30), "app:browser", true, "focus_changed"],
    [at(10, 30), at(11), "app:browser", false, "activity_changed"],
    [at(11), at(12), null, true, "focus_changed"],
  ];
  const segments = rows.map(([start, end, key, active, reason]) => ({
    start: iso(start),
    end: iso(end),
    seconds: (end - start) / 1000,
    focus_identity_key: key,
    focus_hidden: false,
    is_active: active,
    start_reason: reason as TimelineSummary["segments"][number]["start_reason"],
  }));
  const running = [
    { key: "app:editor", spans: [[at(8, 50), at(12)]] },
    { key: "app:browser", spans: [[at(9, 30), at(11, 30)]] },
  ];
  const raw: TimelineSummary = {
    date: "2026-11-27",
    day_start: iso(at(0)),
    day_end: iso(DAY_END),
    generated_at: iso(options.generatedAt ?? new Date(2026, 10, 28, 9).getTime()),
    day_status: "collected",
    collection_started_at: iso(at(0) - 30 * 24 * HOUR),
    first_recorded_date: "2026-10-01",
    segments,
    focus_segments: segments.map(({ start, end, seconds, focus_identity_key, focus_hidden }) => ({
      start,
      end,
      seconds,
      focus_identity_key,
      focus_hidden,
    })),
    active_segments: segments.map(({ start, end, seconds, is_active }) => ({ start, end, seconds, is_active })),
    running: running.map(({ key, spans }) => ({
      identity_key: key,
      intervals: spans.map(([start, end]) => ({ start: iso(start), end: iso(end), open: false })),
      window_intervals: spans.map(([start, end]) => ({ start: iso(start), end: iso(end) })),
      window_seconds: 0,
    })),
    software: [
      { identity_key: "app:editor", display_name: "编辑器", icon_url: null, is_hidden: false },
      { identity_key: "app:browser", display_name: "浏览器", icon_url: null, is_hidden: false },
    ],
  };
  return parseTimeline(raw);
}

type Setup = Partial<Omit<TimelineTrackProps, "onViewChange" | "onPlayheadChange">>;

// The 这一刻 switch is on unless a test says otherwise: most of these tests are about the line.
function setup({ day = fixture(), view, playhead = at(9, 30), follow = true, ...rest }: Setup = {}) {
  const onViewChange = vi.fn();
  const onPlayheadChange = vi.fn();
  const props: TimelineTrackProps = { day, view: view ?? fullDayView(day), playhead, onViewChange, onPlayheadChange, follow, ...rest };
  const result = render(<TimelineTrack {...props} />);
  const slider = screen.getByRole("slider", { name: "全天轨迹" });
  const root = result.container.querySelector<HTMLElement>(".tl-track")!;
  const hit = result.container.querySelector<HTMLElement>(".tl-track-hit")!;
  const headHit = result.container.querySelector<HTMLElement>(".tl-track-head-hit")!;
  const lanesBox = result.container.querySelector<HTMLElement>(".tl-track-lanes")!;
  return { ...result, props, slider, root, hit, headHit, lanesBox, onViewChange, onPlayheadChange };
}

/** The page's hover, as a store the test watches: `told` hears every change of the hovered key. */
function watchedHover() {
  const hover = createHoverStore();
  const told = vi.fn();
  hover.subscribe((next) => told(next.key));
  return { hover, told };
}

const spanOf = (view: Viewport) => view.end - view.start;
const lastView = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls[spy.mock.calls.length - 1][0] as Viewport;
/** A press, a release and the click they make, at the same place. */
const click = (node: HTMLElement, clientX: number, clientY = 100) => {
  fireEvent.pointerDown(node, { clientX, clientY, button: 0, buttons: 1, pointerId: 1 });
  fireEvent.pointerUp(node, { clientX, clientY, pointerId: 1 });
  fireEvent.click(node, { clientX, clientY, detail: 1 });
};
/** A lane row of the mocked lanes: the rows sit in `.tl-lanes-row`. */
const laneRow = () => {
  const row = document.createElement("div");
  row.className = "tl-lanes-row";
  screen.getByTestId("lanes").append(row);
  return row;
};

beforeEach(() => {
  lanes.last = null;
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
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.motion;
  delete (Element.prototype as Partial<Element>).animate;
});

function mockAnimate() {
  const animate = vi.fn(function (this: Element) {
    return { cancel: vi.fn(), finish: vi.fn(), addEventListener: vi.fn() };
  });
  (Element.prototype as unknown as { animate: unknown }).animate = animate;
  return animate;
}

describe("TimelineTrack slider", () => {
  it("is a focusable slider over the day's seconds that reads the time and the focus", () => {
    const { slider } = setup();
    expect(slider).toHaveAttribute("tabindex", "0");
    expect(slider).toHaveAttribute("aria-valuemin", "0");
    expect(slider).toHaveAttribute("aria-valuemax", "86400");
    expect(slider).toHaveAttribute("aria-valuenow", String(9.5 * 3600));
    expect(slider).toHaveAttribute("aria-valuetext", "09:30:00，专注 编辑器");
  });

  it("reads 挂机 and the desktop with the card's wording", () => {
    const { rerender, props, slider } = setup({ playhead: at(10, 45) });
    expect(slider).toHaveAttribute("aria-valuetext", "10:45:00，挂机 · 浏览器");
    rerender(<TimelineTrack {...props} playhead={at(11, 15)} />);
    expect(slider).toHaveAttribute("aria-valuetext", "11:15:00，桌面或未识别软件");
  });

  // A slider's children are presentational: the lanes' keys and the edge chips must stay outside it.
  it("holds no controls: the lanes and the edge chips sit beside the slider", () => {
    const { slider, container } = setup({ day: fixture({ early: true }), auto: true, onWholeDay: vi.fn() });
    expect(slider.querySelector("button")).toBeNull();
    expect(slider.contains(container.querySelector(".tl-track-lanes"))).toBe(false);
    expect(screen.getByRole("button", { name: "显示全天" })).toBeInTheDocument();
  });
});

// The parent in these tests never re-renders, so each input builds on the change asked for before it (as two
// wheel ticks must before the page catches up).
describe("TimelineTrack keyboard", () => {
  it("moves the playhead 1 minute with the arrows and 10 minutes with Shift", () => {
    const { slider, onPlayheadChange } = setup();
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(onPlayheadChange).toHaveBeenLastCalledWith(at(9, 31));
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    expect(onPlayheadChange).toHaveBeenLastCalledWith(at(9, 30));
    fireEvent.keyDown(slider, { key: "ArrowRight", shiftKey: true });
    expect(onPlayheadChange).toHaveBeenLastCalledWith(at(9, 40));
    fireEvent.keyDown(slider, { key: "ArrowLeft", shiftKey: true });
    expect(onPlayheadChange).toHaveBeenLastCalledWith(at(9, 30));
  });

  it("keeps the playhead inside the day, and today before 此刻", () => {
    const { slider, onPlayheadChange, unmount } = setup({ playhead: at(0, 0, 30) });
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    expect(onPlayheadChange).toHaveBeenLastCalledWith(at(0));
    unmount();
    const today = setup({ day: fixture({ generatedAt: at(15) }), playhead: at(14, 55) });
    fireEvent.keyDown(today.slider, { key: "ArrowRight", shiftKey: true });
    expect(today.onPlayheadChange).toHaveBeenLastCalledWith(at(15));
  });

  it("leaves Ctrl+arrows to the page's date keys", () => {
    const { slider, onPlayheadChange } = setup();
    fireEvent.keyDown(slider, { key: "ArrowRight", ctrlKey: true });
    expect(onPlayheadChange).not.toHaveBeenCalled();
  });

  it("halves and doubles the span around the playhead with + and −", () => {
    const view = { start: at(8), end: at(12) };
    const { slider, onViewChange } = setup({ view, playhead: at(9) });
    fireEvent.keyDown(slider, { key: "+" });
    expect(lastView(onViewChange)).toEqual({ start: at(8), end: at(10) });
    fireEvent.keyDown(slider, { key: "-" });
    expect(lastView(onViewChange)).toEqual({ start: at(7), end: at(11) });
    fireEvent.keyDown(slider, { key: "-" });
    expect(lastView(onViewChange)).toEqual({ start: at(5), end: at(13) });
  });

  it("pans the view to keep a playhead moved by keys in sight", () => {
    const view = { start: at(9), end: at(9, 10) };
    const { slider, onViewChange } = setup({ view, playhead: at(9, 9, 30) });
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(lastView(onViewChange)).toEqual({ start: at(9, 0, 30), end: at(9, 10, 30) });
  });
});

describe("TimelineTrack pointer and wheel", () => {
  it("zooms by 1.0015^Δy with the instant under the pointer held still", () => {
    const { hit, onViewChange, props } = setup();
    const x = 375;
    const anchor = props.view.start + (x / PLOT_WIDTH) * spanOf(props.view);
    fireEvent.wheel(hit, { deltaY: -200, clientX: x, clientY: 100 });
    const next = lastView(onViewChange);
    expect(spanOf(next)).toBeCloseTo(24 * HOUR * 1.0015 ** -200, -1);
    expect(next.start + (x / PLOT_WIDTH) * spanOf(next)).toBeCloseTo(anchor, -1);
  });

  it("never zooms in below 10 minutes", () => {
    const { hit, onViewChange } = setup({ view: { start: at(9), end: at(9, 20) } });
    fireEvent.wheel(hit, { deltaY: -2000, clientX: 500, clientY: 100 });
    expect(spanOf(lastView(onViewChange))).toBe(10 * MINUTE);
  });

  it("zooms with the wheel over the rows above the lanes and the pinned head, and stops the page scrolling there", () => {
    const { hit, headHit, slider, onViewChange } = setup();
    for (const target of [hit, headHit, slider]) {
      expect(fireEvent.wheel(target, { deltaY: -100, clientX: 500, clientY: 100 })).toBe(false);
    }
    expect(onViewChange).toHaveBeenCalledTimes(3);
  });

  it("zooms with the wheel over a lane row's plot too, around the instant under the pointer, and stops the page scrolling there", () => {
    const { onViewChange, props } = setup({ follow: false });
    const x = 375;
    const anchor = props.view.start + (x / PLOT_WIDTH) * spanOf(props.view);
    expect(fireEvent.wheel(laneRow(), { deltaY: -200, clientX: x, clientY: 300 })).toBe(false);
    const next = lastView(onViewChange);
    expect(spanOf(next)).toBeCloseTo(24 * HOUR * 1.0015 ** -200, -1);
    expect(next.start + (x / PLOT_WIDTH) * spanOf(next)).toBeCloseTo(anchor, -1);
  });

  // A long open list must still scroll with the wheel: only the plot zooms.
  it("leaves the wheel to the page over the label column, the lanes' keys and the space under the rows", () => {
    const box = HTMLElement.prototype.getBoundingClientRect as unknown as ReturnType<typeof vi.fn>;
    // The plot starts 176px in (the label column), as in the app.
    box.mockReturnValue({ x: 176, y: 0, left: 176, top: 0, right: 176 + PLOT_WIDTH, bottom: 400, width: PLOT_WIDTH, height: 400, toJSON: () => ({}) } as DOMRect);
    const { root, hit, lanesBox, onViewChange } = setup({ view: { start: at(8), end: at(12) }, follow: false });
    const row = laneRow();
    // The label column of a lane row and of the band.
    expect(fireEvent.wheel(row, { deltaY: -200, clientX: 60, clientY: 300 })).toBe(true);
    expect(fireEvent.wheel(hit, { deltaY: -200, clientX: 60, clientY: 100 })).toBe(true);
    // An expand key under the rows, over the plot.
    const key = document.createElement("button");
    key.className = "tl-lanes-key";
    screen.getByTestId("lanes").append(key);
    expect(fireEvent.wheel(key, { deltaY: -200, clientX: 600, clientY: 380 })).toBe(true);
    // The lanes' box itself and the track's padding under the rows.
    expect(fireEvent.wheel(lanesBox, { deltaY: -200, clientX: 600, clientY: 390 })).toBe(true);
    expect(fireEvent.wheel(root, { deltaY: -200, clientX: 600, clientY: 398 })).toBe(true);
    expect(onViewChange).not.toHaveBeenCalled();
    // The plot of the row still zooms.
    expect(fireEvent.wheel(row, { deltaY: -200, clientX: 600, clientY: 300 })).toBe(false);
    expect(onViewChange).toHaveBeenCalledTimes(1);
  });

  // The line follows the pointer by itself (see 「这一刻」 below): a click has nothing to move, on or off.
  it("moves nothing on a click", () => {
    for (const follow of [true, false]) {
      const { hit, headHit, onPlayheadChange, unmount } = setup({ view: { start: at(8), end: at(12) }, follow });
      click(hit, 250);
      click(headHit, 900);
      expect(onPlayheadChange).not.toHaveBeenCalled();
      unmount();
    }
  });

  it("toggles the spotlight on the software of the pill under a click, and a drag is no click", () => {
    for (const follow of [true, false]) {
      const onSpotlight = vi.fn();
      // 09:15 is the editor's stretch (x = 312), 10:15 the browser's (x = 562); 11:30 is the desktop, no pill.
      const { hit, headHit, unmount } = setup({ view: { start: at(8), end: at(12) }, follow, onSpotlight });
      click(hit, 312);
      expect(onSpotlight).toHaveBeenLastCalledWith("app:editor");
      click(headHit, 562);
      expect(onSpotlight).toHaveBeenLastCalledWith("app:browser");
      click(hit, 875);
      expect(onSpotlight).toHaveBeenCalledTimes(2);
      // Below the band (jsdom: its box ends at 400px) a click is on no pill.
      click(hit, 312, 450);
      // A drag that ends on a pill, and the click it ends in.
      fireEvent.pointerDown(hit, { clientX: 400, clientY: 100, button: 0, buttons: 1, pointerId: 1 });
      fireEvent.pointerMove(hit, { clientX: 312, clientY: 100, buttons: 1, pointerId: 1 });
      fireEvent.pointerUp(hit, { clientX: 312, clientY: 100, pointerId: 1 });
      fireEvent.click(hit, { clientX: 312, clientY: 100, detail: 1 });
      expect(onSpotlight).toHaveBeenCalledTimes(2);
      // The next real click counts again.
      click(hit, 312);
      expect(onSpotlight).toHaveBeenCalledTimes(3);
      unmount();
    }
  });

  it("does not eat the next click after a drag that ended without a pointerup", () => {
    const onSpotlight = vi.fn();
    const { hit } = setup({ view: { start: at(8), end: at(12) }, onSpotlight });
    // A drag the system cancelled.
    fireEvent.pointerDown(hit, { clientX: 400, clientY: 100, button: 0, buttons: 1, pointerId: 1 });
    fireEvent.pointerMove(hit, { clientX: 312, clientY: 100, buttons: 1, pointerId: 1 });
    fireEvent.pointerCancel(hit, { clientX: 312, clientY: 100, pointerId: 1 });
    fireEvent.click(hit, { clientX: 312, clientY: 100, detail: 1 });
    expect(onSpotlight).toHaveBeenCalledTimes(1);
    // A drag whose button came up out of sight.
    fireEvent.pointerDown(hit, { clientX: 400, clientY: 100, button: 0, buttons: 1, pointerId: 1 });
    fireEvent.pointerMove(hit, { clientX: 312, clientY: 100, buttons: 1, pointerId: 1 });
    fireEvent.pointerMove(hit, { clientX: 312, clientY: 100, buttons: 0, pointerId: 1 });
    fireEvent.click(hit, { clientX: 312, clientY: 100, detail: 1 });
    expect(onSpotlight).toHaveBeenCalledTimes(2);
  });

  it("gives back the spotlight there was when a double-click on a pill shows the whole day", () => {
    for (const before of [null, "app:browser", "app:editor"]) {
      const onWholeDay = vi.fn();
      let spot: string | null = before;
      const onSpotlight = vi.fn((key: string) => {
        spot = spot === key ? null : key;
      });
      const { hit, rerender, props, unmount } = setup({ view: { start: at(8), end: at(12) }, spotlightKey: before, onSpotlight, onWholeDay });
      // A double-click on the editor's pill: two clicks (the second with detail 2), then the double-click.
      click(hit, 312);
      rerender(<TimelineTrack {...props} spotlightKey={spot} />);
      fireEvent.pointerDown(hit, { clientX: 312, clientY: 100, button: 0, buttons: 1, pointerId: 1 });
      fireEvent.pointerUp(hit, { clientX: 312, clientY: 100, pointerId: 1 });
      fireEvent.click(hit, { clientX: 312, clientY: 100, detail: 2 });
      fireEvent.doubleClick(hit, { clientX: 312, clientY: 100 });
      expect(spot, String(before)).toBe(before);
      expect(onWholeDay).toHaveBeenCalledTimes(1);
      unmount();
    }
  });

  it("spotlights nothing when a press in the lanes is let go over the band", () => {
    const onSpotlight = vi.fn();
    const { root, hit } = setup({ view: { start: at(8), end: at(12) }, onSpotlight });
    const row = laneRow();
    // Straight up from a lane to the editor's pill: no drag (it moved no 3px sideways), and no click on the band.
    fireEvent.pointerDown(row, { clientX: 312, clientY: 300, button: 0, buttons: 1, pointerId: 1 });
    fireEvent.pointerUp(hit, { clientX: 312, clientY: 100, pointerId: 1 });
    // The click goes to what both have in common, the track.
    fireEvent.click(root, { clientX: 312, clientY: 100, detail: 1 });
    expect(onSpotlight).not.toHaveBeenCalled();
  });

  it("puts the line where a touch taps while 这一刻 is on, instead of a spotlight", () => {
    document.documentElement.dataset.motion = "reduced";
    const onSpotlight = vi.fn();
    const { container, hit, onPlayheadChange } = setup({ view: { start: at(8), end: at(12) }, onSpotlight });
    fireEvent.pointerDown(hit, { clientX: 312, clientY: 100, button: 0, buttons: 1, pointerId: 1, pointerType: "touch" });
    fireEvent.pointerUp(hit, { clientX: 312, clientY: 100, pointerId: 1, pointerType: "touch" });
    fireEvent.click(hit, { clientX: 312, clientY: 100, detail: 1 });
    // x = 312 of 1000px over 08:00–12:00.
    expect(onPlayheadChange).toHaveBeenLastCalledWith(at(9, 14, 52) + 800);
    expect(container.querySelector(".tl-track-playhead em")).toHaveTextContent("09:14");
    expect(onSpotlight).not.toHaveBeenCalled();
  });

  it("pans by dragging in the lanes' plot, and the click that ends the drag reaches nothing under it", () => {
    const { lanesBox, onViewChange } = setup({ view: { start: at(8), end: at(12) } });
    const lanesRoot = screen.getByTestId("lanes");
    // The lanes (mocked here) put their rows in `.tl-lanes-row`; a drag only starts on a row's plot.
    const row = document.createElement("div");
    row.className = "tl-lanes-row";
    lanesRoot.append(row);
    const rowClick = vi.fn();
    row.addEventListener("click", rowClick);
    fireEvent.pointerDown(row, { clientX: 500, clientY: 300, button: 0, buttons: 1, pointerId: 1 });
    fireEvent.pointerMove(row, { clientX: 498, clientY: 300, buttons: 1, pointerId: 1 });
    expect(onViewChange).not.toHaveBeenCalled();
    fireEvent.pointerMove(row, { clientX: 400, clientY: 300, buttons: 1, pointerId: 1 });
    expect(lastView(onViewChange)).toEqual({ start: at(8, 24), end: at(12, 24) });
    fireEvent.pointerUp(row, { clientX: 400, clientY: 300, pointerId: 1 });
    fireEvent.click(row);
    expect(rowClick).not.toHaveBeenCalled();
    // A plain click on the row reaches it.
    fireEvent.pointerDown(row, { clientX: 400, clientY: 300, button: 0, buttons: 1, pointerId: 1 });
    fireEvent.pointerUp(row, { clientX: 400, clientY: 300, pointerId: 1 });
    fireEvent.click(row);
    expect(rowClick).toHaveBeenCalledTimes(1);
    // Off the rows (the keys under them) nothing pans.
    onViewChange.mockClear();
    fireEvent.pointerDown(lanesBox, { clientX: 500, clientY: 300, button: 0, buttons: 1, pointerId: 1 });
    fireEvent.pointerMove(lanesBox, { clientX: 400, clientY: 300, buttons: 1, pointerId: 1 });
    fireEvent.pointerUp(lanesBox, { clientX: 400, clientY: 300, pointerId: 1 });
    expect(onViewChange).not.toHaveBeenCalled();
  });

  it("pans by dragging more than 3px, without moving the playhead", () => {
    const { hit, onViewChange, onPlayheadChange } = setup({ view: { start: at(8), end: at(12) } });
    fireEvent.pointerDown(hit, { clientX: 500, clientY: 100, button: 0, buttons: 1, pointerId: 1 });
    fireEvent.pointerMove(hit, { clientX: 498, clientY: 100, buttons: 1, pointerId: 1 });
    expect(onViewChange).not.toHaveBeenCalled();
    fireEvent.pointerMove(hit, { clientX: 400, clientY: 100, buttons: 1, pointerId: 1 });
    expect(lastView(onViewChange)).toEqual({ start: at(8, 24), end: at(12, 24) });
    fireEvent.pointerUp(hit, { clientX: 400, clientY: 100, pointerId: 1 });
    expect(onPlayheadChange).not.toHaveBeenCalled();
  });

  it("returns to the whole day on double-click", () => {
    const { hit, onViewChange } = setup({ view: { start: at(9), end: at(10) } });
    fireEvent.doubleClick(hit);
    expect(lastView(onViewChange)).toEqual({ start: at(0), end: DAY_END });
  });

  it("asks the page for the whole day when it handles it", () => {
    const onWholeDay = vi.fn();
    const { hit, onViewChange } = setup({ view: { start: at(9), end: at(10) }, onWholeDay });
    fireEvent.doubleClick(hit);
    expect(onWholeDay).toHaveBeenCalledTimes(1);
    expect(onViewChange).not.toHaveBeenCalled();
  });
});

describe("TimelineTrack 专注 band", () => {
  const pills = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>(".tl-pill")];
  const tiles = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>(".tl-tile")];

  it("draws each stretch from afar as a pill in its software's colour, with its icon where it is wide enough", () => {
    const day = fixture();
    const { container } = setup({ day });
    const drawn = pills(container);
    expect(drawn.length).toBe(focusStretches(day, (24 * HOUR) / PLOT_WIDTH, 28).length);
    const editor = drawn[0];
    expect(editor.style.getPropertyValue("--tl-c")).toBe(`var(${colorProperty(day, "app:editor")}, var(--faint))`);
    expect(editor.querySelector('[role="img"]')).toHaveAttribute("aria-label", "编辑器 图标");
    // Seen from afar there are no names, only icons; the desktop is never a pill.
    expect(container.querySelector(".tl-track-band b")).toBeNull();
  });

  it("names every stretch close in (2 hours or less), 挂机 included", () => {
    const { container } = setup({ view: { start: at(9), end: at(11) } });
    expect(tiles(container).map((tile) => tile.querySelector("b")?.textContent)).toEqual(["编辑器", "浏览器", "挂机 · 浏览器"]);
    expect(tiles(container)[2]).toHaveClass("is-idle");
    expect(container.querySelector(".tl-track")).toHaveClass("is-exact");
  });

  it("dims everything but the spotlit software, and frames the hovered one's pills without dimming anything", () => {
    const { hover } = watchedHover();
    const { container, rerender, props } = setup({ view: { start: at(9), end: at(11) }, spotlightKey: "app:browser", hover });
    const looks = () => tiles(container).map((tile) => [tile.classList.contains("is-dim"), tile.classList.contains("is-hover")]);
    expect(looks()).toEqual([
      [true, false],
      [false, false],
      [false, false],
    ]);
    // The browser has two tiles (its 专注 and its 挂机): both framed; the editor's stays as it is.
    rerender(<TimelineTrack {...props} spotlightKey={null} />);
    act(() => hover.set("app:browser", "ledger"));
    expect(looks()).toEqual([
      [false, false],
      [false, true],
      [false, true],
    ]);
    expect(container.querySelector(".is-quiet")).toBeNull();
    // Under the spotlight the hovered software is framed too.
    rerender(<TimelineTrack {...props} spotlightKey="app:browser" />);
    act(() => hover.set("app:editor", "track"));
    expect(looks()).toEqual([
      [true, true],
      [false, false],
      [false, false],
    ]);
  });

  it("frames in the accent colour, and has no rule left that quiets the others", () => {
    const rules = parseRules(trackCss).rules;
    const frame = rules.find((rule) => rule.selectors.includes(".tl-pill.is-hover"))!;
    expect(frame.selectors).toContain(".tl-tile.is-hover");
    expect(frame.declarations.outline).toMatch(/var\(--tl-frame\)/);
    expect(trackCss).not.toMatch(/is-quiet/);
  });

  it("lifts the stretch under the pointer, shows its own range and length, and reports it at once", () => {
    const { hover, told: onHoverKey } = watchedHover();
    const { container, root } = setup({ view: { start: at(9), end: at(11) }, hover });
    // 10:15 is the 浏览器 stretch 10:00–10:30.
    fireEvent.pointerMove(root, { clientX: 625, clientY: 100 });
    expect(container.querySelector("[data-lift]")?.querySelector("b")).toHaveTextContent("浏览器");
    const card = container.querySelector(".tl-hovercard")!;
    expect(card).toHaveClass("is-on");
    expect([...card.querySelectorAll("b, .num")].map((node) => node.textContent)).toEqual(["浏览器", "10:00:00–10:30:00", "30分钟"]);
    expect(onHoverKey).toHaveBeenLastCalledWith("app:browser");
    // On to the editor's stretch: the page hears of it straight away.
    fireEvent.pointerMove(root, { clientX: 250, clientY: 100 });
    expect(onHoverKey).toHaveBeenLastCalledWith("app:editor");
    fireEvent.pointerMove(root, { clientX: 625, clientY: 100 });
    expect(onHoverKey).toHaveBeenLastCalledWith("app:browser");
    expect(hover.get()).toEqual({ key: "app:browser", source: "track" });
    // Leaving clears it.
    fireEvent.pointerLeave(root);
    expect(onHoverKey).toHaveBeenLastCalledWith(null);
    expect(container.querySelector("[data-lift]")).toBeNull();
  });

  it("leaves the page's hover alone when something else took it", () => {
    const { hover, told: onHoverKey } = watchedHover();
    const { root } = setup({ view: { start: at(9), end: at(11) }, hover });
    fireEvent.pointerMove(root, { clientX: 625, clientY: 100 });
    expect(onHoverKey).toHaveBeenLastCalledWith("app:browser");
    // The ledger took the hover meanwhile.
    act(() => hover.set("app:editor", "ledger"));
    onHoverKey.mockClear();
    fireEvent.pointerLeave(root);
    expect(onHoverKey).not.toHaveBeenCalled();
  });

  // During a drag or the wheel the pills pass under a still pointer on every frame, and each new hover renders the
  // page again (task 7 measured a page-wide restyle there at over 50 ms a frame), so the page's hover holds still.
  it("tells the page nothing during a drag or the wheel, and tells it once it ends", async () => {
    const { hover, told: onHoverKey } = watchedHover();
    function Stateful() {
      const [view, setView] = useState<Viewport>({ start: at(9), end: at(11) });
      return <TimelineTrack day={fixture()} view={view} onViewChange={setView} playhead={at(9, 30)} onPlayheadChange={() => {}} hover={hover} />;
    }
    const { container } = render(<Stateful />);
    const root = container.querySelector<HTMLElement>(".tl-track")!;
    const hit = container.querySelector<HTMLElement>(".tl-track-hit")!;
    const rest = (ms = 300) =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
      });
    // The button goes down below the band (no pill), and the drag brings the 浏览器 stretch (10:00–10:30) under
    // the pointer: a press is no hover, and nor is the drag.
    fireEvent.pointerMove(root, { clientX: 625, clientY: 450 });
    fireEvent.pointerDown(hit, { clientX: 625, clientY: 100, button: 0, buttons: 1, pointerId: 1 });
    fireEvent.pointerMove(hit, { clientX: 626, clientY: 100, buttons: 1, pointerId: 1 });
    expect(onHoverKey).not.toHaveBeenCalled();
    fireEvent.pointerMove(hit, { clientX: 631, clientY: 100, buttons: 1, pointerId: 1 });
    expect(root).toHaveAttribute("data-gesture", "drag");
    await rest();
    fireEvent.pointerMove(hit, { clientX: 640, clientY: 100, buttons: 1, pointerId: 1 });
    await rest();
    expect(onHoverKey).not.toHaveBeenCalled();
    // Let go: the pointer still rests on 浏览器, and the page hears of it.
    fireEvent.pointerUp(hit, { clientX: 640, clientY: 100, pointerId: 1 });
    expect(root).not.toHaveAttribute("data-gesture");
    expect(onHoverKey).toHaveBeenLastCalledWith("app:browser");
    // The wheel holds it too: the pointer comes to 编辑器 while the wheel turns (a tick inside each settle time);
    // nothing is told until it stops.
    onHoverKey.mockClear();
    for (let tick = 0; tick < 4; tick += 1) {
      fireEvent.wheel(hit, { deltaY: -10, clientX: 300, clientY: 100 });
      expect(root).toHaveAttribute("data-gesture", "wheel");
      fireEvent.pointerMove(root, { clientX: 300, clientY: 100 });
      // Well inside the wheel's settle time (140 ms), even on a busy machine.
      await rest(30);
    }
    // The hover told before the wheel is lifted once, as it starts; nothing new is told while it turns.
    expect(onHoverKey.mock.calls).toEqual([[null]]);
    // The wheel settles (its timer ends the gesture).
    await rest(200);
    expect(root).not.toHaveAttribute("data-gesture");
    expect(onHoverKey).toHaveBeenLastCalledWith("app:editor");
  });

  it("lifts the page's hover once when a drag starts, so the pill it named does not stay lit while it moves away", async () => {
    const { hover, told: onHoverKey } = watchedHover();
    function Stateful() {
      const [view, setView] = useState<Viewport>({ start: at(9), end: at(11) });
      return <TimelineTrack day={fixture()} view={view} onViewChange={setView} playhead={at(9, 30)} onPlayheadChange={() => {}} hover={hover} />;
    }
    const { container } = render(<Stateful />);
    const root = container.querySelector<HTMLElement>(".tl-track")!;
    const hit = container.querySelector<HTMLElement>(".tl-track-hit")!;
    // The pointer comes to 浏览器 and the page is told.
    fireEvent.pointerMove(root, { clientX: 625, clientY: 100 });
    expect(onHoverKey).toHaveBeenLastCalledWith("app:browser");
    onHoverKey.mockClear();
    // A drag starts: the hover is lifted once, and nothing new is told while it lasts.
    fireEvent.pointerDown(hit, { clientX: 625, clientY: 100, button: 0, buttons: 1, pointerId: 1 });
    fireEvent.pointerMove(hit, { clientX: 631, clientY: 100, buttons: 1, pointerId: 1 });
    expect(root).toHaveAttribute("data-gesture", "drag");
    expect(onHoverKey).toHaveBeenCalledTimes(1);
    expect(onHoverKey).toHaveBeenLastCalledWith(null);
    fireEvent.pointerMove(hit, { clientX: 660, clientY: 100, buttons: 1, pointerId: 1 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(onHoverKey).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(hit, { clientX: 660, clientY: 100, pointerId: 1 });
  });

  it("writes a blank's explanation where it is wide enough", () => {
    const { container } = setup();
    expect([...container.querySelectorAll(".tl-blank")].map((node) => node.textContent)).toContain("未开机 · 不记录");
  });

  it("writes 「逐段记录从 … 开始」 just after the start when the stretch before it is too narrow", () => {
    // 00:00–00:20 before per-segment collection: 14px of a 1000px day.
    const day = buildDay({
      status: "collection_started",
      collectionStartedAt: utc(0, 20),
      segments: [{ start: utc(0, 20), end: utc(2), key: "app:editor", reason: "tracker_started" }],
      running: [{ key: "app:editor", run: [[utc(0), utc(2)]], windows: [[utc(0), utc(2)]] }],
    });
    const { container } = setup({ day, playhead: utc(1) });
    const note = container.querySelector<HTMLElement>(".tl-blank-note");
    expect(note?.textContent).toMatch(/^逐段记录从 \d\d:\d\d 开始$/);
    expect(Number.parseFloat(note!.style.left)).toBeCloseTo((20 / 1440) * PLOT_WIDTH, 5);
    // Over the pills: after them in the band.
    expect(note!.parentElement!.lastElementChild).toBe(note);
    expect([...container.querySelectorAll(".tl-blank")].map((node) => node.textContent)).not.toContainEqual(expect.stringMatching(/^逐段记录/));
  });

  it("dims and frames the pills without building the band again, and frames them without a render", () => {
    const { hover } = watchedHover();
    const { container, rerender, props } = setup({ view: { start: at(9), end: at(11) }, hover });
    const before = tiles(container);
    icons.renders = 0;
    rerender(<TimelineTrack {...props} />);
    const plain = icons.renders;
    icons.renders = 0;
    act(() => hover.set("app:editor", "track"));
    expect(icons.renders).toBe(0);
    expect(tiles(container)[0]).toHaveClass("is-hover");
    rerender(<TimelineTrack {...props} spotlightKey="app:browser" />);
    expect(icons.renders).toBe(plain);
    // A render keeps the frame.
    expect(tiles(container)[0]).toHaveClass("is-hover");
    expect(tiles(container)).toEqual(before);
    expect(tiles(container).map((tile) => tile.classList.contains("is-dim"))).toEqual([true, false, false]);
  });
});

// The band never draws one stretch over another. After a clock set back two records cover the same instants (the
// preview's today around 11:45: the rows written after the lunch sleep, then the ones written after the clock was
// set back 30 minutes); close in, the record that starts later is shown there, as the 这一刻 card reads it.
describe("TimelineTrack stretches side by side", () => {
  const drawn = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLElement>(".tl-track-band [data-mark]")].map((node) => ({
      left: Number.parseFloat(node.style.left),
      right: Number.parseFloat(node.style.left) + Number.parseFloat(node.style.width),
      key: node.dataset.key,
      name: node.querySelector("b")?.textContent ?? null,
      idle: node.classList.contains("is-idle"),
    }));
  /** Every pair of laid-out marks that overlap, as text (none is the invariant). */
  const overlapping = (container: HTMLElement, label: string) => {
    const marks = drawn(container).sort((left, right) => left.left - right.left);
    const out: string[] = [];
    marks.forEach((mark, index) => {
      for (const other of marks.slice(index + 1)) {
        if (other.left >= mark.right - 1e-6) break;
        out.push(`${label}: ${mark.key} ${mark.left.toFixed(1)}–${mark.right.toFixed(1)} under ${other.key} ${other.left.toFixed(1)}–${other.right.toFixed(1)}`);
      }
    });
    return out;
  };

  // The preview's rows around 11:45, in the command's order (by start); local wall-clock instants (`at`), so the
  // hover's clock texts hold in any zone.
  const rollback = () =>
    parseTimeline({
      ...buildSummary({
        segments: [
          { start: at(11, 26, 11), end: at(11, 35, 56), key: "notion", reason: "clock_rollback" },
          { start: at(11, 35, 56), end: at(11, 51, 10), key: "notion", active: false, reason: "activity_changed" },
          { start: at(11, 42, 42), end: at(11, 45, 48), key: "notion", reason: "scan_gap" },
          { start: at(11, 45, 48), end: at(11, 50, 53), key: "wechat" },
          { start: at(11, 50, 53), end: at(11, 52, 28), key: "snipaste", hidden: true },
          { start: at(11, 51, 10), end: at(11, 54, 20), key: "notion", reason: "activity_changed" },
          { start: at(11, 52, 28), end: at(11, 53, 42), key: "excel" },
          { start: at(11, 54, 20), end: at(12, 6, 49), key: "chrome" },
        ],
        running: ["notion", "wechat", "excel", "chrome"].map((key) => ({ key, run: [[at(11), at(13)]] as [number, number][] })),
      }),
      day_start: iso(at(0)),
      day_end: iso(DAY_END),
      generated_at: iso(new Date(2026, 10, 28, 9).getTime()),
    });

  it("shows the later record where a clock set back made two cover the same instants, and the earlier one around it", () => {
    const view = { start: at(11, 20), end: at(12, 20) };
    const { container, root } = setup({ day: rollback(), view, playhead: at(11, 45) });
    const xOf = (t: number) => ((t - view.start) / (view.end - view.start)) * PLOT_WIDTH;
    expect(overlapping(container, "1小时")).toEqual([]);
    // Each tile is 1px in from its time on either side.
    const expected: [string, number, number, boolean][] = [
      ["notion", at(11, 26, 11), at(11, 35, 56), false],
      ["notion", at(11, 35, 56), at(11, 42, 42), true],
      ["notion", at(11, 42, 42), at(11, 45, 48), false],
      ["wechat", at(11, 45, 48), at(11, 50, 53), false],
      ["", at(11, 50, 53), at(11, 51, 10), false],
      ["notion", at(11, 51, 10), at(11, 52, 28), false],
      ["excel", at(11, 52, 28), at(11, 53, 42), false],
      ["notion", at(11, 53, 42), at(11, 54, 20), false],
      ["chrome", at(11, 54, 20), at(12, 6, 49), false],
    ];
    const marks = drawn(container);
    expect(marks.map((mark) => [mark.key, mark.idle])).toEqual(expected.map(([key, , , idle]) => [key, idle]));
    marks.forEach((mark, index) => {
      expect(mark.left).toBeCloseTo(xOf(expected[index][1]) + 1, 1);
      expect(mark.right).toBeCloseTo(xOf(expected[index][2]) - 1, 1);
    });
    expect(marks[1].name).toBe("挂机 · notion");
    // The 挂机 tile's hover reads the part of its record that is shown.
    fireEvent.pointerMove(root, { clientX: xOf(at(11, 39)), clientY: 100 });
    const card = container.querySelector(".tl-hovercard")!;
    expect([...card.querySelectorAll("b, .num")].map((node) => node.textContent)).toEqual(["挂机 · notion", "11:35:56–11:42:42", "6分钟"]);
  });

  it("writes on a wide tile the 专注 band of its own software, the later one after a clock set back", () => {
    const { container } = setup({ day: rollback(), view: { start: at(11, 42), end: at(11, 52) }, playhead: at(11, 45) });
    const ranges = [...container.querySelectorAll<HTMLElement>(".tl-tile")].flatMap((tile) => {
      const range = tile.querySelector(".num");
      return range ? [[tile.querySelector("b")?.textContent, range.textContent]] : [];
    });
    expect(ranges).toEqual([
      ["notion", "11:42:42–11:45:48"],
      ["wechat", "11:45:48–11:50:53"],
    ]);
  });

  // Close in (10 minutes to 2 hours) and from afar, the 视窗 slid across the recorded day in steps of 0.7 of its
  // span, so its edges cut the stretches at every kind of place.
  const SPANS = [10 * MINUTE, 20 * MINUTE, 45 * MINUTE, HOUR, 90 * MINUTE, 2 * HOUR, 6 * HOUR];
  function sweep(day: TimelineDay, label: string, spans = SPANS): string[] {
    const { container, rerender, props, unmount } = setup({ day, playhead: day.dayStart });
    const out: string[] = [];
    let views = 0;
    for (const span of spans) {
      for (let start = day.dayStart - span / 3; start < day.dayEnd; start += span * 0.7) {
        const view = { start, end: start + span };
        if (!day.segments.some((segment) => segment.end > view.start && segment.start < view.end)) continue;
        rerender(<TimelineTrack {...props} view={view} />);
        views += 1;
        out.push(...overlapping(container, `${label} ${span / MINUTE}分钟 from ${new Date(start).toISOString()}`));
      }
    }
    unmount();
    expect(views).toBeGreaterThan(10);
    return out;
  }

  it("never lays one mark over another on the fixture days", () => {
    expect(sweep(fixture(), "fixture")).toEqual([]);
    expect(sweep(rollback(), "rollback")).toEqual([]);
    expect(sweep(buildDay(stressSpec(1200)), "stress spec")).toEqual([]);
  }, 30_000);

  describe("on the preview's days", () => {
    const HIDDEN_KEYS = new Set(["onedrive", "snipaste"]);
    const preview = (date: string, stress = false) =>
      parseTimeline(timelineSummary(date, false, HIDDEN_KEYS, { empty: false, stress }));

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(2026, 10, 28, 22, 1));
    });

    it("has two records covering 11:45 today, and draws them side by side at every zoom", () => {
      const today = preview("2026-11-28");
      const t = new Date(2026, 10, 28, 11, 45).getTime();
      expect(today.segments.filter((segment) => segment.start <= t && t < segment.end).length).toBeGreaterThan(1);
      expect(sweep(today, "today")).toEqual([]);
    }, 30_000);

    it("draws yesterday and the collection day side by side at every zoom", () => {
      expect(sweep(preview("2026-11-27"), "yesterday")).toEqual([]);
      expect(sweep(preview("2026-11-26"), "collection day")).toEqual([]);
    }, 30_000);

    it("draws ?stress side by side at every zoom", () => {
      expect(sweep(preview("2026-11-28", true), "?stress", [10 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR, 6 * HOUR])).toEqual([]);
    }, 30_000);
  });
});

// 挂机 is a faint 45° twill (the lanes' angle and 5px pitch) over the stretch's own colour: inside a pill exactly
// over the 挂机 time, with crisp ends; over the whole face of a 挂机 pill or tile. Every element says how far it is
// laid out from one instant (first the day's start, then the pointer's when the wheel turns; --tl-x) and the band how
// far from there the stripes start on screen (--tl-d); the CSS makes that the background's position. The stripes keep
// to the band in a drag and hold still on screen while the wheel turns.
describe("TimelineTrack 挂机 twill", () => {
  const rules = parseRules(trackCss).rules;
  /** What every top-level rule naming `selector` declares, later rules winning. */
  const rule = (selector: string): Record<string, string> =>
    Object.assign({}, ...rules.filter((item) => item.atRules.length === 0 && item.selectors.includes(selector)).map((item) => item.declarations));
  // The whole day on 1000px: x = (t - 00:00) / 24h × 1000.
  const xOf = (t: number) => ((t - at(0)) / (24 * HOUR)) * PLOT_WIDTH;
  const px = (value: string) => Number.parseFloat(value);

  it("lays a stripe element over exactly the 挂机 inside a pill, and none elsewhere", () => {
    const { container } = setup();
    const browser = container.querySelector<HTMLElement>('.tl-pill[data-key="app:browser"]')!;
    const editor = container.querySelector<HTMLElement>('.tl-pill[data-key="app:editor"]')!;
    expect(editor.querySelector("u")).toBeNull();
    const parts = browser.querySelectorAll<HTMLElement>(".tl-face > u");
    expect(parts).toHaveLength(1);
    const part = parts[0];
    // The face starts at the pill's left; the stripes start and end at 10:30 and 11:00 on the plot.
    const start = px(browser.style.left) + px(part.style.left);
    expect(start).toBeCloseTo(xOf(at(10, 30)), 1);
    expect(start + px(part.style.width)).toBeCloseTo(xOf(at(11)), 1);
    // How far it is laid out from the day's start, where the stripes start: the stripes' phase.
    expect(px(part.style.getPropertyValue("--tl-x"))).toBeCloseTo(xOf(at(10, 30)), 1);
    expect(px(browser.style.getPropertyValue("--tl-x"))).toBeCloseTo(px(browser.style.left), 2);
  });

  it("draws the stripes crisp: the twill alone, no wash and no soft ends", () => {
    const part = rule(".tl-face > u");
    expect(part.background ?? "").toBe("");
    expect(part["background-color"] ?? "").toBe("");
    // 45° on a square tile; 8 periods of 1/16 of the gradient's length each across a 40px tile: a line every 5px.
    expect(part["background-image"]).toMatch(/^repeating-linear-gradient\(to bottom right, var\(--tl-twill-ink\) 0 [\d.]+%, .* var\(--tl-twill-ink\) [\d.]+% 6\.25%\)$/);
    expect(part["background-image"]).not.toMatch(/to right/);
    expect(trackCss).not.toMatch(/--tl-wash/);
    expect(part["--tl-twill-ink"]).toBe("var(--tl-twill)");
  });

  it("keeps the pitch 5px on screen and the phase on the band, at rest and while the band is stretched", () => {
    const shared = rule(".tl-face > u");
    expect(shared["background-size"]).toBe("calc(40px * var(--tl-unzoom, 1)) 40px");
    // --tl-d (on the band, px on screen) carries where the stripes sit from the anchor; stretched back like the tile.
    expect(shared["background-position"]).toBe("calc(var(--tl-d, 0px) * var(--tl-unzoom, 1) - var(--tl-x, 0px)) 0");
    for (const selector of [".tl-pill.is-idle .tl-face", ".tl-tile.is-idle .tl-face"]) {
      for (const name of ["background-image", "background-size", "background-position"]) expect(rule(selector)[name], selector).toBe(shared[name]);
    }
    // Hidden software's 挂机 too: the twill comes after the rule that takes the plain faces' sheen away.
    const twill = rules.findIndex((item) => item.selectors.includes(".tl-tile.is-idle .tl-face") && "background-image" in item.declarations);
    const plain = rules.findIndex((item) => item.selectors.includes(".tl-tile.is-plain .tl-face") && "background-image" in item.declarations);
    expect(twill).toBeGreaterThan(plain);
  });

  it("twills a whole 挂机 pill or tile on its faded face, in the theme's ink for it", () => {
    const idle = rule(".tl-pill.is-idle .tl-face");
    expect(idle["background-image"]).toBe(rule(".tl-face > u")["background-image"]);
    expect(idle["--tl-twill-ink"]).toBe("var(--tl-twill-idle)");
    expect(rule(".tl-tile.is-idle .tl-face")["--tl-twill-ink"]).toBe(idle["--tl-twill-ink"]);
    const { container } = setup({ view: { start: at(9), end: at(11) } });
    const tile = container.querySelector<HTMLElement>(".tl-tile.is-idle")!;
    // 09:00–11:00 on 1000px: the day's start, where the stripes start, is 4500px to the left.
    expect(px(tile.style.getPropertyValue("--tl-x"))).toBeCloseTo(px(tile.style.left) + 4500, 2);
    expect(tile.querySelector("u")).toBeNull();
  });

  it.each(["light", "dark"] as Theme[])("has its own faint ink in the %s theme", (theme) => {
    const ink = parseColor(token(theme, "--tl-twill"));
    expect(ink.a).toBeGreaterThanOrEqual(0.14);
    expect(ink.a).toBeLessThanOrEqual(0.26);
    // On a faded 挂机 face: away from the name's ink (light stripes under dark ink, dark ones under light ink).
    const idle = parseColor(token(theme, "--tl-twill-idle"));
    expect(idle.a).toBeGreaterThan(0.1);
    expect(idle.a).toBeLessThanOrEqual(0.36);
    const name = parseColor(token(theme, "--ink-2"));
    expect(Math.sign(luminance(idle) - 0.5)).toBe(-Math.sign(luminance(name) - 0.5));
  });

  it("keeps the stripes in place through a drag, the wheel and the layouts after them", () => {
    vi.useFakeTimers();
    try {
      const day = fixture();
      function Stateful() {
        const [view, setView] = useState<Viewport>({ start: at(8), end: at(13) });
        return <TimelineTrack day={day} view={view} onViewChange={setView} playhead={at(9, 30)} onPlayheadChange={() => {}} />;
      }
      const { container } = render(<Stateful />);
      const hit = container.querySelector<HTMLElement>(".tl-track-hit")!;
      const band = () => container.querySelector<HTMLElement>(".tl-track-band")!;
      const bandPan = () => container.querySelector<HTMLElement>(".tl-track-band .tl-track-pan")!;
      /** Where on screen a stripe of the browser's 挂机 starts, px: the band's transform over the background's origin. */
      const stripeAt = () => {
        // Close in (tiles) any element of the band: they all say where the stripes start.
        const pill = container.querySelector<HTMLElement>('.tl-pill[data-key="app:browser"]') ?? container.querySelector<HTMLElement>("[data-mark]")!;
        const part = pill.querySelector<HTMLElement>(".tl-face > u") ?? pill;
        const moved = /translate3d\((-?[\d.]+)px, 0, 0\) scaleX\(([\d.]+)\)/.exec(bandPan().style.transform);
        const [pan, zoom] = moved ? [Number(moved[1]), Number(moved[2])] : [0, 1];
        const d = px(band().style.getPropertyValue("--tl-d") || "0");
        // background-position: --tl-d × --tl-unzoom − --tl-x, inside the stretched layer.
        const left = px(pill.style.left) + (part === pill ? 0 : px(part.style.left));
        return pan + zoom * (left - px(part.style.getPropertyValue("--tl-x"))) + d;
      };
      /** How far the stripes moved, px, as near as the 5px pitch allows (-2.5..2.5). */
      const shift = (from: number, to: number) => ((((to - from) % 5) + 7.5) % 5) - 2.5;
      const rest = stripeAt();
      // A drag carries the stripes with the band, exactly, and changes nothing of the band's for them per frame.
      fireEvent.pointerDown(hit, { clientX: 500, clientY: 100, button: 0, buttons: 1, pointerId: 1 });
      fireEvent.pointerMove(hit, { clientX: 504, clientY: 100, buttons: 1, pointerId: 1 });
      expect(shift(rest, stripeAt())).toBeCloseTo(shift(0, 4), 1);
      const held = band().style.getPropertyValue("--tl-d");
      fireEvent.pointerMove(hit, { clientX: 467, clientY: 100, buttons: 1, pointerId: 1 });
      expect(bandPan().style.transform).not.toBe("");
      expect(shift(rest, stripeAt())).toBeCloseTo(shift(0, -33), 1);
      expect(band().style.getPropertyValue("--tl-d")).toBe(held);
      // Laid out again at rest: where the drag left them.
      fireEvent.pointerUp(hit, { clientX: 467, clientY: 100, pointerId: 1 });
      expect(bandPan().style.transform).toBe("");
      const dropped = stripeAt();
      expect(shift(rest, dropped)).toBeCloseTo(shift(0, -33), 1);
      // The wheel zooms around the pointer and the stripes hold still on screen: after every tick, laid out again or
      // stretched, they are where they were before the wheel turned (not only near the tick before: no slow slide).
      let laidAgain = false;
      let stretched = 0;
      let wheelD: string | undefined;
      for (let tick = 0; tick < 16; tick += 1) {
        // Laid out again, a pill keeps its element (it is keyed by time) but not its laid-out place.
        const first = container.querySelector("[data-mark]");
        const placed = first?.getAttribute("style");
        fireEvent.wheel(hit, { deltaY: -40, clientX: 300, clientY: 100 });
        const now = container.querySelector("[data-mark]");
        if (now !== first || now?.getAttribute("style") !== placed) laidAgain = true;
        expect(Math.abs(shift(dropped, stripeAt())), `tick ${tick}`).toBeLessThan(0.05);
        if (/scaleX\((?!1\.00000)/.test(bandPan().style.transform)) {
          stretched += 1;
          // Nor does the band's --tl-d change while the pointer holds still: the wheel adds no style for the stripes.
          wheelD ??= band().style.getPropertyValue("--tl-d");
          expect(band().style.getPropertyValue("--tl-d"), `tick ${tick}`).toBe(wheelD);
          // The stretched layer itself says nothing more for the stripes than its own --tl-unzoom.
          expect([...Array.from(bandPan().style)].sort()).toEqual(["--tl-unzoom", "transform"]);
        }
      }
      expect(laidAgain).toBe(true);
      expect(stretched).toBeGreaterThan(4);
      // The wheel settles and the band is laid out at rest: still there.
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(bandPan().style.transform).toBe("");
      expect(Math.abs(shift(dropped, stripeAt()))).toBeLessThan(0.05);
      // The wheel again, then a drag before it settles: the stripes hold still under the wheel, then go with the band.
      for (let tick = 0; tick < 3; tick += 1) fireEvent.wheel(hit, { deltaY: 40, clientX: 620, clientY: 100 });
      expect(Math.abs(shift(dropped, stripeAt()))).toBeLessThan(0.05);
      fireEvent.pointerDown(hit, { clientX: 620, clientY: 100, button: 0, buttons: 1, pointerId: 2 });
      fireEvent.pointerMove(hit, { clientX: 640, clientY: 100, buttons: 1, pointerId: 2 });
      expect(shift(dropped, stripeAt())).toBeCloseTo(shift(0, 20), 1);
      fireEvent.pointerMove(hit, { clientX: 651, clientY: 100, buttons: 1, pointerId: 2 });
      expect(shift(dropped, stripeAt())).toBeCloseTo(shift(0, 31), 1);
      fireEvent.pointerUp(hit, { clientX: 651, clientY: 100, pointerId: 2 });
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(shift(dropped, stripeAt())).toBeCloseTo(shift(0, 31), 1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("TimelineTrack ruler and hover", () => {
  it("hides the label under the playhead's pill without building the ruler again", () => {
    const { container, rerender, props } = setup({ playhead: at(9, 30) });
    const label = (text: string) => [...container.querySelectorAll<HTMLElement>(".tl-track-ruler .tl-tick em")].find((node) => node.textContent === text)!;
    expect(label("10:00")).toHaveAttribute("data-yield");
    expect(label("14:00")).not.toHaveAttribute("data-yield");
    const ruler = container.querySelector(".tl-track-ruler")!;
    const changes: MutationRecord[] = [];
    const observer = new MutationObserver((records) => changes.push(...records));
    observer.observe(ruler, { childList: true, subtree: true });
    rerender(<TimelineTrack {...props} playhead={at(14, 10)} />);
    changes.push(...observer.takeRecords());
    observer.disconnect();
    expect(changes).toEqual([]);
    expect(label("10:00")).not.toHaveAttribute("data-yield");
    expect(label("14:00")).toHaveAttribute("data-yield");
  });

  it("reads the band's box once per wheel gesture, not on every tick", () => {
    function Stateful() {
      const [view, setView] = useState<Viewport>({ start: at(8), end: at(12) });
      return <TimelineTrack day={fixture()} view={view} onViewChange={setView} playhead={at(9, 30)} onPlayheadChange={() => {}} />;
    }
    const { container } = render(<Stateful />);
    const root = container.querySelector<HTMLElement>(".tl-track")!;
    const band = container.querySelector(".tl-track-band")!;
    const boxes = HTMLElement.prototype.getBoundingClientRect as unknown as ReturnType<typeof vi.fn>;
    boxes.mockClear();
    const hit = container.querySelector<HTMLElement>(".tl-track-hit")!;
    for (let tick = 0; tick < 8; tick += 1) {
      fireEvent.wheel(hit, { deltaY: 10, clientX: 500, clientY: 60 });
      fireEvent.pointerMove(root, { clientX: 500 + tick, clientY: 60 });
    }
    expect(root).toHaveAttribute("data-gesture", "wheel");
    const reads = boxes.mock.contexts.filter((node) => node === band);
    // One by the wheel; the rest of the gesture, the hover's moves included, reuses it.
    expect(reads).toHaveLength(1);
  });

  it("writes 24:00 at the day's end on the crosshair's chip, as the ruler does", () => {
    const { container, root } = setup({ follow: false });
    fireEvent.pointerMove(root, { clientX: PLOT_WIDTH, clientY: 300 });
    expect(container.querySelector(".tl-cross em")).toHaveTextContent(/^24:00$/);
  });

  it("writes the seconds close in, and 24:00:00 at the day's end", () => {
    const { container, root } = setup({ view: { start: at(23), end: DAY_END }, follow: false });
    fireEvent.pointerMove(root, { clientX: PLOT_WIDTH, clientY: 300 });
    expect(container.querySelector(".tl-cross em")).toHaveTextContent(/^24:00:00$/);
    // Coming in again, the crosshair is at the pointer at once.
    fireEvent.pointerLeave(root);
    fireEvent.pointerMove(root, { clientX: 500, clientY: 300 });
    expect(container.querySelector(".tl-cross em")).toHaveTextContent(/^23:30:00$/);
  });

  // Task 7 measurement: laid out a 视窗 wider on each side during a drag, the ruler and the band (clipped by clip-path
  // only) widened the page's scrollable area on every frame, and the page was laid out again each time.
  it("keeps the moved layers out of the page's scrollable area, with no tighter clip than their clip-path", () => {
    const rule = parseRules(trackCss).rules.find((item) => item.selector === ".tl-track-clip")!.declarations;
    expect(rule.overflow).toBe("clip");
    const margin = Number.parseFloat(rule["overflow-clip-margin"]);
    const bleed = /inset\((-?[\d.]+)px (-?[\d.]+)px\)/.exec(rule["clip-path"])!.slice(1).map((value) => -Number(value));
    expect(margin).toBeGreaterThanOrEqual(Math.max(...bleed));
  });

  it("keeps the bright ruler inside the plot, so the page never scrolls sideways under it", () => {
    const { container, root } = setup({ follow: false });
    const clip = container.querySelector(".tl-lens-clip")!;
    expect(clip.querySelector(".tl-lens")).not.toBeNull();
    const rule = parseRules(trackCss).rules.find((item) => item.selector === ".tl-lens-clip")!.declarations;
    expect(rule).toMatchObject({ overflow: "hidden", left: "-6px", right: "-6px" });
    fireEvent.pointerMove(root, { clientX: PLOT_WIDTH, clientY: 300 });
    // The lens is centred on the pointer, inside the clip that starts 6px before the plot.
    expect(container.querySelector<HTMLElement>(".tl-lens")!.style.transform).toBe(`translate3d(${(PLOT_WIDTH - 120 + 6).toFixed(2)}px, 0, 0)`);
  });
});

describe("TimelineTrack 自动", () => {
  it("puts a chip for the lone early stretch 自动 left out at the start of the axis, which opens the whole day", () => {
    const onWholeDay = vi.fn();
    setup({ day: fixture({ early: true }), view: { start: at(8, 30), end: at(12, 30) }, auto: true, onWholeDay });
    const chip = screen.getByRole("button", { name: "显示全天" });
    expect(chip).toHaveClass("is-before");
    expect(chip).toHaveTextContent("00:05–00:35");
    fireEvent.click(chip);
    expect(onWholeDay).toHaveBeenCalledTimes(1);
  });

  it("has no chip outside 自动", () => {
    setup({ day: fixture({ early: true }), view: { start: at(8, 30), end: at(12, 30) } });
    expect(screen.queryByRole("button", { name: "显示全天" })).toBeNull();
  });
});

describe("TimelineTrack playhead, 此刻 and 这一刻", () => {
  it("draws the 此刻 line only today, and lights the playhead's pill when it is at 此刻", () => {
    const today = setup({ day: fixture({ generatedAt: at(15) }), playhead: at(12) });
    expect(today.container.querySelector(".tl-track-now")).not.toBeNull();
    today.rerender(<TimelineTrack {...today.props} playhead={at(15)} />);
    expect(today.container.querySelector(".tl-track-playhead.is-now .lamp.is-lit")).not.toBeNull();
    today.unmount();
    const past = setup();
    expect(past.container.querySelector(".tl-track-now")).toBeNull();
  });

  it("labels the playhead to the second close in and to the minute from afar", () => {
    const { container, rerender, props } = setup({ playhead: at(9, 30, 15) });
    expect(container.querySelector(".tl-track-playhead em")).toHaveTextContent("09:30");
    rerender(<TimelineTrack {...props} view={{ start: at(9), end: at(10) }} />);
    expect(container.querySelector(".tl-track-playhead em")).toHaveTextContent("09:30:15");
  });

  it("places the 这一刻 card in its row", () => {
    const { container } = setup({ playhead: at(10, 15) });
    expect(container.querySelector(".tl-track-dock .tl-dock .tl-dock-name")).toHaveTextContent("浏览器");
  });
});

// The 这一刻 switch (the panel's): off, there is no line; on, the line follows the pointer over the track, no click.
describe("TimelineTrack 这一刻 switch", () => {
  const VIEW = { start: at(8), end: at(12) };
  const lineText = (container: HTMLElement) => container.querySelector(".tl-track-playhead em")?.textContent ?? null;
  const cardName = (container: HTMLElement) => container.querySelector(".tl-track-dock .tl-dock-name")?.textContent ?? null;
  // x = 250 is 09:00 in VIEW (250 px an hour); the editor has the 专注 09:00–10:00, the browser 10:00–10:30.
  const move = (node: Element, clientX: number) => fireEvent.pointerMove(node, { clientX, clientY: 300 });

  // Under 减少动画 the line is at the pointer at once; the glide has a test of its own.
  beforeEach(() => {
    document.documentElement.dataset.motion = "reduced";
  });

  it("is off unless the panel turns it on", () => {
    const day = fixture();
    const { container } = render(<TimelineTrack day={day} view={VIEW} onViewChange={vi.fn()} playhead={at(9, 30)} onPlayheadChange={vi.fn()} />);
    expect(container.querySelector(".tl-track-playhead")).toBeNull();
  });

  it("shows no line, no time chip and no 这一刻 card when off; 此刻, the crosshair and the pills' card stay", () => {
    const { container, root, slider, onPlayheadChange } = setup({ day: fixture({ generatedAt: at(11, 30) }), view: VIEW, follow: false });
    expect(container.querySelector(".tl-track-playhead")).toBeNull();
    expect(container.querySelector(".tl-track-dock-row")).toBeNull();
    expect(container.querySelector(".tl-run-dot")).toBeNull();
    expect(container.querySelector(".tl-track-now")).not.toBeNull();
    move(root, 250);
    expect(container.querySelector(".tl-cross em")).toHaveTextContent(/^09:00$/);
    expect(container.querySelector(".tl-hovercard")).not.toBeNull();
    expect(container.querySelector(".tl-track-playhead")).toBeNull();
    // The crosshair keeps following.
    move(root, 375);
    expect(container.querySelector(".tl-cross em")).toHaveTextContent(/^09:30$/);
    expect(container.querySelector<HTMLElement>(".tl-cross")!.style.transform).toBe("translate3d(375.00px, 0, 0)");
    fireEvent.pointerLeave(root);
    expect(onPlayheadChange).not.toHaveBeenCalled();
    // The slider says what the 视窗 shows; the arrows have nothing to move.
    expect(slider).toHaveAttribute("aria-valuetext", "视窗 08:00 – 12:00");
    expect(slider).toHaveAttribute("aria-valuenow", String(10 * 3600));
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(onPlayheadChange).not.toHaveBeenCalled();
    // Nothing held in the lanes for a line that is not there.
    expect(lanes.last!.t).toBeNull();
  });

  // As the zoom keys do (TimelinePage): with no line, around where a fresh page's playhead is (the day's last record).
  it("zooms around where a fresh page's playhead is with + and − when off", () => {
    const { slider, onViewChange } = setup({ view: VIEW, playhead: at(9), follow: false });
    fireEvent.keyDown(slider, { key: "+" });
    expect(lastView(onViewChange)).toEqual({ start: at(11), end: at(13) });
  });

  it("pans the 视窗 with the arrows when off: a tenth of it, half with Shift", () => {
    const { slider, onViewChange, onPlayheadChange } = setup({ view: VIEW, follow: false });
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(lastView(onViewChange)).toEqual({ start: at(8, 24), end: at(12, 24) });
    fireEvent.keyDown(slider, { key: "ArrowLeft", shiftKey: true });
    expect(lastView(onViewChange)).toEqual({ start: at(6, 24), end: at(10, 24) });
    expect(onPlayheadChange).not.toHaveBeenCalled();
  });

  it("follows the pointer over the track without a click, and stays where it was when the pointer leaves", async () => {
    const { container, root, slider, rerender, props, onPlayheadChange } = setup({ view: VIEW, playhead: at(9, 30) });
    expect(lineText(container)).toBe("09:30");
    move(root, 250);
    expect(lineText(container)).toBe("09:00");
    expect(container.querySelector<HTMLElement>(".tl-track-playhead")!.style.transform).toBe("translate3d(250px, 0, 0)");
    expect(cardName(container)).toBe("编辑器");
    expect(slider).toHaveAttribute("aria-valuetext", "09:00:00，专注 编辑器");
    expect(slider).toHaveAttribute("aria-valuenow", String(9 * 3600));
    // Over the lanes too. The card says something new at most every 80 ms of a sweep, and then catches up.
    move(screen.getByTestId("lanes"), 510);
    expect(lineText(container)).toBe("10:02");
    expect(cardName(container)).toBe("编辑器");
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)));
    expect(cardName(container)).toBe("浏览器");
    // The page hears of it once the pointer leaves, not on every move.
    expect(onPlayheadChange).not.toHaveBeenCalled();
    fireEvent.pointerLeave(root);
    expect(onPlayheadChange).toHaveBeenCalledTimes(1);
    expect(onPlayheadChange).toHaveBeenLastCalledWith(at(10, 2, 24));
    expect(lineText(container)).toBe("10:02");
    rerender(<TimelineTrack {...props} playhead={at(10, 2, 24)} />);
    expect(lineText(container)).toBe("10:02");
  });

  it("stays where it was when the pointer goes to the label column or past the plot", () => {
    const { container, root, onPlayheadChange } = setup({ view: VIEW });
    move(root, 250);
    move(root, -20);
    expect(onPlayheadChange).toHaveBeenLastCalledWith(at(9));
    expect(lineText(container)).toBe("09:00");
    move(root, 375);
    move(root, PLOT_WIDTH + 10);
    expect(onPlayheadChange).toHaveBeenLastCalledWith(at(9, 30));
    expect(lineText(container)).toBe("09:30");
  });

  it("keeps the line inside [00:00, 此刻]", () => {
    const today = setup({ day: fixture({ generatedAt: at(10) }), view: VIEW });
    move(today.root, 900);
    expect(lineText(today.container)).toBe("10:00");
    expect(today.container.querySelector(".tl-track-playhead.is-now")).not.toBeNull();
    // At 此刻 the line's pill says it: 此刻's own mark steps back.
    expect(today.container.querySelector(".tl-track-now")).toHaveClass("is-under");
    fireEvent.pointerLeave(today.root);
    expect(today.onPlayheadChange).toHaveBeenLastCalledWith(at(10));
    today.unmount();
    const whole = setup();
    move(whole.root, 0);
    fireEvent.pointerLeave(whole.root);
    expect(whole.onPlayheadChange).toHaveBeenLastCalledWith(at(0));
  });

  it("shows no crosshair and no bright ruler while on: one line, the white one", () => {
    const { container, root } = setup({ view: VIEW });
    move(root, 250);
    expect(container.querySelector(".tl-cross")).toBeNull();
    expect(container.querySelector(".tl-lens")).toBeNull();
    // The pill under the pointer still says its own range.
    expect(container.querySelector(".tl-hovercard")).not.toBeNull();
  });

  it("does not chase the pointer during a drag, and follows it again once the drag ends", () => {
    const { container, root, hit, onViewChange, onPlayheadChange } = setup({ view: VIEW });
    move(root, 250);
    fireEvent.pointerDown(hit, { clientX: 250, clientY: 100, button: 0, buttons: 1, pointerId: 1 });
    fireEvent.pointerMove(hit, { clientX: 150, clientY: 100, buttons: 1, pointerId: 1 });
    expect(onViewChange).toHaveBeenCalled();
    expect(lineText(container)).toBe("09:00");
    fireEvent.pointerUp(hit, { clientX: 150, clientY: 100, pointerId: 1 });
    expect(onPlayheadChange).not.toHaveBeenCalled();
    move(root, 375);
    expect(lineText(container)).toBe("09:30");
  });

  it("moves the line with the arrows while on, and tells the page at once", () => {
    const { container, root, slider, onPlayheadChange } = setup({ view: VIEW });
    move(root, 250);
    fireEvent.keyDown(slider, { key: "ArrowRight", shiftKey: true });
    expect(onPlayheadChange).toHaveBeenLastCalledWith(at(9, 10));
    expect(lineText(container)).toBe("09:10");
    expect(slider).toHaveAttribute("aria-valuetext", "09:10:00，专注 编辑器");
  });

  it("zooms around the line with + and − while on", () => {
    const { root, slider, onViewChange } = setup({ view: VIEW, playhead: at(9) });
    move(root, 375);
    fireEvent.keyDown(slider, { key: "+" });
    expect(lastView(onViewChange)).toEqual({ start: at(8, 30), end: at(10, 30) });
  });

  it("places the line at the pointer when it is turned on over the track, else where it was", () => {
    const over = setup({ view: VIEW, playhead: at(9, 30), follow: false });
    move(over.root, 250);
    over.rerender(<TimelineTrack {...over.props} follow />);
    expect(lineText(over.container)).toBe("09:00");
    over.unmount();
    const away = setup({ view: VIEW, playhead: at(9, 30), follow: false });
    move(away.root, 250);
    fireEvent.pointerLeave(away.root);
    away.rerender(<TimelineTrack {...away.props} follow />);
    expect(lineText(away.container)).toBe("09:30");
  });

  it("hands the page the line's place when it is turned off under the pointer", () => {
    const { root, rerender, props, onPlayheadChange } = setup({ view: VIEW });
    move(root, 250);
    rerender(<TimelineTrack {...props} follow={false} />);
    expect(onPlayheadChange).toHaveBeenLastCalledWith(at(9));
  });

  // The lanes' collapsed rows must not change under a moving pointer: they hold the page's playhead, which the line
  // hands over when the pointer leaves (or a key or 回放 moves it).
  it("swaps the software at the page's playhead into the lanes while on, not the one under the moving line", () => {
    const { root, rerender, props } = setup({ view: VIEW, playhead: at(9, 45) });
    expect(lanes.last!.t).toBe(at(9, 45));
    move(root, 400);
    move(root, 510);
    expect(lanes.last!.t).toBe(at(9, 45));
    rerender(<TimelineTrack {...props} playhead={at(10, 2, 24)} />);
    expect(lanes.last!.t).toBe(at(10, 2, 24));
  });

  it("writes the line's classes again after a render (a zoom), so none is left from before", () => {
    const day = fixture({ generatedAt: at(10) });
    const { container, root, rerender, props } = setup({ day, view: VIEW });
    move(root, 900);
    expect(container.querySelector(".tl-track-playhead")).toHaveClass("is-now");
    expect(container.querySelector(".tl-track-now")).toHaveClass("is-under");
    rerender(<TimelineTrack {...props} view={{ start: at(9), end: at(11) }} />);
    expect(container.querySelector(".tl-track-playhead")).toHaveClass("is-now");
    expect(container.querySelector(".tl-track-now")).toHaveClass("is-under");
    move(root, 100);
    rerender(<TimelineTrack {...props} view={VIEW} />);
    expect(container.querySelector(".tl-track-playhead")).not.toHaveClass("is-now");
    expect(container.querySelector(".tl-track-now")).not.toHaveClass("is-under");
  });



  it("builds neither the band nor the card again while the card says the same", () => {
    const { container, root } = setup({ view: VIEW });
    move(root, 255);
    icons.renders = 0;
    for (const x of [260, 270, 280, 290]) move(root, x);
    expect(lineText(container)).toBe("09:09");
    expect(icons.renders).toBe(0);
    move(root, 510);
    expect(icons.renders).toBeGreaterThan(0);
  });

  it("glides to the pointer, and is there at once coming in and under 减少动画", async () => {
    delete document.documentElement.dataset.motion;
    const { container, root } = setup({ view: VIEW });
    move(root, 250);
    expect(lineText(container)).toBe("09:00");
    move(root, 500);
    expect(lineText(container)).not.toBe("10:00");
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 700)));
    expect(lineText(container)).toBe("10:00");
  });

  // The line glides frame by frame (above); a CSS transition on it, or on what rides it, would lag behind that.
  it("puts no CSS transition on the line or what rides it, and gives them their own layers while on", () => {
    const rules = parseRules(trackCss).rules;
    for (const part of [".tl-track-playhead", ".tl-track-dock", ".tl-track-notch", ".tl-run-dot"]) {
      const sliding = rules.filter((rule) => rule.selector.includes(part) && "transition" in rule.declarations);
      expect(sliding.map((rule) => rule.selector), part).toEqual([]);
    }
    const layers = rules.find((rule) => rule.selectors.some((selector) => selector.startsWith(".tl-track[data-follow]")))!;
    expect(layers.declarations["will-change"]).toBe("transform");
  });
});

describe("TimelineTrack lanes", () => {
  it("hands the lanes the plot: its left edge, width, scale and the 视窗", () => {
    const view = { start: at(8), end: at(12) };
    const { hover } = watchedHover();
    setup({ view, spotlightKey: "app:browser", hover, durationFormat: "hours_minutes" });
    const props = lanes.last!;
    expect(props.plotLeft).toBe(176);
    expect(props.width).toBe(PLOT_WIDTH);
    expect(props.view).toEqual(view);
    expect(props.scale(at(8))).toBe(0);
    expect(props.scale(at(10))).toBe(PLOT_WIDTH / 2);
    expect(props.t).toBe(at(9, 30));
    expect(props.spot).toBe("app:browser");
    expect(props.hover).toBe(hover);
    expect(props.count).toBe(5);
    expect(props.durationFormat).toBe("hours_minutes");
  });

  it("passes the lanes' hover and spotlight on to the page, and gives them nothing to seek", () => {
    const { hover, told: onHoverKey } = watchedHover();
    const onSpotlight = vi.fn();
    setup({ day: fixture({ generatedAt: at(15) }), hover, onSpotlight });
    act(() => {
      lanes.last!.hover.set("app:editor", "track");
      lanes.last!.onSpot("app:browser");
    });
    expect(onHoverKey).toHaveBeenLastCalledWith("app:editor");

    expect(onSpotlight).toHaveBeenLastCalledWith("app:browser");
    // Over the lanes the line follows the pointer like anywhere else on the track: they seek nothing.
    expect("onSeek" in lanes.last!).toBe(false);
  });

  it("drops a spotlight on a software the day does not have", () => {
    setup({ spotlightKey: "app:gone" });
    expect(lanes.last!.spot).toBeNull();
  });
});

describe("TimelineTrack motion", () => {
  it("lets a new 视窗 from outside settle in, but not one moved by a drag or the arrows", () => {
    const animate = mockAnimate();
    const { rerender, props, hit } = setup({ view: { start: at(8), end: at(12) } });
    expect(animate).not.toHaveBeenCalled();
    rerender(<TimelineTrack {...props} view={{ start: at(9), end: at(10) }} />);
    const options = animate.mock.calls.map((call) => (call as unknown[])[1] as KeyframeAnimationOptions);
    expect(options).toHaveLength(4);
    expect(options.every((option) => option.duration === 320)).toBe(true);

    animate.mockClear();
    fireEvent.pointerDown(hit, { clientX: 500, clientY: 100, button: 0, buttons: 1, pointerId: 1 });
    fireEvent.pointerMove(hit, { clientX: 400, clientY: 100, buttons: 1, pointerId: 1 });
    rerender(<TimelineTrack {...props} view={lastView(props.onViewChange as ReturnType<typeof vi.fn>)} />);
    fireEvent.pointerUp(hit, { clientX: 400, clientY: 100, pointerId: 1 });
    expect(animate).not.toHaveBeenCalled();
  });

  it("does not animate a new 视窗 under reduced motion", () => {
    document.documentElement.dataset.motion = "reduced";
    const animate = mockAnimate();
    const { rerender, props } = setup({ view: { start: at(8), end: at(12) } });
    rerender(<TimelineTrack {...props} view={{ start: at(9), end: at(10) }} />);
    expect(animate).not.toHaveBeenCalled();
  });

});


// The ?stress-sized day: 5000 segments. A drag or a wheel tick re-renders the track with the new 视窗; the band is
// not laid out again (its nodes stay and are only moved), so a step stays cheap.
describe("TimelineTrack on a 5000-segment day", () => {
  function Stateful({ day, onStep }: { day: TimelineDay; onStep: () => void }) {
    const [view, setView] = useState<Viewport>({ start: T0 + 6 * HOUR, end: T0 + 18 * HOUR });
    const [playhead, setPlayhead] = useState(T0 + 12 * HOUR);
    return (
      <TimelineTrack
        day={day}
        view={view}
        onViewChange={(next) => {
          setView(next);
          onStep();
        }}
        playhead={playhead}
        onPlayheadChange={setPlayhead}
      />
    );
  }

  // Task 7 measurement: on a busy day every band laid out again rebuilt every pill (they were keyed by laid-out px),
  // and a drag back through where it began took the layers' --tl-unzoom away and back, restyling all of the band.
  it("keeps the band's elements when it is laid out again, and its layers' style through a drag back to the start", () => {
    function Plain() {
      const [view, setView] = useState<Viewport>({ start: at(8), end: at(13) });
      return <TimelineTrack day={fixture()} view={view} onViewChange={setView} playhead={at(9, 30)} onPlayheadChange={() => {}} />;
    }
    const { container } = render(<Plain />);
    const hit = container.querySelector<HTMLElement>(".tl-track-hit")!;
    const pan = () => container.querySelector<HTMLElement>(".tl-track-band .tl-track-pan")!;
    const browser = () => container.querySelector<HTMLElement>('.tl-pill[data-key="app:browser"]');
    const pill = browser();
    expect(pill).not.toBeNull();
    const placed = pill!.style.left;
    // The drag lays the band out for itself (a 视窗 more on each side): the pill is the same element, laid out anew.
    fireEvent.pointerDown(hit, { clientX: 500, clientY: 100, button: 0, buttons: 1, pointerId: 1 });
    fireEvent.pointerMove(hit, { clientX: 520, clientY: 100, buttons: 1, pointerId: 1 });
    expect(browser()).toBe(pill);
    expect(pill!.style.left).not.toBe(placed);
    // Back where it began: the layers are not moved, and still say so.
    fireEvent.pointerMove(hit, { clientX: 500, clientY: 100, buttons: 1, pointerId: 1 });
    expect(pan().style.transform).toBe("translate3d(0.00px, 0, 0) scaleX(1.00000)");
    expect(pan().style.getPropertyValue("--tl-unzoom")).toBe("1.00000");
    // At rest it is laid out for the 视窗 again, with the same element.
    fireEvent.pointerUp(hit, { clientX: 500, clientY: 100, pointerId: 1 });
    expect(pan().style.transform).toBe("");
    expect(browser()).toBe(pill);
    expect(pill!.style.left).toBe(placed);
  });

  it("keeps a drag step and a wheel step to moving the laid-out band", () => {
    const day = buildDay(stressSpec());
    const { container } = render(<Stateful day={day} onStep={() => {}} />);
    const hit = container.querySelector<HTMLElement>(".tl-track-hit")!;
    const first = container.querySelector(".tl-pill");
    expect(first).not.toBeNull();
    const pan = () => container.querySelector<HTMLElement>(".tl-track-band .tl-track-pan")!;

    // Drag: the first step lays the band out once for the drag (a 视窗 more on each side); every later step only
    // moves it.
    fireEvent.pointerDown(hit, { clientX: 500, clientY: 100, button: 0, buttons: 1, pointerId: 1 });
    const layoutBegin = performance.now();
    fireEvent.pointerMove(hit, { clientX: 495, clientY: 100, buttons: 1, pointerId: 1 });
    const layoutTime = performance.now() - layoutBegin;
    const laid = container.querySelector(".tl-pill");
    const dragTimes: number[] = [];
    for (let step = 1; step <= 40; step += 1) {
      const begin = performance.now();
      fireEvent.pointerMove(hit, { clientX: 495 - step * 4, clientY: 100, buttons: 1, pointerId: 1 });
      dragTimes.push(performance.now() - begin);
    }
    expect(container.querySelector(".tl-pill")).toBe(laid);
    expect(pan().style.transform).toMatch(/^translate3d\(-\d+(\.\d+)?px, 0, 0\) scaleX\(1\.00000\)$/);
    fireEvent.pointerUp(hit, { clientX: 335, clientY: 100, pointerId: 1 });
    // At rest the band is laid out for the 视窗 again, unmoved.
    expect(pan().style.transform).toBe("");

    const wheelTimes: number[] = [];
    fireEvent.wheel(hit, { deltaY: 20, clientX: 500, clientY: 100 });
    const zoomed = container.querySelector(".tl-pill");
    for (let step = 0; step < 20; step += 1) {
      const begin = performance.now();
      fireEvent.wheel(hit, { deltaY: 10, clientX: 500, clientY: 100 });
      wheelTimes.push(performance.now() - begin);
    }
    expect(container.querySelector(".tl-pill")).toBe(zoomed);
    expect(pan().style.transform).toMatch(/scaleX\(/);

    const median = (times: number[]) => times.slice().sort((a, b) => a - b)[Math.floor(times.length / 2)];
    // jsdom is several times slower than the app's WebView; the step is reported, and has to stay well inside a frame.
    console.log(`stress day: laying out ${layoutTime.toFixed(2)} ms, drag step median ${median(dragTimes).toFixed(2)} ms, wheel step median ${median(wheelTimes).toFixed(2)} ms (jsdom)`);
    expect(median(dragTimes)).toBeLessThan(16);
    expect(median(wheelTimes)).toBeLessThan(16);
  });

  // 这一刻 on: the line follows every pointer move. A move writes the line straight to the DOM; the track renders
  // again only when the card says something else, and the band is never laid out again.
  it("keeps a pointer move with 这一刻 on to moving the line", () => {
    document.documentElement.dataset.motion = "reduced";
    const day = buildDay(stressSpec());
    const view = { start: T0 + 11 * HOUR, end: T0 + 12 * HOUR };
    const { container } = render(<TimelineTrack day={day} view={view} onViewChange={() => {}} playhead={T0 + 11.5 * HOUR} onPlayheadChange={() => {}} follow />);
    const root = container.querySelector<HTMLElement>(".tl-track")!;
    const first = container.querySelector("[data-mark]");
    const times: number[] = [];
    icons.renders = 0;
    for (let step = 0; step < 200; step += 1) {
      const begin = performance.now();
      fireEvent.pointerMove(root, { clientX: 100 + step * 4, clientY: 100 });
      times.push(performance.now() - begin);
    }
    expect(container.querySelector("[data-mark]")).toBe(first);
    const sorted = times.slice().sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    console.log(`stress day, 这一刻 on at 1小时: pointer move median ${median.toFixed(2)} ms, max ${sorted[sorted.length - 1].toFixed(2)} ms, icons rendered ${icons.renders} (jsdom)`);
    expect(median).toBeLessThan(16);
  });

});

// The close-in tiles print the name in a fixed dark ink. In the dark theme a tile is 74% of its colour over the
// dark glass, and the darker half of the palette's tones fell under 4.5:1 there: a tile is never darker than
// --tl-tile-floor (OKLCH lightness), checked here over the palettes of days of every size.
describe("TimelineTrack tile names on every palette colour", () => {
  const rules = parseRules(trackCss).rules;
  const face = rules.find((rule) => rule.atRules.length === 0 && rule.selector === ".tl-tile .tl-face")!.declarations;
  const floor = Number(rules.find((rule) => rule.selectors.includes(".tl-track"))!.declarations["--tl-tile-floor"]);

  const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const toGamma = (c: number) => {
    const v = Math.min(1, Math.max(0, c));
    return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
  };
  /** OKLab → sRGB (0..1 per channel, clipped to the gamut like the browser). */
  function oklabToSrgb(L: number, a: number, b: number): [number, number, number] {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s3 = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
      toGamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s3),
      toGamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s3),
      toGamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s3),
    ];
  }
  function srgbToOklab([r, g, b]: [number, number, number]): [number, number, number] {
    const [R, G, B] = [r, g, b].map(toLinear);
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
    const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
    const s3 = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s3,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s3,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s3,
    ];
  }
  function oklch(text: string): [number, number, number] {
    const [L, C, H] = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(text)!.slice(1).map(Number);
    return oklabToSrgb(L, C * Math.cos((H * Math.PI) / 180), C * Math.sin((H * Math.PI) / 180));
  }
  const rgba = ([r, g, b]: [number, number, number]): Rgba => ({ r: r * 255, g: g * 255, b: b * 255, a: 1 });

  /** The tile's face as the rule draws it: color-mix in sRGB, then the lightness floor. */
  function tileFace(theme: Theme, colour: string): Rgba {
    const share = Number.parseFloat(token(theme, "--tl-tile-mix")) / 100;
    const glass = parseColor(token(theme, "--glass-solid"));
    const swatch = oklch(colour);
    const mixed: [number, number, number] = [
      swatch[0] * share + (glass.r / 255) * (1 - share),
      swatch[1] * share + (glass.g / 255) * (1 - share),
      swatch[2] * share + (glass.b / 255) * (1 - share),
    ];
    const [L, a, b] = srgbToOklab(mixed);
    return rgba(oklabToSrgb(Math.max(L, floor), a, b));
  }

  /** A day of `count` software that had the 专注, the first the most (the palette spreads hues by share). */
  function dayOf(count: number): TimelineDay {
    const segments: SegmentSpec[] = [];
    let start = T0 + 6 * UTC_HOUR;
    for (let index = 0; index < count; index += 1) {
      const end = start + Math.round((3 * UTC_HOUR) / (index + 1));
      segments.push({ start, end, key: `app:s${index}` });
      start = end;
    }
    return buildDay({ segments, running: segments.map((row) => ({ key: row.key!, run: [[row.start, row.end]], windows: [[row.start, row.end]] })) });
  }

  it("draws the face from the theme's tile share, floored, with the fixed dark ink", () => {
    expect(face["background-color"]).toBe(
      "oklch(from color-mix(in srgb, var(--tl-c) var(--tl-tile-mix), var(--glass-solid)) max(l, var(--tl-tile-floor)) c h)",
    );
    expect(face.color).toBe("#111317");
    expect(floor).toBeGreaterThan(0);
  });

  it.each(["light", "dark"] as Theme[])("keeps every name at 4.5:1 or more in the %s theme", (theme) => {
    const ink = parseColor(face.color);
    const days = [fixture(), buildDay(stressSpec(800)), ...[2, 5, 9, 16, 24, 36].map(dayOf)];
    let worst = Infinity;
    let checked = 0;
    for (const day of days) {
      for (const [name, colour] of Object.entries(paletteProperties(day)[theme])) {
        const ratio = contrast(ink, tileFace(theme, colour));
        checked += 1;
        worst = Math.min(worst, ratio);
        expect(ratio, `${theme} ${name} ${colour}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect(worst).toBeGreaterThan(4.5);
  });

  // A 挂机 tile is its colour faded into --nk-fill, with its name in --ink-2 and the twill behind the name: where a
  // stripe passes under the name, the name reads at least as well as on the bare face.
  it.each(["light", "dark"] as Theme[])("never lowers a 挂机 tile name's contrast with its twill in the %s theme", (theme) => {
    const idle = rules.find((rule) => rule.atRules.length === 0 && rule.selector === ".tl-tile.is-idle .tl-face")!.declarations;
    expect(idle.color).toBe("var(--ink-2)");
    const ink = parseColor(token(theme, "--ink-2"));
    const glass = parseColor(token(theme, "--glass-solid"));
    const fill = parseColor(token(theme, "--nk-fill"));
    const idleShare = Number.parseFloat(token(theme, "--tl-idle-mix")) / 100;
    const twill = parseColor(token(theme, "--tl-twill-idle"));
    const days = [fixture(), buildDay(stressSpec(800)), ...[2, 5, 9, 16, 24, 36].map(dayOf)];
    let checked = 0;
    for (const day of days) {
      for (const [name, colour] of Object.entries(paletteProperties(day)[theme])) {
        const swatch = rgba(oklch(colour));
        // color-mix(in srgb, colour idle%, --nk-fill): premultiplied, then over the glass.
        const a = idleShare + fill.a * (1 - idleShare);
        const mixed = (k: "r" | "g" | "b") => (swatch[k] * idleShare + fill[k] * fill.a * (1 - idleShare)) / a;
        const face = over({ r: mixed("r"), g: mixed("g"), b: mixed("b"), a }, glass);
        const striped = over(twill, face);
        checked += 1;
        expect(contrast(ink, striped), `${theme} ${name} ${colour}`).toBeGreaterThanOrEqual(contrast(ink, face));
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});
