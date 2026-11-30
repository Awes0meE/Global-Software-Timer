import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { DurationFormat } from "../api";
import { formatClock } from "../i18n";
import { MOTION_EASE, motionReduced, motionScale } from "../motion";
import { createHoverStore, frameKeys, type HoverStore } from "../timeline/hoverStore";
import { markSoftwareClick } from "../timeline/softwareClick";
import { autoFit, DESKTOP, focusStretches, HIDDEN, nowOf, recordedBlocks, softwareKey } from "../timeline/dayShape";
import { centeredView, clampView, fullDayView, panBy, timeToX, wheelZoom, xToTime, type Viewport } from "../timeline/geometry";
import {
  blanksForDay,
  clockLabel,
  dockAt,
  focusBandAt,
  formatReadoutClock,
  initialPlayhead,
  runningSteps,
  softwareName,
  windowRangeLabel,
  type DockState,
  type Interval,
  type RunStep,
  type TimelineDay,
} from "../timeline/model";
import { TimelineDock } from "./TimelineDock";
import { TimelineLanes } from "./TimelineLanes";
import { markAt, TrackHover, type HoverMark } from "./TimelineTrackHover";
import {
  EdgeGlyph,
  HOUR,
  MINUTE,
  TrackIcon,
  focusRuns,
  isPlain,
  labelWidth,
  tickPlan,
  ticksIn,
  tintStyle,
  useShortWindow,
} from "./TimelineTrackParts";
import "./TimelineTrack.css";

export interface TimelineTrackProps {
  /** The parsed day (`parseTimeline`). A new object for the same date (a refresh) keeps everything in place. */
  day: TimelineDay;
  /**
   * The 视窗, controlled. Apply every `onViewChange` to this prop synchronously (set state, no throttling or
   * debouncing): a drag and the wheel build on it. Throttle derived work instead (the ledger, at most once per
   * frame). Every `onViewChange` is the user moving the 视窗 by hand (the page leaves 自动).
   */
  view: Viewport;
  onViewChange: (view: Viewport) => void;
  /**
   * The playhead, epoch ms, controlled: where the line stands while 这一刻 is on. The track only ever asks for
   * instants in [00:00, 此刻]. While the line follows the pointer the page hears of it when the pointer leaves the
   * plot (or a key moves it, or 这一刻 is turned off), not on every move.
   */
  playhead: number;
  onPlayheadChange: (t: number) => void;
  /**
   * 这一刻 (the panel's switch). Off: no line, no time chip, no 这一刻 card; the grey crosshair follows the pointer.
   * On: the line, its chip and the card follow the pointer over the plot without a click and stay where they were
   * when it leaves; the crosshair is not drawn. Default off.
   */
  follow?: boolean;
  /** The spotlit software (the ledger's 聚光): everything else steps back. A key the day does not have is none. */
  spotlightKey?: string | null;
  /** A software was clicked (a band pill, a lane's label or row): toggle the spotlight on it (the page decides). */
  onSpotlight?: (key: string) => void;
  /**
   * The page's hover (hoverStore.ts): the software under the pointer gets a selection frame on its pills and its lane,
   * written to the DOM without a render. The band and the lanes report into it as a track hover. Without one the track
   * keeps its own.
   */
  hover?: HoverStore;
  /** For the lanes' readouts. */
  durationFormat?: DurationFormat;
  /** The 视窗 is 自动's: a short lone stretch `autoFit` left outside it gets a chip at that end of the axis. */
  auto?: boolean;
  /**
   * Show the whole day: an edge chip or a double-click asked for it. The page switches the zoom to 24小时; without
   * this prop the track asks for the whole day through `onViewChange`.
   */
  onWholeDay?: () => void;
}

/** The label column, px: every row's plot starts this far from the track's content edge. */
const GUTTER = 176;
const RUN_H = 24;
/** Seen from afar a stretch is at least this wide; shorter ones join their neighbour. */
const PILL_MIN = 28;
/** No pill is narrower than this, px (a stretch the 视窗 cuts to a sliver). */
const PILL_FLOOR = 6;
/** A pill at least this wide carries its software's icon. */
const PILL_ICON_MIN = 26;
/** Up to this span every stretch is its own named tile, as recorded. */
const EXACT_SPAN = 2 * HOUR;
const DRAG_THRESHOLD_PX = 3;
/** The wheel has stopped when it is quiet this long; the band is laid out again then. */
const WHEEL_SETTLE_MS = 140;
/** A new 视窗 settles in over this long (× 动画速度). */
const SWAP_MS = 320;
/** Laid out during a drag or the wheel, the band is moved and stretched until it is this much off. */
const ZOOM_LIMITS = [0.6, 1.6] as const;
/**
 * How much more than the 视窗 is laid out on each side for a drag (a whole 视窗) and for the wheel (enough for the
 * widest stretch, 1 / 0.6 of the 视窗, all to one side of the pointer): on a busy day each layout during the wheel
 * costs about as much as it lays out.
 */
const REACH: Record<Gesture, number> = { drag: 1, wheel: 0.7 };
/** A blank this wide carries its explanation inside it. */
const BLANK_LABEL_MIN = 112;
/** The 挂机 twill's pitch along the band, px: the lanes' (LaneStrip.tsx). */
const TWILL_PITCH = 5;
/** The line closes most of its distance to the pointer in about this long, ms (the crosshair's pace). */
const LINE_FOLLOW_MS = 58;
/** While the pointer sweeps, the 这一刻 card says something new at most this often, ms (its place follows every frame). */
const CARD_MS = 80;

type Gesture = "drag" | "wheel";

/** What the ruler, the band, 运行 and the grid are laid out for; per frame they are only moved (`pan`, `zoom`). */
interface Layout {
  day: TimelineDay;
  /** x = 0 at view.start, x = width at view.end. */
  view: Viewport;
  /** What is drawn: the 视窗 at rest; during a drag or the wheel, a 视窗 more on each side. */
  range: Interval;
  width: number;
  /** Laid out during a drag or the wheel. */
  moving: boolean;
  /**
   * The instant the 挂机 twill is measured from (epoch ms): every element of the band says how far it is laid out
   * from there (--tl-x), and the band says how far from there the stripes start on screen (--tl-d; see Twill).
   */
  anchor: number;
}

const sameView = (left: Viewport, right: Viewport) => left.start === right.start && left.end === right.end;
const isExact = (view: Viewport) => view.end - view.start <= EXACT_SPAN;

function pickLayout(prev: Layout | null, day: TimelineDay, view: Viewport, width: number, gesture: Gesture | null, anchor: number): Layout {
  if (prev && prev.day === day && prev.width === width) {
    if (sameView(prev.view, view) && (gesture !== null || !prev.moving)) return prev;
    if (gesture !== null && prev.moving) {
      const zoom = (prev.view.end - prev.view.start) / (view.end - view.start);
      const covers = prev.range.start <= view.start + 1 && prev.range.end >= view.end - 1;
      if (covers && zoom >= ZOOM_LIMITS[0] && zoom <= ZOOM_LIMITS[1] && isExact(prev.view) === isExact(view)) return prev;
    }
  }
  const reach = gesture === null ? 0 : (view.end - view.start) * REACH[gesture];
  const range = gesture === null ? view : { start: Math.max(day.dayStart, view.start - reach), end: Math.min(day.dayEnd, view.end + reach) };
  return { day, view, range, width, moving: gesture !== null, anchor };
}

/** The nearest ancestor that scrolls: the pinned ruler and band stick to its top. */
function scrollParent(node: HTMLElement): HTMLElement | null {
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    const overflow = window.getComputedStyle(parent).overflowY;
    if (overflow === "auto" || overflow === "scroll" || overflow === "overlay") return parent;
  }
  return null;
}

/** The plot's width in px, followed as the window resizes; 0 until measured. */
function usePlotWidth(): [RefObject<HTMLDivElement>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const read = () => setWidth(node.getBoundingClientRect().width || node.clientWidth);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/**
 * Where the 挂机 twill's stripes start. At rest and in a drag they keep to the band: `off` px from the instant
 * `anchor` on screen, so a drag carries them with the pills and nothing of theirs changes per frame. While the wheel
 * turns they hold still on screen at `still` px (the plot's x), the stripe next to the pointer, whatever the zoom
 * and the layouts in between; when it stops they keep to the band again from there.
 */
interface Twill {
  anchor: number;
  off: number;
  still: number | null;
}

const modPitch = (x: number) => ((x % TWILL_PITCH) + TWILL_PITCH) % TWILL_PITCH;

/** How far an element of the band is laid out from the twill's anchor, px: the 挂机 twill's phase (TimelineTrack.css). */
const laidAt = (x: number) => ({ "--tl-x": `${x.toFixed(2)}px` }) as CSSProperties;

interface Mark extends HoverMark {
  /** 挂机 inside the pill, px from its left edge. */
  parts: { x0: number; x1: number }[];
}

/** The step of 运行 at `t`, if any (the steps are sorted and do not overlap). */
function stepAt(steps: RunStep[], t: number): RunStep | undefined {
  let low = 0;
  let high = steps.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (steps[middle].end <= t) low = middle + 1;
    else high = middle;
  }
  const step = steps[low];
  return step && step.start <= t && t < step.end ? step : undefined;
}

/** Where the line and what rides it go for the instant `t`: the render and the per-frame painter both use it. */
interface LineLook {
  /** px in the plot. */
  x: number;
  /** Inside the 视窗. */
  shown: boolean;
  atNow: boolean;
  /** The pill's clock, half its width, and how far it is moved to stay inside the groove at an end of the plot. */
  label: string;
  half: number;
  shift: number;
  /** The 运行 dot's height; NaN where nothing runs. */
  runY: number;
}

type Running = { steps: RunStep[]; max: number };

function lineLook(day: TimelineDay, view: Viewport, width: number, now: number, running: Running, t: number): LineLook {
  const atNow = day.isToday && Math.abs(t - now) < 1000;
  const x = timeToX(t, view, width);
  const shown = width > 0 && t >= view.start && t <= view.end;
  const label = isExact(view) ? formatReadoutClock(day, t) : clockLabel(day, t);
  const half = (label.length * 6.8 + 18 + (atNow ? 14 : 0)) / 2;
  const shift = Math.max(0, half - 6 - x) - Math.max(0, x + half - (width + 6));
  const step = shown ? stepAt(running.steps, t) : undefined;
  const runY = step ? RUN_H - 1 - (step.count / running.max) * (RUN_H - 5) : Number.NaN;
  return { x, shown, atNow, label, half, shift, runY };
}

/** What the 这一刻 card says: it is rendered again only when this changes. */
const dockLookOf = (dock: DockState) =>
  `${dock.status}|${dock.items.map((item) => `${item.key}:${item.tier}`).join(",")}|${dock.overflow}|${dock.line1}|${dock.line2}`;

interface DockBox {
  width: number;
  icons: number;
  focus: boolean;
}

/** The card's left edge and its notch, px: the software with the 专注 sits under the line; at an end of the plot the card stops. */
function dockPlace(x: number, box: DockBox, width: number): { left: number; notch: number } {
  // The card is 12px + icons + 10px + the 40px focus tile + text.
  const anchor = box.focus ? 12 + (box.icons > 0 ? box.icons + 10 : 0) + 20 : box.width / 2;
  const left = Math.min(Math.max(x - anchor, -6), Math.max(-6, width + 6 - box.width));
  const notch = Math.min(Math.max(x - left, 18), Math.max(18, box.width - 18));
  return { left, notch };
}

/** The slider's reading: the line's instant and what had the 专注 then, or (这一刻 off) the 视窗. */
function valueOf(day: TimelineDay, view: Viewport, t: number | null): { now: number; text: string } {
  if (t === null) {
    return { now: Math.round(((view.start + view.end) / 2 - day.dayStart) / 1000), text: `视窗 ${windowRangeLabel(day, view.start, view.end)}` };
  }
  const dock = dockAt(day, t);
  return { now: Math.round((t - day.dayStart) / 1000), text: `${formatReadoutClock(day, t)}，${dock.status === "focus" ? `专注 ${dock.line1}` : dock.line1}` };
}

/**
 * The ruler's labels the line's pill or 此刻's label would cover step aside: an attribute on the laid-out labels (and
 * their bright copies in the hover's lens), so the ruler is not built again as the line or a zoom moves. Everything
 * in the laid-out px.
 */
function yieldLabels(root: HTMLElement, play: { x: number; shift: number; half: number } | null, now: { x: number; label: boolean } | null) {
  for (const label of root.querySelectorAll<HTMLElement>(".tl-tick em[data-x]")) {
    const x = Number(label.dataset.x);
    const covered =
      (play !== null && Math.abs(x - (play.x + play.shift)) < play.half + 18) || (now !== null && Math.abs(x - now.x) < (now.label ? 64 : 24));
    label.toggleAttribute("data-yield", covered);
  }
}

/**
 * 全天轨迹: the ruler, the 专注 band (a pill per stretch in its software's colour; close in, a named tile per stretch
 * as recorded) with its 活跃 underline, 运行, the 「这一刻」 card, the software lanes, and the playhead and 此刻 over
 * all of it. The ruler and the band stay pinned while a long software list scrolls under them.
 *
 * The whole track is the slider: a drag pans the 视窗 (in the lanes' plot too), the wheel zooms around the instant
 * under the pointer over the plot (the label column, the lanes' keys and the space under the rows leave it to the
 * page), a double-click above the lanes shows the whole day (and gives back the spotlight its first click changed),
 * a click on a pill toggles the spotlight on its software; with 这一刻 on, ← / → move the line 1 minute (Shift:
 * 10) and a touch tap puts it there; off, they pan the 视窗 a tenth of it (Shift: half). + / − halve and double the
 * 视窗 around the line (off: around where a fresh page's playhead is). A drag is never a click.
 */
export function TimelineTrack({
  day,
  view: viewProp,
  onViewChange,
  playhead,
  onPlayheadChange,
  follow = false,
  spotlightKey = null,
  onSpotlight,
  hover: hoverProp,
  durationFormat = "decimal_hours",
  auto = false,
  onWholeDay,
}: TimelineTrackProps) {
  const view = useMemo(() => clampView(viewProp, day), [viewProp.start, viewProp.end, day]);
  const [plotRef, width] = usePlotWidth();
  const rootRef = useRef<HTMLDivElement>(null);
  const bandRef = useRef<HTMLDivElement>(null);
  const scrubRef = useRef<HTMLDivElement>(null);
  const markRef = useRef<HTMLElement>(null);
  const fxRefs = { ruler: useRef<HTMLDivElement>(null), band: useRef<HTMLDivElement>(null), run: useRef<HTMLDivElement>(null), grid: useRef<HTMLDivElement>(null) };
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  const gesture = useRef<Gesture | null>(null);
  const wheelTimer = useRef(0);
  /** A 视窗 this track asked for that settles in without the swap (the arrows keeping the playhead in sight). */
  const quiet = useRef<Viewport | null>(null);
  const short = useShortWindow();

  const spot = spotlightKey !== null && day.software.has(spotlightKey) ? spotlightKey : null;
  const span = view.end - view.start;
  const now = nowOf(day);
  const px = useMemo(() => (time: number) => timeToX(time, view, width), [view, width]);

  // ---- layout: laid out at rest, moved by a transform during a drag or the wheel
  const layoutRef = useRef<Layout | null>(null);
  /** The 挂机 twill's stripes; its anchor is the next layout's (Layout.anchor). */
  const twill = useRef<Twill>({ anchor: day.dayStart, off: 0, still: null });
  const layout = pickLayout(layoutRef.current, day, view, width, gesture.current, twill.current.anchor);
  layoutRef.current = layout;
  const laidSpan = layout.view.end - layout.view.start;
  const exact = isExact(layout.view);
  const zoom = laidSpan / span;
  const pan = ((layout.view.start - view.start) / span) * width;
  // Laid out for a drag or the wheel, the layers keep their transform even where it is none: --tl-unzoom coming and
  // going (a drag back through where it began) would work out the style of everything in them again, twice.
  const moved = pan !== 0 || zoom !== 1 || layout.moving;
  const panStyle = useMemo(
    () =>
      moved
        ? ({ transform: `translate3d(${pan.toFixed(2)}px, 0, 0) scaleX(${zoom.toFixed(5)})`, "--tl-unzoom": (1 / zoom).toFixed(5) } as CSSProperties)
        : undefined,
    [moved, pan, zoom],
  );
  // Where the stripes start on screen, from the laid-out anchor (TimelineTrack.css: background-position). In a drag
  // the anchor is the layout's own, so this stays as it is and no tile's style is worked out again per frame.
  const tw = twill.current;
  const twillShift =
    width <= 0
      ? 0
      : tw.still !== null
        ? modPitch(tw.still - timeToX(layout.anchor, view, width))
        : tw.anchor === layout.anchor
          ? modPitch(tw.off)
          : modPitch(timeToX(tw.anchor, view, width) + tw.off - timeToX(layout.anchor, view, width));
  const twillStyle = useMemo(() => ({ "--tl-d": `${twillShift.toFixed(2)}px` }) as CSSProperties, [twillShift.toFixed(2)]);

  // ---- the line (这一刻 on) and 此刻. The line's instant lives here: the pointer moves it frame by frame, written
  // straight to the DOM (`paint`); every render draws it from the same place, so the two always agree. The page
  // hears of it when the pointer leaves the plot (`commitLine`), and a playhead the page sets is taken up here.
  const running = useMemo(() => runningSteps(day), [day]);
  const lineState = useRef({ t: playhead, target: playhead, frame: 0, last: 0 });
  /** The last instant the page and the track agreed on, and the last playhead the page gave. */
  const told = useRef(playhead);
  const given = useRef(playhead);
  if (playhead !== given.current) {
    given.current = playhead;
    told.current = playhead;
    lineState.current.t = lineState.current.target = playhead;
  }
  /** Where the pointer is over the track, in the plot's px, and whether it is over the plot (not the label column). */
  const pointer = useRef({ x: 0, over: false });
  const wasFollow = useRef(follow);
  if (follow !== wasFollow.current) {
    wasFollow.current = follow;
    // Turned on over the plot (from the keyboard): the line comes to the pointer; else it stays where it was.
    if (follow && pointer.current.over && width > 0) {
      const t = Math.min(Math.max(xToTime(pointer.current.x, view, width), day.dayStart), now);
      lineState.current.t = lineState.current.target = t;
    }
  }
  const lineOn = follow;
  const lineT = lineState.current.t;
  const look = lineLook(day, view, width, now, running, lineT);
  const showPlay = lineOn && look.shown;
  const atNow = lineOn && look.atNow;
  const nowX = px(now);
  const nowIn = width > 0 && day.isToday && now >= view.start && now <= view.end;
  // 此刻's label gives way to the line's pill; at 此刻 the line's pill says it (its lamp lit).
  const nowLabel = nowIn && !atNow && (!showPlay || Math.abs(nowX - look.x) > look.half + 40);
  const edges = useMemo(() => (auto ? autoFit(day) : null), [auto, day]);

  // ---- ruler (laid out once per layout; the labels under the playhead's pill and 此刻's give way, see below)
  const laidX = useCallback((time: number) => ((time - layout.view.start) / laidSpan) * width, [layout, laidSpan, width]);
  const plan = tickPlan(laidSpan);
  const ticks = useMemo(() => (width > 0 ? ticksIn(day, layout.range.start, layout.range.end, plan) : []), [layout, width, plan.major, plan.minor, day]);
  const laidPlayX = laidX(lineT);
  const laidNowX = laidX(now);
  const afterChip = edges?.after ? 96 : 0;
  const ruler = useMemo(
    () =>
      ticks.map(({ time, major }) => {
        const x = laidX(time);
        return (
          <span key={time} className={`tl-tick${major ? " is-major" : ""}`} style={{ left: x }}>
            {major && x <= width - afterChip ? (
              <em className={`num${x < 20 ? " is-first" : x > width - 20 ? " is-last" : ""}`} data-x={x.toFixed(1)}>
                {clockLabel(day, time)}
              </em>
            ) : null}
          </span>
        );
      }),
    [ticks, laidX, day, width, afterChip],
  );
  // The labels under the line's pill or 此刻 step aside (`yieldLabels`); `paint` does the same between renders.
  const nowShown = nowIn && !atNow;
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    yieldLabels(root, showPlay ? { x: laidPlayX, shift: look.shift, half: look.half } : null, nowShown ? { x: laidNowX, label: nowLabel } : null);
  }, [ruler, showPlay, nowShown, nowLabel, laidPlayX, laidNowX, look.shift, look.half]);
  const grid = useMemo(
    () => ticks.filter((tick) => tick.major).map((tick) => <i key={tick.time} className="tl-gridline" style={{ left: laidX(tick.time) }} />),
    [ticks, laidX],
  );

  // ---- 专注 band. From afar: stretches of work (what the time mostly went to). Close in: every stretch as recorded.
  const msPerPx = width > 0 && !exact ? laidSpan / width : 0;
  const stretches = useMemo(() => focusStretches(day, msPerPx, PILL_MIN), [day, msPerPx]);
  const marks = useMemo<Mark[]>(() => {
    if (width <= 0) return [];
    const { range } = layout;
    if (exact) {
      return focusRuns(day, range.start, Math.min(range.end, now), laidX)
        .filter((run) => run.id !== DESKTOP && run.x1 - run.x0 >= 3)
        .map((run) => ({ x0: run.x0, x1: run.x1, from: run.start, to: Math.min(run.end, now), id: run.id, idle: run.idle, parts: [] }));
    }
    return stretches
      .filter((stretch) => stretch.end > range.start && stretch.start < range.end)
      .map((stretch) => {
        const from = Math.max(stretch.start, range.start);
        const to = Math.min(stretch.end, range.end);
        const x0 = laidX(from);
        const idle = stretch.idleShare > 0.8;
        return {
          x0,
          x1: laidX(to),
          from: stretch.start,
          to: stretch.end,
          id: stretch.id,
          idle,
          parts: idle
            ? []
            : stretch.idleParts
                .filter((part) => part.end > from && part.start < to)
                .map((part) => ({ x0: laidX(Math.max(part.start, from)) - x0, x1: laidX(Math.min(part.end, to)) - x0 })),
        };
      });
  }, [day, layout, width, exact, stretches, laidX, now]);

  const band = useMemo(() => {
    if (width <= 0) return null;
    const { range } = layout;
    const inRange = (item: Interval) => item.end > range.start && item.start < range.end;
    const clipped = (item: Interval) => ({ start: Math.max(item.start, range.start), end: Math.min(item.end, range.end) });
    const out: ReactNode[] = [];
    const notes: ReactNode[] = [];
    for (const blank of blanksForDay(day)) {
      if (!inRange(blank)) continue;
      const piece = clipped(blank);
      const x0 = laidX(piece.start);
      const x1 = laidX(piece.end);
      if (x1 - x0 >= BLANK_LABEL_MIN) {
        out.push(
          <span key={`blank-${blank.start}`} className="tl-blank" style={{ left: x0, width: x1 - x0 }}>
            <span>{blank.label}</span>
          </span>,
        );
      } else if (blank.kind === "before_segments" && day.status === "collection_started") {
        // 「逐段记录从 … 开始」 marks where per-segment records begin (2026-11-22 spec): when the blank before that
        // point is too narrow for it, the note sits just after it, on a backing of its own over the band.
        notes.push(
          <span key={`note-${blank.start}`} className="tl-blank-note" style={{ left: x1 }}>
            <span>{blank.label}</span>
          </span>,
        );
      }
    }
    for (const block of recordedBlocks(day)) {
      const piece = clipped({ start: block.start, end: Math.min(block.end, now) });
      if (piece.end <= piece.start) continue;
      const x0 = laidX(piece.start);
      out.push(<i key={`base-${block.start}`} className="tl-base" style={{ left: x0, width: Math.max(laidX(piece.end) - x0, 3) }} />);
    }
    // The 挂机 twill starts at the layout's anchor: every element says how far it is from there.
    const anchorX = laidX(layout.anchor);
    // Keyed by time, not by laid-out px: a pill still there when the band is laid out again (a drag or the wheel
    // reaching past what was laid out, or coming to rest) keeps its element and only moves.
    const used = new Set<string>();
    const markKey = (mark: Mark, index: number) => {
      const base = `m-${mark.from}-${mark.id}`;
      const unique = used.has(base) ? `${base}#${index}` : base;
      used.add(unique);
      return unique;
    };
    marks.forEach((mark, index) => {
      const key = softwareKey(mark.id);
      const plain = isPlain(day, key) ? " is-plain" : "";
      const idle = mark.idle ? " is-idle" : "";
      if (!exact) {
        // A pill is at least PILL_FLOOR wide: one cut by the start of what is laid out grows to the left, out of
        // sight; any other to the right, never over the next one.
        const own = mark.x1 - mark.x0 - 2;
        const cut = mark.from < range.start;
        const next = index + 1 < marks.length ? marks[index + 1].x0 : Infinity;
        const w = own >= PILL_FLOOR ? own : cut ? PILL_FLOOR : Math.max(own, Math.min(PILL_FLOOR, next - 2 - mark.x0), 0);
        const left = own < PILL_FLOOR && cut ? mark.x1 - 1 - w : mark.x0 + 1;
        out.push(
          <i key={markKey(mark, index)} data-mark={index} data-key={key ?? ""} className={`tl-pill${idle}${plain}`} style={{ ...tintStyle(day, key), ...laidAt(left - anchorX), left, width: w }}>
            <span className="tl-face">
              {mark.parts.map((part) => (
                <u key={part.x0} style={{ ...laidAt(mark.x0 + part.x0 - anchorX), left: mark.x0 + part.x0 - left, width: part.x1 - part.x0 }} />
              ))}
              {key !== null && w >= PILL_ICON_MIN ? <TrackIcon day={day} id={key} size={16} /> : null}
            </span>
          </i>,
        );
        return;
      }
      const w = mark.x1 - mark.x0;
      const name = key === null ? "已隐藏软件" : softwareName(day, key);
      const text = mark.idle ? `挂机 · ${name}` : name;
      const room = w - 2 - 18 - (key === null ? 0 : 22);
      const fits = room >= labelWidth(text);
      // A tile with room for a few characters says its name too, cut with an ellipsis: never a bare icon on a
      // wide tile.
      const named = fits || room >= 44;
      const middle = (Math.max(mark.from, range.start) + Math.min(mark.to, range.end)) / 2;
      // The 专注 band of the tile's software around its middle; after a clock set back, the later one, as the 这一刻
      // card reads it.
      const whole = fits && room >= labelWidth(text) + 150 ? (focusBandAt(day, middle, softwareKey(mark.id), mark.id === HIDDEN) ?? undefined) : undefined;
      out.push(
        <i
          key={markKey(mark, index)}
          data-mark={index}
          data-key={key ?? ""}
          className={`tl-tile${w < 36 ? " is-bare" : ""}${idle}${plain}`}
          style={{ ...tintStyle(day, key), ...laidAt(mark.x0 + 1 - anchorX), left: mark.x0 + 1, width: w - 2 }}
        >
          <span className="tl-face">
            {key !== null && w >= 22 ? <TrackIcon day={day} id={key} size={16} /> : null}
            {named ? <b>{text}</b> : null}
            {whole ? (
              <span className="num">
                {formatReadoutClock(day, whole.start)}–{formatReadoutClock(day, whole.end)}
              </span>
            ) : null}
          </span>
        </i>,
      );
    });
    // 活跃: one underline under the pills, its pieces joined across gaps under 3px.
    let last: { from: number; x0: number; x1: number } | null = null;
    const bits: { from: number; x0: number; x1: number }[] = [];
    for (const segment of day.activeSegments) {
      if (!segment.isActive || !inRange(segment)) continue;
      const piece = clipped(segment);
      const x0 = laidX(piece.start);
      const x1 = laidX(piece.end);
      if (last && x0 - last.x1 < 3) last.x1 = Math.max(last.x1, x1);
      else bits.push((last = { from: piece.start, x0, x1 }));
    }
    for (const bit of bits) out.push(<i key={`a-${bit.from}`} className="tl-active" style={{ left: bit.x0, width: Math.max(bit.x1 - bit.x0, 3) }} />);
    // A blank's note lies over the pills.
    out.push(...notes);
    return out;
  }, [day, layout, width, marks, exact, laidX, now]);

  // The spotlight dims every pill but its software's (written onto the laid-out pills, so the band is not built again).
  useLayoutEffect(() => {
    const host = fxRefs.band.current;
    if (!host) return;
    for (const node of host.querySelectorAll<HTMLElement>("[data-mark]")) {
      const key = node.dataset.key || null;
      node.classList.toggle("is-dim", spot !== null && key !== spot);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [band, spot]);
  // The software hovered anywhere on the page (the track or the ledger) gets a frame on its pills, and nothing else
  // changes: straight to the DOM by data-key, no render; written again when the band is laid out anew.
  const [ownHover] = useState(createHoverStore);
  const hover = hoverProp ?? ownHover;
  useLayoutEffect(() => {
    frameKeys(fxRefs.band.current, "[data-mark]", hover.get().key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [band, hover]);
  useEffect(() => hover.subscribe((next) => frameKeys(fxRefs.band.current, "[data-mark]", next.key)), [hover]);

  // ---- 运行: how many software ran, as the steps the record holds; from nothing to the day's most, so the height
  // means the same at every zoom (`running`, above).
  const runPaths = useMemo(() => {
    const paths: { area: string; line: string }[] = [];
    if (width <= 0 || running.max <= 0) return paths;
    const from = layout.range.start;
    const until = Math.min(layout.range.end, now);
    const yOf = (many: number) => RUN_H - 1 - (many / running.max) * (RUN_H - 5);
    let line = "";
    let startX = 0;
    let endX = 0;
    const close = () => {
      if (line !== "") paths.push({ line, area: `${line}V${RUN_H}H${startX.toFixed(1)}Z` });
      line = "";
    };
    for (const step of running.steps) {
      if (step.end <= from || step.start >= until) continue;
      const x0 = laidX(Math.max(step.start, from));
      const x1 = laidX(Math.min(step.end, until));
      const y = yOf(step.count).toFixed(1);
      if (line !== "" && Math.abs(x0 - endX) < 0.75) {
        line += `V${y}H${x1.toFixed(1)}`;
      } else {
        close();
        startX = x0;
        line = `M${x0.toFixed(1)} ${y}H${x1.toFixed(1)}`;
      }
      endX = x1;
    }
    close();
    return paths;
  }, [running, width, layout, laidX, now]);
  const gradientId = useId();

  // ---- 这一刻: a card in a row of its own (这一刻 on). The software with the 专注 sits under the line; at an end of
  // the plot the card stops and only its notch goes on to the line. Rendered again only when what it says changes.
  const dockState = dockAt(day, lineT);
  const dockLook = dockLookOf(dockState);
  const shownLook = useRef(dockLook);
  shownLook.current = dockLook;
  const dockRef = useRef<HTMLDivElement>(null);
  const [dockBox, setDockBox] = useState<DockBox>({ width: 0, icons: 0, focus: false });
  const dockBoxRef = useRef(dockBox);
  dockBoxRef.current = dockBox;
  useLayoutEffect(() => {
    const node = dockRef.current;
    if (!node) return;
    const next = {
      width: node.offsetWidth,
      icons: node.querySelector<HTMLElement>(".tl-dock-icons")?.offsetWidth ?? 0,
      focus: node.querySelector(".tl-dock-item.is-focus") !== null,
    };
    setDockBox((box) => (box.width === next.width && box.icons === next.icons && box.focus === next.focus ? box : next));
    // Measured when what the card says changes, never per frame of a drag or of the pointer.
  }, [dockLook, width, short, lineOn]);
  const dock = dockPlace(look.x, dockBox, width);
  const measured = width > 0 && dockBox.width > 0;

  const value = valueOf(day, view, lineOn ? lineT : null);

  // ---- a new 视窗 settles in (not one moved by a drag or the wheel, and not the first, which comes with the page)
  const laidBefore = useRef<Layout | null>(null);
  useLayoutEffect(() => {
    const before = laidBefore.current;
    laidBefore.current = layout;
    if (!before || before === layout || before.moving || layout.moving || sameView(before.view, layout.view)) return;
    if (quiet.current && sameView(quiet.current, layout.view)) {
      quiet.current = null;
      return;
    }
    if (motionReduced()) return;
    const options: KeyframeAnimationOptions = { duration: SWAP_MS * motionScale(), easing: MOTION_EASE };
    for (const node of [fxRefs.ruler.current, fxRefs.run.current, fxRefs.grid.current]) {
      if (typeof node?.animate === "function") node.animate([{ opacity: 0 }, { opacity: 1 }], options);
    }
    const bandFx = fxRefs.band.current;
    if (typeof bandFx?.animate === "function") {
      bandFx.style.transformOrigin = `${Math.min(Math.max(laidPlayX, 0), width)}px 50%`;
      bandFx.animate([{ opacity: 0, transform: "scaleX(0.972)" }, { opacity: 1, transform: "none" }], options);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout]);

  // ---- the ruler and the band are pinned once the track's top has scrolled out of its scroller
  useEffect(() => {
    const mark = markRef.current;
    const root = rootRef.current;
    if (!mark || !root || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        const above = entry.boundingClientRect.bottom <= (entry.rootBounds?.top ?? 0) + 1;
        root.toggleAttribute("data-stuck", !entry.isIntersecting && above);
      },
      { root: scrollParent(root) },
    );
    observer.observe(mark);
    return () => observer.disconnect();
  }, []);

  // ---- input. The handlers act on the latest props, moved ahead by their own changes, so two wheel ticks before
  // the page renders again both count.
  const latest = useRef({ day, view, width, now, running, lineOn, marks, pan, zoom, spot, onViewChange, onPlayheadChange, onWholeDay, onSpotlight });
  latest.current = { day, view, width, now, running, lineOn, marks, pan, zoom, spot, onViewChange, onPlayheadChange, onWholeDay, onSpotlight };

  const changeView = (next: Viewport) => {
    latest.current.view = next;
    latest.current.onViewChange(next);
  };
  const wholeDay = () => {
    const { onWholeDay: whole, day: current } = latest.current;
    if (whole) whole();
    else changeView(fullDayView(current));
  };
  /** The wheel stops (or a drag takes over): the stripes keep to the band from where the wheel held them. */
  const settleTwill = () => {
    const tw = twill.current;
    const { view: current, width: plot } = latest.current;
    if (tw.still === null || plot <= 0) return;
    tw.off = modPitch(tw.still - timeToX(tw.anchor, current, plot));
    tw.still = null;
  };
  const endGesture = () => {
    gestureBox.current = null;
    if (gesture.current === "wheel") settleTwill();
    if (gesture.current === null) return;
    gesture.current = null;
    rerender();
  };
  /**
   * The band's box. During a drag or the wheel it is read once: every frame of a gesture lays the page out anew,
   * and reading the box then would force that layout in the middle of the input (most of a tick's time on a busy
   * day). Nothing moves the band meanwhile; a scroll drops the copy.
   */
  const gestureBox = useRef<DOMRect | null>(null);
  const bandBox = () => {
    if (gesture.current !== null && gestureBox.current) return gestureBox.current;
    const box = bandRef.current?.getBoundingClientRect() ?? null;
    gestureBox.current = box;
    return box;
  };

  // ---- the line, frame by frame
  const headRef = useRef<HTMLDivElement>(null);
  const headPillRef = useRef<HTMLElement>(null);
  const headTextRef = useRef<HTMLSpanElement>(null);
  const dotRef = useRef<HTMLElement>(null);
  const notchRef = useRef<HTMLSpanElement>(null);
  const nowRef = useRef<HTMLDivElement>(null);
  /**
   * Writes the line at its instant, and everything that rides it, straight to the DOM: what a render would draw
   * there (`lineLook`, `dockPlace`, `valueOf`). The card is rendered again only when what it says changes.
   */
  const paint = () => {
    const root = rootRef.current;
    const { day: current, view: base, width: plot, now: last, running: steps, lineOn: on } = latest.current;
    if (!root || !on) return;
    const t = lineState.current.t;
    const at = lineLook(current, base, plot, last, steps, t);
    const head = headRef.current;
    if (head) {
      head.style.transform = `translate3d(${at.x}px, 0, 0)`;
      head.style.visibility = at.shown ? "" : "hidden";
      head.classList.toggle("is-now", at.atNow);
    }
    if (headPillRef.current) headPillRef.current.style.transform = `translateX(calc(-50% + ${at.shift.toFixed(1)}px))`;
    const text = headTextRef.current?.firstChild;
    if (text && text.nodeValue !== at.label) text.nodeValue = at.label;
    const dot = dotRef.current;
    if (dot) {
      dot.style.transform = `translate3d(${at.x}px, ${Number.isFinite(at.runY) ? at.runY : 0}px, 0)`;
      dot.style.opacity = Number.isFinite(at.runY) ? "" : "0";
    }
    const place = dockPlace(at.x, dockBoxRef.current, plot);
    if (dockRef.current) dockRef.current.style.transform = `translate3d(${place.left}px, 0, 0)`;
    if (notchRef.current) {
      notchRef.current.style.transform = `translate3d(${place.notch}px, 0, 0)`;
      notchRef.current.style.opacity = at.shown ? "" : "0";
    }
    const nowX = timeToX(last, base, plot);
    const nowIn = current.isToday && last >= base.start && last <= base.end;
    const label = nowIn && !at.atNow && (!at.shown || Math.abs(nowX - at.x) > at.half + 40);
    const marker = nowRef.current;
    if (marker) {
      marker.classList.toggle("is-under", at.atNow);
      marker.classList.toggle("is-near", !label);
    }
    const laid = layoutRef.current;
    if (laid) {
      const laidAt = (time: number) => ((time - laid.view.start) / (laid.view.end - laid.view.start)) * plot;
      yieldLabels(root, at.shown ? { x: laidAt(t), shift: at.shift, half: at.half } : null, nowIn && !at.atNow ? { x: laidAt(last), label } : null);
    }
    const scrub = scrubRef.current;
    if (scrub) {
      const reading = valueOf(current, base, t);
      scrub.setAttribute("aria-valuenow", String(reading.now));
      scrub.setAttribute("aria-valuetext", reading.text);
    }
    if (dockLookOf(dockAt(current, t)) !== shownLook.current) showCard();
  };
  /**
   * The card says something else: it is rendered again at once, then at most every CARD_MS while the pointer keeps
   * moving it on (on a busy day nearly every frame of a sweep would render the track again; its place still follows
   * every frame), and once more when the pointer stops.
   */
  const cardTimer = useRef(0);
  const cardShownAt = useRef(-Infinity);
  const showCard = () => {
    if (cardTimer.current !== 0) return;
    const wait = CARD_MS - (performance.now() - cardShownAt.current);
    const show = () => {
      cardTimer.current = 0;
      cardShownAt.current = performance.now();
      rerender();
    };
    if (wait <= 0) show();
    else cardTimer.current = window.setTimeout(show, wait);
  };
  /** The line goes to `time` (kept inside [00:00, 此刻]): at once, or gliding there frame by frame. */
  const aimLine = (time: number, snap: boolean) => {
    const { day: current, now: last } = latest.current;
    const state = lineState.current;
    state.target = Math.min(Math.max(time, current.dayStart), last);
    if (snap || motionReduced() || typeof requestAnimationFrame !== "function") {
      if (state.frame !== 0) cancelAnimationFrame(state.frame);
      state.frame = 0;
      state.t = state.target;
      paint();
      return;
    }
    if (state.frame !== 0) return;
    // Timed from the first frame's own clock (a frame's time may run behind performance.now()).
    state.last = -1;
    const step = (at: number) => {
      const dt = state.last < 0 ? 16 : Math.min(64, Math.max(0, at - state.last));
      state.last = at;
      const { view: base, width: plot } = latest.current;
      state.t += (state.target - state.t) * (1 - Math.exp(-dt / (LINE_FOLLOW_MS * motionScale())));
      if (plot <= 0 || (Math.abs(state.target - state.t) / (base.end - base.start)) * plot < 0.2) state.t = state.target;
      paint();
      state.frame = state.t === state.target ? 0 : requestAnimationFrame(step);
    };
    state.frame = requestAnimationFrame(step);
  };
  /** The page hears where the line stands. */
  const commitLine = () => {
    const t = lineState.current.target;
    if (t === told.current) return;
    told.current = t;
    latest.current.onPlayheadChange(t);
  };

  // Turned off: the page keeps where the line stood, and a glide under way stops.
  useEffect(() => {
    if (follow) return;
    const state = lineState.current;
    if (state.frame !== 0) cancelAnimationFrame(state.frame);
    state.frame = 0;
    state.t = state.target;
    commitLine();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [follow]);

  /**
   * The band's box for one pointer event: TrackHover and the line read the same one (and, during a gesture, the
   * one read at its start).
   */
  const eventBox = useRef<{ event: Event | null; box: DOMRect | null }>({ event: null, box: null });
  const measure = useCallback((event: PointerEvent) => {
    const known = eventBox.current;
    if (known.event !== event) eventBox.current = { event, box: bandBox() };
    return eventBox.current.box;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    // A native listener: React's wheel listener is passive and cannot stop the page from scrolling. The wheel zooms
    // over the plot of the rows above the lanes and of the lanes' rows; over the label column, the lanes' keys and
    // the space under the rows the page scrolls (a long open list must still scroll with the wheel).
    const onWheel = (event: WheelEvent) => {
      const { width: plot, view: base, day: current } = latest.current;
      if (plot <= 0) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target || target === root) return;
      if (target.closest(".tl-track-lanes") && !target.closest(".tl-lanes-row")) return;
      const box = bandBox();
      if (!box) return;
      const x = event.clientX - box.left;
      if (x < 0 || x > plot) return;
      event.preventDefault();
      const deltaY = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaMode === 2 ? event.deltaY * plot : event.deltaY;
      if (gesture.current !== "wheel") {
        // The 挂机 twill holds still on screen at the stripe next to the pointer, and is measured from the
        // pointer's instant, which the wheel zooms around.
        const tw = twill.current;
        const from = tw.still ?? timeToX(tw.anchor, base, plot) + tw.off;
        tw.still = x - modPitch(x - from);
        tw.anchor = xToTime(x, base, plot);
      }
      gesture.current = "wheel";
      window.clearTimeout(wheelTimer.current);
      wheelTimer.current = window.setTimeout(() => {
        if (gesture.current === "wheel") endGesture();
      }, WHEEL_SETTLE_MS);
      changeView(wheelZoom(base, xToTime(x, base, plot), deltaY, current));
    };
    const onScroll = () => {
      gestureBox.current = null;
      eventBox.current = { event: null, box: null };
    };
    // 这一刻 on: the line follows the pointer over the plot, no click needed; not while the button is held (a drag
    // pans and the line keeps its instant); it stays where it was when the pointer leaves the plot.
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const plot = latest.current.width;
      const box = plot > 0 ? measure(event) : null;
      if (!box) return;
      const x = event.clientX - box.left;
      const over = x >= 0 && x <= plot;
      const was = pointer.current.over;
      pointer.current = { x, over };
      if (!latest.current.lineOn) return;
      if (!over) {
        if (was) commitLine();
        return;
      }
      if (drag.current) return;
      aimLine(xToTime(x, latest.current.view, plot), !was);
    };
    const onLeave = () => {
      const was = pointer.current.over;
      pointer.current = { ...pointer.current, over: false };
      if (was && latest.current.lineOn) commitLine();
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    root.addEventListener("pointermove", onMove);
    root.addEventListener("pointerleave", onLeave);
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      root.removeEventListener("wheel", onWheel);
      root.removeEventListener("pointermove", onMove);
      root.removeEventListener("pointerleave", onLeave);
      document.removeEventListener("scroll", onScroll, { capture: true });
      window.clearTimeout(wheelTimer.current);
      window.clearTimeout(draggedTimer.current);
      window.clearTimeout(cardTimer.current);
      if (lineState.current.frame !== 0) cancelAnimationFrame(lineState.current.frame);
      lineState.current.frame = 0;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- a drag pans (above the lanes and in the lanes' plot); a click on a pill spotlights its software
  const drag = useRef<{ x: number; view: Viewport; moved: boolean; origin: Element } | null>(null);
  /** A drag just ended in a real pointerup: the click that follows it is not a click on what lies under it. */
  const dragged = useRef(false);
  const draggedTimer = useRef(0);
  /** The spotlight before the first click of what may become a double-click (which gives it back). */
  const spotBefore = useRef<string | null>(null);
  const press = (event: ReactPointerEvent<HTMLDivElement>, capture: boolean) => {
    if (event.button !== 0 || latest.current.width <= 0) return;
    drag.current = { x: event.clientX, view: latest.current.view, moved: false, origin: event.currentTarget };
    scrubRef.current?.focus({ preventScroll: true });
    if (!capture) return;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // No capture (an inactive pointer, or a test DOM): the drag still ends on pointerup over the track.
    }
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const held = drag.current;
    if (!held) return;
    if (event.buttons === 0) {
      // The button came up where the track could not see it.
      endDrag(event, false);
      return;
    }
    const dx = event.clientX - held.x;
    if (!held.moved && Math.abs(dx) < DRAG_THRESHOLD_PX) return;
    if (!held.moved) {
      // The lanes' rows hold buttons: they are captured only once it is a drag, so a click still reaches them.
      try {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // See press.
      }
    }
    held.moved = true;
    if (gesture.current === "wheel") settleTwill();
    gesture.current = "drag";
    const { width: plot, day: current } = latest.current;
    changeView(panBy(held.view, (-dx / plot) * (held.view.end - held.view.start), current));
  };
  /** `up`: a real pointerup (not a cancel, nor a button that came up out of sight). */
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>, up: boolean) => {
    const held = drag.current;
    drag.current = null;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // See press.
    }
    if (!held) return;
    if (held.moved) {
      if (up) swallowNextClick();
      endGesture();
      return;
    }
    // A touch tap with 这一刻 on puts the line there (a touch has no pointer for the line to follow), instead of a
    // click; it must start and end on the same part of the track.
    if (!up || event.pointerType !== "touch" || !latest.current.lineOn || held.origin !== event.currentTarget) return;
    const box = bandBox();
    const { width: plot, view: base } = latest.current;
    const x = box ? event.clientX - box.left : -1;
    if (x < 0 || x > plot) return;
    aimLine(xToTime(x, base, plot), true);
    commitLine();
    swallowNextClick();
  };
  /** The click a real pointerup is about to fire is eaten; anything later (a new press) is not. */
  const swallowNextClick = () => {
    dragged.current = true;
    window.clearTimeout(draggedTimer.current);
    draggedTimer.current = window.setTimeout(() => {
      dragged.current = false;
    }, 0);
  };
  /** The software of the pill under a click (a press and a release on the same part of the track, over the band). */
  const pillUnder = (clientX: number, clientY: number): string | null => {
    const box = bandRef.current?.getBoundingClientRect();
    const { width: plot, marks: laid, pan: moved, zoom: scaled } = latest.current;
    if (!box || plot <= 0 || clientY < box.top || clientY > box.bottom) return null;
    const index = markAt(laid, (clientX - box.left - moved) / scaled);
    return index >= 0 ? softwareKey(laid[index].id) : null;
  };
  const onHitClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const key = pillUnder(event.clientX, event.clientY);
    if (key === null) return;
    // A click on a software: the page's click-away leaves the spotlight to it (softwareClick.ts).
    markSoftwareClick(event.nativeEvent);
    // The second click of a double-click is the double-click's (the whole day), not a toggle.
    if (event.detail > 1) return;
    spotBefore.current = latest.current.spot;
    latest.current.onSpotlight?.(key);
  };
  const onHitDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    // The first click toggled the spotlight on the pill: the double-click gives back what there was before it.
    if (pillUnder(event.clientX, event.clientY) !== null) {
      const before = spotBefore.current;
      const now = latest.current.spot;
      if (now !== before) latest.current.onSpotlight?.(before ?? (now as string));
    }
    wholeDay();
  };
  const hit = {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => press(event, true),
    onPointerMove,
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => endDrag(event, true),
    onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => endDrag(event, false),
    onClick: onHitClick,
    onDoubleClick: onHitDoubleClick,
  };
  // In the lanes a drag starts only in the plot of a row: the label column and the keys under the rows are buttons.
  const lanesHit = {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      const box = bandBox();
      if (!box || event.clientX < box.left || !(event.target as Element).closest(".tl-lanes-row")) return;
      press(event, false);
    },
    onPointerMove,
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => endDrag(event, true),
    onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => endDrag(event, false),
  };
  const swallowDragClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!dragged.current) return;
    dragged.current = false;
    event.stopPropagation();
    event.preventDefault();
  };
  // A new press is never the end of an old drag.
  const freshPress = () => {
    dragged.current = false;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Ctrl / Alt / Meta combinations are the page's (Ctrl+← / → change the date).
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const { day: current, view: base, lineOn: on } = latest.current;
    const length = base.end - base.start;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const sign = event.key === "ArrowLeft" ? -1 : 1;
      if (!on) {
        // No line: the arrows pan the 视窗, a tenth of it (Shift: half), without the swap.
        const next = panBy(base, sign * length * (event.shiftKey ? 0.5 : 0.1), current);
        if (sameView(next, base)) return;
        quiet.current = next;
        changeView(next);
        return;
      }
      // The line jumps a minute (Shift: 10) and the page hears of it at once.
      const before = lineState.current.target;
      aimLine(before + (event.shiftKey ? 10 : 1) * MINUTE * sign, true);
      const t = lineState.current.target;
      if (t === before) return;
      commitLine();
      // Keep it in sight with the least pan, without the swap.
      const next = t < base.start ? panBy(base, t - base.start, current) : t > base.end ? panBy(base, t - base.end, current) : null;
      if (next) {
        quiet.current = next;
        changeView(next);
      }
      return;
    }
    const zoomIn = event.key === "+" || event.key === "=" || event.code === "NumpadAdd";
    const zoomOut = event.key === "-" || event.key === "_" || event.code === "NumpadSubtract";
    if (!zoomIn && !zoomOut) return;
    event.preventDefault();
    // Around the line; with 这一刻 off around where a fresh page's playhead is (the zoom keys' centre, TimelinePage).
    const around = on ? lineState.current.target : initialPlayhead(current);
    changeView(centeredView(around, zoomIn ? length / 2 : length * 2, current));
  };

  // The classes `paint` writes (the line's is-now, 此刻's is-under / is-near) are React's too, and React writes a
  // className only when its own string changes: after every render the painter writes them again.
  useLayoutEffect(() => {
    if (lineOn) paint();
  });

  const range = (stretch: Interval) => `${clockLabel(day, stretch.start)}–${clockLabel(day, stretch.end)}`;
  // Stable for the lanes, which may skip rendering rows that did not change.
  const onSpotlightRef = useRef(onSpotlight);
  onSpotlightRef.current = onSpotlight;
  const onSpot = useCallback((key: string) => onSpotlightRef.current?.(key), []);

  return (
    <div
      ref={rootRef}
      className={`tl-track${exact ? " is-exact" : ""}`}
      data-gesture={gesture.current ?? undefined}
      data-follow={lineOn ? "" : undefined}
      style={{ "--tl-gutter": `${GUTTER}px` } as CSSProperties}
      onClickCapture={swallowDragClick}
      onPointerDownCapture={freshPress}
    >
      <div className="tl-track-underlay" aria-hidden="true">
        <div className="tl-track-clip">
          <div className="tl-track-pan" style={panStyle}>
            <div className="tl-track-fx" ref={fxRefs.grid}>
              {grid}
            </div>
          </div>
        </div>
      </div>

      <i className="tl-track-head-mark" ref={markRef} aria-hidden="true" />
      <div className="tl-track-head">
        <div
          ref={scrubRef}
          className="tl-track-scrub"
          role="slider"
          tabIndex={0}
          aria-label="全天轨迹"
          aria-valuemin={0}
          aria-valuemax={Math.round((day.dayEnd - day.dayStart) / 1000)}
          aria-valuenow={value.now}
          aria-valuetext={value.text}
          onKeyDown={onKeyDown}
        >
          <div className="tl-track-row tl-track-ruler-row">
            <span />
            <div className="tl-track-plot tl-track-ruler" ref={plotRef}>
              <div className="tl-track-clip">
                <div className="tl-track-fx" ref={fxRefs.ruler}>
                  <div className="tl-track-pan" style={panStyle}>
                    {ruler}
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div className="tl-track-row tl-track-band-row">
            <span className="tl-track-band-labels" aria-hidden="true">
              <span>专注</span>
              <span>活跃</span>
            </span>
            <div className="tl-track-plot tl-track-band" ref={bandRef} style={twillStyle}>
              <i className="tl-groove" />
              <div className="tl-track-clip">
                <div className="tl-track-pan" style={panStyle}>
                  <div className="tl-track-fx" ref={fxRefs.band}>
                    {band}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        {/* The head lies over the track's hit area, so it has one of its own. */}
        <div className="tl-track-head-hit" {...hit} />
        {edges?.before ? (
          <button type="button" className="tl-edge is-before" aria-label="显示全天" onClick={wholeDay}>
            <EdgeGlyph />
            <span className="num">{range(edges.before)}</span>
          </button>
        ) : null}
        {edges?.after ? (
          <button type="button" className="tl-edge is-after" aria-label="显示全天" onClick={wholeDay}>
            <span className="num">{range(edges.after)}</span>
            <EdgeGlyph flip />
          </button>
        ) : null}
      </div>

      <div className="tl-track-row tl-track-run-row" aria-hidden="true">
        <span className="tl-track-rowlabel">运行</span>
        <div className="tl-track-plot tl-track-run">
          {width > 0 && (
            <div className="tl-track-clip">
              <div className="tl-track-pan" style={panStyle}>
                <div className="tl-track-fx" ref={fxRefs.run}>
                  <svg width={width} height={RUN_H} viewBox={`0 0 ${width} ${RUN_H}`} aria-hidden="true">
                    <defs>
                      <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2={RUN_H}>
                        <stop offset="0" stopColor="var(--ink)" stopOpacity="0.2" />
                        <stop offset="1" stopColor="var(--ink)" stopOpacity="0.02" />
                      </linearGradient>
                    </defs>
                    {runPaths.map((path, index) => (
                      <g key={index}>
                        <path d={path.area} fill={`url(#${gradientId})`} />
                        <path d={path.line} className="tl-run-line" />
                      </g>
                    ))}
                  </svg>
                </div>
              </div>
            </div>
          )}
          {lineOn ? (
            <i
              ref={dotRef}
              className="tl-run-dot"
              style={{ transform: `translate3d(${look.x}px, ${Number.isFinite(look.runY) ? look.runY : 0}px, 0)`, opacity: Number.isFinite(look.runY) ? undefined : 0 }}
            />
          ) : null}
        </div>
      </div>

      {lineOn ? (
        <div className="tl-track-row tl-track-dock-row">
          <span className="tl-track-rowlabel">这一刻</span>
          <div className="tl-track-plot">
            <div
              className="tl-track-dock"
              ref={dockRef}
              style={{ transform: `translate3d(${dock.left}px, 0, 0)`, visibility: measured ? "visible" : "hidden" }}
            >
              <span ref={notchRef} className="tl-track-notch" style={{ transform: `translate3d(${dock.notch}px, 0, 0)`, opacity: showPlay ? undefined : 0 }}>
                <i />
              </span>
              <TimelineDock day={day} t={lineT} spotlightKey={spot} />
            </div>
          </div>
        </div>
      ) : null}

      <div className="tl-track-lanes" {...lanesHit}>
        <TimelineLanes
          day={day}
          view={view}
          scale={px}
          plotLeft={GUTTER}
          width={width}
          t={lineOn ? playhead : null}
          spot={spot}
          hover={hover}
          onSpot={onSpot}
          count={short ? 4 : 5}
          durationFormat={durationFormat}
        />
      </div>

      <div className="tl-track-overlay" aria-hidden="true">
        {nowIn && (
          <div ref={nowRef} className={`tl-track-now${atNow ? " is-under" : ""}${nowLabel ? "" : " is-near"}`} style={{ left: nowX }}>
            <span className="lamp is-lit" />
            <em>
              此刻 <span className="num">{formatClock(now, false)}</span>
            </em>
          </div>
        )}
        {width > 0 && (
          <TrackHover
            day={day}
            view={view}
            width={width}
            exact={exact}
            marks={marks}
            pan={pan}
            zoom={zoom}
            rootRef={rootRef}
            bandRef={bandRef}
            cross={!lineOn}
            hover={hover}
            measure={measure}
            ruler={ruler}
            panStyle={panStyle}
            moving={gesture.current !== null}
          />
        )}
        {lineOn && (
          <div
            ref={headRef}
            className={`tl-track-playhead${atNow ? " is-now" : ""}`}
            style={{ transform: `translate3d(${look.x}px, 0, 0)`, visibility: look.shown ? undefined : "hidden" }}
          >
            <em ref={headPillRef} className="num" style={{ transform: `translateX(calc(-50% + ${look.shift.toFixed(1)}px))` }}>
              <span className="lamp is-lit" />
              <span ref={headTextRef}>{look.label}</span>
            </em>
            <i className="tl-track-playhead-a" />
            <i className="tl-track-playhead-b" />
          </div>
        )}
      </div>

      {/* Everything above the lanes: a drag pans, the wheel zooms, a click on a pill spotlights its software. */}
      <div className="tl-track-hit" {...hit} />
    </div>
  );
}
