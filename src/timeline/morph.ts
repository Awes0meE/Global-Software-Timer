/**
 * The transition between the timeline's main view and 回放 (v0.5.0 redesign spec「转场」) as pure arithmetic: the
 * times, the curves, the fixed path the train runs on, and frame(p), which says where every car is at progress p.
 * No DOM. TimelineMorph.tsx paints a frame on a canvas; TimelinePage.tsx runs the pages' fades on the same clock.
 *
 * THE TRACK THE TRAIN RUNS ON
 * One fixed path, the shape of a running track, that ends in the ring as it waits in the air (the READY ring: the
 * dial's ring READY_AIR larger, where the dial is). Every quarter hour that had the 专注 is a car, a small rounded
 * rectangle that keeps to the path (as long as a quarter hour is on the band at 24小时, whatever the 视窗):
 *   1 right, level, along the band's own line, to the band's right-hand end;
 *   2 down round the end (two quarter turns as wide as the window leaves room for, a straight between them; when
 *     此刻 stands near the band's right-hand end the turn begins left of it, so it is never narrower than TURN_ROOM);
 *   3 back to the left, level, on the line the ready ring stands on;
 *   4 up onto the ready ring where that line touches it (its lowest point), clockwise, like a chain running onto a
 *     sprocket. When the last car (00:00) has come round to the top the ring is whole: 00 on top, the day clockwise.
 * Nothing of the path moves. Then the ring comes straight down (the slam).
 *
 * HOW THE TRAIN RUNS
 * Every car makes the same run, one behind the other. The run has three speeds (speedAt): slow in the band, a
 * catapult where the path leaves the band (FLY times faster within CATAPULT px), and a hard brake within BRAKE px
 * before the ring's lowest point, after which the cars climb slowly, close together again. On the ring, in the last
 * fifth of the run, the cars move apart to the hours they stand for. A closing is the same run backwards.
 *
 *   opening   the cars take over from the band's pills and close up to the right into one train, and the head is shot
 *             off, all three at once. Left of the band's left-hand end they are not seen: they come out from under
 *             it. The run; the cars spread to their hours; the slam; from the slam on the dial's own ring is on the
 *             page, and the dial's panel, which came up under the ready ring meanwhile, takes the wave.
 *   closing   the dial lets go (hub, hand and orbit first, then its ground); the ring lifts to the ready ring; the
 *             run backwards; the train stops in the band as one train, and the band's own pills dissolve in over it.
 *
 * Every number here is the approved mock's (feat/v0.5.0-mock2, src/mock/b/morph/MorphC.tsx and types.ts).
 */
import { DIAL_CELLS, RING_W, type ViewportRing } from "./dial";

export type MorphDirection = "open" | "close";

/**
 * The beats, in the order of an opening: `focus` the rest of the page fades; `stretch` and `bend` the run (one
 * move); `drop` the slam; `reveal` the 回放 page shows round the ring and the wave runs out.
 */
export type MorphBeat = "focus" | "stretch" | "bend" | "drop" | "reveal";
/** A beat, or `done`: nothing of the transition is left to draw. */
export type MorphPhase = MorphBeat | "done";

// ---------------------------------------------------------------------------------------------------------------
// Time, in ms before 动画速度 (every duration is multiplied by motionScale())

/** How long a transition takes: an opening with its wave, a closing. */
export const MORPH_MS: Record<MorphDirection, number> = { open: 2140, close: 1840 };

/**
 * When each beat runs, [from, to] in ms. Opening: the page fades while the train runs (`bend`), `drop` is the slam,
 * `reveal` begins at the slam. Closing: `reveal` is the dial letting go (its hub and hand first, then its ground),
 * `drop` the little lift, `bend` the train's run home, `stretch` the main view coming back, `focus` the pills.
 */
export const MORPH_BEATS: Record<MorphDirection, Record<MorphBeat, readonly [number, number]>> = {
  open: { focus: [0, 300], stretch: [0, 480], bend: [0, 480], drop: [1400, 1540], reveal: [1540, 2140] },
  close: { reveal: [0, 260], drop: [240, 440], bend: [380, 1620], stretch: [1000, 1560], focus: [1590, 1840] },
};

/** The beats in the order they begin. */
export const MORPH_ORDER: Record<MorphDirection, readonly MorphBeat[]> = {
  open: ["focus", "stretch", "bend", "drop", "reveal"],
  close: ["reveal", "drop", "bend", "stretch", "focus"],
};

/** The train's own times inside the beats. */
export const OPEN_TIMES = {
  /** The cars take over from the pills, */
  take: [0, 130],
  /** close up to the right into one train, */
  gather: [0, 250],
  /** and the run begins at once, all three together. It ends with the last car standing on the ring. */
  train: [0, 1400],
  /** The dial's panel comes up under the ready ring as soon as the page has thinned out, well before the slam. */
  panel: [220, 640],
  /** The slam. */
  slam: [1400, 1540],
  /** The wave in the dial's panel. */
  wave: [1540, 2140],
} as const;

export const CLOSE_TIMES = {
  /** The hand's swell on the ring settles while the hub and the hand go. */
  settle: [0, 160],
  /** The ring lifts to the ready ring. */
  lift: [240, 440],
  /** The run backwards: from the first car leaving the ring to the whole train standing in the band. */
  train: [380, 1620],
  /** The band's pills dissolve in over the train. */
  give: [1590, 1840],
} as const;

/** 减少动画: no transition, the two views dissolve into each other, ms (never scaled). */
export const MORPH_DISSOLVE_MS = 250;

/** The slam's thud in the dial: pressed down, back up a little past its size, still. ms before 动画速度. */
export const THUD_MS = 560;
export const THUD_EASE = "cubic-bezier(0.25, 0.9, 0.3, 1)";
export const THUD_FRAMES: readonly { offset: number; scale: number }[] = [
  { offset: 0, scale: 1 },
  { offset: 0.13, scale: 0.968 },
  { offset: 0.44, scale: 1.012 },
  { offset: 0.72, scale: 0.997 },
  { offset: 1, scale: 1 },
];

const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);
const lerp = (from: number, to: number, k: number) => from + (to - from) * k;

/** Smoothstep on 0..1. */
export const smooth = (value: number): number => {
  const x = clamp01(value);
  return x * x * (3 - 2 * x);
};
export const easeOutCubic = (x: number): number => 1 - Math.pow(1 - clamp01(x), 3);

/** How far `ms` is through `range`, 0..1. */
export const span = (range: readonly [number, number], ms: number): number => clamp01((ms - range[0]) / (range[1] - range[0]));

/** The beat a transition is in at progress `p` (0..1): the last beat that has begun, `done` from p = 1. */
export function phaseAt(p: number, direction: MorphDirection): MorphPhase {
  if (!(p < 1)) return "done";
  const at = Math.max(0, p) * MORPH_MS[direction];
  let phase: MorphBeat = MORPH_ORDER[direction][0];
  for (const beat of MORPH_ORDER[direction]) {
    if (at >= MORPH_BEATS[direction][beat][0]) phase = beat;
  }
  return phase;
}

/** A CSS cubic-bezier(x1, y1, x2, y2) as a function of 0..1. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (x: number) => number {
  const curve = (a: number, b: number, s: number) => ((1 - 3 * b + 3 * a) * s + (3 * b - 6 * a)) * s * s + 3 * a * s;
  const slope = (a: number, b: number, s: number) => 3 * (1 - 3 * b + 3 * a) * s * s + 2 * (3 * b - 6 * a) * s + 3 * a;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let s = x;
    for (let round = 0; round < 6; round += 1) {
      const d = slope(x1, x2, s);
      if (Math.abs(d) < 1e-6) break;
      s -= (curve(x1, x2, s) - x) / d;
    }
    if (!(s >= 0 && s <= 1) || Math.abs(curve(x1, x2, s) - x) > 1e-4) {
      let lo = 0;
      let hi = 1;
      for (let round = 0; round < 24; round += 1) {
        s = (lo + hi) / 2;
        if (curve(x1, x2, s) < x) lo = s;
        else hi = s;
      }
    }
    return curve(y1, y2, s);
  };
}

/** Closing up: slow, fast, slow. */
const gatherEase = cubicBezier(0.62, 0, 0.24, 1);
/** The slam: it only gets faster. */
const fall = cubicBezier(0.6, 0, 1, 0.6);
/** The run's own clock: even (the cars are shot off at an even beat), gentle only as the ring comes to rest. */
const pace = cubicBezier(0.3, 0.3, 0.45, 1);

// ---------------------------------------------------------------------------------------------------------------
// The pages' fades (Web Animations keyframes, offsets 0..1 of MORPH_MS[direction])

/** One fade: opacity keyframes for every element `parts` selects. */
export interface PageFade {
  parts: "track" | "keys" | "core" | "replay";
  frames: { offset: number; opacity: number; easing?: string }[];
}

const FADE_EASE = "cubic-bezier(0.45, 0, 0.25, 1)";

/**
 * The pages' own part of a transition. Opening: the main view goes in one slope by the end of `bend`, the header's
 * zoom keys by the end of `focus` (the 回放 page comes in by its own entrance). Closing: what the dial says about
 * the instant (hub, hand, orbit) goes first, then its ground; the main view comes back over `stretch`, the keys over
 * `focus`.
 */
/** A closing: what the dial says about the instant (REPLAY_CORE) is gone this soon, ms, well inside `reveal`. */
const CORE_GONE_MS = 120;

export function pageFades(direction: MorphDirection): PageFade[] {
  const total = MORPH_MS[direction];
  const beats = MORPH_BEATS[direction];
  const at = (ms: number) => ms / total;
  if (direction === "open") {
    return [
      {
        parts: "track",
        frames: [
          { offset: 0, opacity: 1, easing: "cubic-bezier(0.3, 0, 0.5, 1)" },
          { offset: at(beats.bend[1]), opacity: 0 },
          { offset: 1, opacity: 0 },
        ],
      },
      {
        parts: "keys",
        frames: [
          { offset: 0, opacity: 1, easing: FADE_EASE },
          { offset: at(beats.focus[1]), opacity: 0 },
          { offset: 1, opacity: 0 },
        ],
      },
    ];
  }
  const first = at(CORE_GONE_MS);
  return [
    {
      parts: "core",
      frames: [
        { offset: 0, opacity: 1, easing: FADE_EASE },
        { offset: first, opacity: 0 },
        { offset: 1, opacity: 0 },
      ],
    },
    {
      parts: "replay",
      frames: [
        { offset: 0, opacity: 1 },
        { offset: first * 0.85, opacity: 1, easing: FADE_EASE },
        { offset: at(beats.reveal[1]), opacity: 0 },
        { offset: 1, opacity: 0 },
      ],
    },
    {
      parts: "track",
      frames: [
        { offset: 0, opacity: 0 },
        { offset: at(beats.stretch[0]), opacity: 0, easing: "cubic-bezier(0.45, 0, 0.4, 1)" },
        { offset: at(beats.stretch[1]), opacity: 1 },
        { offset: 1, opacity: 1 },
      ],
    },
    {
      parts: "keys",
      frames: [
        { offset: 0, opacity: 0 },
        { offset: at(beats.focus[0]), opacity: 0, easing: FADE_EASE },
        { offset: 1, opacity: 1 },
      ],
    },
  ];
}

/** Where the 回放 page's entrance is (0..1 of `revealMs`) at an opening's progress `p`; null before the slam. */
export function revealProgress(p: number, revealMs: number): number | null {
  const ms = clamp01(p) * MORPH_MS.open;
  if (ms < MORPH_BEATS.open.reveal[0]) return null;
  return clamp01((ms - MORPH_BEATS.open.reveal[0]) / revealMs);
}

/** Where the thud is (0..1) at an opening's progress `p`; null outside it. */
export function thudProgress(p: number): number | null {
  const ms = clamp01(p) * MORPH_MS.open - MORPH_BEATS.open.reveal[0];
  return ms >= 0 && ms < THUD_MS ? ms / THUD_MS : null;
}

// ---------------------------------------------------------------------------------------------------------------
// The path

/** How much larger than the dial's ring the ready ring is. */
export const READY_AIR = 0.12;
/** The path's turn at the band's end keeps this far from the window's right-hand edge, px. */
export const TURN_MARGIN = 44;
/**
 * The turn is at least this wide, px, where the drop leaves room for it: when 此刻 stands near the band's right-hand
 * end (自动 today, a zoomed 视窗, a late hour) the mouth moves left of the train's head instead, and the cars past
 * it take over on the turn. A narrower turn reads as a right angle, the cars standing off it like spines.
 */
export const TURN_ROOM = 120;
/** How many times faster than on the ring a car flies between the catapult and the brake. */
export const FLY = 5;
/** The catapult takes a car from the band's speed to FLY over this much path, px; the brake takes it back over this. */
export const CATAPULT = 46;
export const BRAKE = 84;
/** On the ring the cars move apart to their hours in the last of the run: from this much of it on. */
export const SPREAD_FROM = 0.8;
const TAU = Math.PI * 2;

export interface TrackPath {
  /** The band's line (the middle of its pills) and the line the ready ring stands on. */
  lineY: number;
  lowY: number;
  /** Where the path leaves the band's line (the catapult's mouth). */
  turnX: number;
  /** The radius of the two quarter turns round the band's end, and the straight between them. */
  turnR: number;
  sideLen: number;
  /** The ready ring's radius (its inner edge, where the bars stand). */
  readyR: number;
  /** The path's length from the mouth to the ready ring's lowest point. */
  ringAt: number;
  /** A point of the path `s` px from the mouth, and the way the path heads there (radians, 0 right, clockwise). */
  place: (s: number, r: number) => [number, number, number];
}

/**
 * The fixed path: from the band's line at `lineY`, the mouth at `headX` (the head of the closed-up train) plus a
 * little, round the end as wide as the window `viewportWidth` allows, back along the ready ring's lowest line, up the
 * ready ring of `ring` clockwise. `pitch` is a car's length in the band.
 */
export function trackPath(lineY: number, headX: number, pitch: number, ring: ViewportRing, viewportWidth: number): TrackPath {
  const readyR = ring.rInner * (1 + READY_AIR);
  const lowY = ring.cy + readyR;
  const half = Math.max(40, (lowY - lineY) / 2);
  /** The width the turn needs right of the mouth: the mouth moves left of the head rather than give less. */
  const room = Math.max(34, Math.min(half, TURN_ROOM));
  const turnX = Math.max(ring.cx + 60, Math.min(headX + pitch * 0.75, viewportWidth - TURN_MARGIN - room));
  const turnR = Math.max(34, Math.min(half, viewportWidth - TURN_MARGIN - turnX));
  const quarter = (Math.PI / 2) * turnR;
  const sideLen = Math.max(0, lowY - lineY - 2 * turnR);
  const lowLen = Math.max(0, turnX - ring.cx);
  const ringAt = quarter * 2 + sideLen + lowLen;
  const place = (s: number, r: number): [number, number, number] => {
    if (s <= 0) return [turnX + s, lineY, 0];
    if (s <= quarter) {
      const a = s / turnR;
      return [turnX + turnR * Math.sin(a), lineY + turnR * (1 - Math.cos(a)), a];
    }
    if (s <= quarter + sideLen) return [turnX + turnR, lineY + turnR + (s - quarter), Math.PI / 2];
    if (s <= quarter * 2 + sideLen) {
      const a = Math.PI / 2 + (s - quarter - sideLen) / turnR;
      return [turnX + turnR * Math.sin(a), lowY - turnR * (1 + Math.cos(a)), a];
    }
    if (s <= ringAt) return [turnX - (s - quarter * 2 - sideLen), lowY, Math.PI];
    const phi = Math.PI + (s - ringAt) / readyR;
    return [ring.cx + r * Math.sin(phi), ring.cy - r * Math.cos(phi), phi];
  };
  return { lineY, lowY, turnX, turnR, sideLen, readyR, ringAt, place };
}

// ---------------------------------------------------------------------------------------------------------------
// The plan and its frames

/** A quarter hour that had the 专注 (dial.ts DialBar). */
export interface MorphBar {
  index: number;
  start: number;
  idle: boolean;
  /** The bar's length at rest, dial units. */
  length: number;
}

export interface MorphRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MorphInput {
  direction: MorphDirection;
  viewport: { width: number; height: number };
  /** The 专注 band's plot: the view's start sits at band.x, its end at band.x + band.width. */
  band: MorphRect;
  /** The band's pills: their top and height (the first pill's), or null to take them from the band. */
  pill: { top: number; height: number } | null;
  /** The dial's 专注 ring in viewport px (dial.ts ringInViewport). */
  ring: ViewportRing;
  dayStart: number;
  dayEnd: number;
  /** The 视窗 the band shows, epoch ms. */
  viewStart: number;
  viewEnd: number;
  /** The playhead: a car before it lands in full colour, one after it in the dial's later tone. */
  t: number;
  /** The day's bars (dial.ts dialBars), 00:00 first. */
  bars: readonly MorphBar[];
  /** dial.ts swellAt: how much bar `index` swells with the hand at `cells` (a closing starts from the swell). */
  swellAt: (index: number, cells: number) => number;
  /** dial.ts BAR_W and BAR_RX, dial units. */
  barWidth: number;
  barCorner: number;
}

/** A car at one instant, in viewport px. */
export interface CarFrame {
  /** Its place in MorphPlan.cars (the bar it stands for). */
  car: number;
  /** How far along the path it is (px from the mouth; negative in the band). */
  s: number;
  /** Where its middle is and the way it heads (radians, 0 right, clockwise). */
  x: number;
  y: number;
  turn: number;
  /** Its size along the path and across it, and its corner radius. */
  along: number;
  across: number;
  corner: number;
  /** 0..1: how high above the page it flies (its shadow). */
  lift: number;
  /** On the band's line: only what is right of `MorphPlan.maskX` is seen. */
  clipped: boolean;
  /** 0..1: how far it has taken the tone the dial shows it in. */
  settled: number;
  /** Off the canvas, or wholly under the band's left-hand end: not drawn. */
  hidden: boolean;
}

export interface MorphFrame {
  /** 0..1: how much the cars are seen instead of the band's pills (0: nothing to draw). */
  seen: number;
  /** The band's own pills' opacity (1 − seen). */
  pills: number;
  /** Opening: the dial panel's glass opacity (it comes up before the slam); null on a closing. */
  glass: number | null;
  /** Opening: how far the wave is (0..1) while it runs; null otherwise. */
  wave: number | null;
  /** The ring's size against the dial's: 1 + READY_AIR in the air, 1 on the page. */
  air: number;
  cars: CarFrame[];
}

export interface MorphCar {
  bar: MorphBar;
  /** The middle of its quarter hour, 0..1 of the day. */
  u: number;
  /** In the band: its middle (viewport x) and width. */
  x0: number;
  w0: number;
  /** Past the playhead: it lands in full colour. */
  past: boolean;
  /** How many cars are ahead of it in the train (0: the head, the latest hour). */
  behind: number;
}

export interface MorphPlan {
  direction: MorphDirection;
  path: TrackPath;
  cars: MorphCar[];
  /** Px per dial unit. */
  unit: number;
  /**
   * A car's length once the train has closed up: a quarter hour on the band at 24小时, whatever the 视窗 (a zoomed
   * band's slices shrink to it as they close up).
   */
  pitch: number;
  /** The band's left-hand end: a car left of it, on the band's line, is under the band's end and not seen. */
  maskX: number;
  /** The pills' height in the band. */
  pillHeight: number;
  /** Everything at progress `p` (0..1), in the opening sense for an opening and the closing sense for a closing. */
  frame: (p: number) => MorphFrame;
}

/** Fixes the whole run for one transition: the path, the cars, the run's clock. frame(p) is then a pure lookup. */
export function morphPlan(input: MorphInput): MorphPlan {
  const { direction, band, ring, viewport, dayStart, dayEnd } = input;
  const opening = direction === "open";
  const dayMs = Math.max(1, dayEnd - dayStart);
  const pillTop = input.pill?.top ?? band.y + 5;
  const pillHeight = input.pill?.height ?? Math.max(8, band.height - 10);
  const lineY = pillTop + pillHeight / 2;
  const viewA = (input.viewStart - dayStart) / dayMs;
  const viewB = (input.viewEnd - dayStart) / dayMs;
  const lenBand = band.width / Math.max(1e-6, viewB - viewA);
  const xOf = (u: number) => band.x + (u - viewA) * lenBand;
  const unit = (ring.rOuter - ring.rInner) / RING_W;
  const playhead = clamp01((input.t - dayStart) / dayMs) * DIAL_CELLS;

  const count = input.bars.length;
  const cars: MorphCar[] = input.bars.map((bar, index) => {
    const u = (bar.index + 0.5) / DIAL_CELLS;
    return { bar, u, x0: xOf(u), w0: Math.max(2, lenBand / DIAL_CELLS), past: bar.start < input.t, behind: count - 1 - index };
  });

  /** A car's length in the closed-up train: never the zoomed band's (a quarter of it at 1小时). */
  const pitch = Math.max(2, band.width / DIAL_CELLS);
  /** The head of the closed-up train: the last car's own place, never past the band's end. */
  const headX = count > 0 ? Math.min(cars[count - 1].x0, band.x + band.width) : band.x + band.width;
  const path = trackPath(lineY, headX, pitch, ring, viewport.width);
  const { turnX, turnR, sideLen, readyR, ringAt, place } = path;
  const quarter = (Math.PI / 2) * turnR;
  const barPitch = (TAU * readyR) / DIAL_CELLS;

  // ---- the run: one car's way along the path, as "how long to here" (the speed on the ring is 1)
  const headFrom = headX - turnX;
  /** Where on the ring a car belongs once the ring is whole. */
  const turnOf = (u: number) => ringAt + Math.PI * readyR + u * TAU * readyR;
  const headEnd = count > 0 ? turnOf(cars[count - 1].u) : ringAt;
  /** In the band a car's length takes as long as a bar's length on the ring: the train is tight at both ends. */
  const bandSpeed = pitch / barPitch;
  const speedAt = (s: number) => {
    if (s <= headFrom) return bandSpeed;
    if (s < headFrom + CATAPULT) return lerp(bandSpeed, FLY, smooth((s - headFrom) / CATAPULT));
    if (s < ringAt - BRAKE) return FLY;
    if (s < ringAt) return lerp(FLY, 1, smooth((s - (ringAt - BRAKE)) / BRAKE));
    return 1;
  };
  const STEP = 2;
  const tableFrom = headFrom - count * pitch - 40;
  const steps = Math.ceil((headEnd - tableFrom) / STEP) + 2;
  const timeTo = new Float64Array(steps + 1);
  for (let index = 1; index <= steps; index += 1) {
    timeTo[index] = timeTo[index - 1] + STEP / speedAt(tableFrom + (index - 0.5) * STEP);
  }
  const timeAt = (s: number) => {
    const at = Math.min(steps, Math.max(0, (s - tableFrom) / STEP));
    const low = Math.floor(at);
    return low >= steps ? timeTo[steps] : lerp(timeTo[low], timeTo[low + 1], at - low);
  };
  /** Where a car is that has been running for `time` (the table read backwards). */
  const whereAt = (time: number) => {
    if (time <= 0) return tableFrom + time * bandSpeed;
    if (time >= timeTo[steps]) return tableFrom + steps * STEP;
    let low = 0;
    let high = steps;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (timeTo[middle] <= time) low = middle;
      else high = middle;
    }
    return tableFrom + (low + (time - timeTo[low]) / (timeTo[high] - timeTo[low])) * STEP;
  };
  const headStart = timeAt(headFrom);
  const runTime = timeAt(headEnd) - headStart;
  /** How long after the car in front a car sets off: a bar's length on the ring. */
  const gap = barPitch;
  const maskX = band.x - 6;

  const frame = (p: number): MorphFrame => {
    const ms = clamp01(p) * MORPH_MS[direction];
    // How far the run is (0 in the band, 1 on the ring), how far the cars have closed up, how much they are seen
    // instead of the pills, how large the ring is against the dial's, and how much of the hand's swell is left.
    let q: number;
    let gathered: number;
    let seen: number;
    let air: number;
    let swell = 0;
    let glass: number | null = null;
    let wave: number | null = null;
    if (opening) {
      q = pace(span(OPEN_TIMES.train, ms));
      gathered = gatherEase(span(OPEN_TIMES.gather, ms));
      seen = smooth(span(OPEN_TIMES.take, ms));
      air = 1 + READY_AIR * (1 - fall(span(OPEN_TIMES.slam, ms)));
      // From the slam on the dial's own ring is on the page.
      if (ms >= OPEN_TIMES.slam[1]) seen = 0;
      glass = smooth(span(OPEN_TIMES.panel, ms));
      if (ms >= OPEN_TIMES.wave[0] && ms < OPEN_TIMES.wave[1]) wave = span(OPEN_TIMES.wave, ms);
    } else {
      // The run backwards. It comes home closed up and stays so: the pills dissolve in over it.
      q = pace(1 - span(CLOSE_TIMES.train, ms));
      gathered = 1;
      seen = 1 - smooth(span(CLOSE_TIMES.give, ms));
      air = 1 + READY_AIR * smooth(span(CLOSE_TIMES.lift, ms));
      swell = 1 - smooth(span(CLOSE_TIMES.settle, ms));
    }
    const result: MorphFrame = { seen, pills: 1 - seen, glass, wave, air, cars: [] };
    if (seen <= 0.002) return result;

    const rIn = ring.rInner * air;
    const clock = headStart + runTime * q;
    const spread = smooth((q - SPREAD_FROM) / (1 - SPREAD_FROM));
    const settled = smooth((q - 0.82) / 0.18);

    cars.forEach((car, index) => {
      // Before the run: from its own place in the band to its place in the closed-up train.
      const packed = headX - car.behind * pitch;
      const before = lerp(car.x0, packed, gathered) - packed;
      // The run: the head's, as long ago as it is ahead.
      let s = whereAt(clock - car.behind * gap) + before;
      // On the ring, at the end, to the hour it stands for.
      s += (turnOf(car.u) - (headEnd - car.behind * barPitch)) * spread;

      // What it is: a pill's slice in the band, the dial's bar from the brake on.
      const k = smooth((s - headFrom) / Math.max(1, ringAt - headFrom));
      const bar = car.bar.length * unit * air;
      let across = lerp(pillHeight, bar, k);
      // A slice of a zoomed band's pill shrinks to a car's length as the train closes up. It never reaches past the
      // mouth: it is a car's length by the time it gets there, and no longer from there on.
      const sliced = lerp(car.w0, pitch, gathered);
      const slice = Math.min(sliced, s > 0 ? pitch : Math.max(pitch, -2 * s));
      let along = lerp(slice, input.barWidth * unit * air, k);
      let inward = 0;
      if (swell > 0) {
        const m = swell * input.swellAt(car.bar.index, playhead);
        across += m * 24 * unit;
        along += m * 2.8 * unit;
        inward = m * 3 * unit;
      }
      let [x, y, turn] = place(s, rIn);
      // Centred on the path as a pill; standing on it with its inner edge once it is a bar. "Out" is to the left of
      // the way it heads: up on the band's line, away from the centre on the ring.
      const out = lerp(0, across / 2, k) - inward;
      x += out * Math.sin(turn);
      y -= out * Math.cos(turn);
      const level = s <= 0;
      const hidden =
        x < -80 || x > viewport.width + 80 || y < -80 || y > viewport.height + 80 || (level && x + along / 2 <= maskX);
      // A slice of a pill is a rectangle too (rounded slices side by side would be a row of beads).
      const corner = Math.min(lerp(3, input.barCorner * unit * air, k), along / 2, across / 2);
      // Off the page from the band's end on: the further along, the higher; down again with the slam.
      const lift = smooth(s / Math.max(1, quarter * 2 + sideLen)) * Math.max(0, (air - 1) / READY_AIR);
      result.cars.push({ car: index, s, x, y, turn, along, across, corner, lift, clipped: level, settled, hidden });
    });
    return result;
  };

  return { direction, path, cars, unit, pitch, maskX, pillHeight, frame };
}

// ---------------------------------------------------------------------------------------------------------------
// The wave of the slam
//
// Nothing is drawn. The dial's panel is seen through moving water: an SVG displacement filter on the panel bends
// its own picture along uneven wave fronts that start on the ring. At each of the panel's four edges the wave turns
// back, which is the same wave coming from a mirror image of the ring beyond that edge. One texture holds the fronts
// (red and green are the push along x and y); they only grow, so the fronts travel, and their strength falls away.

export const WAVE_REACH = 330;
/** Small against the width of a front, or the picture folds over itself and tears instead of bending. */
export const WAVE_PUSH = 40;
export const WAVE_SIZE = 320;
export const WAVE_FRONTS: readonly { r: number; w: number; a: number; seed: number }[] = [
  { r: 0.8, w: 0.12, a: 1, seed: 0.7 },
  { r: 0.57, w: 0.1, a: 0.6, seed: 2.9 },
  { r: 0.35, w: 0.09, a: 0.38, seed: 4.4 },
];

/** The push of the wave texture, `size`² cells of (x, y), each −1..1: outward on one side of a front, in on the other. */
export function waveField(size = WAVE_SIZE): Float32Array {
  const push = new Float32Array(size * size * 2);
  waveRows(push, size, 0, size);
  return push;
}

/**
 * Works out rows `from`..`to` (exclusive) of the wave texture into `push` (`size`² cells of (x, y)), as waveField
 * does for all of them: the texture can be made a few rows at a time, while the browser is idle.
 */
export function waveRows(push: Float32Array, size: number, from: number, to: number): void {
  for (let y = from; y < Math.min(to, size); y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = ((x + 0.5) / size) * 2 - 1;
      const v = ((y + 0.5) / size) * 2 - 1;
      const r = Math.hypot(u, v);
      const phi = Math.atan2(u, -v);
      let sum = 0;
      for (const front of WAVE_FRONTS) {
        const at =
          front.r *
          (1 + 0.05 * Math.sin(3 * phi + front.seed) + 0.032 * Math.sin(5 * phi + 2.3 * front.seed) + 0.018 * Math.sin(8 * phi + 4.1 * front.seed));
        const q = (r - at) / front.w;
        sum += front.a * (0.7 + 0.3 * Math.sin(2 * phi + 1.7 * front.seed)) * -q * Math.exp(-q * q) * 2.33;
      }
      sum = Math.max(-1, Math.min(1, sum)) * smooth((0.985 - r) / 0.07);
      const at = (y * size + x) * 2;
      push[at] = r > 1e-4 ? (sum * u) / r : 0;
      push[at + 1] = r > 1e-4 ? (sum * v) / r : 0;
    }
  }
}

/** Half the side of the wave texture's square at wave progress `k`, for a ring of radius `ringR` px. */
export const waveHalf = (k: number, ringR: number): number => (ringR + WAVE_REACH * easeOutCubic(k)) / WAVE_FRONTS[0].r;

/** The displacement's scale at wave progress `k`: up within the first 6%, then falling away. */
export const waveScale = (k: number): number => WAVE_PUSH * Math.pow(1 - clamp01(k), 1.4) * smooth(k / 0.06);

/** The ring's centre and its four mirror images beyond the edges of a panel `width` × `height`. */
export function waveSources(cx: number, cy: number, width: number, height: number): { x: number; y: number; flip: "none" | "x" | "y" }[] {
  return [
    { x: cx, y: cy, flip: "none" },
    { x: -cx, y: cy, flip: "x" },
    { x: 2 * width - cx, y: cy, flip: "x" },
    { x: cx, y: -cy, flip: "y" },
    { x: cx, y: 2 * height - cy, flip: "y" },
  ];
}

// ---------------------------------------------------------------------------------------------------------------
// The preview's held frames

/**
 * A transition held at one progress, for the browser preview's screenshots (scripts/ui-preview sets it; the app
 * never does): the next transition in `direction` draws p once and stays there. Null plays transitions.
 */
export const morphHold: { current: { direction: MorphDirection; p: number } | null } = { current: null };
