/**
 * The replay page's frame loop (回放页): the playhead, the hand that follows it, the lit and swollen bars, the
 * scale inked up to the hand, the e-ink clock and the 本段 bar. Everything that changes from frame to frame is
 * written straight to the DOM from one requestAnimationFrame loop; React hears only `onSay` (the instant the readout
 * should describe, at most every HOLD ms while playing) and `onStop` (playback reached its end).
 *
 * The loop runs only while something moves: playback, the hand settling or sweeping, the entrance's swing, the
 * pointer's swell rising, gliding or sinking. Paused with the pointer away, no frame is asked for.
 */
import { motionReduced, motionScale } from "../motion";
import {
  CELL_DEG,
  DIAL_CELLS,
  SWEEP_FROM,
  barRect,
  cellsAt,
  playbackEnd,
  playStep,
  swellFor,
  swellRange,
  sweepMs,
} from "../timeline/dial";
import { readoutClockParts, type Interval, type TimelineDay } from "../timeline/model";

/** While playing, the readout and the hub say something new at most this often, ms before 动画速度. */
export const HOLD_MS = 340;
/** The e-ink clock prints at most this often, ms. */
const CLOCK_EVERY = 90;
/** The cells of the 本段 bar. */
export const SEGMENT_BAR_CELLS = 32;
/** The entrance, ms before 动画速度: the hand waits at 00, then swings to the playhead. */
export const HAND_AT = 300;
export const HAND_DUR = 860;
/** How long the hand takes to land at the end of playback, as a share of a second's travel (ms of real time). */
const LANDING_MS = 380;
const HOUR = 3_600_000;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
export const easeInOut = (p: number) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);

/** What the loop writes to in the dial. */
export interface DialNodes {
  /** Turned to the hand's angle (a CSS rotate about its centre). */
  hand: HTMLElement | SVGElement;
  /** The scale's mask: its dash runs up to the hand. */
  sweep: SVGElement | null;
  /** The bars by cell index (none where nothing had the 专注) and their lengths at rest. */
  bars: (SVGRectElement | undefined)[];
  lengths: number[];
  /** The dial as a slider (role="slider"): its value follows the instant the readout describes. */
  slider?: HTMLElement | null;
}

/** What the loop writes to in the readout. */
export interface ReadoutNodes {
  clock: HTMLElement | null;
  /** The clock's UTC offset, on a wall-clock time a 25-hour day repeats (empty otherwise). */
  zone?: HTMLElement | null;
  /** The 本段 bar's ink, clipped to how far the hand has got into the stretch. */
  segment: HTMLElement | null;
}

export interface EngineEvents {
  /** The instant the readout and the hub should describe now. */
  onSay: (t: number) => void;
  /** Playback reached its end and stopped on its own. */
  onStop: () => void;
}

export class ReplayEngine {
  private day: TimelineDay;
  private readonly events: EngineEvents;
  private playing = false;
  /** Minutes of the day per second. */
  private speed = 60;
  /** The playhead, and the instant the hand shows. */
  private target: number;
  private shown: number;
  private lastTarget: number;
  /** Day-ms per ms of real time. */
  private vel = 0;
  /** The pace playback runs at, smoothed. */
  private pace = 0;
  private omega = 20;
  private landing = false;
  private sweep: { from: number; to: number; start: number; dur: number } | null = null;
  private frame = 0;
  private last = 0;
  private lit = -1;
  private swollen = new Set<number>();
  /** The pointer over the bars, in cells from 00:00 (it glides), where it is going, and how much of its swell is up. */
  private hoverAt = 0;
  private hoverTo = 0;
  private hoverOn = false;
  private hoverAmp = 0;
  /** 0..1: how far the hand has swung from 00 to where it belongs (the entrance). */
  private swing = 1;
  private swingStart = 0;
  private swingDur = 0;
  private dragging = false;
  private dial: DialNodes | null = null;
  private readout: ReadoutNodes = { clock: null, zone: null, segment: null };
  private range: Interval | null = null;
  private said = { t: Number.NaN, at: -Infinity };
  private clock = { text: "", wrote: -Infinity, timer: 0 };
  private segmentCells = -1;
  /** What the slider says after the clock: the readout's title of the instant. */
  private sliderTitle = "";

  constructor(day: TimelineDay, t: number, events: EngineEvents) {
    this.day = day;
    this.events = events;
    const start = this.clampT(t);
    this.target = start;
    this.shown = start;
    this.lastTarget = start;
  }

  // ---- What the page tells the loop ----------------------------------------------------------------------------

  /**
   * A new read of the day. Another date starts over at `t`; a refresh of the same date keeps the playhead, except
   * that a hand resting at 此刻 stays at 此刻 as it moves on.
   */
  setDay(day: TimelineDay, t: number): void {
    const other = day.date !== this.day.date;
    const atNow = !this.playing && this.day.isToday && this.target === playbackEnd(this.day);
    this.day = day;
    if (!other && atNow) {
      this.target = playbackEnd(day);
      if (motionReduced()) this.shown = this.lastTarget = this.target;
      this.kick();
    }
    if (other) {
      this.playing = false;
      this.sweep = null;
      this.landing = false;
      this.vel = 0;
      this.target = this.shown = this.lastTarget = this.clampT(t);
    } else {
      this.target = this.clampT(this.target);
      this.shown = this.clampT(this.shown);
    }
    this.lit = -1;
    this.say(true);
    this.apply();
  }

  setPlaying(playing: boolean): void {
    if (this.playing === playing) return;
    this.playing = playing;
    if (!playing) this.omega = 20;
    this.kick();
  }

  setSpeed(minutesPerSecond: number): void {
    this.speed = minutesPerSecond;
  }

  /** The 专注 stretch the readout describes: the 本段 bar fills as the hand crosses it. */
  setRange(range: Interval | null): void {
    this.range = range;
    this.segmentCells = -1;
    this.writeReadout(true);
  }

  attachDial(nodes: DialNodes | null): void {
    this.dial = nodes;
    this.lit = -1;
    this.swollen = new Set();
    this.apply();
    this.writeSlider();
  }

  /** The readout's title of the instant it describes, for the slider's spoken value. */
  setSliderTitle(title: string): void {
    this.sliderTitle = title;
    this.writeSlider();
  }

  attachReadout(nodes: ReadoutNodes): void {
    this.readout = nodes;
    this.segmentCells = -1;
    this.clock.text = "";
    this.clock.wrote = -Infinity;
    this.writeReadout(true);
  }

  /** The playhead. */
  get playhead(): number {
    return this.target;
  }

  /** The instant the hand shows now. */
  get handAt(): number {
    return this.shown;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  /** A frame is asked for (the loop is running). */
  get running(): boolean {
    return this.frame !== 0;
  }

  /**
   * Move the playhead. A long way (more than SWEEP_FROM degrees, not while dragging) sweeps the hand over with an
   * ease; a short one, or a drag, lets it follow on a spring.
   */
  seek(t: number): void {
    const next = this.clampT(t);
    this.sweep = null;
    if (!this.playing) {
      const deg = (Math.abs(next - this.shown) / this.span()) * 360;
      this.omega = this.dragging ? 34 : 20;
      if (!this.dragging && deg > SWEEP_FROM && !motionReduced()) {
        this.landing = false;
        this.sweep = { from: this.shown, to: next, start: performance.now(), dur: sweepMs(deg) * motionScale() };
      }
    }
    if (this.landing && next < this.shown) this.landing = false;
    this.target = next;
    if (motionReduced()) {
      // Nothing glides: the hand is simply there.
      this.shown = this.lastTarget = next;
      this.vel = 0;
      this.apply();
    }
    this.say(true);
    this.kick();
  }

  /** The pointer took the hand (true) or let it go. */
  setDragging(dragging: boolean): void {
    this.dragging = dragging;
    if (dragging) this.hoverOn = false;
  }

  /** The pointer is over the bars at `cells` cells into the day, or (null) away from them. */
  hover(cells: number | null): void {
    if (cells === null) {
      if (!this.hoverOn) return;
      this.hoverOn = false;
    } else {
      // The swell comes up where the pointer is and glides after it.
      if (!this.hoverOn && this.hoverAmp < 0.02) this.hoverAt = cells;
      this.hoverTo = cells;
      this.hoverOn = true;
    }
    this.kick();
  }

  /**
   * The entrance's swing of the hand. `hidden`: the hand waits at 00. `in`: it swings from 00 to the playhead
   * (HAND_AT, HAND_DUR). `shown`: it is there at once. `frozen` (0..1 of `totalMs`): the swing held at that point
   * of the entrance.
   */
  reveal(mode: "hidden" | "in" | "shown", frozen: number | null, totalMs: number): void {
    this.swingDur = 0;
    if (mode === "shown") this.swing = 1;
    else if (frozen !== null) this.swing = easeInOut(clamp01((frozen * totalMs - HAND_AT) / HAND_DUR));
    else if (mode === "hidden") this.swing = 0;
    else if (motionReduced()) this.swing = 1;
    else {
      this.swing = 0;
      this.swingStart = performance.now() + HAND_AT * motionScale();
      this.swingDur = HAND_DUR * motionScale();
      this.kick();
    }
    this.apply();
  }

  /**
   * Stops the loop and the clock's pending print. The page calls it when it unmounts; anything that moves the
   * engine afterwards (React's development remount) starts the loop again.
   */
  dispose(): void {
    if (this.frame !== 0) cancelAnimationFrame(this.frame);
    this.frame = 0;
    window.clearTimeout(this.clock.timer);
    this.clock.timer = 0;
  }

  // ---- The loop ------------------------------------------------------------------------------------------------

  private span(): number {
    return Math.max(1, this.day.dayEnd - this.day.dayStart);
  }

  private clampT(t: number): number {
    return Math.min(Math.max(t, this.day.dayStart), playbackEnd(this.day));
  }

  private kick(): void {
    if (this.frame !== 0) return;
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.step);
  }

  /** Tells the page what to describe: at once when paused, every HOLD ms while playing, at once after a long jump. */
  private say(now = false): void {
    if (this.target === this.said.t) return;
    const stamp = performance.now();
    if (now || !this.playing || stamp - this.said.at >= HOLD_MS * motionScale() || Math.abs(this.target - this.said.t) > 2 * HOUR) {
      this.said = { t: this.target, at: stamp };
      this.events.onSay(this.target);
      this.writeSlider();
    }
  }

  /** The slider's value: the day's minute of the instant described, and its clock and title in words. */
  private writeSlider(): void {
    const node = this.dial?.slider;
    if (!node) return;
    const t = Number.isNaN(this.said.t) ? this.target : this.said.t;
    const { time, zone } = readoutClockParts(this.day, t);
    node.setAttribute("aria-valuenow", String(Math.round((t - this.day.dayStart) / 60_000)));
    node.setAttribute("aria-valuetext", `${time}${zone === null ? "" : ` UTC${zone}`} ${this.sliderTitle}`.trim());
  }

  private step = (now: number): void => {
    this.frame = 0;
    const dt = Math.min(64, Math.max(1, now - this.last));
    this.last = now;
    const scale = motionScale();
    const reduced = motionReduced();
    /** A fiftieth of a degree: closer than that is there. */
    const near = this.span() / 360 / 50;
    let more = false;
    let stopped = false;

    // The pointer's swell rises, follows and sinks on its own clock.
    const want = this.hoverOn ? 1 : 0;
    if (reduced) {
      this.hoverAmp = want;
      this.hoverAt = this.hoverTo;
    } else {
      this.hoverAmp += (want - this.hoverAmp) * (1 - Math.exp(-dt / (70 * scale)));
      this.hoverAt += (this.hoverTo - this.hoverAt) * (1 - Math.exp(-dt / (45 * scale)));
      if (Math.abs(want - this.hoverAmp) < 0.004) this.hoverAmp = want;
      else more = true;
      if (this.hoverOn && Math.abs(this.hoverTo - this.hoverAt) > 0.01) more = true;
    }

    if (this.swingDur > 0) {
      const p = clamp01((now - this.swingStart) / this.swingDur);
      this.swing = easeInOut(p);
      if (p >= 1) this.swingDur = 0;
      else more = true;
    }

    // Playback moves the playhead: the day's minutes per second, faster where nothing was recorded.
    const end = playbackEnd(this.day);
    if (this.playing && !this.sweep) {
      this.target = playStep(this.day, this.target, dt, this.speed);
      if (this.target >= end) {
        this.target = end;
        this.playing = false;
        stopped = true;
      }
      more = true;
    }

    const moved = this.target - this.lastTarget;
    this.lastTarget = this.target;
    if (reduced) {
      this.shown = this.target;
      this.vel = 0;
      this.landing = false;
      this.sweep = null;
    } else if (this.sweep) {
      // A long way (a click on the ring, 从头开始): one sweep, through the day and never across midnight.
      const sweep = this.sweep;
      const p = clamp01((now - sweep.start) / sweep.dur);
      const next = p >= 1 ? sweep.to : sweep.from + (sweep.to - sweep.from) * easeInOut(p);
      this.vel = p >= 1 ? 0 : (next - this.shown) / dt;
      this.shown = next;
      if (p >= 1) this.sweep = null;
      else more = true;
    } else if (this.landing) {
      // The last stretch before 此刻 (or wherever playback stopped): slower and slower, then still.
      const goal = this.playing ? end : this.target;
      const left = goal - this.shown;
      const window = this.pace * LANDING_MS * scale;
      if (left <= near || window <= 0) {
        this.shown = left < 0 ? this.shown : goal;
        this.vel = 0;
        this.landing = false;
      } else {
        const speed = this.pace * Math.max(0.03, Math.min(1, left / window));
        this.shown = Math.min(goal, this.shown + speed * dt);
        this.vel = speed;
      }
      more ||= this.landing;
    } else if (this.playing || stopped) {
      // Playback: right behind the playhead, so a change of pace (through a stretch without a record) is soft.
      this.pace += (moved / dt - this.pace) * 0.15;
      const next = this.shown + (this.target - this.shown) * (1 - Math.exp(-dt / 70));
      this.vel = (next - this.shown) / dt;
      this.shown = Math.abs(this.target - next) < near && moved === 0 ? this.target : next;
      if (this.pace > 0 && end - this.target < this.pace * LANDING_MS * scale && end - this.shown > near * 4) this.landing = true;
    } else {
      // Dragged, or settling: a critically damped spring, so the hand follows with a little ease and never overshoots.
      const omega = this.omega / scale;
      const seconds = dt / 1000;
      const x0 = this.shown - this.target;
      const v0 = this.vel * 1000;
      const b = v0 + omega * x0;
      const decay = Math.exp(-omega * seconds);
      const x1 = (x0 + b * seconds) * decay;
      const v1 = (v0 - omega * b * seconds) * decay;
      if (Math.abs(x1) < near && Math.abs(v1) * 0.05 < near) {
        this.shown = this.target;
        this.vel = 0;
      } else {
        this.shown = this.target + x1;
        this.vel = v1 / 1000;
      }
    }

    this.apply();
    this.say(stopped);
    if (stopped) this.events.onStop();
    if (more || this.playing || this.shown !== this.target) this.frame = requestAnimationFrame(this.step);
  };

  /** Writes the hand, the lit bars, the swell and the inked scale for the instant shown, then the readout. */
  private apply(): void {
    const nodes = this.dial;
    if (nodes) {
      const cells = cellsAt(this.day, this.shown);
      const deg = cells * CELL_DEG;
      nodes.hand.style.transform = `rotate(${(deg * this.swing).toFixed(3)}deg)`;
      nodes.sweep?.setAttribute("stroke-dasharray", `${Math.max(0, deg).toFixed(3)} 720`);
      // A bar is lit once the hand is past its start.
      const lit = Math.min(DIAL_CELLS, Math.max(0, Math.ceil(cells)));
      if (lit !== this.lit) {
        const from = this.lit < 0 ? 0 : Math.min(this.lit, lit);
        const to = this.lit < 0 ? DIAL_CELLS : Math.max(this.lit, lit);
        for (let index = from; index < to; index += 1) nodes.bars[index]?.classList.toggle("is-lit", index < lit);
        this.lit = lit;
      }
      // The swell: under the hand, and under the pointer. While the hand still waits at 00 for its entrance there
      // is none: it comes up as the hand sets off.
      const at = cells * this.swing;
      const handUp = Math.min(1, this.swing * 6);
      const touched = new Set<number>();
      const reach = (centre: number) => {
        const [first, last] = swellRange(centre);
        for (let index = first; index <= last; index += 1) if (nodes.bars[index]) touched.add(index);
      };
      reach(at);
      if (this.hoverAmp > 0.002) reach(this.hoverAt);
      for (const index of this.swollen) if (!touched.has(index)) this.put(index, 0);
      for (const index of touched) this.put(index, swellFor(index, at, handUp, this.hoverAt, this.hoverAmp));
      this.swollen = touched;
    }
    this.writeReadout(false);
  }

  private put(index: number, swell: number): void {
    const bar = this.dial?.bars[index];
    if (!bar) return;
    const rect = barRect(this.dial?.lengths[index] ?? 0, swell);
    bar.setAttribute("x", rect.x.toFixed(2));
    bar.setAttribute("width", rect.width.toFixed(2));
    bar.setAttribute("y", rect.y.toFixed(2));
    bar.setAttribute("height", rect.height.toFixed(2));
  }

  /**
   * The clock is e-ink: it prints a new time about eleven times a second, not sixty, and always the last one. On
   * the hour a 25-hour day repeats, the UTC offset prints under it (the big clock has room for the time alone).
   */
  private writeReadout(force: boolean): void {
    const { clock: clockNode, zone: zoneNode, segment } = this.readout;
    if (clockNode) {
      const parts = readoutClockParts(this.day, this.shown);
      const text = parts.zone === null ? parts.time : `${parts.time} ${parts.zone}`;
      if (text !== this.clock.text) {
        const stamp = performance.now();
        if (force || stamp - this.clock.wrote >= CLOCK_EVERY) {
          window.clearTimeout(this.clock.timer);
          this.clock.timer = 0;
          this.clock.wrote = stamp;
          this.clock.text = text;
          clockNode.textContent = parts.time;
          if (zoneNode) zoneNode.textContent = parts.zone === null ? "" : `UTC${parts.zone}`;
        } else if (this.clock.timer === 0) {
          this.clock.timer = window.setTimeout(() => {
            this.clock.timer = 0;
            this.writeReadout(false);
          }, CLOCK_EVERY - (stamp - this.clock.wrote));
        }
      }
    }
    if (segment) {
      const range = this.range;
      const progress = range && range.end > range.start ? (this.shown - range.start) / (range.end - range.start) : 0;
      const cells = Math.round(clamp01(progress) * SEGMENT_BAR_CELLS);
      if (cells !== this.segmentCells) {
        this.segmentCells = cells;
        segment.style.clipPath = `inset(0 ${(100 - (cells / SEGMENT_BAR_CELLS) * 100).toFixed(3)}% 0 0)`;
      }
    }
  }
}
