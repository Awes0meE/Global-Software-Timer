import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TimelineReplay } from "../components/TimelineReplay";
import { TowerHand } from "../components/TowerHand";
import { DIAL_UNITS, HAND_HEAD, HAND_REACH, HAND_ROOT, HAND_STEM, R_RING, polar, ringInViewport } from "../timeline/dial";
import type { TimelineDay } from "../timeline/model";
import { colorProperty } from "../timeline/palette";
import { allRules } from "./support/css";
import { at, BANNED_WORDS, timelineFixture } from "./support/timelineFixture";

// The dial is drawn 720 px wide in these tests, so a dial unit is a pixel.
const SIZE = 720;

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame", "performance"],
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const square = this.hasAttribute("data-replay-dial");
    return { x: 0, y: 0, left: 0, top: 0, width: square ? SIZE : 0, height: square ? SIZE : 0, right: square ? SIZE : 0, bottom: square ? SIZE : 0, toJSON: () => ({}) } as DOMRect;
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.motion;
});

function setup(options: { day?: TimelineDay; t?: number; onClose?: (t: number) => void; onRender?: () => void } = {}) {
  const day = options.day ?? timelineFixture();
  const onClose = options.onClose ?? vi.fn();
  const view = render(
    <Profiler id="replay" onRender={() => options.onRender?.()}>
      <TimelineReplay day={day} durationFormat="decimal_hours" initialT={options.t ?? at(10, 48)} onClose={onClose} />
    </Profiler>,
  );
  return { ...view, day, onClose };
}

/** Lets the frame loop and the timers run for `ms` of page time. */
const run = (ms: number) => act(() => vi.advanceTimersByTime(ms));
/** Lets everything that moves come to rest. */
const settle = () => run(4000);

const clock = () => document.querySelector(".tl-rp-s-time")?.textContent;
const screenText = () => document.querySelector(".tl-rp-screen")?.textContent ?? "";
const dial = () => document.querySelector<HTMLElement>("[data-replay-dial]")!;
const play = () => screen.getByRole("button", { name: /播放|暂停/ });
const pending = () => vi.getTimerCount();

/** A pointer at `deg` (clockwise from 00:00) on a circle of radius `r` dial units. */
function point(deg: number, r = R_RING) {
  const [x, y] = polar(r, deg);
  return { clientX: x, clientY: y, button: 0, buttons: 1, pointerId: 1 };
}

/** The angle the engine turned the hand to. */
const handDeg = () => Number(/rotate\(([-\d.]+)deg\)/.exec(document.querySelector<HTMLElement>(".tl-rp-hand")!.style.transform)?.[1]);

describe("TimelineReplay readout", () => {
  it("reads the fixture day at 10:48: 浏览器 in 挂机, what ran, and the figures so far", () => {
    setup();
    settle();
    expect(clock()).toBe("10:48:00");
    const text = screenText();
    expect(text).toContain("回放到");
    expect(text).toContain("已暂停");
    expect(text).toContain("11月27日 周五");
    const focus = document.querySelector(".tl-rp-s-focus")!;
    expect(focus.querySelector(".tl-rp-swap-now")?.textContent).toBe("浏览器");
    expect(focus.querySelector(".tl-rp-s-tag")?.textContent).toBe("挂机");
    expect(focus.querySelector(".tl-rp-s-seg")?.textContent).toBe("本段10:00:00–11:00:00");
    const counts = Array.from(document.querySelectorAll(".tl-rp-s-counts > div")).map((cell) => cell.textContent);
    expect(counts).toEqual(["运行3个", "窗口2个"]);
    expect(document.querySelector(".tl-rp-s-main")?.textContent).toBe("截至这一刻专注1.8小时");
    const pair = Array.from(document.querySelectorAll(".tl-rp-s-pair > div")).map((cell) => cell.textContent);
    expect(pair).toEqual(["挂机0.3小时", "切换1次"]);
    // 本段 10:00–11:00, 48 minutes in: 26 of its 32 cells.
    expect(document.querySelector<HTMLElement>(".tl-rp-s-bar > i")?.style.clipPath).toBe("inset(0 18.750% 0 0)");
  });

  it("shows the software of the moment in the hub and what ran round it, the one in 专注 marked", () => {
    const { day } = setup();
    settle();
    expect(document.querySelector(".tl-rp-hub-name")?.textContent).toBe("浏览器");
    expect(document.querySelector(".tl-rp-hub-tag")?.textContent).toBe("挂机");
    expect(within(document.querySelector(".tl-rp-hub")! as HTMLElement).getByRole("img", { name: "浏览器 图标" })).toBeTruthy();
    const items = Array.from(document.querySelectorAll<HTMLElement>(".tl-rp-orbit-item"));
    expect(items.map((item) => [item.title, item.classList.contains("is-background") ? "background" : "big"])).toEqual([
      ["编辑器", "big"],
      ["浏览器", "big"],
      ["音乐", "background"],
    ]);
    // Three slots: the mark sits on the second (浏览器), in its colour.
    const mark = document.querySelector<HTMLElement>(".tl-rp-mark")!;
    expect(mark).toHaveClass("is-on");
    expect(mark.style.getPropertyValue("--a")).toBe("180.00deg");
    expect(mark.style.getPropertyValue("--tl-c")).toBe(`var(${colorProperty(day, "app:browser")}, var(--faint))`);
  });

  it("lights the bars the hand has passed and leaves the rest calm", () => {
    setup();
    settle();
    const lit = Array.from(document.querySelectorAll("rect.tl-rp-bar.is-lit")).map((bar) => Number(bar.getAttribute("data-cell")));
    // 10:48 is in cell 43: 36..43 are lit.
    expect(lit).toEqual([36, 37, 38, 39, 40, 41, 42, 43]);
    expect(document.querySelectorAll("rect.tl-rp-bar.is-idle")).toHaveLength(2);
    expect(handDeg()).toBeCloseTo((10.8 / 24) * 360, 2);
    // The hand is TowerHand's dial cut at the dial's size (TowerHand.test.tsx checks that cut against the mock),
    // with the head in its own metal.
    const drawn = document.querySelector(".tl-rp-hand .tl-hand")!;
    const dialCut = render(
      <TowerHand size={DIAL_UNITS} reach={HAND_REACH} root={HAND_ROOT} head={HAND_HEAD} stem={HAND_STEM} cut="dial" />,
      { container: document.createElement("div") },
    ).container.querySelector(".tl-hand")!;
    const shapes = (svg: Element) =>
      Array.from(svg.querySelectorAll(".tl-hand-metal path, .tl-hand-metal rect, mask path")).map((node) => node.outerHTML);
    expect(shapes(drawn)).toEqual(shapes(dialCut));
    const headFill = /^url\(#(.+)\)$/.exec(drawn.querySelector(".tl-hand-metal > g")?.getAttribute("fill") ?? "")?.[1];
    expect(headFill).toMatch(/-head-metal$/);
    expect(drawn.querySelector(`linearGradient[id="${headFill}"]`)).toBeTruthy();
  });

  it("says 这一天没有记录 on a day without any record, as the main view does, before collection or after", () => {
    for (const status of ["collected", "before_collection"] as const) {
      setup({ day: timelineFixture({ status, empty: true }) });
      settle();
      expect(document.querySelector(".tl-rp-hub-name")?.textContent).toBe("这一天没有记录");
      expect(document.querySelector(".tl-rp-s-focus .tl-rp-swap-now")?.textContent).toBe("这一天没有记录");
      expect(screenText()).not.toContain("逐段记录");
      cleanup();
    }
  });

  it("keeps 这一天还没有逐段记录 for a day with records before per-segment collection", () => {
    setup({ day: timelineFixture({ status: "before_collection" }) });
    settle();
    expect(document.querySelector(".tl-rp-hub-name")?.textContent).toBe("这一天还没有逐段记录");
    expect(document.querySelector(".tl-rp-s-focus .tl-rp-swap-now")?.textContent).toBe("这一天还没有逐段记录");
  });

  it("follows the duration format", () => {
    render(<TimelineReplay day={timelineFixture()} durationFormat="hours_minutes" initialT={at(10, 48)} onClose={vi.fn()} />);
    settle();
    expect(document.querySelector(".tl-rp-s-main")?.textContent).toBe("截至这一刻专注1小时48分钟");
  });
});

describe("TimelineReplay playback", () => {
  it("plays and pauses with the key and with Space", () => {
    setup();
    settle();
    expect(play()).toHaveTextContent("播放");
    fireEvent.click(play());
    expect(play()).toHaveAttribute("aria-pressed", "true");
    run(1000);
    // An hour a second by default.
    expect(clock()).toMatch(/^11:4\d:\d\d$/);
    fireEvent.keyDown(document.body, { key: " " });
    expect(play()).toHaveAttribute("aria-pressed", "false");
    settle();
    const stopped = clock();
    run(2000);
    expect(clock()).toBe(stopped);
    fireEvent.keyDown(document.body, { key: " " });
    expect(play()).toHaveAttribute("aria-pressed", "true");
    expect(screenText()).toContain("播放中");
  });

  it("gives the hand a layer of its own only while the engine turns it or the pointer holds it", async () => {
    // The dial hears the engine turn the hand through a MutationObserver: its records come in microtasks.
    const flow = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    setup();
    await flow(4000);
    expect(dial()).not.toHaveAttribute("data-moving");
    fireEvent.click(play());
    await flow(500);
    expect(dial()).toHaveAttribute("data-moving", "");
    fireEvent.click(play());
    await flow(4000);
    expect(dial()).not.toHaveAttribute("data-moving");
    // A key's step glides the hand over, and the layer goes once it has landed.
    fireEvent.keyDown(dial(), { key: "ArrowUp" });
    await flow(50);
    expect(dial()).toHaveAttribute("data-moving", "");
    await flow(4000);
    expect(dial()).not.toHaveAttribute("data-moving");
    const layered = allRules()
      .filter((rule) => rule.declarations["will-change"] === "transform" && rule.selectors.some((selector) => selector.includes(".tl-rp-hand")))
      .flatMap((rule) => rule.selectors);
    expect(layered.sort()).toEqual([".tl-rp-dial[data-drag] .tl-rp-hand", ".tl-rp-dial[data-moving] .tl-rp-hand"]);
  });

  it("plays at the speed picked", () => {
    setup({ t: at(9) });
    settle();
    fireEvent.click(screen.getByRole("button", { name: "10分钟/秒" }));
    expect(screen.getByRole("button", { name: "10分钟/秒" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(play());
    run(3000);
    expect(clock()).toMatch(/^09:(2[89]|30):\d\d$/);
  });

  it("fast-forwards through a stretch without a record and says so", () => {
    setup({ t: at(6) });
    settle();
    fireEvent.click(screen.getByRole("button", { name: "10分钟/秒" }));
    fireEvent.click(play());
    run(1000);
    // Eight times 10 minutes a second: the hand is past 07:00 (it follows the playhead a few frames behind).
    expect(clock()! > "07:00:00").toBe(true);
    expect(clock()! <= "07:20:00").toBe(true);
    expect(screenText()).toContain("快进 8×");
    expect(document.querySelector(".tl-rp-hub-tag")?.textContent).toBe("快进 8×");
  });

  it("eases to a stop at the end of a past day and plays from the start when played again", () => {
    setup({ t: at(23) });
    settle();
    fireEvent.click(play());
    run(3000);
    expect(play()).toHaveAttribute("aria-pressed", "false");
    settle();
    expect(clock()).toBe("24:00:00");
    // Played again at the end: back to the first record, then on.
    fireEvent.click(play());
    settle();
    expect(play()).toHaveAttribute("aria-pressed", "true");
    expect(clock()! >= "09:00:00").toBe(true);
    expect(clock()! < "12:00:00").toBe(true);
  });

  it("stops at 此刻 today", () => {
    setup({ day: timelineFixture({ generatedAt: at(12, 10) }), t: at(11, 50) });
    settle();
    fireEvent.click(play());
    run(3000);
    settle();
    expect(play()).toHaveAttribute("aria-pressed", "false");
    expect(clock()).toBe("12:10:00");
  });

  it("goes back to the day's first record with 从头开始", () => {
    setup();
    settle();
    fireEvent.click(screen.getByRole("button", { name: "从头开始" }));
    settle();
    expect(clock()).toBe("09:00:00");
    expect(play()).toHaveAttribute("aria-pressed", "false");
  });
});

describe("TimelineReplay seeking", () => {
  it("seeks where the outer band is clicked", () => {
    setup();
    settle();
    fireEvent.pointerDown(dial(), point(90));
    fireEvent.pointerUp(dial(), point(90));
    settle();
    expect(clock()).toBe("06:00:00");
    expect(document.querySelector(".tl-rp-swap-now")?.textContent).toBe("未开机 · 不记录");
  });

  it("ignores a press on the hub or the face", () => {
    setup();
    settle();
    fireEvent.pointerDown(dial(), point(90, 150));
    settle();
    expect(clock()).toBe("10:48:00");
  });

  it("drags the hand, and never across 00:00", () => {
    setup();
    settle();
    const hand = (10.8 / 24) * 360;
    fireEvent.pointerDown(dial(), point(hand, 200));
    fireEvent.pointerMove(dial(), point(180, 200));
    settle();
    expect(clock()).toBe("12:00:00");
    fireEvent.pointerMove(dial(), point(10, 200));
    settle();
    expect(clock()).toBe("00:40:00");
    // On over the top: the hand stops at 00:00 instead of jumping to the day's end.
    fireEvent.pointerMove(dial(), point(350, 200));
    settle();
    expect(clock()).toBe("00:00:00");
    fireEvent.pointerUp(dial(), point(350, 200));
  });

  it("steps a quarter hour with the arrows, a minute with Shift", () => {
    setup();
    settle();
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    settle();
    expect(clock()).toBe("11:03:00");
    fireEvent.keyDown(document.body, { key: "ArrowLeft", shiftKey: true });
    settle();
    expect(clock()).toBe("11:02:00");
    // Ctrl+arrows belong to the page (the date).
    fireEvent.keyDown(document.body, { key: "ArrowLeft", ctrlKey: true });
    settle();
    expect(clock()).toBe("11:02:00");
  });

  it("reads the bar under the pointer", () => {
    setup();
    settle();
    // Cell 42: 10:30–10:45, 浏览器 挂机.
    fireEvent.pointerMove(dial(), point(42.5 * 3.75, 275));
    const card = document.querySelector(".tl-rp-card")!;
    expect(card.querySelector("b")?.textContent).toBe("浏览器");
    expect(card.querySelector(".tl-rp-card-in > div > span")?.textContent).toBe("挂机10:00–11:001.0小时");
    fireEvent.pointerMove(dial(), point(46.5 * 3.75, 275));
    // 11:30–11:45 was the desktop: no bar, no card.
    expect(document.querySelector(".tl-rp-card")).toBeNull();
    fireEvent.pointerLeave(dial());
    expect(document.querySelector(".tl-rp-card")).toBeNull();
  });

  it("swells the bars under the pointer", () => {
    setup();
    settle();
    // 12:15–12:30, far enough from the hand (10:48) to be at rest.
    const bar = () => document.querySelector<SVGRectElement>('rect[data-cell="49"]')!;
    const rest = Number(bar().getAttribute("height"));
    expect(rest).toBeCloseTo(24, 0);
    fireEvent.pointerMove(dial(), point(49.5 * 3.75, 275));
    settle();
    expect(Number(bar().getAttribute("height"))).toBeGreaterThan(rest + 15);
    fireEvent.pointerLeave(dial());
    settle();
    expect(Number(bar().getAttribute("height"))).toBeCloseTo(rest, 1);
  });
});

describe("TimelineReplay orbit", () => {
  it("lets software that comes back later spring out by itself, not wait for an entrance long over", () => {
    setup();
    settle();
    const orbit = () =>
      Array.from(document.querySelectorAll<HTMLElement>(".tl-rp-orbit-item:not(.is-out)")).map((item) => [item.title, item.dataset.rv ?? null]);
    // At 10:48 编辑器, 浏览器 and 音乐 run: they were there when the page came in.
    expect(orbit()).toEqual([
      ["编辑器", "orbit"],
      ["浏览器", "orbit"],
      ["音乐", "orbit"],
    ]);
    // 08:55: only 编辑器.
    fireEvent.pointerDown(dial(), point((8 + 55 / 60) * 15));
    fireEvent.pointerUp(dial(), point((8 + 55 / 60) * 15));
    settle();
    expect(orbit()).toEqual([["编辑器", "orbit"]]);
    // Back at 10:48 浏览器 and 音乐 are newcomers.
    fireEvent.pointerDown(dial(), point(10.8 * 15));
    fireEvent.pointerUp(dial(), point(10.8 * 15));
    settle();
    expect(orbit()).toEqual([
      ["编辑器", "orbit"],
      ["浏览器", null],
      ["音乐", null],
    ]);
  });
});

describe("TimelineReplay returns", () => {
  it("returns with Esc and with 返回时间轴, saying where the hand is", () => {
    const onClose = vi.fn();
    setup({ onClose });
    settle();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledWith(at(10, 48));
    fireEvent.click(screen.getByRole("button", { name: "返回时间轴" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("leaves Esc to an open help bubble", () => {
    const onClose = vi.fn();
    setup({ onClose });
    settle();
    fireEvent.click(screen.getByRole("button", { name: "回放表盘怎么看" }));
    expect(screen.getByRole("dialog", { name: "回放表盘怎么看？" })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("TimelineReplay performance", () => {
  it("asks for no frame while paused with the pointer away", () => {
    setup();
    settle();
    expect(pending()).toBe(0);
    fireEvent.pointerMove(dial(), point(40.5 * 3.75, 275));
    expect(pending()).toBeGreaterThan(0);
    fireEvent.pointerLeave(dial());
    settle();
    expect(pending()).toBe(0);
    fireEvent.click(play());
    run(500);
    expect(pending()).toBeGreaterThan(0);
    fireEvent.click(play());
    settle();
    expect(pending()).toBe(0);
  });

  it("renders only when what the readout says changes, not every frame", () => {
    let renders = 0;
    setup({ t: at(9), onRender: () => (renders += 1) });
    settle();
    fireEvent.click(screen.getByRole("button", { name: "10分钟/秒" }));
    renders = 0;
    fireEvent.click(play());
    // Two seconds of playback is about 120 frames; the readout changes every 6 minutes of 专注 (0.1 小时).
    run(2000);
    expect(renders).toBeGreaterThan(1);
    expect(renders).toBeLessThan(12);
    fireEvent.click(play());
    settle();
    renders = 0;
    run(2000);
    expect(renders).toBe(0);
  });
});

describe("TimelineReplay words", () => {
  it("never shows a banned word, nor its help", () => {
    setup();
    settle();
    fireEvent.pointerMove(dial(), point(42.5 * 3.75, 275));
    fireEvent.click(screen.getByRole("button", { name: "回放表盘怎么看" }));
    const texts = [document.body.textContent ?? ""];
    fireEvent.pointerLeave(dial());
    fireEvent.click(play());
    run(500);
    texts.push(document.body.textContent ?? "");
    for (const text of texts) {
      for (const word of BANNED_WORDS) expect(text, word).not.toContain(word);
    }
  });

  it("is labelled for assistive technology", () => {
    setup();
    expect(screen.getByRole("region", { name: "回放表盘" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "回放读数" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "回放控制" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "回放速度" })).toBeTruthy();
    expect(dial().getAttribute("data-status")).toBe("idle");
  });

  it("is a slider over the day's minutes, valued where the readout says, stepped from the keyboard", () => {
    setup();
    settle();
    const slider = screen.getByRole("slider", { name: "回放时刻" });
    expect(slider).toBe(dial());
    expect(slider).toHaveAttribute("tabindex", "0");
    expect(slider).toHaveAttribute("aria-valuemin", "0");
    expect(slider).toHaveAttribute("aria-valuemax", String(24 * 60));
    expect(slider).toHaveAttribute("aria-valuenow", String(10 * 60 + 48));
    expect(slider).toHaveAttribute("aria-valuetext", "10:48:00 浏览器");
    fireEvent.keyDown(slider, { key: "ArrowUp" });
    settle();
    expect(slider).toHaveAttribute("aria-valuenow", String(11 * 60 + 3));
    fireEvent.keyDown(slider, { key: "ArrowDown", shiftKey: true });
    settle();
    expect(slider).toHaveAttribute("aria-valuenow", String(11 * 60 + 2));
    fireEvent.keyDown(slider, { key: "Home" });
    settle();
    expect(clock()).toBe("00:00:00");
    fireEvent.keyDown(slider, { key: "End" });
    settle();
    expect(clock()).toBe("24:00:00");
  });

  it("draws no focus ring round the whole page, only on its keys and its dial", () => {
    const own = (selector: string) =>
      allRules().filter((rule) => rule.atRules.length === 0 && rule.selectors.includes(selector)).map((rule) => rule.declarations);
    expect(own(".tl-replay:focus-visible")).toContainEqual(expect.objectContaining({ "box-shadow": "none" }));
    expect(own(".tl-rp-dial:focus-visible")).toContainEqual(expect.objectContaining({ "border-radius": "50%" }));
    expect(own(".tl-rp-dial:focus-visible").some((rule) => rule["box-shadow"] === "none")).toBe(false);
  });
});

describe("TimelineReplay hooks for a transition", () => {
  it("marks the panel, the glass, the dial, the ring, the core and the side panels", () => {
    setup();
    settle();
    const parts = Array.from(document.querySelectorAll("[data-replay-part]")).map((node) => node.getAttribute("data-replay-part"));
    expect(parts).toEqual(["panel", "glass", "back", "help", "dial", "readout", "transport"]);
    expect(document.querySelector('[data-replay-part="dial"] > [data-replay-dial]')).not.toBeNull();
    expect(document.querySelectorAll("[data-replay-ring] rect[data-cell]")).toHaveLength(12);
    const core = new Set(Array.from(document.querySelectorAll("[data-replay-core]")).map((node) => node.getAttribute("data-replay-core")));
    expect([...core].sort()).toEqual(["hand", "hub", "mark", "orbit"]);
    expect(document.querySelectorAll("[data-replay-scale]").length).toBeGreaterThan(0);
    // The ring itself never takes part in the entrance: it is what a transition lands on.
    expect(document.querySelector("[data-replay-ring]")?.closest("[data-rv]")).toBeNull();
    expect(ringInViewport(dial().getBoundingClientRect())).toEqual({ cx: 360, cy: 360, rInner: 263, rOuter: 289 });
  });

  it("holds everything but the ring back while hidden, the hand at 00, then lets the entrance in", () => {
    const day = timelineFixture();
    const view = render(<TimelineReplay day={day} durationFormat="decimal_hours" initialT={at(10, 48)} onClose={vi.fn()} reveal="hidden" />);
    settle();
    expect(document.querySelector(".tl-replay")).toHaveAttribute("data-reveal", "hidden");
    expect(handDeg()).toBe(0);
    view.rerender(<TimelineReplay day={day} durationFormat="decimal_hours" initialT={at(10, 48)} onClose={vi.fn()} reveal="in" />);
    settle();
    expect(document.querySelector(".tl-replay")).toHaveAttribute("data-reveal", "in");
    expect(handDeg()).toBeCloseTo((10.8 / 24) * 360, 2);
  });

  it("holds the hand's swing at a frozen point of the entrance", () => {
    render(<TimelineReplay day={timelineFixture()} durationFormat="decimal_hours" initialT={at(12)} onClose={vi.fn()} revealAt={0} />);
    settle();
    expect(handDeg()).toBe(0);
    cleanup();
    render(<TimelineReplay day={timelineFixture()} durationFormat="decimal_hours" initialT={at(12)} onClose={vi.fn()} revealAt={1} />);
    settle();
    expect(handDeg()).toBeCloseTo(180, 3);
  });

  it("plays no entrance when simply shown, nor later when it turns to in", () => {
    const animate = vi.fn(() => ({ cancel: vi.fn(), pause: vi.fn(), currentTime: 0 }));
    (Element.prototype as unknown as { animate: unknown }).animate = animate;
    try {
      const day = timelineFixture();
      const view = render(<TimelineReplay day={day} durationFormat="decimal_hours" initialT={at(12)} onClose={vi.fn()} reveal="shown" />);
      expect(document.querySelector(".tl-replay")).toHaveAttribute("data-reveal", "shown");
      expect(handDeg()).toBeCloseTo(180, 3);
      const entrance = () => animate.mock.contexts.filter((node) => (node as Element).hasAttribute("data-rv")).length;
      expect(entrance()).toBe(0);
      view.rerender(<TimelineReplay day={day} durationFormat="decimal_hours" initialT={at(12)} onClose={vi.fn()} reveal="in" />);
      expect(entrance()).toBe(0);
      expect(handDeg()).toBeCloseTo(180, 3);
    } finally {
      delete (Element.prototype as unknown as { animate?: unknown }).animate;
    }
  });

  it("puts the hand in place at once under 减少动画", () => {
    document.documentElement.dataset.motion = "reduced";
    setup({ t: at(6) });
    expect(handDeg()).toBeCloseTo(90, 3);
    fireEvent.pointerDown(dial(), point(180));
    fireEvent.pointerUp(dial(), point(180));
    run(20);
    expect(handDeg()).toBeCloseTo(180, 3);
  });
});
