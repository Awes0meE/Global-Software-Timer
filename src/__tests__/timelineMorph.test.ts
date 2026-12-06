import { describe, expect, it } from "vitest";
import { BAR_RX, BAR_W, RING_IN, ringInViewport, swellAt } from "../timeline/dial";
import {
  BRAKE,
  CATAPULT,
  CLOSE_TIMES,
  FLY,
  MORPH_BEATS,
  MORPH_MS,
  OPEN_TIMES,
  READY_AIR,
  SPREAD_FROM,
  THUD_FRAMES,
  THUD_MS,
  TURN_MARGIN,
  TURN_ROOM,
  WAVE_FRONTS,
  WAVE_PUSH,
  cubicBezier,
  morphPlan,
  pageFades,
  phaseAt,
  revealProgress,
  thudProgress,
  trackPath,
  waveField,
  waveHalf,
  waveRows,
  waveScale,
  waveSources,
  type MorphBar,
  type MorphDirection,
  type MorphInput,
} from "../timeline/morph";

const HOUR = 3_600_000;
const DAY_START = new Date(2026, 10, 28).getTime();
const DAY_END = DAY_START + 24 * HOUR;
const CELL = HOUR / 4;

// The 1440×900 layout of the preview: the band's plot, its first pill and the dial (measured in the browser).
const BAND = { x: 466, y: 304, width: 924, height: 52 };
const PILL = { top: 310, height: 32 };
const RING = ringInViewport({ left: 294, top: 108, width: 728 });

/** Bars in cells 8–23 (02:00–06:00) and 40–87 (10:00–22:00); every fifth hollow. */
const BARS: MorphBar[] = [...Array.from({ length: 16 }, (_, i) => 8 + i), ...Array.from({ length: 48 }, (_, i) => 40 + i)].map(
  (index) => ({ index, start: DAY_START + index * CELL, idle: index % 5 === 0, length: 12 + (index % 13) }),
);

const input = (direction: MorphDirection, extra: Partial<MorphInput> = {}): MorphInput => ({
  direction,
  viewport: { width: 1440, height: 900 },
  band: BAND,
  pill: PILL,
  ring: RING,
  dayStart: DAY_START,
  dayEnd: DAY_END,
  viewStart: DAY_START + HOUR,
  viewEnd: DAY_END,
  t: DAY_START + 22 * HOUR,
  bars: BARS,
  swellAt,
  barWidth: BAR_W,
  barCorner: BAR_RX,
  ...extra,
});

/** A car's angle on the dial, degrees clockwise from 00 at the top. */
const angleOf = (x: number, y: number) => ((Math.atan2(x - RING.cx, -(y - RING.cy)) * 180) / Math.PI + 360) % 360;
const cellAngle = (index: number) => ((index + 0.5) / 96) * 360;
const angleGap = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
const msOf = (direction: MorphDirection, ms: number) => ms / MORPH_MS[direction];

describe("the mock's times", () => {
  it("keeps the approved durations and beats", () => {
    expect(MORPH_MS).toEqual({ open: 2140, close: 1840 });
    expect(MORPH_BEATS.open).toEqual({ focus: [0, 300], stretch: [0, 480], bend: [0, 480], drop: [1400, 1540], reveal: [1540, 2140] });
    expect(MORPH_BEATS.close).toEqual({ reveal: [0, 260], drop: [240, 440], bend: [380, 1620], stretch: [1000, 1560], focus: [1590, 1840] });
  });

  it("starts the pills, the closing up and the catapult together, and slams at 1.4 s for 0.14 s", () => {
    expect([OPEN_TIMES.take[0], OPEN_TIMES.gather[0], OPEN_TIMES.train[0]]).toEqual([0, 0, 0]);
    expect(OPEN_TIMES.take[1]).toBe(130);
    expect(OPEN_TIMES.gather[1]).toBe(250);
    expect(OPEN_TIMES.slam).toEqual([1400, 1540]);
    expect(OPEN_TIMES.wave).toEqual([1540, 2140]);
    // The 回放 panel comes up from 0.22 s and is there by 0.64 s, well before the slam.
    expect(OPEN_TIMES.panel).toEqual([220, 640]);
    expect(CLOSE_TIMES).toEqual({ settle: [0, 160], lift: [240, 440], train: [380, 1620], give: [1590, 1840] });
  });

  it("keeps the path and speed constants", () => {
    expect({ READY_AIR, TURN_MARGIN, FLY, CATAPULT, BRAKE, SPREAD_FROM }).toEqual({
      READY_AIR: 0.12,
      TURN_MARGIN: 44,
      FLY: 5,
      CATAPULT: 46,
      BRAKE: 84,
      SPREAD_FROM: 0.8,
    });
  });

  it("names the beat at a progress, `done` from the end", () => {
    expect(phaseAt(0, "open")).toBe("bend");
    expect(phaseAt(msOf("open", 1399), "open")).toBe("bend");
    expect(phaseAt(msOf("open", 1400), "open")).toBe("drop");
    expect(phaseAt(msOf("open", 1540), "open")).toBe("reveal");
    expect(phaseAt(1, "open")).toBe("done");
    expect(phaseAt(0, "close")).toBe("reveal");
    expect(phaseAt(msOf("close", 400), "close")).toBe("bend");
    expect(phaseAt(msOf("close", 1700), "close")).toBe("focus");
  });

  it("places the entrance and the thud from the slam on", () => {
    expect(revealProgress(msOf("open", 1539), 1400)).toBeNull();
    expect(revealProgress(msOf("open", 1540 + 350), 1400)).toBeCloseTo(0.25);
    expect(revealProgress(1, 1400)).toBeCloseTo(600 / 1400);
    expect(thudProgress(msOf("open", 1540 + 280))).toBeCloseTo(0.5);
    expect(thudProgress(msOf("open", 1540 + THUD_MS))).toBeNull();
    // Pressed about 3 %, back a little past its size, still.
    expect(Math.min(...THUD_FRAMES.map((frame) => frame.scale))).toBeCloseTo(0.968);
    expect(Math.max(...THUD_FRAMES.map((frame) => frame.scale))).toBeGreaterThan(1);
    expect(THUD_FRAMES[THUD_FRAMES.length - 1].scale).toBe(1);
  });
});

describe("curves", () => {
  it("matches a CSS cubic-bezier at its ends and in between", () => {
    const linear = cubicBezier(0, 0, 1, 1);
    for (const x of [0, 0.25, 0.5, 0.9, 1]) expect(linear(x)).toBeCloseTo(x, 3);
    const ease = cubicBezier(0.65, 0, 0.35, 1);
    expect(ease(0.5)).toBeCloseTo(0.5, 3);
    expect(ease(0.1)).toBeLessThan(0.05);
    expect(ease(0.9)).toBeGreaterThan(0.95);
  });

  it("fades the pages in one slope each: the main view gone within 0.48 s, back over `stretch`", () => {
    const open = pageFades("open");
    const track = open.find((fade) => fade.parts === "track")!;
    expect(track.frames.map((frame) => frame.opacity)).toEqual([1, 0, 0]);
    expect(track.frames[1].offset * MORPH_MS.open).toBeCloseTo(480);
    const close = pageFades("close");
    const back = close.find((fade) => fade.parts === "track")!;
    expect(back.frames.map((frame) => frame.offset * MORPH_MS.close)).toEqual([0, 1000, 1560, 1840].map((ms) => expect.closeTo(ms, 6)));
    // What the dial says about the instant goes before its ground.
    const core = close.find((fade) => fade.parts === "core")!;
    const ground = close.find((fade) => fade.parts === "replay")!;
    expect(core.frames[1].offset).toBeLessThan(ground.frames[2].offset);
    // Every change of opacity eases in and out; nothing is uniform.
    for (const fade of [...open, ...close]) {
      fade.frames.slice(0, -1).forEach((frame, index) => {
        if (frame.opacity === fade.frames[index + 1].opacity) return;
        expect(frame.easing ?? "linear", `${fade.parts} at ${frame.offset}`).toMatch(/cubic-bezier/);
      });
    }
  });
});

describe("the path", () => {
  const lineY = PILL.top + PILL.height / 2;
  const path = trackPath(lineY, 1380, 12, RING, 1440);

  it("is one unbroken line: band, turn, straight, turn, lower line, ring", () => {
    const ends = [0, (Math.PI / 2) * path.turnR, (Math.PI / 2) * path.turnR + path.sideLen, Math.PI * path.turnR + path.sideLen, path.ringAt];
    for (const s of ends) {
      const [x0, y0] = path.place(s - 0.01, path.readyR);
      const [x1, y1] = path.place(s + 0.01, path.readyR);
      expect(Math.hypot(x1 - x0, y1 - y0), `at ${s}`).toBeLessThan(0.05);
    }
  });

  it("turns down at the band's right-hand end as widely as the window allows, with a straight between", () => {
    expect(path.turnX + path.turnR).toBeLessThanOrEqual(1440 - TURN_MARGIN);
    expect(path.sideLen).toBeGreaterThan(0);
    const [, , heading] = path.place((Math.PI / 2) * path.turnR + path.sideLen / 2, path.readyR);
    expect(heading).toBeCloseTo(Math.PI / 2);
  });

  it("comes back on the line that touches the ready ring's lowest point, 12 % larger than the dial's ring", () => {
    expect(path.readyR).toBeCloseTo(RING.rInner * 1.12);
    expect(path.lowY).toBeCloseTo(RING.cy + path.readyR);
    const [x, y, heading] = path.place(path.ringAt, path.readyR);
    expect(x).toBeCloseTo(RING.cx);
    expect(y).toBeCloseTo(path.lowY);
    expect(heading).toBeCloseTo(Math.PI);
    // Then up the ring clockwise: a quarter of it later the path is at 9 o'clock.
    const [x9, y9] = path.place(path.ringAt + (Math.PI / 2) * path.readyR, path.readyR);
    expect(x9).toBeCloseTo(RING.cx - path.readyR);
    expect(y9).toBeCloseTo(RING.cy);
  });

  it("keeps a turn of at least 34 px in a narrow window", () => {
    const narrow = trackPath(lineY, 980, 12, ringInViewport({ left: 250, top: 100, width: 600 }), 1020);
    expect(narrow.turnR).toBeGreaterThanOrEqual(34);
  });
});

describe("frames", () => {
  it("draws nothing at the click: the band's own pills are the first picture", () => {
    const frame = morphPlan(input("open")).frame(0);
    expect(frame.pills).toBe(1);
    expect(frame.cars).toEqual([]);
  });

  it("takes over from the pills at their places and closes them up to the right", () => {
    const plan = morphPlan(input("open"));
    const first = plan.frame(msOf("open", 4));
    expect(first.pills).toBeLessThan(1);
    for (const car of first.cars) {
      const own = plan.cars[car.car];
      // A car past the mouth takes over on the turn (TURN_ROOM): see the late-day test.
      if (own.x0 > plan.path.turnX) continue;
      expect(car.y).toBeCloseTo(PILL.top + PILL.height / 2, 0);
      expect(Math.abs(car.x - own.x0)).toBeLessThan(6);
    }
    const tight = plan.frame(msOf("open", 250));
    const inBand = tight.cars.filter((car) => car.s < -60).sort((a, b) => a.x - b.x);
    for (let i = 1; i < inBand.length; i += 1) expect(inBand[i].x - inBand[i - 1].x).toBeCloseTo(plan.pitch, 0);
    // Cars left of the band's left-hand end are under it.
    for (const car of tight.cars.filter((item) => item.clipped && item.x + item.along / 2 <= plan.maskX)) expect(car.hidden).toBe(true);
  });

  it("shoots the head off at once, flies FLY times faster between the catapult and the brake", () => {
    const plan = morphPlan(input("open"));
    const head = (ms: number) => { const { cars } = plan.frame(msOf("open", ms)); return cars[cars.length - 1].s; };
    expect(head(40)).toBeGreaterThan(head(4) + 1);
    // Every car makes the same run a beat after the one ahead, so the spacing of two neighbours is the local speed:
    // a car's length in the band, FLY bars' length in flight, a bar's length on the ring.
    const { ringAt, readyR } = plan.path;
    const bar = (2 * Math.PI * readyR) / 96;
    // Closed up and not yet spreading to their hours.
    const instants = [300, 400, 500, 600].map((ms) => plan.frame(msOf("open", ms)).cars);
    const spacing = (inside: (s: number) => boolean) =>
      instants.flatMap((cars) => cars.slice(1).flatMap((car, i) => (inside(car.s) && inside(cars[i].s) ? [car.s - cars[i].s] : [])));
    const band = spacing((s) => s < -40);
    const flight = spacing((s) => s > CATAPULT + 10 && s < ringAt - BRAKE - 10);
    const ring = spacing((s) => s > ringAt + 10);
    expect(band.length * flight.length * ring.length).toBeGreaterThan(0);
    for (const gap of band) expect(gap).toBeCloseTo(plan.pitch, 0);
    for (const gap of flight) expect(gap / bar).toBeCloseTo(FLY, 1);
    for (const gap of ring) expect(gap / bar).toBeCloseTo(1, 1);
  });

  it("winds the day onto the ready ring with 00 at the top, every car at its own hour", () => {
    const frame = morphPlan(input("open")).frame(msOf("open", 1400));
    expect(frame.air).toBeCloseTo(1 + READY_AIR);
    for (const car of frame.cars) {
      const bar = BARS[car.car];
      expect(angleGap(angleOf(car.x, car.y), cellAngle(bar.index)), `cell ${bar.index}`).toBeLessThan(0.5);
      expect(car.settled).toBe(1);
    }
  });

  it("slams straight down onto the dial's ring, and from the slam on the dial's own ring is on the page", () => {
    const plan = morphPlan(input("open"));
    const landing = plan.frame(msOf("open", 1539.99));
    expect(landing.air).toBeLessThan(1.002);
    for (const car of landing.cars) {
      const bar = BARS[car.car];
      // Its inner edge on the dial's ring, its middle half a bar further out.
      const r = Math.hypot(car.x - RING.cx, car.y - RING.cy);
      expect(r).toBeCloseTo(RING.rInner + (bar.length * plan.unit) / 2, 0);
      expect(angleGap(angleOf(car.x, car.y), cellAngle(bar.index))).toBeLessThan(0.5);
    }
    const after = plan.frame(msOf("open", 1540));
    expect(after.cars).toEqual([]);
    expect(after.wave).toBe(0);
    expect(plan.frame(1).wave).toBeNull();
    expect(plan.frame(msOf("open", 640)).glass).toBe(1);
    expect(plan.frame(msOf("open", 220)).glass).toBe(0);
  });

  it("closes from the dial's own ring, swollen at the hand, and comes home as one train under the pills", () => {
    const plan = morphPlan(input("close", { t: DAY_START + 12 * HOUR }));
    const start = plan.frame(0);
    expect(start.air).toBe(1);
    expect(start.pills).toBe(0);
    for (const car of start.cars) expect(angleGap(angleOf(car.x, car.y), cellAngle(BARS[car.car].index))).toBeLessThan(0.5);
    const atHand = start.cars.find((car) => BARS[car.car].index === 48)!;
    const away = start.cars.find((car) => BARS[car.car].index === 60)!;
    expect(atHand.across).toBeGreaterThan(BARS[atHand.car].length * plan.unit + 10);
    expect(away.across).toBeCloseTo(BARS[away.car].length * plan.unit);
    const lifted = plan.frame(msOf("close", 440));
    expect(lifted.air).toBeCloseTo(1 + READY_AIR);
    const home = plan.frame(msOf("close", 1620));
    const shown = home.cars.filter((car) => !car.hidden && car.s <= 0).sort((a, b) => a.x - b.x);
    expect(shown.length).toBeGreaterThan(10);
    for (const car of shown) expect(car.y).toBeCloseTo(PILL.top + PILL.height / 2, 0);
    for (let i = 1; i < shown.length; i += 1) expect(shown[i].x - shown[i - 1].x).toBeCloseTo(plan.pitch, 0);
    expect(plan.frame(1).pills).toBe(1);
    expect(plan.frame(1).cars).toEqual([]);
  });

  it("is a pure function of p: any order, any number of times, the same frame", () => {
    const plan = morphPlan(input("open"));
    const ps = [0.9, 0.1, 0.5, 0.3, 0.66];
    const once = ps.map((p) => plan.frame(p));
    const again = [...ps].reverse().map((p) => plan.frame(p)).reverse();
    expect(again).toEqual(once);
    expect(morphPlan(input("open")).frame(0.5)).toEqual(plan.frame(0.5));
  });

  it("copes with a day without bars", () => {
    const plan = morphPlan(input("open", { bars: [] }));
    expect(plan.frame(0.5).cars).toEqual([]);
  });
});

describe("a zoomed 视窗, or 此刻 at the band's right-hand end", () => {
  // 1小时 round 21:30: a quarter hour is a quarter of the band, and the last car stands at the band's right-hand end.
  const zoomed = (direction: MorphDirection) =>
    input(direction, { viewStart: DAY_START + 21 * HOUR, viewEnd: DAY_START + 22 * HOUR, t: DAY_START + 22 * HOUR });
  const ms = [4, 60, 120, 180, 250, 300, 400, 500, 600, 800, 1000, 1200, 1399];
  const pitch24 = BAND.width / 96;

  it("closes the cars up as long as a quarter hour is on the whole day's band, not as wide as the zoomed pills", () => {
    const plan = morphPlan(zoomed("open"));
    expect(plan.cars[0].w0).toBeGreaterThan(200);
    expect(plan.pitch).toBeCloseTo(pitch24);
    const tight = plan.frame(msOf("open", 250));
    const inBand = tight.cars.filter((car) => car.s < -60).sort((a, b) => a.x - b.x);
    expect(inBand.length).toBeGreaterThan(2);
    for (let i = 1; i < inBand.length; i += 1) expect(inBand[i].x - inBand[i - 1].x).toBeCloseTo(pitch24, 0);
  });

  it("never draws a car past the mouth longer than the whole day's car, nor a slice in the band reaching past the mouth", () => {
    for (const direction of ["open", "close"] as const) {
      const plan = morphPlan(zoomed(direction));
      // The dial's bar in the air, and on a closing the hand's swell it starts from.
      const bar = (BAR_W + 2.8) * plan.unit * (1 + READY_AIR);
      for (let at = 0; at <= 1400; at += 5) {
        for (const car of plan.frame(msOf(direction, at)).cars) {
          const label = `${direction} ${at} ms, s ${car.s.toFixed(1)}`;
          if (car.s > 0) expect(car.along, label).toBeLessThanOrEqual(Math.max(pitch24, bar) + 0.01);
          else expect(car.along / 2, label).toBeLessThanOrEqual(Math.max(pitch24 / 2, -car.s) + 0.01);
        }
      }
    }
  });

  it("still turns down in a round turn: the mouth moves left of 此刻 rather than squeeze the turn", () => {
    const plan = morphPlan(zoomed("open"));
    const { turnR, lowY, lineY, turnX } = plan.path;
    expect(turnR).toBeCloseTo(Math.min((lowY - lineY) / 2, TURN_ROOM));
    expect(turnX + turnR).toBeLessThanOrEqual(1440 - TURN_MARGIN);
  });

  it("turns as round late in the day at 24小时 too; the cars past the mouth take over on the turn", () => {
    const plan = morphPlan(input("open", { viewStart: DAY_START, viewEnd: DAY_END, t: DAY_START + 23.9 * HOUR }));
    const { turnR, lowY, lineY, turnX } = plan.path;
    expect(turnR).toBeCloseTo(Math.min((lowY - lineY) / 2, TURN_ROOM));
    // A car past the mouth takes over on the turn, as far along it as its pill was past the mouth (its pill dissolves
    // while it is seen, within 130 ms): nothing of the train jumps.
    const first = plan.frame(msOf("open", 4));
    expect(first.cars.some((car) => car.s > 20)).toBe(true);
    for (const car of first.cars) expect(Math.abs(car.s - (plan.cars[car.car].x0 - turnX))).toBeLessThan(10);
    // From frame to frame a car moves no further than its way along the path: no jump where the line meets the turn.
    let last = first.cars;
    for (let at = 6; at <= 400; at += 2) {
      const now = plan.frame(msOf("open", at)).cars;
      for (const car of now) {
        const before = last.find((item) => item.car === car.car)!;
        expect(Math.hypot(car.x - before.x, car.y - before.y), `${at} ms`).toBeLessThanOrEqual(Math.abs(car.s - before.s) * 1.1 + 2);
      }
      last = now;
    }
  });
});

describe("the wave", () => {
  const field = waveField(64);

  it("pushes at most 1 each way, and nothing at the texture's edge", () => {
    let max = 0;
    for (const value of field) max = Math.max(max, Math.abs(value));
    expect(max).toBeLessThanOrEqual(1);
    expect(max).toBeGreaterThan(0.3);
    // A corner cell and the middle of each side.
    for (const [x, y] of [[0, 0], [63, 63], [0, 32], [32, 0]]) {
      const at = (y * 64 + x) * 2;
      expect(Math.hypot(field[at], field[at + 1])).toBeLessThan(1e-3);
    }
  });

  it("is the same texture when it is made a few rows at a time", () => {
    const sliced = new Float32Array(64 * 64 * 2);
    for (let from = 0; from < 64; from += 7) waveRows(sliced, 64, from, from + 7);
    expect(Array.from(sliced)).toEqual(Array.from(field));
  });

  it("rises at once and dies away, always less than a front is wide", () => {
    expect(waveScale(0)).toBe(0);
    expect(waveScale(1)).toBe(0);
    expect(waveScale(0.06)).toBeGreaterThan(WAVE_PUSH * 0.8);
    // The smallest ring a window draws is still about 200 px.
    const ringR = (RING_IN / 720) * 520;
    for (let k = 0; k <= 1; k += 0.02) expect(waveScale(k)).toBeLessThan(WAVE_FRONTS[0].w * waveHalf(k, ringR));
  });

  it("bounces off the panel's four edges from mirrored sources", () => {
    const sources = waveSources(300, 400, 800, 900);
    expect(sources).toEqual([
      { x: 300, y: 400, flip: "none" },
      { x: -300, y: 400, flip: "x" },
      { x: 1300, y: 400, flip: "x" },
      { x: 300, y: -400, flip: "y" },
      { x: 300, y: 1400, flip: "y" },
    ]);
  });
});
