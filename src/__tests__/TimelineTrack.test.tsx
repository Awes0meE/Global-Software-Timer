import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TimelineSummary } from "../api";
import { TimelineTrack } from "../components/TimelineTrack";
import { fullDayView, type Viewport } from "../timeline/geometry";
import { parseTimeline, type TimelineDay } from "../timeline/model";

// Hand-built fixture, not real usage records. Local wall-clock instants so the clock texts hold in any zone.
const HOUR = 3_600_000;
const MINUTE = 60_000;
const at = (h: number, m = 0, s = 0) => new Date(2026, 10, 27, h, m, s).getTime();
const DAY_END = new Date(2026, 10, 28).getTime();
const iso = (ms: number) => new Date(ms).toISOString().replace("Z", "+00:00");
const PLOT_WIDTH = 1000;

function fixture(options: { generatedAt?: number; extraLanes?: number } = {}): TimelineDay {
  const rows: [number, number, string | null, boolean, string][] = [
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
  const extra = Array.from({ length: options.extraLanes ?? 0 }, (_, index) => `app:extra${index}`);
  const running = [
    { key: "app:editor", spans: [[at(8, 50), at(12)]] },
    { key: "app:browser", spans: [[at(9, 30), at(11, 30)]] },
    ...extra.map((key) => ({ key, spans: [[at(9), at(10)]] })),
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
      ...extra.map((key) => ({ identity_key: key, display_name: key, icon_url: null, is_hidden: false })),
    ],
  };
  return parseTimeline(raw);
}

interface Setup {
  day?: TimelineDay;
  view?: Viewport;
  playhead?: number;
  spotlightKey?: string | null;
}

function setup({ day = fixture(), view, playhead = at(9, 30), spotlightKey = null }: Setup = {}) {
  const onViewChange = vi.fn();
  const onPlayheadChange = vi.fn();
  const props = {
    day,
    view: view ?? fullDayView(day),
    playhead,
    spotlightKey,
    onViewChange,
    onPlayheadChange,
  };
  const result = render(<TimelineTrack {...props} />);
  const slider = screen.getByRole("slider");
  const plot = result.container.querySelector<HTMLElement>(".tl-track-plot")!;
  return { ...result, props, slider, plot, onViewChange, onPlayheadChange };
}

const spanOf = (view: Viewport) => view.end - view.start;
const lastView = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls[spy.mock.calls.length - 1][0] as Viewport;

let getContext: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  // jsdom has no canvas: getContext answers null, as it does without the canvas package.
  getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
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
  delete document.documentElement.dataset.motion;
  delete (Element.prototype as Partial<Element>).animate;
});

describe("TimelineTrack slider", () => {
  it("is a focusable slider over the day's seconds that reads the time and the focus", () => {
    const { slider } = setup();
    expect(slider).toHaveAttribute("tabindex", "0");
    expect(slider).toHaveAttribute("aria-valuemin", "0");
    expect(slider).toHaveAttribute("aria-valuemax", "86400");
    expect(slider).toHaveAttribute("aria-valuenow", String(9.5 * 3600));
    expect(slider).toHaveAttribute("aria-valuetext", "09:30:00，专注 编辑器");
  });

  it("reads 挂机 and the desktop with the dock's wording", () => {
    const { rerender, props, slider } = setup({ playhead: at(10, 45) });
    expect(slider).toHaveAttribute("aria-valuetext", "10:45:00，挂机 · 浏览器");
    rerender(<TimelineTrack {...props} playhead={at(11, 15)} />);
    expect(slider).toHaveAttribute("aria-valuetext", "11:15:00，桌面或未识别软件");
  });

  it("hides the canvas from assistive tech", () => {
    const { container } = setup();
    expect(container.querySelector("canvas")).toHaveAttribute("aria-hidden", "true");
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

  it("keeps the playhead inside the day", () => {
    const { slider, onPlayheadChange } = setup({ playhead: at(0, 0, 30) });
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    expect(onPlayheadChange).toHaveBeenLastCalledWith(at(0));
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
    const { plot, onViewChange, props } = setup();
    const x = 375;
    const anchor = props.view.start + (x / PLOT_WIDTH) * spanOf(props.view);
    fireEvent.wheel(plot, { deltaY: -200, clientX: x, clientY: 100 });
    const next = lastView(onViewChange);
    expect(spanOf(next)).toBeCloseTo(24 * HOUR * 1.0015 ** -200, -1);
    expect(next.start + (x / PLOT_WIDTH) * spanOf(next)).toBeCloseTo(anchor, -1);
  });

  it("never zooms in below 10 minutes", () => {
    const { plot, onViewChange } = setup({ view: { start: at(9), end: at(9, 20) } });
    fireEvent.wheel(plot, { deltaY: -2000, clientX: 500, clientY: 100 });
    expect(spanOf(lastView(onViewChange))).toBe(10 * MINUTE);
  });

  it("returns to the whole day on double-click", () => {
    const { plot, onViewChange } = setup({ view: { start: at(9), end: at(10) } });
    fireEvent.doubleClick(plot);
    expect(lastView(onViewChange)).toEqual({ start: at(0), end: DAY_END });
  });

  it("moves the playhead to the instant under the pointer", () => {
    const { plot, onPlayheadChange } = setup({ view: { start: at(8), end: at(12) } });
    fireEvent.pointerMove(plot, { clientX: 250, clientY: 100 });
    expect(onPlayheadChange).toHaveBeenLastCalledWith(at(9));
  });

  it("pans by dragging, without moving the playhead", () => {
    const { plot, onViewChange, onPlayheadChange } = setup({ view: { start: at(8), end: at(12) } });
    fireEvent.pointerDown(plot, { clientX: 500, clientY: 100, button: 0, buttons: 1, pointerId: 1 });
    fireEvent.pointerMove(plot, { clientX: 400, clientY: 100, buttons: 1, pointerId: 1 });
    expect(lastView(onViewChange)).toEqual({ start: at(8, 24), end: at(12, 24) });
    fireEvent.pointerUp(plot, { clientX: 400, clientY: 100, pointerId: 1 });
    expect(onPlayheadChange).not.toHaveBeenCalled();
  });
});

describe("TimelineTrack lanes and marks", () => {
  it("labels each lane with the software's name and collapses the rest over 8 hours", () => {
    setup({ day: fixture({ extraLanes: 6 }) });
    expect(screen.getByText("编辑器")).toBeInTheDocument();
    expect(screen.getByText("浏览器")).toBeInTheDocument();
    expect(screen.getByText("+2 个")).toBeInTheDocument();
  });

  it("lists every software running in view at 8 hours or less", () => {
    setup({ day: fixture({ extraLanes: 6 }), view: { start: at(6), end: at(14) } });
    expect(screen.queryByText(/^\+\d+ 个$/)).not.toBeInTheDocument();
    expect(screen.getByText("app:extra5")).toBeInTheDocument();
  });

  it("dims every lane but the spotlit one", () => {
    const { container } = setup({ spotlightKey: "app:browser" });
    const dimmed = [...container.querySelectorAll(".tl-lane-label.is-dimmed")].map(
      (node) => node.lastElementChild?.textContent,
    );
    expect(dimmed).toEqual(["编辑器"]);
  });

  it("draws the 此刻 line only today", () => {
    const today = fixture({ generatedAt: at(15) });
    const { container, unmount } = setup({ day: today, playhead: at(15) });
    expect(container.querySelector(".tl-track-now")).not.toBeNull();
    unmount();
    const past = setup();
    expect(past.container.querySelector(".tl-track-now")).toBeNull();
  });

  it("places the dock slot in the 这一刻 row", () => {
    const day = fixture();
    render(
      <TimelineTrack
        day={day}
        view={fullDayView(day)}
        playhead={at(9)}
        onViewChange={() => {}}
        onPlayheadChange={() => {}}
        dock={<div>坞</div>}
      />,
    );
    expect(screen.getByText("坞").closest(".tl-track-dock")).not.toBeNull();
  });
});

describe("TimelineTrack drawing", () => {
  it("skips drawing without a 2D context and does not throw on input", () => {
    const { plot, slider } = setup();
    expect(getContext).toHaveBeenCalled();
    expect(() => {
      fireEvent.pointerMove(plot, { clientX: 300, clientY: 100 });
      fireEvent.wheel(plot, { deltaY: 100, clientX: 300, clientY: 100 });
      fireEvent.keyDown(slider, { key: "+" });
    }).not.toThrow();
  });

  it("leaves an afterglow behind a moving playhead", () => {
    const animate = vi.fn(() => ({ cancel: vi.fn(), addEventListener: vi.fn() }));
    (Element.prototype as unknown as { animate: unknown }).animate = animate;
    const { rerender, props } = setup();
    rerender(<TimelineTrack {...props} playhead={at(12)} />);
    expect(animate).toHaveBeenCalled();
  });

  it("under reduced motion neither animates nor smooths: the playhead lands at once", async () => {
    document.documentElement.dataset.motion = "reduced";
    const animate = vi.fn(() => ({ cancel: vi.fn(), addEventListener: vi.fn() }));
    (Element.prototype as unknown as { animate: unknown }).animate = animate;
    const { rerender, props, container, plot } = setup();
    fireEvent.pointerMove(plot, { clientX: 300, clientY: 100 });
    rerender(<TimelineTrack {...props} playhead={at(12)} />);
    const zoomed = { start: at(8), end: at(16) };
    rerender(<TimelineTrack {...props} playhead={at(12)} view={zoomed} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(animate).not.toHaveBeenCalled();
    const playhead = container.querySelector<HTMLElement>(".tl-track-playhead")!;
    expect(playhead.style.transform).toBe(`translateX(${PLOT_WIDTH / 2}px)`);
  });
});
