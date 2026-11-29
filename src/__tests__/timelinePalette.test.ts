import { describe, expect, it } from "vitest";
import {
  colorProperty,
  dayList,
  hueAt,
  listEntry,
  paletteProperties,
  swatch,
  type ThemeId,
} from "../timeline/palette";
import { DESKTOP, HIDDEN } from "../timeline/dayShape";
import { buildDay, h, HOUR, MINUTE, stressSpec, T0, T_END, type RunningSpec, type SegmentSpec } from "./support/timelineDayBuilder";

const THEMES: ThemeId[] = ["light", "dark"];

/** `oklch(L C H)` as numbers. */
function parse(value: string): { l: number; c: number; h: number } {
  const match = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(value);
  if (!match) throw new Error(`not an oklch() colour: ${value}`);
  return { l: Number(match[1]), c: Number(match[2]), h: Number(match[3]) };
}

/** Linear sRGB of an OKLCH colour (Björn Ottosson's matrices), written out here independently of the module. */
function linearSrgb({ l: lightness, c, h: hue }: { l: number; c: number; h: number }): number[] {
  const a = c * Math.cos((hue * Math.PI) / 180);
  const b = c * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** Software with a window and 专注 of `minutes` each, then background-only software running `runHours` each. */
function dayOf(focusMinutes: number[], backgroundHours: number[] = []) {
  const segments: SegmentSpec[] = [];
  const running: RunningSpec[] = [];
  let cursor = h(6);
  focusMinutes.forEach((minutes, index) => {
    const key = `app:w${String(index).padStart(2, "0")}`;
    segments.push({ start: cursor, end: cursor + minutes * MINUTE, key, reason: index === 0 ? "tracker_started" : "focus_changed" });
    running.push({ key, run: [[cursor, cursor + minutes * MINUTE]], windows: [[cursor, cursor + minutes * MINUTE]] });
    cursor += minutes * MINUTE;
  });
  backgroundHours.forEach((hours, index) => {
    running.push({ key: `app:b${String(index).padStart(2, "0")}`, run: [[h(6), h(6) + hours * HOUR]] });
  });
  return buildDay({ segments, running });
}

describe("dayList", () => {
  it("is empty on an empty day, and the palette has nothing to define", () => {
    const day = buildDay({});
    expect(dayList(day)).toEqual([]);
    expect(paletteProperties(day)).toEqual({ light: {}, dark: {} });
    expect(listEntry(day, "app:none")).toBeNull();
  });

  it("lists software with a 窗口 or 专注 by 专注, then 窗口, then the day's order; then background-only software by 运行", () => {
    const day = buildDay({
      segments: [
        { start: h(9), end: h(12), key: "app:a", reason: "tracker_started" },
        { start: h(12), end: h(13), key: "app:b" },
        { start: h(13), end: h(14), key: "app:c" },
      ],
      running: [
        { key: "app:a", run: [[h(9), h(14)]], windows: [[h(9), h(12)]] },
        { key: "app:b", run: [[h(9), h(14)]], windows: [[h(12), h(13)]] },
        // The same 专注 as b, a longer 窗口.
        { key: "app:c", run: [[h(9), h(14)]], windows: [[h(11), h(14)]] },
        // A 窗口 but no 专注.
        { key: "app:d", run: [[h(9), h(14)]], windows: [[h(9), h(10)]] },
        { key: "app:e", run: [[h(9), h(10)]] },
        { key: "app:f", run: [[h(9), h(13)]] },
      ],
    });
    expect(dayList(day)).toEqual([
      { key: "app:a", group: "window", index: 0 },
      { key: "app:c", group: "window", index: 1 },
      { key: "app:b", group: "window", index: 2 },
      { key: "app:d", group: "window", index: 3 },
      { key: "app:f", group: "background", index: 4 },
      { key: "app:e", group: "background", index: 5 },
    ]);
    expect(dayList(day)).toBe(dayList(day));
  });

  it("breaks a tie of 专注 and 窗口 by the day's order, and a tie of 运行 too", () => {
    const day = buildDay({
      segments: [
        { start: h(9), end: h(10), key: "app:y", reason: "tracker_started" },
        { start: h(10), end: h(11), key: "app:x" },
      ],
      running: [
        { key: "app:y", run: [[h(9), h(12)]], windows: [[h(9), h(11)]] },
        { key: "app:x", run: [[h(9), h(12)]], windows: [[h(9), h(11)]] },
        { key: "app:q", run: [[h(9), h(10)]] },
        { key: "app:p", run: [[h(9), h(10)]] },
      ],
    });
    // day.order breaks ties by key.
    expect(dayList(day).map((entry) => entry.key)).toEqual(["app:x", "app:y", "app:p", "app:q"]);
  });

  it("puts every software of a day before per-segment collection in one list by 运行", () => {
    const day = buildDay({
      status: "before_collection",
      running: [
        { key: "app:short", run: [[h(9), h(10)]] },
        { key: "app:long", run: [[h(8), h(18)]] },
        { key: "app:mid", run: [[h(9), h(13)]] },
      ],
    });
    expect(dayList(day)).toEqual([
      { key: "app:long", group: "window", index: 0 },
      { key: "app:mid", group: "window", index: 1 },
      { key: "app:short", group: "window", index: 2 },
    ]);
    // One sweep at full chroma, by 运行 share.
    expect(parse(swatch(day, "app:long", "light")!).h).toBe(20);
    expect(parse(swatch(day, "app:short", "light")!).h).toBe(320);
  });

  it("keeps software that ran before collection started in the list on a collection-started day", () => {
    const day = buildDay({
      status: "collection_started",
      collectionStartedAt: h(12),
      segments: [{ start: h(12), end: h(14), key: "app:a", reason: "tracker_started" }],
      running: [
        { key: "app:a", run: [[h(9), h(14)]], windows: [[h(12), h(14)]] },
        { key: "app:early", run: [[h(9), h(11)]] },
      ],
    });
    expect(dayList(day).map((entry) => [entry.key, entry.group])).toEqual([
      ["app:a", "window"],
      ["app:early", "background"],
    ]);
  });

  it("gives hidden software and the desktop no place", () => {
    const day = buildDay({
      segments: [
        { start: h(9), end: h(10), key: null, reason: "tracker_started" },
        { start: h(10), end: h(12), key: "app:secret", hidden: true },
      ],
      running: [{ key: "app:bg", run: [[h(9), h(12)]] }],
    });
    expect(dayList(day).map((entry) => entry.key)).toEqual(["app:bg"]);
    for (const key of [null, DESKTOP, HIDDEN, "app:secret"]) {
      expect(listEntry(day, key)).toBeNull();
      expect(colorProperty(day, key)).toBeNull();
      for (const theme of THEMES) expect(swatch(day, key, theme)).toBeNull();
    }
  });
});

describe("the rainbow", () => {
  it("sweeps from red to purple and steps over the --signal hues", () => {
    expect(hueAt(0)).toBe(20);
    expect(hueAt(1)).toBe(320);
    let previous = -Infinity;
    for (let step = 0; step <= 1000; step += 1) {
      const hue = hueAt(step / 1000);
      expect(hue).toBeGreaterThanOrEqual(previous);
      expect(hue > 37 && hue < 59).toBe(false);
      previous = hue;
    }
    // Out of range clamps.
    expect(hueAt(-1)).toBe(20);
    expect(hueAt(2)).toBe(320);
  });

  it("steps 0.3 of an equal step plus 0.7 of the share of the day's 专注", () => {
    const day = dayOf([360, 60, 60]);
    const hues = dayList(day).map((entry) => parse(swatch(day, entry.key, "light")!).h);
    // Weights 0.1 + 0.7 × share: 0.625, 0.1875, 0.1875; centres 0.3125, 0.71875, 0.90625, spread to 0..1.
    const middle = (0.71875 - 0.3125) / (0.90625 - 0.3125);
    expect(hues[0]).toBe(20);
    expect(Math.abs(hues[1] - hueAt(middle))).toBeLessThanOrEqual(0.05);
    expect(hues[2]).toBe(320);
  });

  it("alternates neighbours' lightness by ±0.035 and lifts it in the dark theme", () => {
    const day = dayOf([60, 60]);
    const [first, second] = dayList(day).map((entry) => ({
      light: parse(swatch(day, entry.key, "light")!),
      dark: parse(swatch(day, entry.key, "dark")!),
    }));
    // Hue 20 sits on the first lightness stop (light 0.58, dark 0.69); hue 320 on the last (0.56, 0.72).
    expect(first.light.l).toBeCloseTo(0.58 + 0.035, 3);
    expect(first.dark.l).toBeCloseTo(0.69 + 0.035, 3);
    expect(second.light.l).toBeCloseTo(0.56 - 0.035, 3);
    expect(second.dark.l).toBeCloseTo(0.72 - 0.035, 3);
    expect(first.light.c).toBeCloseTo(0.165, 3);
  });

  it("runs background-only software through a second, muted sweep", () => {
    const day = dayOf([60], [5, 3, 1]);
    const background = dayList(day).filter((entry) => entry.group === "background");
    const colours = background.map((entry) => parse(swatch(day, entry.key, "light")!));
    expect(colours.map((colour) => colour.h)).toEqual([20, hueAt(0.5), 320].map((hue) => Number(hue.toFixed(1))));
    colours.forEach((colour) => expect(colour.c).toBeLessThanOrEqual(0.085));
    expect(colours[0].c).toBeCloseTo(0.085, 3);
  });

  it("keeps every colour inside sRGB in both themes", () => {
    const day = dayOf(
      Array.from({ length: 40 }, (_, index) => 120 - index * 2),
      Array.from({ length: 30 }, (_, index) => 1 + index / 3),
    );
    expect(dayList(day)).toHaveLength(70);
    for (const theme of THEMES) {
      for (const entry of dayList(day)) {
        const colour = parse(swatch(day, entry.key, theme)!);
        expect(colour.h > 37 && colour.h < 59).toBe(false);
        for (const channel of linearSrgb(colour)) {
          expect(channel).toBeGreaterThanOrEqual(-0.001);
          expect(channel).toBeLessThanOrEqual(1.001);
        }
      }
    }
  });

  it("defines one custom property per place for both themes, matching the swatches", () => {
    const day = dayOf([90, 30], [2]);
    const properties = paletteProperties(day);
    expect(Object.keys(properties.light)).toEqual(["--tl-sw-0", "--tl-sw-1", "--tl-sw-2"]);
    expect(Object.keys(properties.dark)).toEqual(Object.keys(properties.light));
    for (const entry of dayList(day)) {
      const name = colorProperty(day, entry.key);
      expect(name).toBe(`--tl-sw-${entry.index}`);
      expect(properties.light[name!]).toBe(swatch(day, entry.key, "light"));
      expect(properties.dark[name!]).toBe(swatch(day, entry.key, "dark"));
    }
    expect(paletteProperties(day)).toBe(properties);
  });

  it("is the same for the same day, read twice", () => {
    const first = buildDay(stressSpec());
    const second = buildDay(stressSpec());
    expect(dayList(second)).toEqual(dayList(first));
    expect(paletteProperties(second)).toEqual(paletteProperties(first));
    expect(T_END - T0).toBe(24 * HOUR);
  });
});
