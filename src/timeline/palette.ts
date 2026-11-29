/**
 * The software colours of the timeline page: one rainbow running down the day's list. Pure: no DOM, no React; a
 * later step defines the custom properties on the page.
 *
 * The list (`dayList`) is fixed for the whole day, whatever the 视窗: first every software that had a 窗口 or the
 * 专注 that day, by the day's 专注, then by its 窗口 time, then by the day's order; then the software that only ever
 * ran in the background, by 运行 time. Before per-segment collection nobody knows which software had a 窗口, so
 * every software that ran is in one list by 运行 time. A software's colour comes from its place in the list, so it
 * keeps it at every zoom and on every part of the page (band, lanes, ledger, replay key, dial).
 *
 * Colours are OKLCH. The hue sweeps from red (20°) to purple (320°), never back to red, stepping over the hues
 * around --signal (37°–59°: orange is kept for 此刻 and recording). The step from one software to the next is three
 * tenths an equal step and seven tenths its share of the day's 专注 (运行 before collection), so the software the
 * day mostly went to are clearly different colours and the long tail walks on gradually. Lightness follows the hue
 * (a real red, the brightest yellow) and alternates a little between neighbours; chroma is lowered only where sRGB
 * cannot show it. Background-only software go through the same hues once more with little chroma.
 *
 * Hidden software masked by the command and the desktop have no key and so no place: every lookup returns null.
 */
import type { TimelineDay } from "./model";

export type ThemeId = "light" | "dark";

/** A software's place in the day's list. */
export interface ListEntry {
  key: string;
  /** `window`: had a 窗口 or the 专注 that day (every software before collection); `background`: only ran without one. */
  group: "window" | "background";
  /** Its place in the whole list, from 0. */
  index: number;
}

/** One custom property per place in the list: `--tl-sw-<index>`. */
export type PaletteProperties = Record<ThemeId, Record<string, string>>;

const HUE_FROM = 20;
const HUE_TO = 320;
/** The hues kept for --signal. */
const SIGNAL_FROM = 37;
const SIGNAL_TO = 59;

/**
 * Lightness by hue, as [hue, lightness] stops: one lightness for every hue turns red into pink and yellow into mud.
 * Red sits lower, yellow highest, blue and purple low enough to keep their colour.
 */
const LIGHTNESS: Record<ThemeId, [number, number][]> = {
  light: [[20, 0.58], [60, 0.65], [100, 0.69], [145, 0.62], [195, 0.6], [255, 0.56], [320, 0.56]],
  dark: [[20, 0.69], [60, 0.76], [100, 0.83], [145, 0.79], [195, 0.78], [255, 0.72], [320, 0.72]],
};
/** Neighbours in the list alternate by ± half of this in lightness, so two close hues are still two colours. */
const TONE = 0.07;
const CHROMA = 0.165;
const CHROMA_MUTED = 0.085;

function lightnessAt(theme: ThemeId, hue: number): number {
  const stops = LIGHTNESS[theme];
  if (hue <= stops[0][0]) return stops[0][1];
  for (let index = 1; index < stops.length; index += 1) {
    const [h1, l1] = stops[index];
    if (hue <= h1) {
      const [h0, l0] = stops[index - 1];
      return l0 + ((l1 - l0) * (hue - h0)) / (h1 - h0);
    }
  }
  return stops[stops.length - 1][1];
}

/** The hue at `p` of the sweep (0 = the top of the list, 1 = its end), stepping over the --signal hues. */
export function hueAt(p: number): number {
  const before = SIGNAL_FROM - HUE_FROM;
  const reach = Math.min(Math.max(p, 0), 1) * (before + HUE_TO - SIGNAL_TO);
  return reach <= before ? HUE_FROM + reach : SIGNAL_TO + (reach - before);
}

function inGamut(lightness: number, chroma: number, hue: number): boolean {
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return rgb.every((value) => value >= -0.0005 && value <= 1.0005);
}

/** `oklch()` at the theme's lightness for the hue, with the chroma lowered (by bisection) to what sRGB shows there. */
function oklch(theme: ThemeId, sweepHue: number, muted: boolean, tone: number): string {
  // Checked at the precision it is written with.
  const hue = Number(sweepHue.toFixed(1));
  const lightness = Number((lightnessAt(theme, hue) + tone * TONE).toFixed(3));
  let chroma = muted ? CHROMA_MUTED : CHROMA;
  if (!inGamut(lightness, chroma, hue)) {
    let low = 0;
    let high = chroma;
    for (let step = 0; step < 18; step += 1) {
      const middle = (low + high) / 2;
      if (inGamut(lightness, middle, hue)) low = middle;
      else high = middle;
    }
    chroma = low * 0.97;
  }
  return `oklch(${lightness} ${chroma.toFixed(3)} ${hue.toFixed(1)})`;
}

interface DayPalette {
  list: ListEntry[];
  byKey: Map<string, ListEntry>;
  /** Per place in the list. */
  colors: Record<ThemeId, string[]>;
  properties: PaletteProperties;
}

const lengthOf = (spans: { start: number; end: number }[] | undefined) =>
  (spans ?? []).reduce((sum, span) => sum + Math.max(0, span.end - span.start), 0);

const propertyName = (index: number) => `--tl-sw-${index}`;

function build(day: TimelineDay): DayPalette {
  const focus = (key: string) => day.focusSeconds.get(key) ?? 0;
  const windowMs = (key: string) => lengthOf(day.running.get(key)?.windows);
  const runMs = (key: string) => lengthOf(day.running.get(key)?.run);
  const rank = (key: string) => day.rank.get(key) ?? 0;
  const loose = day.status === "before_collection";
  const present = day.order.filter((key) => focus(key) > 0 || runMs(key) > 0);
  const front = present
    .filter((key) => loose || focus(key) > 0 || windowMs(key) > 0)
    .sort((left, right) =>
      loose
        ? runMs(right) - runMs(left) || rank(left) - rank(right)
        : focus(right) - focus(left) || windowMs(right) - windowMs(left) || rank(left) - rank(right),
    );
  const inFront = new Set(front);
  const back = present.filter((key) => !inFront.has(key)).sort((left, right) => runMs(right) - runMs(left) || rank(left) - rank(right));
  const list: ListEntry[] = [
    ...front.map((key, index): ListEntry => ({ key, group: "window", index })),
    ...back.map((key, index): ListEntry => ({ key, group: "background", index: front.length + index })),
  ];

  // Where each software of the front group sits on the sweep, 0..1: the centre of its share, spread to 0..1.
  const share = (key: string) => (loose ? runMs(key) : focus(key));
  const total = front.reduce((sum, key) => sum + share(key), 0);
  const weights = front.map((key) => (total <= 0 ? 1 / front.length : 0.3 / front.length + (0.7 * share(key)) / total));
  let edge = 0;
  const centres = weights.map((weight) => {
    const centre = edge + weight / 2;
    edge += weight;
    return centre;
  });
  const first = centres[0] ?? 0;
  const reach = (centres[centres.length - 1] ?? 0) - first;
  const hues = [
    ...centres.map((centre, index) => ({ hue: hueAt(reach > 0 ? (centre - first) / reach : 0), muted: false, tone: index % 2 === 0 ? 0.5 : -0.5 })),
    ...back.map((_, index) => ({ hue: hueAt(back.length > 1 ? index / (back.length - 1) : 0), muted: true, tone: 0 })),
  ];

  const colors = {} as Record<ThemeId, string[]>;
  const properties = {} as PaletteProperties;
  for (const theme of ["light", "dark"] as const) {
    colors[theme] = hues.map((entry) => oklch(theme, entry.hue, entry.muted, entry.tone));
    properties[theme] = Object.fromEntries(colors[theme].map((color, index) => [propertyName(index), color]));
  }
  return { list, byKey: new Map(list.map((entry) => [entry.key, entry])), colors, properties };
}

const palettes = new WeakMap<TimelineDay, DayPalette>();

function paletteOf(day: TimelineDay): DayPalette {
  let palette = palettes.get(day);
  if (!palette) {
    palette = build(day);
    palettes.set(day, palette);
  }
  return palette;
}

/** Every software of the day in the order the page lists them (see the top of this file). The same array each time. */
export function dayList(day: TimelineDay): readonly ListEntry[] {
  return paletteOf(day).list;
}

/** A software's place in the day's list; null when it neither ran nor had the 专注 that day, or has no key. */
export function listEntry(day: TimelineDay, key: string | null): ListEntry | null {
  return key === null ? null : (paletteOf(day).byKey.get(key) ?? null);
}

/** A software's colour for `theme` as an `oklch()` literal; null without a place in the list. */
export function swatch(day: TimelineDay, key: string | null, theme: ThemeId): string | null {
  const entry = listEntry(day, key);
  return entry === null ? null : paletteOf(day).colors[theme][entry.index];
}

/** The custom property that carries a software's colour (`--tl-sw-<index>`); null without a place in the list. */
export function colorProperty(day: TimelineDay, key: string | null): string | null {
  const entry = listEntry(day, key);
  return entry === null ? null : propertyName(entry.index);
}

/** Every place's custom property and its value, for both themes. The same object each time. */
export function paletteProperties(day: TimelineDay): PaletteProperties {
  return paletteOf(day).properties;
}
