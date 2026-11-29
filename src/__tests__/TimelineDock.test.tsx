import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TimelineDock } from "../components/TimelineDock";
import dockCss from "../components/TimelineDock.css?raw";
import { colorProperty } from "../timeline/palette";
import { parseRules } from "./support/css";
import { at, timelineFixture } from "./support/timelineFixture";

afterEach(cleanup);

/** The card's icons left to right: name, tier, 挂机. */
const items = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLElement>(".tl-dock-item")).map((item) => ({
    name: item.querySelector('[role="img"]')?.getAttribute("aria-label")?.replace(/ 图标$/, ""),
    tier: ["is-focus", "is-window", "is-background", "is-running"].find((name) => item.classList.contains(name)),
    idle: item.classList.contains("is-idle"),
  }));
const lines = (container: HTMLElement) => [
  container.querySelector(".tl-dock-name")?.textContent,
  container.querySelector(".tl-dock-meta")?.textContent ?? null,
];
const iconSize = (item: Element) => (item.querySelector(".tl-ico") as HTMLElement).style.getPropertyValue("--tl-ico");

describe("TimelineDock icons", () => {
  it("ends on the software with the 专注 in its tile, the others trailing to its left, 窗口 nearest", () => {
    const { container } = render(<TimelineDock day={timelineFixture()} t={at(10, 15)} />);
    expect(items(container)).toEqual([
      { name: "音乐", tier: "is-background", idle: false },
      { name: "编辑器", tier: "is-window", idle: false },
      { name: "浏览器", tier: "is-focus", idle: false },
    ]);
    expect(container.querySelector(".tl-dock-icons + .tl-dock-item.is-focus + .tl-dock-text")).not.toBeNull();
    expect([...container.querySelectorAll(".tl-dock-item")].map(iconSize)).toEqual(["18px", "24px", "30px"]);
    expect(lines(container)).toEqual(["浏览器", "本段 10:00:00–11:00:00 · 运行 3 个 · 窗口 2 个"]);
  });

  it("leads with the icons by the day's 专注 when nothing has the 专注", () => {
    // 11:45: the desktop has the focus; 聊天 runs without a window until 12:00.
    const { container } = render(<TimelineDock day={timelineFixture()} t={at(11, 45)} />);
    expect(items(container).map((item) => [item.name, item.tier])).toEqual([
      ["编辑器", "is-window"],
      ["浏览器", "is-window"],
      ["聊天", "is-background"],
      ["音乐", "is-background"],
    ]);
    expect(container.querySelector(".tl-dock-item.is-focus")).toBeNull();
    expect(lines(container)).toEqual(["桌面或未识别软件", "本段 11:30:00–12:00:00 · 运行 4 个 · 窗口 2 个"]);
  });

  it("marks the software in 挂机 and reads 挂机 · name", () => {
    const { container } = render(<TimelineDock day={timelineFixture()} t={at(10, 45)} />);
    expect(items(container)[2]).toEqual({ name: "浏览器", tier: "is-focus", idle: true });
    expect(lines(container)[0]).toBe("挂机 · 浏览器");
  });

  it("gives the 专注 tile its software's colour", () => {
    const day = timelineFixture();
    const { container } = render(<TimelineDock day={day} t={at(10, 15)} />);
    const focus = container.querySelector<HTMLElement>(".tl-dock-item.is-focus")!;
    expect(focus.style.getPropertyValue("--tl-c")).toBe(`var(${colorProperty(day, "app:browser")}, var(--faint))`);
  });

  it("shows at most 9 icons and +N for the rest, at the far left", () => {
    const { container } = render(<TimelineDock day={timelineFixture({ extra: 12 })} t={at(10, 15)} />);
    expect(container.querySelectorAll(".tl-dock-item")).toHaveLength(9);
    const more = container.querySelector(".tl-dock-icons > :first-child")!;
    expect(more).toHaveClass("tl-dock-more");
    expect(more).toHaveTextContent("+6");
    expect(lines(container)[1]).toBe("本段 10:00:00–11:00:00 · 运行 15 个 · 窗口 2 个");
  });

  it("dims every other software's icon under a spotlight", () => {
    const { container } = render(<TimelineDock day={timelineFixture()} t={at(10, 15)} spotlightKey="app:editor" />);
    const dimmed = Array.from(container.querySelectorAll(".tl-dock-item")).map((item) => item.classList.contains("is-dimmed"));
    expect(dimmed).toEqual([true, false, true]);
  });
});

describe("TimelineDock readouts", () => {
  it("reads a blank's explanation, its range and what runs", () => {
    const { container } = render(<TimelineDock day={timelineFixture()} t={at(8, 55)} />);
    expect(lines(container)).toEqual(["未开机 · 不记录", "00:00:00–09:00:00 · 运行 1 个 · 窗口 1 个"]);
    expect(items(container)).toEqual([{ name: "编辑器", tier: "is-window", idle: false }]);
  });

  it("reads the future on today with one line and no icons", () => {
    const day = timelineFixture({ generatedAt: at(12, 30) });
    const { container } = render(<TimelineDock day={day} t={at(13)} />);
    expect(lines(container)).toEqual(["还没到这个时刻", null]);
    expect(container.querySelector(".tl-dock-icons")).toBeNull();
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
    rerender(<TimelineDock day={day} t={at(10, 15)} />);
    expect(lines(container)).toEqual(["浏览器", "本段 10:00:00–11:00:00 · 运行 3 个 · 窗口 2 个"]);
  });

  it("sets the clocks and counts in GST Num, not the words or the name", () => {
    const { container } = render(<TimelineDock day={timelineFixture()} t={at(10, 15)} />);
    expect(container.querySelector(".tl-dock-name")).not.toHaveClass("num");
    const meta = container.querySelector(".tl-dock-meta")!;
    expect(meta).not.toHaveClass("num");
    expect(Array.from(meta.querySelectorAll(".num")).map((part) => part.textContent)).toEqual(["10:00:00–11:00:00", "3", "2"]);
  });
});

describe("TimelineDock look", () => {
  const rule = (selector: string) => parseRules(dockCss).rules.find((item) => item.selectors.includes(selector))?.declarations;

  it("rings the 专注 tile all round in its colour: no single-side bar", () => {
    const tile = rule(".tl-dock-item.is-focus")!;
    expect(Object.keys(tile).filter((name) => /^border(?!-radius)/.test(name))).toEqual([]);
    expect(tile["box-shadow"]).toMatch(/^inset 0 0 0 1\.5px color-mix\(in srgb, var\(--tl-c\) 74%, transparent\)/);
  });

  it("dims and undims under a spotlight over 180ms", () => {
    expect(rule(".tl-dock-item")!.transition).toBe("opacity calc(180ms * var(--motion-scale)) var(--ease)");
    expect(rule(".tl-dock-item.is-dimmed")).toEqual({ opacity: "0.25" });
  });
});
