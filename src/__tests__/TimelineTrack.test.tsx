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

function fixture(
  options: {
    generatedAt?: number;
    extraLanes?: number;
    status?: TimelineSummary["day_status"];
    collectionStartedAt?: number;
  } = {},
): TimelineDay {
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
    day_status: options.status ?? "collected",
    collection_started_at: iso(options.collectionStartedAt ?? at(0) - 30 * 24 * HOUR),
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

const originalMatchMedia = window.matchMedia;

afterEach(() => {
  cleanup();
  window.matchMedia = originalMatchMedia;
  vi.unstubAllGlobals();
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

  it("zooms with the wheel over the rows above the lanes, and stops the page scrolling there", () => {
    const { plot, onViewChange } = setup();
    for (const clientY of [10, 50, 100, 150]) {
      const notPrevented = fireEvent.wheel(plot, { deltaY: -100, clientX: 500, clientY });
      expect(notPrevented, `y ${clientY}`).toBe(false);
    }
    expect(onViewChange).toHaveBeenCalledTimes(4);
  });

  it("leaves the wheel over the lanes to the page", () => {
    const { plot, onViewChange } = setup();
    const notPrevented = fireEvent.wheel(plot, { deltaY: -100, clientX: 500, clientY: 230 });
    expect(notPrevented).toBe(true);
    expect(onViewChange).not.toHaveBeenCalled();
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

  it("draws the afterglow's tail from where the playhead was about 300ms ago", () => {
    const animate = mockAnimate();
    const now = vi.spyOn(performance, "now").mockReturnValue(1000);
    const { rerender, props, container } = setup({ view: { start: at(9), end: at(13) } });
    const trail = container.querySelector<HTMLElement>(".tl-track-trail")!;
    const x = (t: number) => ((t - at(9)) / (4 * HOUR)) * PLOT_WIDTH;
    rerender(<TimelineTrack {...props} view={{ start: at(9), end: at(13) }} playhead={at(10)} />);
    now.mockReturnValue(1100);
    rerender(<TimelineTrack {...props} view={{ start: at(9), end: at(13) }} playhead={at(10, 30)} />);
    expect(trail.style.transform).toBe(`translateX(${x(at(9, 30))}px)`);
    expect(trail.style.width).toBe(`${x(at(10, 30)) - x(at(9, 30))}px`);
    // A pause longer than the afterglow: the tail starts again from the last position.
    now.mockReturnValue(1600);
    rerender(<TimelineTrack {...props} view={{ start: at(9), end: at(13) }} playhead={at(11)} />);
    expect(trail.style.transform).toBe(`translateX(${x(at(10, 30))}px)`);
    expect(animate).toHaveBeenCalledTimes(3);
  });

  it("does not leave an afterglow when the date changes", () => {
    const animate = mockAnimate();
    const { rerender, props } = setup();
    const otherDay = { ...props.day, date: "2026-11-26" };
    rerender(<TimelineTrack {...props} day={otherDay} playhead={at(12)} />);
    expect(animate).not.toHaveBeenCalled();
  });

  it("springs the lanes that join when the span drops to 8 hours", () => {
    const animate = mockAnimate();
    const { rerender, props, container } = setup({ day: fixture({ extraLanes: 6 }) });
    rerender(<TimelineTrack {...props} view={{ start: at(6), end: at(14) }} />);
    const labels = [...container.querySelectorAll(".tl-lane-label")];
    expect(labels).toHaveLength(8);
    const sprung = animate.mock.contexts as unknown as Element[];
    expect(sprung).toEqual(labels.slice(6));
    const options = animate.mock.calls.map((call) => (call as unknown[])[1] as KeyframeAnimationOptions);
    expect(options.map((option) => [option.duration, option.delay])).toEqual([
      [320, 0],
      [320, 40],
    ]);
  });

  it("writes 「逐段记录从 … 开始」 just after the start when the stretch before it is too narrow", async () => {
    const { ctx, texts } = fakeContext();
    getContext.mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    vi.stubGlobal("Path2D", FakePath);
    setup({ day: fixture({ status: "collection_started", collectionStartedAt: at(0, 20) }) });
    // Text is drawn once the fonts are ready.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const note = texts.find((entry) => entry.text === "逐段记录从 00:20 开始");
    expect(note?.x).toBeCloseTo((20 / 1440) * PLOT_WIDTH + 6, 5);
  });

  it("dims a software outside the spotlight to .25 in the dark theme's focus band, painted once", () => {
    const { ctx, rects } = fakeContext();
    getContext.mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    vi.stubGlobal("Path2D", FakePath);
    // The dark theme's identity-colour glow is on.
    const realStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((element) => {
      const style = realStyle(element);
      return new Proxy(style, {
        get: (target, prop) =>
          prop === "getPropertyValue"
            ? (name: string) => (name === "--mix-glow" ? "40%" : target.getPropertyValue(name))
            : Reflect.get(target, prop),
      });
    });
    setup({ spotlightKey: "app:browser" });
    const editorBand = (9 / 24) * PLOT_WIDTH;
    const fills = rects.filter((rect) => rect.y === 34 && Math.abs(rect.x - editorBand) < 1);
    expect(fills.map((rect) => rect.alpha)).toEqual([0.25]);
  });

  const reducedWays: [string, () => void][] = [
    ["减少动画 (data-motion)", () => (document.documentElement.dataset.motion = "reduced")],
    [
      "the system setting (prefers-reduced-motion)",
      () => {
        window.matchMedia = vi.fn((query: string) => ({
          matches: query === "(prefers-reduced-motion: reduce)",
          media: query,
          onchange: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          addListener: vi.fn(),
          removeListener: vi.fn(),
          dispatchEvent: vi.fn(),
        })) as unknown as typeof window.matchMedia;
      },
    ],
  ];

  for (const [way, reduce] of reducedWays) {
    it(`under reduced motion by ${way} nothing animates or eases: lanes and playhead land at once`, async () => {
      reduce();
      const animate = mockAnimate();
      const { rerender, props, container, plot } = setup({ day: fixture({ extraLanes: 6 }) });
      fireEvent.pointerMove(plot, { clientX: 300, clientY: 100 });
      rerender(<TimelineTrack {...props} playhead={at(12)} />);
      const zoomed = { start: at(8), end: at(16) };
      rerender(<TimelineTrack {...props} playhead={at(12)} view={zoomed} />);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(container.querySelectorAll(".tl-lane-label")).toHaveLength(8);
      expect(animate).not.toHaveBeenCalled();
      const playhead = container.querySelector<HTMLElement>(".tl-track-playhead")!;
      expect(playhead.style.transform).toBe(`translateX(${PLOT_WIDTH / 2}px)`);
    });
  }
});

function mockAnimate() {
  const animate = vi.fn(function (this: Element) {
    return { cancel: vi.fn(), addEventListener: vi.fn() };
  });
  (Element.prototype as unknown as { animate: unknown }).animate = animate;
  return animate;
}

class FakePath {
  rects: [number, number, number][] = [];
  rect(x: number, y: number, w: number) {
    this.rects.push([x, y, w]);
  }
  moveTo() {}
  lineTo() {}
}

/** A 2D context that records the last paint's texts and filled rectangles and paths (x, y, alpha); 7px per character. */
function fakeContext() {
  const texts: { text: string; x: number; alpha: number }[] = [];
  const rects: { x: number; y: number; w: number; alpha: number }[] = [];
  const state: Record<string, unknown> = { globalAlpha: 1, font: "", fillStyle: "#000000" };
  const ctx = new Proxy(state, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      if (prop === "measureText") return (text: string) => ({ width: text.length * 7 });
      if (prop === "fillText") {
        return (text: string, x: number) => texts.push({ text, x, alpha: target.globalAlpha as number });
      }
      // Each paint starts by clearing: keep the last paint's texts and rectangles only.
      if (prop === "clearRect") {
        return () => {
          texts.length = 0;
          rects.length = 0;
        };
      }
      if (prop === "fill") {
        return (path?: FakePath) =>
          path?.rects?.forEach(([x, y, w]) => rects.push({ x, y, w, alpha: target.globalAlpha as number }));
      }
      if (prop === "fillRect") {
        return (x: number, y: number, w: number) => rects.push({ x, y, w, alpha: target.globalAlpha as number });
      }
      return () => {};
    },
    set(target, prop: string, value) {
      target[prop] = value;
      return true;
    },
  });
  return { ctx, texts, rects };
}
