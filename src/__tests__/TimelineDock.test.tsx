import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TimelineDock } from "../components/TimelineDock";
import dockCss from "../components/TimelineDock.css?raw";
import { parseRules } from "./support/css";
import { at, timelineFixture } from "./support/timelineFixture";

const originalMatchMedia = window.matchMedia;

afterEach(() => {
  cleanup();
  window.matchMedia = originalMatchMedia;
  vi.restoreAllMocks();
  delete document.documentElement.dataset.motion;
  delete document.documentElement.dataset.speed;
  delete (Element.prototype as Partial<Element>).animate;
});

const items = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLElement>(".tl-dock-item")).map((item) => ({
    name: item.querySelector('[role="img"]')?.getAttribute("aria-label")?.replace(/ 图标$/, ""),
    tier: ["is-focus", "is-window", "is-background", "is-running"].find((name) => item.classList.contains(name)),
    idle: item.classList.contains("is-idle"),
  }));
const lines = (container: HTMLElement) => [
  container.querySelector(".tl-dock-name")?.textContent,
  container.querySelector(".tl-dock-meta")?.textContent,
];

function mockAnimate() {
  const animate = vi.fn(function (this: Element) {
    return { cancel: vi.fn(), finish: vi.fn(), addEventListener: vi.fn(), playState: "running" };
  });
  (Element.prototype as unknown as { animate: unknown }).animate = animate;
  return animate;
}

describe("TimelineDock tiers and order", () => {
  it("puts the focused software first at 40px, then windows at 28px, then the background at 22px", () => {
    const { container } = render(<TimelineDock day={timelineFixture()} t={at(10, 15)} />);
    expect(items(container)).toEqual([
      { name: "浏览器", tier: "is-focus", idle: false },
      { name: "编辑器", tier: "is-window", idle: false },
      { name: "音乐", tier: "is-background", idle: false },
    ]);
    expect(lines(container)).toEqual(["浏览器", "本段 10:00:00–11:00:00 · 运行 3 个 · 窗口 2 个"]);
  });

  it("orders each tier by the day's 专注", () => {
    // 11:45: the desktop has the focus; 聊天 runs without a window until 12:00.
    const { container } = render(<TimelineDock day={timelineFixture()} t={at(11, 45)} />);
    expect(items(container)).toEqual([
      { name: "编辑器", tier: "is-window", idle: false },
      { name: "浏览器", tier: "is-window", idle: false },
      { name: "聊天", tier: "is-background", idle: false },
      { name: "音乐", tier: "is-background", idle: false },
    ]);
    expect(lines(container)).toEqual(["桌面或未识别软件", "本段 11:30:00–12:00:00"]);
  });

  it("marks the focused software in 挂机 and reads 挂机 · name", () => {
    const { container } = render(<TimelineDock day={timelineFixture()} t={at(10, 45)} />);
    expect(items(container)[0]).toEqual({ name: "浏览器", tier: "is-focus", idle: true });
    expect(lines(container)).toEqual(["挂机 · 浏览器", "本段 10:00:00–11:00:00"]);
  });

  it("gives the focus tier its identity colour, and nothing a single-side bar", () => {
    const { container } = render(<TimelineDock day={timelineFixture()} t={at(10, 15)} />);
    const focus = container.querySelector<HTMLElement>(".tl-dock-item.is-focus")!;
    // 浏览器 is the day's second by 专注.
    expect(focus.style.getPropertyValue("--tl-dock-color")).toBe("var(--mix-2)");
    const music = container.querySelector<HTMLElement>(".tl-dock-item.is-background")!;
    expect(music.style.getPropertyValue("--tl-dock-color")).toBe("var(--faint)");
  });

  it("shows at most 9 icons and +N for the rest", () => {
    const { container } = render(<TimelineDock day={timelineFixture({ extra: 12 })} t={at(10, 15)} />);
    expect(container.querySelectorAll(".tl-dock-item")).toHaveLength(9);
    expect(container.querySelector(".tl-dock-more")).toHaveTextContent("+6");
    expect(lines(container)[1]).toBe("本段 10:00:00–11:00:00 · 运行 15 个 · 窗口 2 个");
  });

  it("has no +N when everything fits", () => {
    const { container } = render(<TimelineDock day={timelineFixture()} t={at(10, 15)} />);
    expect(container.querySelector(".tl-dock-more")).toBeNull();
  });

  it("dims every other software's icon under a spotlight", () => {
    const { container } = render(<TimelineDock day={timelineFixture()} t={at(10, 15)} spotlightKey="app:editor" />);
    const dimmed = Array.from(container.querySelectorAll(".tl-dock-item")).map((item) =>
      item.classList.contains("is-dimmed"),
    );
    expect(dimmed).toEqual([true, false, true]);
  });
});

describe("TimelineDock readouts", () => {
  it("reads a blank's explanation and its range", () => {
    const { container } = render(<TimelineDock day={timelineFixture()} t={at(8, 55)} />);
    expect(lines(container)).toEqual(["未开机 · 不记录", "00:00:00–09:00:00"]);
    expect(items(container)).toEqual([{ name: "编辑器", tier: "is-window", idle: false }]);
  });

  it("reads the future on today, with no icons", () => {
    const day = timelineFixture({ generatedAt: at(12, 30) });
    const { container } = render(<TimelineDock day={day} t={at(13)} />);
    expect(lines(container)).toEqual(["还没到这个时刻", "—"]);
    expect(container.querySelectorAll(".tl-dock-item")).toHaveLength(0);
  });

  it("does not tell windows from the background before per-segment collection", () => {
    const { container } = render(<TimelineDock day={timelineFixture({ status: "before_collection" })} t={at(10, 15)} />);
    expect(lines(container)).toEqual(["这一天还没有逐段记录", "运行 3 个"]);
    expect(items(container).map((item) => item.tier)).toEqual(["is-running", "is-running", "is-running"]);
  });

  it("reads where per-segment collection starts on its first day, before that instant", () => {
    const day = timelineFixture({ status: "collection_started", collectionStartedAt: at(10) });
    const { container, rerender } = render(<TimelineDock day={day} t={at(9, 45)} />);
    expect(lines(container)).toEqual(["逐段记录从 10:00 开始", "运行 3 个"]);
    expect(items(container).map((item) => item.tier)).toEqual(["is-running", "is-running", "is-running"]);
    rerender(<TimelineDock day={day} t={at(10, 15)} />);
    expect(lines(container)).toEqual(["浏览器", "本段 10:00:00–11:00:00 · 运行 3 个 · 窗口 2 个"]);
  });
});

describe("TimelineDock type and size", () => {
  it("sets the clocks and counts of the readout in GST Num, not the words or the name", () => {
    const { container } = render(<TimelineDock day={timelineFixture()} t={at(10, 15)} />);
    expect(container.querySelector(".tl-dock-name")).not.toHaveClass("num");
    const meta = container.querySelector(".tl-dock-meta")!;
    expect(meta).not.toHaveClass("num");
    expect(Array.from(meta.querySelectorAll(".num")).map((part) => part.textContent)).toEqual([
      "10:00:00–11:00:00",
      "3",
      "2",
    ]);
  });

  const rule = (selector: string) => parseRules(dockCss).rules.find((item) => item.selectors.includes(selector));

  it("has a fixed size, so icons coming and going never move the card", () => {
    const card = rule(".tl-dock")!.declarations;
    expect(card["--tl-dock-w"]).toBe("376px");
    expect(card.width).toBe("var(--tl-dock-w)");
    expect(card.height).toBe("84px");
    const { container } = render(<TimelineDock day={timelineFixture()} t={at(10, 15)} />);
    expect(container.querySelector<HTMLElement>(".tl-dock")!.getAttribute("style")).toBeNull();
  });

  it("dims and undims under a spotlight over 180ms, apart from the tiers' 280ms", () => {
    expect(rule(".tl-dock-item")!.declarations.transition).toBe("opacity calc(180ms * var(--motion-scale)) var(--ease)");
    expect(rule(".tl-dock-item.is-dimmed")!.declarations).toEqual({ opacity: "0.25" });
  });
});

describe("TimelineDock motion", () => {
  it("pops new icons in over 300ms and fades leaving ones out over 220ms, both × 动画速度", () => {
    const animate = mockAnimate();
    document.documentElement.dataset.speed = "slow";
    const day = timelineFixture();
    const { container, rerender } = render(<TimelineDock day={day} t={at(10, 15)} />);
    // The first icons are simply there.
    expect(animate).not.toHaveBeenCalled();

    rerender(<TimelineDock day={day} t={at(11, 45)} />); // 聊天 comes in
    const entered = animate.mock.calls.map((call) => (call as unknown[])[1] as KeyframeAnimationOptions);
    expect(entered).toContainEqual(expect.objectContaining({ duration: 450, easing: "cubic-bezier(0.2, 0.8, 0.2, 1.3)" }));

    animate.mockClear();
    rerender(<TimelineDock day={day} t={at(10, 15)} />); // 聊天 leaves
    const ghost = container.querySelector<HTMLElement>("[data-dock-ghost]");
    expect(ghost).not.toBeNull();
    expect(ghost).toHaveAttribute("aria-hidden", "true");
    const left = animate.mock.calls.map((call) => (call as unknown[])[1] as KeyframeAnimationOptions);
    expect(left).toContainEqual(expect.objectContaining({ duration: 330 }));
  });

  it("slides icons that change place or tier (FLIP) over 280ms", () => {
    const animate = mockAnimate();
    const day = timelineFixture();
    // jsdom has no layout: give each icon a place from its order and a size from its tier.
    vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("tl-dock-item") ? Array.from(this.parentElement!.children).indexOf(this) * 40 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("is-focus") ? 40 : this.classList.contains("is-window") ? 28 : 22;
    });
    const { rerender } = render(<TimelineDock day={day} t={at(10, 15)} />);
    rerender(<TimelineDock day={day} t={at(11, 10)} />); // 编辑器 takes the focus from 浏览器: both swap places
    const options = animate.mock.calls.map((call) => (call as unknown[])[1] as KeyframeAnimationOptions);
    expect(options.filter((option) => option.duration === 280).length).toBeGreaterThanOrEqual(2);
  });

  it("measures nothing while the playhead moves within the same icons and tiers", () => {
    const offsetLeft = vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockReturnValue(0);
    const day = timelineFixture();
    const { rerender } = render(<TimelineDock day={day} t={at(10, 15)} />);
    const reads = offsetLeft.mock.calls.length;
    rerender(<TimelineDock day={day} t={at(10, 20)} />);
    rerender(<TimelineDock day={day} t={at(10, 25)} />);
    expect(offsetLeft.mock.calls.length).toBe(reads);
    rerender(<TimelineDock day={day} t={at(11, 10)} />);
    expect(offsetLeft.mock.calls.length).toBeGreaterThan(reads);
  });

  it("slides +N without scaling its digits", () => {
    const animate = mockAnimate();
    const day = timelineFixture({ extra: 20 });
    // jsdom has no layout: widths by tier (+N by its number, so it changes width too), left by the ones before.
    const width = (node: Element) =>
      node.classList.contains("tl-dock-more")
        ? 10 + Number(node.textContent!.slice(1))
        : node.classList.contains("is-focus")
          ? 40
          : node.classList.contains("is-window")
            ? 28
            : 22;
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      return width(this);
    });
    vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
      const before = Array.from(this.parentElement?.children ?? []).slice(0, Array.from(this.parentElement?.children ?? []).indexOf(this));
      return before.reduce((sum, node) => sum + width(node) + 6, 0);
    });
    const { container, rerender } = render(<TimelineDock day={day} t={at(10, 15)} />);
    const more = container.querySelector(".tl-dock-more")!;
    rerender(<TimelineDock day={day} t={at(11, 45)} />); // the desktop: no 40px icon, +N moves left, +14 → +15
    const slides = animate.mock.contexts
      .map((context, index) => ({ context, keyframes: (animate.mock.calls[index] as unknown[])[0] as Keyframe[] }))
      .filter((call) => call.context === more);
    expect(slides).toHaveLength(1);
    expect(String(slides[0].keyframes[0].transform)).toMatch(/^translateX\([-\d.]+px\)$/);
  });

  it.each([
    ["减少动画 (data-motion)", () => (document.documentElement.dataset.motion = "reduced")],
    [
      "the system setting (prefers-reduced-motion)",
      () =>
        (window.matchMedia = vi.fn((query: string) => ({
          matches: query === "(prefers-reduced-motion: reduce)",
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        })) as unknown as typeof window.matchMedia),
    ],
  ])("under reduced motion by %s icons come, go and move without Element.animate", (_way, reduce) => {
    reduce();
    const animate = mockAnimate();
    const day = timelineFixture();
    const { container, rerender } = render(<TimelineDock day={day} t={at(10, 15)} />);
    rerender(<TimelineDock day={day} t={at(11, 45)} />);
    rerender(<TimelineDock day={day} t={at(10, 15)} />);
    expect(animate).not.toHaveBeenCalled();
    expect(container.querySelector("[data-dock-ghost]")).toBeNull();
    expect(items(container).map((item) => item.name)).toEqual(["浏览器", "编辑器", "音乐"]);
  });
});
