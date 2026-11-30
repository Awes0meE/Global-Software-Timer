import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Profiler, type ProfilerOnRenderCallback } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LaneLegend, laneKeys, TimelineLanes, type TimelineLanesProps } from "../components/TimelineLanes";
import type { Viewport } from "../timeline/geometry";
import type { TimelineDay } from "../timeline/model";
import { createHoverStore } from "../timeline/hoverStore";
import { dayList, swatch } from "../timeline/palette";
import lanesCss from "../components/TimelineLanes.css?raw";
import stripCss from "../components/LaneStrip.css?raw";
import { parseRules, token } from "./support/css";
import { buildDay, HOUR, stressSpec, T0, T_END } from "./support/timelineDayBuilder";
import { at, BANNED_WORDS, timelineFixture } from "./support/timelineFixture";

// The fixture (support/timelineFixture.ts): 专注 编辑器 80 min, 浏览器 70 min (30 of them 挂机), 聊天 30 min; 音乐
// and the `extra` software only ran in the background. The day's list: 编辑器, 浏览器, 聊天, then the background.
const PLOT_LEFT = 176;
// 09:00–13:00 on 240px: one pixel a minute.
const VIEW: Viewport = { start: at(9), end: at(13) };
const WIDTH = 240;

const scaleFor = (view: Viewport, width: number) => (t: number) => ((t - view.start) / (view.end - view.start)) * width;

function props(overrides: Partial<TimelineLanesProps> = {}): TimelineLanesProps {
  const view = overrides.view ?? VIEW;
  const width = overrides.width ?? WIDTH;
  return {
    day: timelineFixture({ extra: 3 }),
    view,
    scale: scaleFor(view, width),
    plotLeft: PLOT_LEFT,
    width,
    t: at(8),
    spot: null,
    hover: createHoverStore(),
    onSpot: vi.fn(),
    count: 2,
    durationFormat: "decimal_hours",
    ...overrides,
  };
}

const rowKeys = (container: HTMLElement, tier?: string) =>
  Array.from(container.querySelectorAll<HTMLElement>(`.tl-lanes-row${tier ? `.is-${tier}` : ""}`)).map((row) => row.dataset.key);
const row = (container: HTMLElement, key: string) => container.querySelector<HTMLElement>(`.tl-lanes-row[data-key="${key}"]`)!;
const keyButtons = () => screen.queryAllByRole("button", { expanded: false }).concat(screen.queryAllByRole("button", { expanded: true }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.motion;
  delete document.documentElement.dataset.theme;
});

describe("which software get a row", () => {
  it("collapsed: the top software of the 视窗, then 「展开其他窗口」 and 「展开后台」 one under the other", async () => {
    const user = userEvent.setup();
    const day = timelineFixture({ extra: 3 });
    const background = dayList(day).filter((entry) => entry.group === "background").map((entry) => entry.key);
    expect(background).toHaveLength(4);
    const { container } = render(<TimelineLanes {...props({ day })} />);
    expect(rowKeys(container)).toEqual(["app:editor", "app:browser"]);
    expect(rowKeys(container, "top")).toEqual(["app:editor", "app:browser"]);
    // The background key waits until the other 窗口 are open.
    expect(keyButtons().map((button) => button.textContent)).toEqual(["展开其他窗口 1 个"]);

    await user.click(screen.getByRole("button", { name: "展开其他窗口 1 个" }));
    expect(rowKeys(container, "window")).toEqual(["app:chat"]);
    expect(screen.getByRole("button", { name: "收起" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "展开后台 4 个" })).toHaveAttribute("aria-expanded", "false");

    await user.click(screen.getByRole("button", { name: "展开后台 4 个" }));
    expect(rowKeys(container, "background")).toEqual(background);
    expect(screen.getByRole("button", { name: "收起后台" })).toHaveAttribute("aria-expanded", "true");
    expect(rowKeys(container)).toHaveLength(7);

    await user.click(screen.getByRole("button", { name: "收起后台" }));
    expect(rowKeys(container)).toEqual(["app:editor", "app:browser", "app:chat"]);
    await user.click(screen.getByRole("button", { name: "收起" }));
    expect(rowKeys(container)).toEqual(["app:editor", "app:browser"]);
  });

  it("lists a tray-only software with 专注 under 「展开其他窗口」, not 「展开后台」", async () => {
    // 专注 counts as 窗口 on the timeline: app:stream never has a taskbar window but has the 专注 09:30–10:00.
    const user = userEvent.setup();
    const day = buildDay({
      segments: [
        { start: T0 + 9 * HOUR, end: T0 + 9.5 * HOUR, key: "app:editor", reason: "tracker_started" },
        { start: T0 + 9.5 * HOUR, end: T0 + 10 * HOUR, key: "app:stream" },
        { start: T0 + 10 * HOUR, end: T0 + 12 * HOUR, key: "app:editor" },
      ],
      running: [
        { key: "app:editor", run: [[T0 + 9 * HOUR, T0 + 12 * HOUR]], windows: [[T0 + 9 * HOUR, T0 + 12 * HOUR]] },
        { key: "app:stream", run: [[T0 + 8 * HOUR, T0 + 13 * HOUR]] },
        { key: "app:tray", run: [[T0 + 8 * HOUR, T0 + 13 * HOUR]] },
      ],
    });
    const view = { start: T0 + 9 * HOUR, end: T0 + 13 * HOUR };
    const { container } = render(<TimelineLanes {...props({ day, view, scale: scaleFor(view, WIDTH), t: T0 + 11 * HOUR, count: 1 })} />);
    expect(rowKeys(container)).toEqual(["app:editor"]);
    await user.click(screen.getByRole("button", { name: "展开其他窗口 1 个" }));
    expect(rowKeys(container, "window")).toEqual(["app:stream"]);
    await user.click(screen.getByRole("button", { name: "展开后台 1 个" }));
    expect(rowKeys(container, "background")).toEqual(["app:tray"]);
  });

  it("lists the rows in the day's list order, not by the 视窗's 专注", () => {
    // 10:00–11:20: 浏览器 60 min of 专注, 编辑器 20 min. The ledger puts 浏览器 first; the rainbow runs down the day.
    const view = { start: at(10), end: at(11, 20) };
    const day = timelineFixture();
    expect(laneKeys(day, view, at(8), null, 2)).toEqual(["app:browser", "app:editor"]);
    const { container } = render(<TimelineLanes {...props({ day, view })} />);
    expect(rowKeys(container)).toEqual(["app:editor", "app:browser"]);
    expect(dayList(day).map((entry) => entry.key).slice(0, 2)).toEqual(["app:editor", "app:browser"]);
  });

  it("swaps in the spotlit software and the one with the 专注 under the playhead", () => {
    const day = timelineFixture();
    expect(laneKeys(day, VIEW, at(8), null, 1)).toEqual(["app:editor"]);
    expect(laneKeys(day, VIEW, at(8), "app:chat", 1)).toEqual(["app:chat"]);
    // 10:15 is 浏览器's 专注.
    expect(laneKeys(day, VIEW, at(10, 15), null, 1)).toEqual(["app:browser"]);
    // A playhead outside the 视窗 swaps nothing in.
    expect(laneKeys(day, { start: at(11), end: at(11, 30) }, at(10, 15), null, 1)).toEqual(["app:editor"]);
  });

  it("counts the rest in the 视窗 only, and colours every row from its place in the day's list", () => {
    // 12:00–12:30: 聊天 has the 专注, 编辑器 and 浏览器 only a 窗口.
    const day = timelineFixture({ extra: 1 });
    const { container } = render(<TimelineLanes {...props({ day, view: { start: at(12), end: at(12, 30) }, count: 1 })} />);
    expect(rowKeys(container)).toEqual(["app:chat"]);
    expect(screen.getByRole("button", { name: "展开其他窗口 2 个" })).toBeInTheDocument();
    expect(row(container, "app:chat").style.getPropertyValue("--tl-lane-c")).toBe("var(--tl-sw-2)");
  });

  it("offers the background straight away when nothing else had a 窗口", async () => {
    const user = userEvent.setup();
    const day = timelineFixture({ extra: 1 });
    const { container } = render(<TimelineLanes {...props({ day, count: 3 })} />);
    expect(keyButtons().map((button) => button.textContent)).toEqual(["展开后台 2 个"]);
    await user.click(screen.getByRole("button", { name: "展开后台 2 个" }));
    expect(rowKeys(container, "background")).toEqual(dayList(day).slice(3).map((entry) => entry.key));
    expect(rowKeys(container, "background").sort()).toEqual(["app:extra00", "app:music"]);
  });

  it("before per-segment collection, the rest is one group: 「展开其他 N 个」", () => {
    const day = timelineFixture({ status: "before_collection", extra: 2 });
    render(<TimelineLanes {...props({ day })} />);
    expect(keyButtons().map((button) => button.textContent)).toEqual([`展开其他 ${dayList(day).length - 2} 个`]);
  });

  it("never shows a word the page does not use", async () => {
    const user = userEvent.setup();
    const { container } = render(<TimelineLanes {...props()} />);
    await user.click(screen.getByRole("button", { name: /展开其他窗口/ }));
    await user.click(screen.getByRole("button", { name: /展开后台/ }));
    for (const word of BANNED_WORDS) expect(container.textContent).not.toContain(word);
  });
});

describe("a row", () => {
  it("draws a background-only software with level 1 alone, in the smallest row", async () => {
    const user = userEvent.setup();
    const { container } = render(<TimelineLanes {...props()} />);
    await user.click(screen.getByRole("button", { name: /展开其他窗口/ }));
    await user.click(screen.getByRole("button", { name: /展开后台/ }));
    const music = row(container, "app:music");
    expect(music.style.height).toBe("16px");
    expect(music.querySelectorAll(".tl-strip-run")).toHaveLength(1);
    expect(music.querySelectorAll(".tl-strip-idle, .tl-strip-active, pattern")).toHaveLength(0);
    // The tiers: 24px on top, 20px for the other 窗口.
    expect(row(container, "app:editor").style.height).toBe("24px");
    expect(row(container, "app:chat").style.height).toBe("20px");
  });

  it("gives every row's twill an id of its own", () => {
    const { container } = render(<TimelineLanes {...props({ count: 3 })} />);
    const ids = Array.from(container.querySelectorAll("pattern")).map((pattern) => pattern.id);
    // 编辑器 has no 挂机 in the fixture; 浏览器 has.
    expect(ids).toHaveLength(1);
    expect(row(container, "app:browser").querySelector(".tl-strip-idle")?.getAttribute("fill")).toBe(`url(#${ids[0]})`);
  });

  it("draws nothing that needs x until the plot is measured", () => {
    const { container } = render(<TimelineLanes {...props({ width: 0 })} />);
    expect(rowKeys(container)).toEqual(["app:editor", "app:browser"]);
    expect(container.querySelectorAll("svg.tl-strip")).toHaveLength(0);
  });

  it("takes the theme from the theme blocks' tokens, not from a class the script sets", () => {
    document.documentElement.dataset.theme = "light";
    const { container } = render(<TimelineLanes {...props()} />);
    expect(container.querySelector("svg.tl-strip")?.getAttribute("class")).not.toMatch(/is-(light|dark)/);
    expect(container.querySelector(".tl-lanes")?.className).not.toMatch(/is-(light|dark)/);
    for (const css of [lanesCss, stripCss]) expect(css).not.toMatch(/\.is-(light|dark)/);
    const names = ["--tl-strip-run", "--tl-strip-run-hot", "--tl-strip-hatch", "--tl-strip-frame", "--tl-strip-frame-hot", "--tl-strip-lift", "--tl-lanes-card"];
    for (const name of names) {
      const [light, dark] = [token("light", name), token("dark", name)];
      expect(light, name).toBeTruthy();
      expect(dark, name).toBeTruthy();
      expect(light, name).not.toBe(dark);
    }
  });

  it("frames the hovered row (from the track or the ledger) and dims nothing; the spotlight steps the others back", () => {
    const hover = createHoverStore();
    const { container, rerender } = render(<TimelineLanes {...props({ hover })} />);
    for (const source of ["track", "ledger"] as const) {
      act(() => hover.set("app:editor", source));
      // A frame only: not the spotlight's plate.
      expect(row(container, "app:editor").className).toBe("tl-lanes-row is-top is-hover");
      expect(row(container, "app:browser").className).toBe("tl-lanes-row is-top");
    }
    expect(container.querySelector(".is-quiet, .is-dim")).toBeNull();

    rerender(<TimelineLanes {...props({ hover, spot: "app:browser" })} />);
    expect(row(container, "app:browser")).toHaveClass("is-hot", "is-spot");
    expect(row(container, "app:browser")).not.toHaveClass("is-hover");
    expect(row(container, "app:browser").querySelector("svg.tl-strip")).toHaveClass("is-hot");
    // The render keeps the frame.
    expect(row(container, "app:editor")).toHaveClass("is-dim", "is-hover");
    expect(row(container, "app:editor")).not.toHaveClass("is-hot");
    expect(screen.getByRole("button", { name: /浏览器/ })).toHaveAttribute("aria-pressed", "true");
  });

  it("frames in the accent colour and keeps no rule that quiets the other rows", () => {
    const rules = parseRules(lanesCss).rules;
    const frame = rules.find((rule) => rule.selectors.includes(".tl-lanes-row.is-hover .tl-lanes-plate"))!;
    expect(frame.declarations["box-shadow"]).toMatch(/var\(--tl-frame\)/);
    // No plate of its own under a hovered row that is not spotlit: the frame alone.
    expect(rules.find((rule) => rule.selectors.includes(".tl-lanes-row.is-hover:not(.is-hot) .tl-lanes-plate"))?.declarations.background).toBe("none");
    // After the spotlight's ring, so a spotlit row under the pointer is framed too.
    const spot = rules.findIndex((rule) => rule.selectors.includes(".tl-lanes-row.is-spot .tl-lanes-plate"));
    expect(rules.indexOf(frame)).toBeGreaterThan(spot);
    expect(lanesCss).not.toMatch(/is-quiet/);
  });

  it("builds no row again when the hover moves", () => {
    const hover = createHoverStore();
    render(<TimelineLanes {...props({ hover })} />);
    act(() => hover.set("app:editor", "track"));
    const strips = () => document.querySelectorAll("svg.tl-strip");
    const before = Array.from(strips());
    act(() => hover.set("app:browser", "track"));
    // The same strips stay, and only the row now under the pointer is framed.
    expect(Array.from(strips())).toEqual(before);
    expect(Array.from(document.querySelectorAll(".tl-lanes-row.is-hover")).map((node) => (node as HTMLElement).dataset.key)).toEqual(["app:browser"]);
  });

  it("toggles the spotlight with a click on its label (or the keyboard) and on its plot", async () => {
    const user = userEvent.setup();
    const onSpot = vi.fn();
    const { container } = render(<TimelineLanes {...props({ onSpot })} />);
    fireEvent.click(screen.getByRole("button", { name: /编辑器/ }));
    expect(onSpot).toHaveBeenCalledTimes(1);
    expect(onSpot).toHaveBeenLastCalledWith("app:editor");
    // 60px into the plot: a block of 浏览器's.
    fireEvent.click(row(container, "app:browser").querySelector(".tl-lanes-strip")!, { clientX: PLOT_LEFT + 60 });
    expect(onSpot).toHaveBeenCalledTimes(2);
    expect(onSpot).toHaveBeenLastCalledWith("app:browser");
    // A press in the plot moves nothing by itself: the track pans on a drag.
    fireEvent.pointerDown(row(container, "app:editor").querySelector(".tl-lanes-strip")!, { button: 0, clientX: PLOT_LEFT + 60 });
    expect(onSpot).toHaveBeenCalledTimes(2);
    screen.getByRole("button", { name: /编辑器/ }).focus();
    await user.keyboard("{Enter}");
    expect(onSpot).toHaveBeenCalledTimes(3);
    expect(onSpot).toHaveBeenLastCalledWith("app:editor");
  });

  it("swaps in the software under the line only while 这一刻 is on", () => {
    const day = timelineFixture({ extra: 3 });
    // At 12:15 聊天 has the 专注; it is not among the top two of the 视窗.
    expect(laneKeys(day, VIEW, at(12, 15), null, 2)).toContain("app:chat");
    expect(laneKeys(day, VIEW, null, null, 2)).not.toContain("app:chat");
    const { container } = render(<TimelineLanes {...props({ day, t: null })} />);
    expect(rowKeys(container, "top")).toEqual(["app:editor", "app:browser"]);
  });

});

describe("the readout of the block under the pointer", () => {
  it("names the time range, the level and how long", () => {
    const hover = createHoverStore();
    const { container } = render(<TimelineLanes {...props({ hover })} />);
    // 浏览器's 挂机, 10:30–11:00, sits at 90–120px.
    fireEvent.pointerMove(row(container, "app:browser").querySelector(".tl-lanes-strip")!, { clientX: PLOT_LEFT + 100 });
    expect(hover.get()).toEqual({ key: "app:browser", source: "track" });
    const tip = container.querySelector(".tl-lanes-tip")!;
    expect(tip).toHaveClass("is-on");
    expect(tip.textContent).toBe("10:30–11:00挂机 30分钟");
    expect(tip).toHaveAttribute("aria-hidden", "true");

    // 活跃 10:00–10:30 next to it; then 编辑器's first 专注, cut by the 视窗 at 09:00.
    fireEvent.pointerMove(row(container, "app:browser").querySelector(".tl-lanes-strip")!, { clientX: PLOT_LEFT + 70 });
    expect(container.querySelector(".tl-lanes-tip")!.textContent).toBe("10:00–10:30活跃 30分钟");
    fireEvent.pointerMove(row(container, "app:editor").querySelector(".tl-lanes-strip")!, { clientX: PLOT_LEFT + 2 });
    expect(container.querySelector(".tl-lanes-tip")!.textContent).toBe("09:00–10:00活跃 1小时");
  });

  it("calls a background stretch 后台 and reads to the second in a close 视窗", async () => {
    const user = userEvent.setup();
    const { container } = render(<TimelineLanes {...props({ count: 1, view: { start: at(11), end: at(11, 2) } })} />);
    await user.click(screen.getByRole("button", { name: /展开其他窗口/ }));
    await user.click(screen.getByRole("button", { name: /展开后台/ }));
    // 11:00–11:02 on 240px: 聊天 runs in the background all along.
    fireEvent.pointerMove(row(container, "app:chat").querySelector(".tl-lanes-strip")!, { clientX: PLOT_LEFT + 10 });
    expect(container.querySelector(".tl-lanes-tip")!.textContent).toBe("11:00:00–11:02:00后台 2分钟");
  });

  it("goes away when the pointer leaves the rows", () => {
    const hover = createHoverStore();
    const { container } = render(<TimelineLanes {...props({ hover })} />);
    fireEvent.pointerMove(row(container, "app:browser").querySelector(".tl-lanes-strip")!, { clientX: PLOT_LEFT + 100 });
    expect(row(container, "app:browser")).toHaveClass("is-hover");
    fireEvent.pointerLeave(container.querySelector(".tl-lanes")!);
    expect(container.querySelector(".tl-lanes-tip")).not.toHaveClass("is-on");
    expect(hover.get().key).toBeNull();
    expect(container.querySelector(".is-hover")).toBeNull();
  });
});

describe("the expand keys", () => {
  it("are real buttons a keyboard reaches and presses", async () => {
    const user = userEvent.setup();
    const { container } = render(<TimelineLanes {...props()} />);
    // Tab: the two labels, then the key.
    await user.tab();
    await user.tab();
    await user.tab();
    expect(screen.getByRole("button", { name: "展开其他窗口 1 个" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(rowKeys(container, "window")).toEqual(["app:chat"]);
    expect(screen.getByRole("button", { name: "收起" })).toHaveFocus();
    // On to the second key, past 聊天's label.
    await user.tab();
    await user.tab();
    expect(screen.getByRole("button", { name: "展开后台 4 个" })).toHaveFocus();
    await user.keyboard(" ");
    expect(rowKeys(container, "background")).toHaveLength(4);
    await user.keyboard(" ");
    expect(rowKeys(container, "background")).toHaveLength(0);
  });

  it("keeps the list open across 视窗 changes for the visit, and opens closed on a new visit", async () => {
    const user = userEvent.setup();
    const { container, rerender, unmount } = render(<TimelineLanes {...props()} />);
    await user.click(screen.getByRole("button", { name: /展开其他窗口/ }));
    const view = { start: at(9), end: at(12, 45) };
    rerender(<TimelineLanes {...props({ view })} />);
    expect(rowKeys(container, "window")).toEqual(["app:chat"]);
    unmount();
    const again = render(<TimelineLanes {...props()} />);
    expect(rowKeys(again.container, "window")).toEqual([]);
  });
});

describe("motion", () => {
  interface Call {
    node: Element;
    keyframes: Keyframe[];
    options: KeyframeAnimationOptions;
  }
  let calls: Call[];

  beforeEach(() => {
    calls = [];
    Object.defineProperty(Element.prototype, "animate", {
      configurable: true,
      value: function animate(this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
        calls.push({ node: this, keyframes, options });
        return { finished: Promise.resolve(), cancel: vi.fn() } as unknown as Animation;
      },
    });
  });
  afterEach(() => {
    delete (Element.prototype as { animate?: unknown }).animate;
  });

  it("cascades the new rows in with a short stagger", async () => {
    const user = userEvent.setup();
    render(<TimelineLanes {...props()} />);
    await user.click(screen.getByRole("button", { name: /展开其他窗口/ }));
    calls = [];
    await user.click(screen.getByRole("button", { name: /展开后台/ }));
    const rows = calls.filter((call) => call.node.matches(".tl-lanes-row"));
    expect(rows).toHaveLength(4);
    expect(rows.map((call) => call.options.delay)).toEqual([0, 26, 52, 78]);
    for (const call of rows) {
      expect(call.keyframes).toEqual([
        { opacity: 0, transform: "translateY(-5px)" },
        { opacity: 1, transform: "none" },
      ]);
      expect(call.options.duration).toBe(200);
    }
  });

  it("scales the durations by 动画速度", async () => {
    const user = userEvent.setup();
    document.documentElement.dataset.speed = "slow";
    try {
      render(<TimelineLanes {...props()} />);
      await user.click(screen.getByRole("button", { name: /展开其他窗口/ }));
      const first = calls.find((call) => call.node.matches(".tl-lanes-row"))!;
      expect(first.options.duration).toBe(300);
    } finally {
      delete document.documentElement.dataset.speed;
    }
  });

  it("closes quicker: the rows fade, then leave the list", async () => {
    const user = userEvent.setup();
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(20);
    const { container } = render(<TimelineLanes {...props()} />);
    await user.click(screen.getByRole("button", { name: /展开其他窗口/ }));
    calls = [];
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "收起" }));
      await Promise.resolve();
    });
    const fades = calls.filter((call) => call.keyframes[0]?.opacity === 1 && call.keyframes[1]?.opacity === 0);
    expect(fades.length).toBeGreaterThan(0);
    for (const call of fades) expect(call.options.duration).toBeLessThan(170);
    expect(rowKeys(container, "window")).toEqual([]);
    height.mockRestore();
  });

  it("lets go of the panels below when the lanes go away in the middle of closing", async () => {
    const made: { node: Element; cancel: ReturnType<typeof vi.fn> }[] = [];
    Object.defineProperty(Element.prototype, "animate", {
      configurable: true,
      value: function animate(this: Element) {
        const animation = { node: this, finished: new Promise(() => {}), cancel: vi.fn() };
        made.push(animation);
        return animation as unknown as Animation;
      },
    });
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(20);
    const setTimer = vi.spyOn(window, "setTimeout");
    const clearTimer = vi.spyOn(window, "clearTimeout");
    const { unmount } = render(
      <main>
        <section className="panel">
          <TimelineLanes {...props()} />
        </section>
        <section className="panel" data-testid="below" />
      </main>,
    );
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /展开其他窗口/ }));
    });
    made.length = 0;
    setTimer.mockClear();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "收起" }));
    });
    const held = made.filter((animation) => animation.node.matches('[data-testid="below"]'));
    expect(held).toHaveLength(1);
    const fallback = setTimer.mock.results.find((result, index) => Number(setTimer.mock.calls[index][1]) >= 400)?.value;
    expect(fallback).toBeDefined();
    unmount();
    for (const animation of made) expect(animation.cancel).toHaveBeenCalled();
    expect(clearTimer).toHaveBeenCalledWith(fallback);
    height.mockRestore();
  });

  /** The lanes' panel and one after it, in a page that scrolls (`overflow-y: auto`), with a panel above them. */
  function inScroller(metrics: { scrollTop: number; scrollHeight: number; clientHeight: number }) {
    const scroller = document.createElement("div");
    scroller.style.overflowY = "auto";
    const host = document.createElement("div");
    scroller.append(host);
    document.body.append(scroller);
    for (const [name, value] of Object.entries(metrics)) {
      Object.defineProperty(scroller, name, { configurable: true, writable: true, value });
    }
    const view = render(
      <main>
        <section className="panel" data-testid="above" />
        <section className="panel" data-testid="lanes-panel">
          <TimelineLanes {...props()} />
        </section>
        <section className="panel" data-testid="below" />
      </main>,
      { container: host },
    );
    return { scroller, view };
  }
  const nextFrame = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  const goingHeight = (container: HTMLElement) =>
    Array.from(container.querySelectorAll<HTMLElement>("[data-open]")).filter((node) => Number(node.dataset.open) > 0).length * 20;

  it("closing at the bottom of the page scrolls it back on the way, and ends where the shorter page sits", async () => {
    const user = userEvent.setup();
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(20);
    // Scrolled to 480 of 500: the shorter page can only scroll to 500 - delta, so it has to come back.
    const { scroller, view } = inScroller({ scrollTop: 480, scrollHeight: 1000, clientHeight: 500 });
    try {
      await user.click(screen.getByRole("button", { name: /展开其他窗口/ }));
      const delta = goingHeight(view.container);
      expect(delta).toBeGreaterThan(20);
      const lift = 480 - (500 - delta);
      calls = [];
      fireEvent.click(screen.getByRole("button", { name: "收起" }));
      const panel = screen.getByTestId("lanes-panel");
      const below = screen.getByTestId("below");
      // Part way: the page has scrolled back some of `lift`, the panel's edge and the panel below have risen the
      // same share of `delta`.
      for (let frame = 0; frame < 30 && !(scroller.scrollTop < 480 - lift / 4); frame += 1) await nextFrame();
      const back = (480 - scroller.scrollTop) / lift;
      expect(back).toBeGreaterThan(0);
      expect(back).toBeLessThan(1);
      expect(-Number(/translateY\((-?[\d.]+)px\)/.exec(below.style.transform)?.[1]) / delta).toBeCloseTo(back, 5);
      expect(Number(/^inset\(0 0 ([\d.]+)px 0/.exec(panel.style.clipPath)?.[1]) / delta).toBeCloseTo(back, 5);
      for (let frame = 0; frame < 60 && rowKeys(view.container, "window").length > 0; frame += 1) await nextFrame();
      expect(rowKeys(view.container, "window")).toEqual([]);
      // The last frame was the shorter page's own scroll position: no jump, and nothing is left on the elements.
      expect(scroller.scrollTop).toBe(480 - lift);
      expect(panel.style.clipPath).toBe("");
      expect(below.style.transform).toBe("");
      // Only the rows that go fade by Web Animations; nothing above is moved but by the scrolling.
      expect(calls.filter((call) => call.node === panel || call.node === below)).toEqual([]);
      expect(calls.filter((call) => call.node === screen.getByTestId("above"))).toEqual([]);
    } finally {
      view.unmount();
      scroller.remove();
    }
  });

  it("closing higher up the page only slides the edge and the panels below", async () => {
    const user = userEvent.setup();
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(20);
    const { scroller, view } = inScroller({ scrollTop: 100, scrollHeight: 1000, clientHeight: 500 });
    try {
      await user.click(screen.getByRole("button", { name: /展开其他窗口/ }));
      calls = [];
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "收起" }));
        await Promise.resolve();
      });
      const delta = 20 * calls.filter((call) => call.keyframes[1]?.opacity === 0).length;
      const [edge] = calls.filter((call) => call.node === screen.getByTestId("lanes-panel"));
      expect(edge.keyframes.map((frame) => /^inset\(0 0 ([\d.]+)px 0 round /.exec(String(frame.clipPath))?.[1])).toEqual(["0", String(delta)]);
      expect(delta).toBeGreaterThan(20);
      expect(scroller.scrollTop).toBe(100);
      expect(calls.filter((call) => call.node === screen.getByTestId("above"))).toEqual([]);
    } finally {
      view.unmount();
      scroller.remove();
    }
  });

  it("with 减少动画 the new rows only dissolve", async () => {
    const user = userEvent.setup();
    document.documentElement.dataset.motion = "reduced";
    render(<TimelineLanes {...props()} />);
    await user.click(screen.getByRole("button", { name: /展开其他窗口/ }));
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);
      expect(call.options.delay ?? 0).toBe(0);
    }
  });
});

describe("the legend for the 「?」", () => {
  it("shows a live sample of 运行, 挂机 and 活跃 in the day's first colour", () => {
    document.documentElement.dataset.theme = "light";
    const { container } = render(<LaneLegend day={timelineFixture()} />);
    const rows = Array.from(container.querySelectorAll(".tl-lanes-legend-row"));
    expect(rows.map((item) => item.textContent)).toEqual(["运行", "挂机", "活跃"]);
    expect(rows[0].querySelectorAll(".tl-strip-idle, .tl-strip-active")).toHaveLength(0);
    expect(rows[1].querySelector(".tl-strip-idle")).not.toBeNull();
    expect(rows[2].querySelector(".tl-strip-active")).not.toBeNull();
    const svg = rows[0].querySelector<SVGSVGElement>("svg.tl-strip")!;
    const day = timelineFixture();
    // The light theme's swatch (jsdom writes the hue without its trailing .0).
    const lightness = (colour: string | null) => colour?.match(/^oklch\(([\d.]+) /)?.[1];
    expect(lightness(svg.style.color)).toBe(lightness(swatch(day, dayList(day)[0].key, "light")));
    expect(lightness(svg.style.color)).not.toBe(lightness(swatch(day, dayList(day)[0].key, "dark")));
  });
});

describe("a busy day", () => {
  /** The ?stress day with ten more background software: 38 software, 5000 segments. */
  function busyDay(): TimelineDay {
    const spec = stressSpec(5000);
    for (let index = 0; index < 10; index += 1) {
      const start = T0 + index * HOUR;
      spec.running!.push({ key: `app:x${index}`, run: [[start, Math.min(T_END, start + 6 * HOUR)]] });
    }
    return buildDay(spec);
  }

  it("re-renders only what a view change or a hover touches", async () => {
    const user = userEvent.setup();
    const day = busyDay();
    const whole = { start: day.dayStart, end: day.dayEnd };
    const durations: { phase: string; ms: number }[] = [];
    let phase = "mount";
    const onRender: ProfilerOnRenderCallback = (_id, _kind, actual) => durations.push({ phase, ms: actual });
    const base = { day, width: 1000, count: 5, t: day.dayStart + 10 * HOUR, hover: createHoverStore() };
    const view16h = { start: day.dayStart + 4 * HOUR, end: day.dayStart + 20 * HOUR };
    const panned = { start: day.dayStart + 4.5 * HOUR, end: day.dayStart + 20.5 * HOUR };
    const tree = (overrides: Partial<TimelineLanesProps>) => (
      <Profiler id="lanes" onRender={onRender}>
        <TimelineLanes {...props({ ...base, view: whole, ...overrides })} />
      </Profiler>
    );
    const { container, rerender } = render(tree({}));
    await user.click(screen.getByRole("button", { name: /展开其他窗口/ }));
    await user.click(screen.getByRole("button", { name: /展开后台/ }));
    expect(rowKeys(container).length).toBeGreaterThanOrEqual(35);

    // Warm the per-day caches (levelsOf) the way the page's first view does.
    rerender(tree({ view: view16h }));
    const total = (name: string) => durations.filter((entry) => entry.phase === name).reduce((sum, entry) => sum + entry.ms, 0);
    phase = "pan";
    const started = performance.now();
    rerender(tree({ view: panned }));
    const wall = performance.now() - started;
    // A hover renders nothing at all: the frame is written to the DOM.
    phase = "hover";
    act(() => base.hover.set(dayList(day)[0].key, "track"));
    phase = "hover-move";
    act(() => base.hover.set(dayList(day)[1].key, "track"));

    const pan = total("pan");
    const hover = total("hover") + total("hover-move");
    console.info(
      `[lanes] ${rowKeys(container).length} rows, ${day.segments.length} segments: view change ${pan.toFixed(1)} ms render (${wall.toFixed(1)} ms wall), hover move ${hover.toFixed(1)} ms`,
    );
    // jsdom is several times slower than WebView2; these bounds only catch a render that works the whole day out.
    expect(rowKeys(container).length).toBeGreaterThanOrEqual(35);
    expect(pan).toBeLessThan(120);
    expect(hover).toBe(0);
    expect(container.querySelectorAll(".tl-lanes-row.is-hover")).toHaveLength(1);
  });

  it("keeps every row's strip for a hover: only the rows whose heat changes draw again", async () => {
    const user = userEvent.setup();
    const day = busyDay();
    const view = { start: day.dayStart + 9 * HOUR, end: day.dayStart + 15 * HOUR };
    const hover = createHoverStore();
    const { container, rerender } = render(<TimelineLanes {...props({ day, view, width: 1000, count: 5, hover })} />);
    await user.click(screen.getByRole("button", { name: /展开其他窗口/ }));
    await user.click(screen.getByRole("button", { name: /展开后台/ }));
    const before = Array.from(container.querySelectorAll("svg.tl-strip path")).map((path) => path);

    const key = dayList(day)[2].key;
    rerender(<TimelineLanes {...props({ day, view, width: 1000, count: 5, hover })} />);
    act(() => hover.set(key, "track"));
    const after = Array.from(container.querySelectorAll("svg.tl-strip path"));
    // The same nodes: nothing was re-created.
    expect(after).toHaveLength(before.length);
    expect(after.every((path, index) => path === before[index])).toBe(true);
  });
});
