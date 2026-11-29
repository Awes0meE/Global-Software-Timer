import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TowerHand } from "../components/TowerHand";
import { DIAL_UNITS, HAND_HEAD, HAND_REACH, HAND_ROOT, HAND_STEM } from "../timeline/dial";

afterEach(cleanup);

/** A path of the head (absolute M / C / Z only) moved by its `translate(x y) scale(k)` into the drawing's units. */
function placed(d: string, transform: string): string {
  const [, tx, ty, k] = /^translate\(([-\d.]+) ([-\d.]+)\) scale\(([-\d.]+)\)$/.exec(transform)!.map(Number);
  let axis = 0;
  return d.replace(/-?\d+(?:\.\d+)?/g, (value) => {
    const out = axis === 0 ? tx + Number(value) * k : ty + Number(value) * k;
    axis = 1 - axis;
    return String(Number(out.toFixed(3)));
  });
}

function dialHand() {
  const { container } = render(
    <TowerHand size={DIAL_UNITS} reach={HAND_REACH} root={HAND_ROOT} head={HAND_HEAD} stem={HAND_STEM} cut="dial" />,
  );
  const head = container.querySelector(".tl-hand-metal > g")!;
  const transform = head.getAttribute("transform")!;
  return { container, head, transform };
}

describe("TowerHand, the replay dial's cut", () => {
  it("draws the approved mock dial's hand, point for point, at the dial's size", () => {
    const { container, head, transform } = dialHand();
    expect(transform).toBe("translate(360 101) scale(2)");
    // The mock dial (mock B, Dial.tsx) in its 720 units: stem, collar, leaf, spade, and the two windows.
    expect(container.querySelector(".tl-hand-metal > path")?.getAttribute("d")).toBe("M356.6 257L357.6 153H362.4L363.4 257Z");
    const [leaf, spade] = Array.from(head.querySelectorAll("path")).map((path) => placed(path.getAttribute("d")!, transform));
    expect(leaf).toBe(
      "M360 153.4C366.2 150.6 372 145.2 372 138C372 129.8 364.6 122.6 360 114.4C355.4 122.6 348 129.8 348 138C348 145.2 353.8 150.6 360 153.4Z",
    );
    expect(spade).toBe(
      "M360 101C362.3 105.8 366.6 108.8 366.6 112.4C366.6 115 363.7 116.1 360 116.3C356.3 116.1 353.4 115 353.4 112.4C353.4 108.8 357.7 105.8 360 101Z",
    );
    const collar = head.querySelector("rect")!;
    const [x, y, width, height, rx] = ["x", "y", "width", "height", "rx"].map((name) => Number(collar.getAttribute(name)));
    expect([360 + x * 2, 101 + y * 2, width * 2, height * 2, rx * 2]).toEqual([351.5, 151, 17, 4.4, 1.6]);
    const mask = container.querySelector("mask")!;
    const maskHead = mask.querySelector("g")!;
    expect(maskHead.getAttribute("transform")).toBe(transform);
    expect(Array.from(maskHead.querySelectorAll("path")).map((path) => placed(path.getAttribute("d")!, transform))).toEqual([
      "M361.5 148.4C365.2 146.2 368.5 142.6 368.5 138C368.5 132.8 364.4 128.2 361.5 123.8Z",
      "M358.5 148.4C354.8 146.2 351.5 142.6 351.5 138C351.5 132.8 355.6 128.2 358.5 123.8Z",
    ]);
    expect(mask.querySelectorAll("circle")).toHaveLength(0);
    // The metal runs from 348 to 372 across the stem and, through the head's own gradient in its scaled units,
    // across the leaf and the spade too, as the mock's does.
    const [stemMetal, headMetal] = Array.from(container.querySelectorAll("linearGradient"));
    expect([stemMetal.getAttribute("x1"), stemMetal.getAttribute("x2")]).toEqual(["348", "372"]);
    expect(head.getAttribute("fill")).toBe(`url(#${headMetal.id})`);
    expect(placed(`M${headMetal.getAttribute("x1")} 0L${headMetal.getAttribute("x2")} 0`, transform)).toBe("M348 101L372 101");
    expect(headMetal.querySelectorAll("stop")).toHaveLength(3);
  });

  it("keeps the leaf's rims finer than the key's: about 29% of its half-width against the key's 40%", () => {
    const rim = (cut: "key" | "dial") => {
      const { container } = render(<TowerHand size={96} reach={30} cut={cut} />);
      const numbers = (d: string) => d.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
      // The widest x of the leaf, and of the window on its right.
      const leaf = Math.max(...numbers(container.querySelector(".tl-hand-metal > g > path")!.getAttribute("d")!).filter((_, i) => i % 2 === 0));
      const window = Math.max(...numbers(container.querySelector("mask path")!.getAttribute("d")!).filter((_, i) => i % 2 === 0));
      cleanup();
      return (leaf - window) / leaf;
    };
    expect(rim("dial")).toBeCloseTo(3.5 / 12, 3);
    expect(rim("key")).toBeCloseTo(2.5 / 6.3, 3);
  });

  it("draws the 回放 key's cut as the mock key's, with the metal across its head", () => {
    const { container } = render(<TowerHand size={96} reach={30.172} head={0.76} boss />);
    const head = container.querySelector(".tl-hand-metal > g")!;
    const transform = head.getAttribute("transform")!;
    // The mock key's head, scaled 0.76 about the hub (48, 48), has its spade's point at (48, 8.3).
    expect(transform).toBe("translate(48 17.828) scale(0.76)");
    expect(Array.from(head.querySelectorAll("path")).map((path) => path.getAttribute("d"))).toEqual([
      "M0 23.7C3 22.1 6.3 19.4 6.3 16.1C6.3 12.3 2.4 8.9 0 5.1C-2.4 8.9 -6.3 12.3 -6.3 16.1C-6.3 19.4 -3 22.1 0 23.7Z",
      "M0 0C1.2 2.5 3.5 4.1 3.5 6C3.5 7.3 2 7.9 0 8C-2 7.9 -3.5 7.3 -3.5 6C-3.5 4.1 -1.2 2.5 0 0Z",
    ]);
    expect(Array.from(container.querySelectorAll("mask path")).map((path) => path.getAttribute("d"))).toEqual([
      "M0.9 20.5C2.4 19.4 3.8 17.9 3.8 16.1C3.8 14 2.2 12.1 0.9 10.3Z",
      "M-0.9 20.5C-2.4 19.4 -3.8 17.9 -3.8 16.1C-3.8 14 -2.2 12.1 -0.9 10.3Z",
    ]);
    const collar = head.querySelector("rect")!;
    expect(["x", "y", "width", "height", "rx"].map((name) => collar.getAttribute(name))).toEqual(["-3.5", "22.1", "7", "1.9", "0.7"]);
    // The stem runs up under the spade: 6.2 head units below its point.
    expect(container.querySelector(".tl-hand-metal > path")?.getAttribute("d")).toBe("M46.48 48L47.012 22.54H48.988L49.52 48Z");
    // The mock key's gradient runs from 41.5 to 54.5 before its 0.76 scale about the hub: 43.06 to 52.94 across
    // the stem and, through the head's own gradient in its scaled units, across the boss, collar, leaf and spade too.
    const [stemMetal, headMetal] = Array.from(container.querySelectorAll("linearGradient"));
    expect([stemMetal.getAttribute("x1"), stemMetal.getAttribute("x2")]).toEqual(["43.06", "52.94"]);
    expect(head.getAttribute("fill")).toBe(`url(#${headMetal.id})`);
    expect([headMetal.getAttribute("x1"), headMetal.getAttribute("x2")]).toEqual(["-6.5", "6.5"]);
    expect(placed(`M${headMetal.getAttribute("x1")} 0L${headMetal.getAttribute("x2")} 0`, transform)).toBe("M43.06 17.828L52.94 17.828");
    expect(headMetal.querySelectorAll("stop")).toHaveLength(3);
  });
});
