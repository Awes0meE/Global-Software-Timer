import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareMorph } from "../components/TimelineMorph";
import { WAVE_SIZE } from "../timeline/morph";

// The wave's textures are made ahead of time while the browser is idle. In the task 7 measurement that was one
// task of 350–490 ms (a synchronous toDataURL alone took about half a second), long enough to hold up input
// arriving right after the page's first paint. jsdom draws nothing: the 2D context only counts the rows it is given,
// and toBlob hands back a blob on a later task, as a browser's would.
let filledImages = 0;
let encodes = 0;

beforeEach(() => {
  filledImages = 0;
  encodes = 0;
  const context = {
    createImageData: (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4), width, height }),
    putImageData: () => {
      filledImages += 1;
    },
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => context) as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(() => {
    throw new Error("toDataURL blocks the page; the idle preparation encodes with toBlob");
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback: BlobCallback) => {
    encodes += 1;
    setTimeout(() => callback(new Blob([`sheet ${encodes}`], { type: "image/png" })), 0);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("prepareMorph", () => {
  it("makes the textures in slices that stop as the idle period runs out, and never encodes on the page's time", async () => {
    // An idle period with no time left: every call does one slice and hands back.
    const slices: boolean[] = [];
    let step = prepareMorph(() => 0);
    while (step === false) {
      slices.push(step);
      step = prepareMorph(() => 0);
    }
    // The push, 16 rows a slice, and the first picture, 32 rows a slice, before the first encoding.
    expect(slices.length).toBeGreaterThanOrEqual(WAVE_SIZE / 16 + WAVE_SIZE / 32 - 1);
    expect(step).toBeInstanceOf(Promise);
    expect(filledImages).toBe(1);
    // While it encodes there is nothing to do; a call hands back the same wait.
    expect(prepareMorph(() => 0)).toBe(step);
    // With time to spare a call fills a whole picture and starts its encoding.
    let handedBack = 0;
    while (step !== true) {
      if (step instanceof Promise) await step;
      else handedBack += 1;
      step = prepareMorph(() => 50);
    }
    expect(encodes).toBe(3);
    expect(filledImages).toBe(3);
    expect(handedBack).toBe(0);
    expect(prepareMorph()).toBe(true);
  });
});
