import { useEffect, useLayoutEffect, useRef, type CSSProperties } from "react";
import { motionScale } from "../motion";
import { BAR_RX, BAR_W, dialBars, swellAt, type DialBar, type ViewportRing } from "../timeline/dial";
import type { TimelineDay } from "../timeline/model";
import {
  MORPH_MS,
  MORPH_ORDER,
  WAVE_SIZE,
  morphPlan,
  phaseAt,
  waveHalf,
  waveRows,
  waveScale,
  waveSources,
  type MorphDirection,
  type MorphPhase,
  type MorphPlan,
  type MorphRect,
} from "../timeline/morph";
import { tintStyle } from "./TimelineTrackParts";
import "./TimelineMorph.css";

/**
 * The train between the timeline's main view and 回放 (v0.5.0 spec「转场」; the arithmetic is timeline/morph.ts):
 * every quarter hour that had the 专注 leaves the band as a car and winds itself onto the dial's ring, or the way
 * back. Everything that travels is drawn on one canvas over the page; the band's own pills and the dial's own ring
 * are the first and the last picture. It also brings the dial panel's glass up early and runs the slam's wave in
 * that panel (an SVG displacement filter).
 *
 * The page (TimelinePage) mounts it with both views laid out and measured, fades the pages on the same clock, and
 * unmounts it at onDone. Unmounting takes away everything it put on the page: the canvas, the wave's filter and
 * every inline style it wrote.
 */
export interface TimelineMorphProps {
  day: TimelineDay;
  direction: MorphDirection;
  /** The playhead: cars before it land in full colour, the rest in the dial's later tone. */
  t: number;
  /** The 专注 band's plot (`.tl-track-band`) in viewport px. */
  band: MorphRect;
  /** The 视窗 the band shows, epoch ms. */
  view: { start: number; end: number };
  /** The dial's 专注 ring in viewport px (ringInViewport of `[data-replay-dial]`). */
  ring: ViewportRing;
  /** 0..1: draw that progress once and never animate, call onPhase or onDone (the preview's held frames). */
  frozen?: number;
  /** Each beat as it begins, in MORPH_ORDER; the first in the same frame as the first drawing. */
  onPhase: (phase: MorphPhase) => void;
  /** Once, when the last frame is drawn. */
  onDone: () => void;
}

// ---------------------------------------------------------------------------------------------------------------
// The clock

/**
 * Drives `draw(p)` from 0 to 1 over MORPH_MS[direction] × 动画速度 on one requestAnimationFrame loop. `draw(0)` and the
 * first beat come before the first paint; every beat is reported as p passes its start (none skipped after a long
 * frame), then `draw(1)` and onDone, once. With `frozen` it draws that progress once and nothing else.
 */
function useMorphClock(
  { direction, frozen, onPhase, onDone }: Pick<TimelineMorphProps, "direction" | "frozen" | "onPhase" | "onDone">,
  draw: (p: number) => void,
): void {
  const latest = useRef({ draw, onPhase, onDone });
  latest.current = { draw, onPhase, onDone };

  useLayoutEffect(() => {
    if (frozen !== undefined) {
      latest.current.draw(Math.min(1, Math.max(0, frozen)));
      return undefined;
    }
    const order = MORPH_ORDER[direction];
    const total = Math.max(1, MORPH_MS[direction] * motionScale());
    let told = -1;
    const tell = (p: number) => {
      const phase = phaseAt(p, direction);
      const upTo = phase === "done" ? order.length - 1 : order.indexOf(phase);
      while (told < upTo) {
        told += 1;
        latest.current.onPhase(order[told]);
      }
    };
    let frame = 0;
    let start = -1;
    const tick = (now: number) => {
      if (start < 0) start = now;
      const p = Math.min(1, (now - start) / total);
      tell(p);
      latest.current.draw(p);
      if (p >= 1) {
        frame = 0;
        latest.current.onDone();
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    latest.current.draw(0);
    tell(0);
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [direction, frozen]);
}

// ---------------------------------------------------------------------------------------------------------------
// The wave of the slam (the field and its timing are timeline/morph.ts)

interface Wave {
  set: (k: number) => void;
  clear: () => void;
  dispose: () => void;
}

const SVG_NS = "http://www.w3.org/2000/svg";
/** The three textures (as drawn, mirrored across x, mirrored across y) never change: each is made once. */
type SheetKind = "none" | "x" | "y";
const SHEET_KINDS: readonly SheetKind[] = ["none", "x", "y"];
const sheetCache: Partial<Record<SheetKind, string>> = {};
/** Rows of the texture worked out or filled between two looks at the idle time left. */
const SLICE_ROWS = 16;
/** An idle slice stops with this much of the idle period left, ms. */
const SLICE_SLACK = 2;

/**
 * Making the textures ahead of time: the push (waveRows) a few rows at a time, then each texture's picture a few
 * rows at a time, then its PNG, encoded without holding up the page (toBlob, read back as a data URL; a synchronous
 * toDataURL took about half a second on its own in the first measurement).
 */
const making = {
  field: null as Float32Array | null,
  fieldRows: 0,
  paper: null as { canvas: HTMLCanvasElement; made: CanvasRenderingContext2D } | null,
  kind: null as SheetKind | null,
  image: null as ImageData | null,
  imageRows: 0,
  encoding: null as Promise<void> | null,
  failed: false,
};

function paperOf(): { canvas: HTMLCanvasElement; made: CanvasRenderingContext2D } | null {
  if (!making.paper) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = WAVE_SIZE;
    // Kept in memory, not on the graphics card: only written and encoded, and reading a card's canvas back for the
    // PNG held the page for tens of ms (over a second the first time, in the measurement's software rendering).
    const made = canvas.getContext("2d", { willReadFrequently: true });
    if (!made) return null;
    making.paper = { canvas, made };
  }
  return making.paper;
}

const fieldOf = () => (making.field ??= new Float32Array(WAVE_SIZE * WAVE_SIZE * 2));

/** Rows `from`..`to` of texture `kind`'s picture, from the push. */
function fillRows(image: ImageData, kind: SheetKind, from: number, to: number) {
  const push = fieldOf();
  const flipX = kind === "x";
  const flipY = kind === "y";
  for (let y = from; y < Math.min(to, WAVE_SIZE); y += 1) {
    for (let x = 0; x < WAVE_SIZE; x += 1) {
      const at = ((flipY ? WAVE_SIZE - 1 - y : y) * WAVE_SIZE + (flipX ? WAVE_SIZE - 1 - x : x)) * 2;
      const to4 = (y * WAVE_SIZE + x) * 4;
      image.data[to4] = Math.round(128 + 127 * push[at] * (flipX ? -1 : 1));
      image.data[to4 + 1] = Math.round(128 + 127 * push[at + 1] * (flipY ? -1 : 1));
      image.data[to4 + 2] = 128;
      image.data[to4 + 3] = 255;
    }
  }
}

/** Texture `kind` at once (a 回放 pressed before the idle time made it). */
function paintSheet(kind: SheetKind): string | null {
  const cached = sheetCache[kind];
  if (cached) return cached;
  const paper = paperOf();
  if (!paper) return null;
  waveRows(fieldOf(), WAVE_SIZE, making.fieldRows, WAVE_SIZE);
  making.fieldRows = WAVE_SIZE;
  const image = paper.made.createImageData(WAVE_SIZE, WAVE_SIZE);
  fillRows(image, kind, 0, WAVE_SIZE);
  paper.made.putImageData(image, 0, 0);
  const url = paper.canvas.toDataURL("image/png");
  sheetCache[kind] = url;
  return url;
}

function waveSheets(): Record<SheetKind, string> | null {
  const none = paintSheet("none");
  const x = paintSheet("x");
  const y = paintSheet("y");
  return none && x && y ? { none, x, y } : null;
}

const allMade = () => SHEET_KINDS.every((kind) => sheetCache[kind] !== undefined);

/**
 * Makes the wave's textures ahead of time, once per session, so the first 回放 does not wait for them. Each call
 * does one slice of the work, stopping when `timeLeft()` (the idle period's, ms) runs low: true once they are all
 * there (or cannot be made), false while there is more to do, or the encoding under way (call again once it ends).
 * The page calls it while the browser is idle.
 */
export function prepareMorph(timeLeft: () => number = () => Infinity): boolean | Promise<void> {
  if (making.failed || allMade()) return true;
  if (making.encoding) return making.encoding;
  const low = () => timeLeft() < SLICE_SLACK;
  const field = fieldOf();
  while (making.fieldRows < WAVE_SIZE) {
    waveRows(field, WAVE_SIZE, making.fieldRows, making.fieldRows + SLICE_ROWS);
    making.fieldRows = Math.min(WAVE_SIZE, making.fieldRows + SLICE_ROWS);
    if (low()) return false;
  }
  const kind = SHEET_KINDS.find((each) => sheetCache[each] === undefined) as SheetKind;
  const paper = paperOf();
  if (!paper) {
    making.failed = true;
    return true;
  }
  if (making.kind !== kind || !making.image) {
    making.kind = kind;
    making.image = paper.made.createImageData(WAVE_SIZE, WAVE_SIZE);
    making.imageRows = 0;
  }
  while (making.imageRows < WAVE_SIZE) {
    fillRows(making.image, kind, making.imageRows, making.imageRows + SLICE_ROWS * 2);
    making.imageRows = Math.min(WAVE_SIZE, making.imageRows + SLICE_ROWS * 2);
    if (low()) return false;
  }
  paper.made.putImageData(making.image, 0, 0);
  making.kind = null;
  making.image = null;
  if (typeof paper.canvas.toBlob !== "function" || typeof FileReader !== "function") {
    sheetCache[kind] ??= paper.canvas.toDataURL("image/png");
    return allMade();
  }
  const encoding = new Promise<void>((resolve) => {
    const done = (url: string | null) => {
      if (url) sheetCache[kind] ??= url;
      else making.failed = true;
      making.encoding = null;
      resolve();
    };
    paper.canvas.toBlob((blob) => {
      if (!blob) {
        done(null);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => done(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => done(null);
      reader.readAsDataURL(blob);
    }, "image/png");
  });
  making.encoding = encoding;
  return encoding;
}

let waveIds = 0;

/** `panel` takes the filter; (cx, cy) is the ring's centre and ringR its radius, in the panel's own px. */
function createWave(panel: HTMLElement, cx: number, cy: number, ringR: number): Wave | null {
  const sheets = waveSheets();
  if (!sheets) return null;
  const width = panel.offsetWidth;
  const height = panel.offsetHeight;
  const id = `tl-morph-wave-${(waveIds += 1)}`;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "tl-morph-wave");
  const put = (node: Element, values: Record<string, string | number>) => {
    for (const [name, value] of Object.entries(values)) node.setAttribute(name, String(value));
  };
  const filter = document.createElementNS(SVG_NS, "filter");
  put(filter, { id, filterUnits: "userSpaceOnUse", primitiveUnits: "userSpaceOnUse", x: 0, y: 0, width, height, "color-interpolation-filters": "sRGB" });
  // Where no wave is, the map is flat: no push.
  const flat = document.createElementNS(SVG_NS, "feFlood");
  put(flat, { "flood-color": "rgb(128,128,128)", "flood-opacity": 1, result: "m0" });
  filter.append(flat);
  // The ring itself, and its image beyond the left, right, top and bottom edge.
  const sources = waveSources(cx, cy, width, height);
  const images = sources.map((source, index) => {
    const image = document.createElementNS(SVG_NS, "feImage");
    put(image, { href: sheets[source.flip], preserveAspectRatio: "none", x: 0, y: 0, width: 1, height: 1, result: `w${index}` });
    // On a flat ground of its own (an feImage is clear outside its box), then added to the map so far: a + b − ½.
    const ground = document.createElementNS(SVG_NS, "feFlood");
    put(ground, { "flood-color": "rgb(128,128,128)", "flood-opacity": 1, result: `g${index}` });
    const whole = document.createElementNS(SVG_NS, "feComposite");
    put(whole, { in: `w${index}`, in2: `g${index}`, operator: "over", result: `f${index}` });
    const add = document.createElementNS(SVG_NS, "feComposite");
    put(add, { in: `f${index}`, in2: `m${index}`, operator: "arithmetic", k1: 0, k2: 1, k3: 1, k4: -0.50196, result: `m${index + 1}` });
    filter.append(image, ground, whole, add);
    return image;
  });
  const bend = document.createElementNS(SVG_NS, "feDisplacementMap");
  put(bend, { in: "SourceGraphic", in2: `m${sources.length}`, scale: 0, xChannelSelector: "R", yChannelSelector: "G" });
  filter.append(bend);
  svg.append(filter);
  document.body.append(svg);

  let on = false;
  const clear = () => {
    if (!on) return;
    on = false;
    panel.style.removeProperty("filter");
    if (panel.getAttribute("style") === "") panel.removeAttribute("style");
  };
  return {
    set: (k) => {
      const half = waveHalf(k, ringR);
      sources.forEach((source, index) => {
        put(images[index], {
          x: (source.x - half).toFixed(2),
          y: (source.y - half).toFixed(2),
          width: (half * 2).toFixed(2),
          height: (half * 2).toFixed(2),
        });
      });
      bend.setAttribute("scale", waveScale(k).toFixed(2));
      if (!on) {
        on = true;
        panel.style.setProperty("filter", `url(#${id})`);
      }
    },
    clear,
    dispose: () => {
      clear();
      svg.remove();
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The painter

interface Tone {
  /** Full colour, and what the dial shows it in with its hand at the playhead. */
  on: string;
  end: string;
}

interface Painter {
  draw: (p: number) => void;
  dispose: () => void;
}

/** The dial's bar tones (ReplayDial.css .tl-rp-bar): reached, and not yet reached. */
const TONE_ON = "color-mix(in srgb, var(--tl-c) var(--tl-pill-mix), var(--glass-solid))";
const TONE_LATER = "color-mix(in srgb, var(--tl-c) var(--tl-rp-later), var(--glass-solid))";

/** Takes an element's inline style property off again, and the attribute with it when nothing else is left. */
function unset(node: HTMLElement, name: string) {
  node.style.removeProperty(name);
  if (node.getAttribute("style") === "") node.removeAttribute("style");
}

function createPainter(props: TimelineMorphProps, canvas: HTMLCanvasElement, probe: HTMLElement): Painter | null {
  const { day, direction, t, band, view, ring } = props;
  const opening = direction === "open";
  const held = props.frozen !== undefined;
  const made = canvas.getContext("2d");
  if (!made) return null;
  const ctx = made;
  const dpr = window.devicePixelRatio || 1;
  const vw = canvas.clientWidth || window.innerWidth;
  const vh = canvas.clientHeight || window.innerHeight;
  canvas.width = Math.round(vw * dpr);
  canvas.height = Math.round(vh * dpr);
  const page = canvas.closest<HTMLElement>(".timeline-page") ?? document.body;

  // ---- the band's pills hand over to the cars and back. Their opacity is the band's (TimelineMorph.css): the band
  // may draw its pills anew while the train runs (it lays itself out again when the page leaves its scroll).
  const bandNode = page.querySelector<HTMLElement>(".tl-view-track .tl-track-band");
  const firstPill = bandNode?.querySelector<HTMLElement>(":is(.tl-pill, .tl-tile)") ?? null;
  let pill: { top: number; height: number } | null = null;
  if (firstPill) {
    const rect = firstPill.getBoundingClientRect();
    if (rect.height > 0) pill = { top: rect.top, height: rect.height };
  }
  let pillsAt = -1;
  const showPills = (opacity: number) => {
    const rounded = Math.round(opacity * 200);
    if (!bandNode || rounded === pillsAt) return;
    pillsAt = rounded;
    if (rounded >= 200) {
      bandNode.removeAttribute("data-morph-pills");
      unset(bandNode, "--tl-morph-pills");
    } else {
      bandNode.setAttribute("data-morph-pills", "");
      bandNode.style.setProperty("--tl-morph-pills", (rounded / 200).toFixed(3));
    }
  };

  // ---- the dial's side. Its glass is part of the 回放 page's entrance (unseen until then): an opening shows it early,
  // and an inline `!important` outranks both the entrance and the hidden state.
  const panel = page.querySelector<HTMLElement>('[data-replay-part="panel"]');
  const glass = panel?.querySelector<HTMLElement>('[data-replay-part="glass"]') ?? null;
  let glassAt = -1;
  const showGlass = (opacity: number) => {
    const rounded = Math.round(opacity * 200);
    if (!glass || rounded === glassAt) return;
    glassAt = rounded;
    glass.style.setProperty("opacity", (rounded / 200).toFixed(3), "important");
  };
  let wave: Wave | null = null;
  if (opening && panel) {
    const box = panel.getBoundingClientRect();
    wave = createWave(panel, ring.cx - box.left, ring.cy - box.top, (ring.rInner + ring.rOuter) / 2);
  }

  // ---- colours, asked of the page once: the dial's own tones for a bar
  const ask = (style: CSSProperties, expression: string) => {
    probe.style.setProperty("--tl-c", String((style as Record<string, string>)["--tl-c"]));
    probe.style.color = expression;
    return getComputedStyle(probe).color;
  };
  const bars: DialBar[] = dialBars(day);
  const tones = new Map<string, { on: string; later: string }>();
  const toneOf = (bar: DialBar): Tone => {
    const style = tintStyle(day, bar.key);
    const name = String((style as Record<string, string>)["--tl-c"]);
    let tone = tones.get(name);
    if (!tone) {
      tone = { on: ask(style, TONE_ON), later: ask(style, TONE_LATER) };
      tones.set(name, tone);
    }
    return { on: tone.on, end: bar.start < t ? tone.on : tone.later };
  };
  probe.style.color = "var(--tl-morph-shade)";
  const shade = getComputedStyle(probe).color;

  const plan: MorphPlan = morphPlan({
    direction,
    viewport: { width: vw, height: vh },
    band,
    pill,
    ring,
    dayStart: day.dayStart,
    dayEnd: day.dayEnd,
    viewStart: view.start,
    viewEnd: view.end,
    t,
    bars,
    swellAt,
    barWidth: BAR_W,
    barCorner: BAR_RX,
  });
  const carTones = plan.cars.map((car) => toneOf(car.bar as DialBar));
  /** Where each car was on the path at the frame before (NaN: none): a fast car is smeared along its way. */
  const last = new Float64Array(plan.cars.length).fill(Number.NaN);
  let lastP = -1;

  const draw = (p: number) => {
    const frame = plan.frame(p);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, vw, vh);
    showPills(frame.pills);
    if (frame.glass !== null) showGlass(frame.glass);
    if (frame.wave !== null) wave?.set(frame.wave);
    else wave?.clear();
    const stepped = !held && lastP >= 0 && Math.abs(p - lastP) < 0.08;
    lastP = p;
    if (frame.cars.length === 0) {
      last.fill(Number.NaN);
      return;
    }

    ctx.shadowColor = shade;
    for (const car of frame.cars) {
      const move = stepped && !Number.isNaN(last[car.car]) ? Math.abs(car.s - last[car.car]) : 0;
      last[car.car] = car.s;
      if (car.hidden) continue;
      const { bar, past } = plan.cars[car.car];
      const tone = carTones[car.car];
      const smear = Math.min(move * 0.85, car.along * 5);
      ctx.save();
      if (car.clipped) {
        // Under the band's left-hand end: only what is right of it shows.
        ctx.beginPath();
        ctx.rect(plan.maskX, 0, vw - plan.maskX, vh);
        ctx.clip();
      }
      ctx.translate(car.x, car.y);
      ctx.rotate(car.turn);
      const alpha = frame.seen * (car.along / (car.along + smear * 0.6));
      ctx.shadowBlur = car.lift > 0.01 ? 4 + 20 * car.lift : 0;
      ctx.shadowOffsetY = car.lift > 0.01 ? 3 + 14 * car.lift : 0;
      ctx.beginPath();
      // The smear trails behind it.
      const trail = opening ? -smear : smear;
      ctx.roundRect(Math.min(-car.along / 2, -car.along / 2 + trail), -car.across / 2, car.along + smear, car.across, car.corner);
      // Its colour on the way; what the dial shows comes in as the ring comes to rest.
      const changes = bar.idle || !past;
      ctx.fillStyle = tone.on;
      ctx.globalAlpha = alpha * (changes ? 1 - car.settled : 1);
      if (ctx.globalAlpha > 0.004) ctx.fill();
      if (changes && car.settled > 0.004) {
        ctx.shadowColor = "transparent";
        ctx.fillStyle = tone.end;
        if (bar.idle) {
          // 挂机: the dial's hollow bar.
          ctx.globalAlpha = alpha * car.settled * (past ? 0.22 : 0.3);
          ctx.fill();
          ctx.globalAlpha = alpha * car.settled;
          ctx.lineWidth = 1.5 * plan.unit * frame.air;
          ctx.strokeStyle = tone.end;
          ctx.stroke();
        } else {
          ctx.globalAlpha = alpha * car.settled;
          ctx.fill();
        }
        ctx.shadowColor = shade;
      }
      ctx.restore();
    }
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.globalAlpha = 1;
  };

  return {
    draw,
    dispose: () => {
      wave?.dispose();
      if (glass) unset(glass, "opacity");
      showPills(1);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------

export function TimelineMorph(props: TimelineMorphProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const probeRef = useRef<HTMLElement>(null);
  const painter = useRef<Painter | null>(null);
  const tried = useRef(false);

  useMorphClock(props, (p) => {
    const canvas = canvasRef.current;
    const probe = probeRef.current;
    if (!canvas || !probe) return;
    if (!tried.current) {
      tried.current = true;
      painter.current = createPainter(props, canvas, probe);
    }
    painter.current?.draw(p);
  });

  useEffect(
    () => () => {
      painter.current?.dispose();
      painter.current = null;
      tried.current = false;
    },
    [],
  );

  // It starts where the sidebar ends (a layer redrawn every frame over the sidebar made its selected key flicker),
  // and still draws in viewport px.
  const left = Math.max(0, Math.ceil(document.querySelector(".sidebar")?.getBoundingClientRect().right ?? 0));
  return (
    <div className="tl-morph" aria-hidden="true" style={{ "--tl-morph-left": `${left}px` } as CSSProperties}>
      <div className="tl-morph-stage">
        <canvas ref={canvasRef} className="tl-morph-canvas" />
        <i ref={probeRef} className="tl-morph-probe" />
      </div>
    </div>
  );
}
