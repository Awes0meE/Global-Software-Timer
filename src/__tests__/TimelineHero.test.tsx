import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import heroCss from "../components/TimelineHero.css?raw";
import { TimelineHero } from "../components/TimelineHero";
import { TowerHand } from "../components/TowerHand";
import type { TimelineDay } from "../timeline/model";
import { colorProperty } from "../timeline/palette";
import { parseRules } from "./support/css";
import { buildDay, h } from "./support/timelineDayBuilder";
import { at, BANNED_WORDS, timelineFixture } from "./support/timelineFixture";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setup(day: TimelineDay = timelineFixture(), onOpenReplay?: () => void) {
  return render(<TimelineHero day={day} durationFormat="decimal_hours" onOpenReplay={onOpenReplay} />);
}

/** Each reading as label, figure (value and unit, no spaces) and the line under it. */
const readings = () =>
  Array.from(document.querySelectorAll(".tl-hero-reading")).map((cell) => ({
    label: cell.querySelector(".tl-hero-label")?.textContent,
    value: cell.querySelector(".tl-hero-value")?.textContent,
    note: cell.querySelector(".tl-hero-note")?.textContent ?? "",
  }));

const key = () => screen.getByRole("button", { name: "回放" });

/** The ring's arcs: where each starts and ends, in degrees from 00:00 at the top, clockwise. */
function arcs() {
  const angle = (x: number, y: number) => ((Math.atan2(x - 48, 48 - y) * 180) / Math.PI + 360) % 360;
  return Array.from(document.querySelectorAll<SVGPathElement>(".tl-key-arc")).map((path) => {
    const numbers = (path.getAttribute("d") ?? "").match(/-?[\d.]+/g)!.map(Number);
    const [x0, y0] = numbers.slice(0, 2);
    const [x1, y1] = numbers.slice(-2);
    return { from: angle(x0, y0), to: angle(x1, y1), idle: path.classList.contains("is-idle"), style: path.getAttribute("style") };
  });
}

describe("TimelineHero readings", () => {
  it("reads the whole day: 最长连续专注 with whose stretch it was, 专注软件, 挂机, 切换", () => {
    setup();
    expect(readings()).toEqual([
      // 编辑器 09:00–10:00 and 浏览器 10:00–11:00 are as long; the earlier one is the longest.
      { label: "最长连续专注", value: "1.0小时", note: "编编辑器09:00–10:00" },
      { label: "专注软件", value: "3个", note: "" },
      { label: "挂机", value: "0.5小时", note: "" },
      // Five rows start with focus_changed; tracker_started and activity_changed are not switches.
      { label: "切换", value: "5次", note: "" },
    ]);
    expect(screen.getByRole("img", { name: "编辑器 图标" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "当日概况" })).toBeTruthy();
  });

  it("does not follow the playhead or the 视窗: today reads up to 此刻", () => {
    setup(timelineFixture({ generatedAt: at(12, 30), date: "2026-11-27" }));
    expect(readings().map((reading) => reading.value)).toEqual(["1.0小时", "3个", "0.5小时", "5次"]);
  });

  it("shows a dash and zeros on a day with nothing recorded", () => {
    setup(timelineFixture({ empty: true }));
    expect(readings()).toEqual([
      { label: "最长连续专注", value: "—", note: "" },
      { label: "专注软件", value: "0个", note: "" },
      { label: "挂机", value: "0.0小时", note: "" },
      { label: "切换", value: "0次", note: "" },
    ]);
    expect(arcs()).toEqual([]);
    expect(document.querySelector(".tl-key-orbit")).not.toBeNull();
  });

  it("only says what ran before per-segment collection", () => {
    setup(timelineFixture({ status: "before_collection" }));
    expect(readings()).toEqual([{ label: "运行", value: "4个", note: "" }]);
    expect(arcs()).toEqual([]);
  });

  it("follows the duration format", () => {
    render(<TimelineHero day={timelineFixture()} durationFormat="hours_minutes" />);
    expect(readings().map((reading) => reading.value)).toEqual(["1小时", "3个", "30分钟", "5次"]);
  });

  it("uses no banned word", () => {
    setup();
    const text = document.body.textContent ?? "";
    for (const word of BANNED_WORDS) expect(text).not.toContain(word);
  });
});

describe("TimelineHero 回放 key", () => {
  it("is shown but unavailable without onOpenReplay", () => {
    setup();
    expect(key().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(key());
  });

  it("opens the replay when given onOpenReplay", () => {
    const onOpenReplay = vi.fn();
    setup(timelineFixture(), onOpenReplay);
    expect(key().getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(key());
    expect(onOpenReplay).toHaveBeenCalledTimes(1);
  });

  it("draws one arc per stretch of 专注, 00:00 at the top and clockwise, in the day palette's colours", () => {
    const day = buildDay({
      segments: [
        { start: h(6), end: h(12), key: "app:a", reason: "tracker_started" },
        { start: h(18), end: h(20), key: "app:b", active: false, reason: "tracker_started" },
      ],
    });
    setup(day);
    const drawn = arcs();
    expect(drawn).toHaveLength(2);
    // A gap of 1.05° at each end, between neighbours.
    expect(drawn[0].from).toBeCloseTo(91.05, 1);
    expect(drawn[0].to).toBeCloseTo(178.95, 1);
    expect(drawn[0].idle).toBe(false);
    expect(drawn[1].from).toBeCloseTo(271.05, 1);
    expect(drawn[1].to).toBeCloseTo(298.95, 1);
    expect(drawn[1].idle).toBe(true);
    expect(drawn[0].style).toContain(`var(${colorProperty(day, "app:a")}, var(--tl-hero-neutral))`);
    expect(drawn[1].style).toContain(`var(${colorProperty(day, "app:b")}, var(--tl-hero-neutral))`);
    // The glow draws the same arcs once more.
    expect(document.querySelectorAll(".tl-key-arc-glow")).toHaveLength(2);
  });

  it("points the hand at 此刻: the day's end on a past day, the read's instant today", () => {
    setup(buildDay({}));
    expect(document.querySelector<HTMLElement>(".tl-key-tower-hand")?.style.getPropertyValue("--now")).toBe("360.00deg");
    cleanup();
    setup(buildDay({ generatedAt: h(18) }));
    expect(document.querySelector<HTMLElement>(".tl-key-tower-hand")?.style.getPropertyValue("--now")).toBe("270.00deg");
  });
});

describe("TimelineHero motion (TimelineHero.css)", () => {
  const { rules } = parseRules(heroCss);
  const REDUCED = ["@media (prefers-reduced-motion: reduce)", ':root[data-motion="reduced"] '];
  const HAND_HOVER = '.tl-key:not([aria-disabled="true"]):hover .tl-key-tower-hand';

  it("moves only for an available key", () => {
    const moving = rules.filter((rule) => rule.selectors.some((selector) => /:hover|:active/.test(selector)));
    expect(moving.length).toBeGreaterThan(0);
    for (const rule of moving) {
      for (const selector of rule.selectors) expect(selector).toContain(':not([aria-disabled="true"])');
    }
  });

  it("keeps the global focus ring on the key's edge and adds the accent outline 6px out, as the mock", () => {
    const focus = rules.find((rule) => rule.atRules.length === 0 && rule.selector === ".tl-key:focus-visible")?.declarations;
    expect(focus).toEqual({ outline: "2px solid var(--accent)", "outline-offset": "6px" });
  });

  it("sweeps the hand once round under the pointer, in --motion-scale time, and never turns the ring", () => {
    const sweep = rules.find((rule) => rule.atRules.length === 0 && rule.selector === HAND_HOVER);
    expect(sweep?.declarations.transform).toBe("rotate(calc(var(--now) + 360deg))");
    expect(sweep?.declarations.transition).toContain("var(--motion-scale)");
    const turning = rules.filter((rule) => rule.selectors.some((selector) => /tl-key-(ring|arc|orbit|glow)\b/.test(selector)) && rule.declarations.transform);
    expect(turning).toEqual([]);
  });

  it("holds everything still under 减少动画 and the system setting, leaving a short dissolve of the glow", () => {
    const [media, root] = REDUCED;
    const inMedia = rules.filter((rule) => rule.atRules.includes(media));
    const underRoot = rules.filter((rule) => rule.atRules.length === 0 && rule.selectors.every((selector) => selector.startsWith(root)));
    for (const set of [inMedia, underRoot]) {
      const prefix = set === underRoot ? root : "";
      const find = (selector: string) => set.find((rule) => rule.selectors.includes(prefix + selector))?.declarations;
      expect(find(HAND_HOVER)).toEqual({ transform: "rotate(var(--now))", transition: "none" });
      expect(find('.tl-key:not([aria-disabled="true"]):active')?.transform).toBe("none");
      expect(find('.tl-key:not([aria-disabled="true"]):hover .tl-key-glyph')?.transform).toBe("none");
      expect(find(".tl-key .tl-key-glow")?.["transition-duration"]).toBe("calc(120ms * var(--motion-scale))");
    }
  });
});

describe("TowerHand", () => {
  it("draws the pierced hand pointing up from the hub, sized by its props", () => {
    const { container } = render(<TowerHand size={96} reach={30} head={0.76} boss />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("viewBox")).toBe("0 0 96 96");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    // The head sits with the spade's point `reach` above the hub.
    const head = container.querySelector(".tl-hand-metal > g")!;
    expect(head.getAttribute("transform")).toBe("translate(48 18) scale(0.76)");
    // The stem comes out of the hub itself.
    expect(container.querySelector(".tl-hand-metal > path")?.getAttribute("d")).toMatch(/^M46\.48 48L/);
    // Leaf windows and the boss's eye are cut by the mask the metal uses.
    const mask = container.querySelector("mask")!;
    expect(container.querySelector(".tl-hand-metal")?.getAttribute("mask")).toBe(`url(#${mask.id})`);
    expect(mask.querySelectorAll("path")).toHaveLength(2);
    expect(mask.querySelectorAll("circle")).toHaveLength(1);
  });

  it("starts the stem at `root` and leaves out the boss by default, with unique ids per hand", () => {
    const { container } = render(
      <>
        <TowerHand size={720} reach={300} head={2} root={80} />
        <TowerHand size={720} reach={300} head={2} root={80} />
      </>,
    );
    const [first, second] = Array.from(container.querySelectorAll("svg"));
    expect(first.querySelector(".tl-hand-metal > path")?.getAttribute("d")).toMatch(/^M356 280L/);
    expect(first.querySelectorAll(".tl-hand-metal circle")).toHaveLength(0);
    expect(first.querySelector("mask")?.id).not.toBe(second.querySelector("mask")?.id);
  });
});
