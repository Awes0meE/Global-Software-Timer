import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TimelineSummary } from "../api";
import { timelineSummary } from "../../scripts/ui-preview/mock-timeline";

const mockInvoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));

import { TimelinePage } from "../components/TimelinePage";
import { MORPH_MS, morphHold } from "../timeline/morph";

// The preview's synthetic day (not real usage records), read at a fixed instant. jsdom lays nothing out and draws
// nothing, so the band, the dial and the canvas are given the 1440×900 preview's boxes and a 2D context that
// records nothing, and Element.animate hands out animations that only remember whether they were cancelled.
const NOW = new Date(2026, 10, 28, 22, 1, 30);
const TODAY = "2026-11-28";
const HIDDEN = new Set(["onedrive", "snipaste"]);

const BOXES: [string, [number, number, number, number]][] = [
  [".tl-track-band :is(.tl-pill, .tl-tile)", [472, 310, 44, 32]],
  [".tl-track-band", [466, 304, 924, 52]],
  ["[data-replay-dial]", [294, 108, 728, 728]],
  ['[data-replay-part="panel"]', [272, 68, 772, 808]],
];

interface FakeAnimation {
  target: Element;
  cancelled: boolean;
  paused: boolean;
  currentTime: number | null;
  duration: number;
}

let animations: FakeAnimation[] = [];

function stubPage() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const box = BOXES.find(([selector]) => this.matches(selector))?.[1] ?? [0, 0, 0, 0];
    const [x, y, width, height] = box;
    return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height, toJSON: () => ({}) } as DOMRect;
  });
  const context = new Proxy(
    {},
    {
      get: (_target, name) =>
        name === "createImageData" ? (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }) : () => undefined,
      set: () => true,
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => context) as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(() => "data:image/png;base64,");
  animations = [];
  (Element.prototype as unknown as { animate: unknown }).animate = function (this: Element, _frames: unknown, options?: KeyframeAnimationOptions | number) {
    const record: FakeAnimation = {
      target: this,
      cancelled: false,
      paused: false,
      currentTime: null,
      duration: typeof options === "number" ? options : Number(options?.duration ?? 0),
    };
    animations.push(record);
    return {
      cancel: () => {
        record.cancelled = true;
      },
      pause: () => {
        record.paused = true;
      },
      play: () => undefined,
      finish: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      finished: new Promise(() => undefined),
      get currentTime() {
        return record.currentTime;
      },
      set currentTime(value: number | null) {
        record.currentTime = value;
      },
    };
  };
}

async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function renderPage() {
  const slot = document.createElement("div");
  document.body.append(slot);
  render(<TimelinePage date={null} today={TODAY} headerSlot={slot} />);
  return slot;
}

const page = () => document.getElementById("timeline-content")!;
const view = (name: string) => document.querySelector(`.tl-stack > .tl-view-${name}`);
const replay = () => document.querySelector(".tl-replay");
const live = (selector: string) => animations.filter((item) => !item.cancelled && item.target.matches(selector));
/** The running fades of a transition (the 回放 page's own entrance runs beside them). */
const fades = (selector: string, direction: "open" | "close") => live(selector).filter((item) => item.duration === MORPH_MS[direction]);

beforeEach(() => {
  vi.useFakeTimers({
    now: NOW,
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame", "performance", "Date"],
  });
  mockInvoke.mockReset();
  mockInvoke.mockImplementation((command: string, args: { date: string; includeHidden: boolean }) => {
    if (command !== "get_timeline_summary") return Promise.reject(new Error(`unexpected ${command}`));
    return Promise.resolve<TimelineSummary>(timelineSummary(args.date, args.includeHidden, HIDDEN, { empty: false, stress: false }));
  });
  stubPage();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  morphHold.current = null;
  delete (Element.prototype as unknown as { animate?: unknown }).animate;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the train into 回放 and back", () => {
  it("opens through the train: both views inert, the ring taken, the slam, the landing, the keyboard on 回放", async () => {
    const slot = renderPage();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "回放" }));
    await flush();
    expect(page()).toHaveAttribute("data-stage", "opening");
    expect(page()).toHaveAttribute("data-morph-dir", "open");
    expect(page()).toHaveAttribute("data-morph-ring", "taken");
    expect(view("track")).toHaveAttribute("inert");
    expect(view("replay")).toHaveAttribute("inert");
    expect(slot.querySelector(".tl-zoom-keys")).toHaveAttribute("inert");
    expect(document.querySelectorAll(".tl-morph canvas")).toHaveLength(1);
    // The 回放 page waits unseen round the ring; its panel's glass comes up early.
    expect(replay()).toHaveAttribute("data-reveal", "hidden");
    // The pages fade on the train's clock: the main view's panels and the zoom keys.
    expect(live(".tl-view-track > *").length).toBe(3);
    expect(live(".tl-zoom-keys")).toHaveLength(1);
    expect(live(".tl-view-track > *")[0].duration).toBe(MORPH_MS.open);

    await flush(700);
    expect(document.querySelector<HTMLElement>('[data-replay-part="glass"]')?.style.getPropertyValue("opacity")).toBe("1");
    await flush(770);
    expect(page()).toHaveAttribute("data-morph", "drop");
    await flush(100);
    // The slam: the dial's own ring, the entrance, the thud.
    expect(page()).toHaveAttribute("data-morph", "reveal");
    expect(page()).not.toHaveAttribute("data-morph-ring");
    expect(replay()).toHaveAttribute("data-reveal", "in");
    expect(live("[data-replay-dial]")).toHaveLength(1);
    expect(document.querySelectorAll("filter")).toHaveLength(1);
    expect(document.querySelector<HTMLElement>('[data-replay-part="panel"]')?.style.filter).toMatch(/^url\("?#tl-morph-wave-\d+"?\)$/);

    await flush(700);
    expect(page()).toHaveAttribute("data-stage", "replay");
    expect(view("track")).toBeNull();
    expect(view("replay")).not.toHaveAttribute("inert");
    expect(document.querySelector(".tl-morph")).toBeNull();
    expect(document.querySelectorAll("filter")).toHaveLength(0);
    expect(document.activeElement).toBe(replay());
  });

  it("jumps to the end with Esc, and when the window changes size", async () => {
    renderPage();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "回放" }));
    await flush(300);
    fireEvent.keyDown(document.body, { key: "Escape" });
    await flush();
    // Esc ends the way; it does not also leave 回放.
    expect(page()).toHaveAttribute("data-stage", "replay");
    expect(document.querySelector(".tl-morph")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "返回时间轴" }));
    await flush(500);
    expect(page()).toHaveAttribute("data-stage", "closing");
    expect(page()).toHaveAttribute("data-morph-dir", "close");
    window.dispatchEvent(new Event("resize"));
    await flush();
    expect(page()).toHaveAttribute("data-stage", "track");
    expect(page()).not.toHaveAttribute("data-morph-dir");
    expect(document.querySelector(".tl-morph")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "回放" }));
  });

  it("closes in order: the dial's core first, then its ground, the main view back over the run", async () => {
    renderPage();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "回放" }));
    await flush();
    await flush(MORPH_MS.open + 100);
    fireEvent.click(screen.getByRole("button", { name: "返回时间轴" }));
    await flush();
    expect(page()).toHaveAttribute("data-morph-ring", "taken");
    expect(fades(".tl-view-replay [data-replay-core]", "close").length).toBeGreaterThanOrEqual(3);
    expect(fades('.tl-view-replay [data-replay-part]:not([data-replay-part="panel"])', "close")).toHaveLength(6);
    expect(fades(".tl-view-track > *", "close")).toHaveLength(3);
    // Until its fade begins the main view is not seen (TimelineMorph.css), and its keys stay out of reach.
    expect(view("track")).toHaveAttribute("inert");
    await flush(MORPH_MS.close + 100);
    expect(page()).toHaveAttribute("data-stage", "track");
    expect(view("replay")).toBeNull();
  });

  it("leaves no canvas, filter, inline style or running fade behind after 20 rounds", async () => {
    const slot = renderPage();
    await flush();
    const band = document.querySelector(".tl-track-band");
    const bandStyle = band?.getAttribute("style") ?? null;
    for (let round = 0; round < 20; round += 1) {
      fireEvent.click(screen.getByRole("button", { name: "回放" }));
      await flush();
      await flush(MORPH_MS.open + 100);
      expect(page()).toHaveAttribute("data-stage", "replay");
      fireEvent.click(screen.getByRole("button", { name: "返回时间轴" }));
      await flush();
      await flush(MORPH_MS.close + 100);
      expect(page()).toHaveAttribute("data-stage", "track");
    }
    expect(document.querySelectorAll("canvas, filter, svg.tl-morph-wave, .tl-morph")).toHaveLength(0);
    for (const name of ["data-morph-dir", "data-morph", "data-morph-ring"]) expect(page()).not.toHaveAttribute(name);
    const kept = document.querySelector(".tl-track-band");
    expect(kept?.getAttribute("style") ?? null).toBe(bandStyle);
    expect(kept).not.toHaveAttribute("data-morph-pills");
    for (const node of document.querySelectorAll<HTMLElement>(".tl-view-track > *, .tl-track-band :is(.tl-pill, .tl-tile)")) {
      expect(node.style.opacity).toBe("");
      expect(node.style.filter).toBe("");
    }
    expect(slot.querySelector(".tl-zoom-keys")?.getAttribute("style") ?? null).toBeNull();
    expect(live(".tl-view-track > *, .tl-zoom-keys, [data-replay-dial]")).toEqual([]);
  }, 60_000);

  it("holds a frame for the preview (morphHold): drawn once, the fades paused there, deaf to Esc", async () => {
    renderPage();
    await flush();
    morphHold.current = { direction: "open", p: 0.8 };
    fireEvent.click(screen.getByRole("button", { name: "回放" }));
    await flush(5000);
    fireEvent.keyDown(document.body, { key: "Escape" });
    await flush(100);
    expect(page()).toHaveAttribute("data-stage", "opening");
    expect(page()).toHaveAttribute("data-morph", "reveal");
    expect(document.querySelectorAll(".tl-morph canvas")).toHaveLength(1);
    const fades = live(".tl-view-track > *");
    expect(fades.length).toBe(3);
    for (const fade of fades) {
      expect(fade.paused).toBe(true);
      expect(fade.currentTime).toBeCloseTo(0.8 * MORPH_MS.open);
    }
    // The entrance and the thud are held at the same instant.
    expect(replay()).toHaveAttribute("data-reveal", "in");
    expect(live("[data-replay-dial]")[0]?.paused).toBe(true);
  });

  it("mounts no train under 减少动画", async () => {
    document.documentElement.dataset.motion = "reduced";
    try {
      renderPage();
      await flush();
      fireEvent.click(screen.getByRole("button", { name: "回放" }));
      await flush();
      expect(document.querySelector(".tl-morph")).toBeNull();
      expect(page()).not.toHaveAttribute("data-morph-dir");
      expect(live(".tl-view-track > *")[0]?.duration).toBe(250);
      // The dissolve brings the 回放 page in as a whole: no entrance of its own runs inside it.
      expect(replay()).toHaveAttribute("data-reveal", "shown");
      expect(live("[data-rv]:not([data-replay-part])")).toEqual([]);
      expect(live('[data-replay-part="glass"]').map((fade) => fade.duration)).toEqual([250]);
    } finally {
      delete document.documentElement.dataset.motion;
    }
  });
});
