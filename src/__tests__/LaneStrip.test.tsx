import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LaneStrip, stripGeometry, TWILL_PITCH, type LaneStripSeg } from "../components/LaneStrip";
import type { Viewport } from "../timeline/geometry";
import { levelsOf, toPx } from "../timeline/levels";
import { at, timelineFixture } from "./support/timelineFixture";

afterEach(cleanup);

// 09:00–13:00 on 240px: one pixel a minute.
const VIEW: Viewport = { start: at(9), end: at(13) };
const WIDTH = 240;
const scale = (t: number) => ((t - VIEW.start) / (VIEW.end - VIEW.start)) * WIDTH;

const strip = (container: HTMLElement) => container.querySelector("svg.tl-strip") as SVGSVGElement;
const pathOf = (container: HTMLElement, name: string) => container.querySelector(`.tl-strip-${name}`)?.getAttribute("d") ?? null;

describe("LaneStrip (织纹)", () => {
  it("draws toPx's segments of one software: one path per level, edges where toPx put them", () => {
    // 浏览器: a 窗口 09:30–12:30; 活跃 10:00–10:30, 挂机 10:30–11:00, 活跃 11:20–11:30.
    const day = timelineFixture();
    const segs = toPx(levelsOf(day, "app:browser"), VIEW, scale, WIDTH);
    expect(segs.map(({ x0, x1, level }) => [x0, x1, level])).toEqual([
      [30, 60, 1],
      [60, 90, 3],
      [90, 120, 2],
      [120, 140, 1],
      [140, 150, 3],
      [150, 210, 1],
    ]);
    const { container } = render(<LaneStrip segs={segs} width={WIDTH} height={24} color="red" tier="top" hot={false} />);
    const svg = strip(container);
    expect(svg.getAttribute("width")).toBe("240");
    expect(svg.getAttribute("height")).toBe("24");
    expect(svg.getAttribute("viewBox")).toBe("0 0 240 24");

    // A top row: a 13px block from y 5 to 18, the 5px ribbon in its middle (9 to 14).
    expect(stripGeometry(24, "top")).toMatchObject({ block: 13, top: 5, bottom: 18, ribbon: 5, lineTop: 9, lineBottom: 14 });
    // 活跃 10:00–10:30: rounded 2px on the left, square on the right where the 挂机 takes over (joinR).
    expect(pathOf(container, "active")).toContain("M62 5H90V18H62A2 2 0 0 1 60 16V7A2 2 0 0 1 62 5Z");
    // 挂机 10:30–11:00: square on the left (joinL), rounded on the right; framed half a pixel inside.
    expect(pathOf(container, "idle")).toBe("M90 5H118A2 2 0 0 1 120 7V16A2 2 0 0 1 118 18H90H90V5Z");
    expect(pathOf(container, "frame")).toBe("M90.5 5.5H118A1.5 1.5 0 0 1 119.5 7V16A1.5 1.5 0 0 1 118 17.5H90.5H90.5V5.5Z");
    // The ribbons end square against the blocks and keep a 1px corner where they stop on their own.
    const run = pathOf(container, "run") ?? "";
    expect(run.match(/M/g)).toHaveLength(3);
    expect(run).toContain("M31 9H60V14H31A1 1 0 0 1 30 13V10A1 1 0 0 1 31 9Z");
    expect(run).toContain("M150 9H209A1 1 0 0 1 210 10V13A1 1 0 0 1 209 14H150H150V9Z");
    // Five paths at most, whatever the number of blocks.
    expect(svg.querySelectorAll(":scope > path")).toHaveLength(5);
  });

  it("anchors one 45° twill per row to the lane, with an id of its own", () => {
    const segs: LaneStripSeg[] = [{ x0: 10, x1: 40, level: 2, joinL: false, joinR: false }];
    const { container } = render(
      <>
        <LaneStrip segs={segs} width={100} height={24} color="red" tier="top" hot={false} />
        <LaneStrip segs={segs} width={100} height={20} color="blue" tier="window" hot={false} />
      </>,
    );
    const patterns = Array.from(container.querySelectorAll("pattern"));
    expect(patterns).toHaveLength(2);
    const ids = patterns.map((pattern) => pattern.id);
    expect(new Set(ids).size).toBe(2);
    for (const pattern of patterns) {
      expect(pattern.getAttribute("patternUnits")).toBe("userSpaceOnUse");
      // In the lane's coordinates: x stays 0 whatever the blocks do, so the twill never moves with them.
      expect(pattern.hasAttribute("x")).toBe(false);
      expect(pattern.getAttribute("width")).toBe(String(TWILL_PITCH));
      expect(pattern.getAttribute("height")).toBe(String(TWILL_PITCH));
    }
    const fills = Array.from(container.querySelectorAll(".tl-strip-idle")).map((path) => path.getAttribute("fill"));
    expect(fills).toEqual(ids.map((id) => `url(#${id})`));
  });

  it("draws nothing at all where the software was not running", () => {
    const { container } = render(<LaneStrip segs={[]} width={100} height={24} color="red" tier="top" hot={false} />);
    expect(strip(container).children).toHaveLength(0);
  });

  it("keeps a background row to the ribbon, and the thin ribbons square", () => {
    const segs: LaneStripSeg[] = [{ x0: 0, x1: 50, level: 1, joinL: false, joinR: false }];
    const { container } = render(<LaneStrip segs={segs} width={100} height={16} color="red" tier="background" hot={false} />);
    expect(container.querySelectorAll(".tl-strip-idle, .tl-strip-active, pattern")).toHaveLength(0);
    // 2px through the middle of 16, cut square at the 视窗's left edge and square where it stops.
    expect(pathOf(container, "run")).toBe("M0 7H50V9H0H0V7Z");
  });

  it("rounds a block by rectRadius, never into a pill, and squares it under 3px", () => {
    const segs: LaneStripSeg[] = [
      { x0: 10, x1: 12, level: 3, joinL: false, joinR: false },
      { x0: 20, x1: 24, level: 3, joinL: false, joinR: false },
    ];
    const { container } = render(<LaneStrip segs={segs} width={100} height={24} color="red" tier="top" hot={false} />);
    const active = pathOf(container, "active") ?? "";
    expect(active).toContain("M10 5H12V18H10H10V5Z");
    expect(active).toContain("M21 5H23A1 1 0 0 1 24 6V17A1 1 0 0 1 23 18H21A1 1 0 0 1 20 17V6A1 1 0 0 1 21 5Z");
  });

  it("names its tier and heat for the stylesheet; the theme is the theme blocks' (--tl-strip-*)", () => {
    const { container, rerender } = render(<LaneStrip segs={[]} width={10} height={20} color="red" tier="window" hot={false} />);
    expect(strip(container).getAttribute("class")).toBe("tl-strip is-window");
    rerender(<LaneStrip segs={[]} width={10} height={20} color="red" tier="window" hot />);
    expect(strip(container).getAttribute("class")).toBe("tl-strip is-window is-hot");
    expect(strip(container).style.color).toBe("red");
  });
});
