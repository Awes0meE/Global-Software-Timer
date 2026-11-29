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
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { DurationFormat } from "../api";
import { formatClock } from "../i18n";
import { MOTION_EASE, motionReduced, motionScale } from "../motion";
import { autoFit, DESKTOP, focusStretches, HIDDEN, nowOf, recordedBlocks, softwareKey } from "../timeline/dayShape";
import { centeredView, clampView, fullDayView, panBy, timeToX, wheelZoom, xToTime, type Viewport } from "../timeline/geometry";
import {
  blanksForDay,
  clockLabel,
  dockAt,
  focusBandAt,
  formatReadoutClock,
  runningSteps,
  softwareName,
  type Interval,
  type TimelineDay,
} from "../timeline/model";
import { TimelineDock } from "./TimelineDock";
import { TimelineLanes } from "./TimelineLanes";
import { TrackHover, type HoverMark } from "./TimelineTrackHover";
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
  /** The playhead, epoch ms, controlled. The track only ever asks for instants in [00:00, 此刻]. */
  playhead: number;
  onPlayheadChange: (t: number) => void;
  /** The spotlit software (the ledger's 聚光): everything else steps back. A key the day does not have is none. */
  spotlightKey?: string | null;
  /** A software's label in the lanes was pressed: toggle the spotlight on it (the page decides). */
  onSpotlight?: (key: string) => void;
  /** The software hovered anywhere on the page (band, lanes, ledger), or null: everything else quiets down. */
  hoverKey?: string | null;
  /** The band or the lanes report the software under the pointer; null when the pointer leaves it. */
  onHoverKey?: (key: string | null) => void;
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

/**
 * 全天轨迹: the ruler, the 专注 band (a pill per stretch in its software's colour; close in, a named tile per stretch
 * as recorded) with its 活跃 underline, 运行, the 「这一刻」 card, the software lanes, and the playhead and 此刻 over
 * all of it. The ruler and the band stay pinned while a long software list scrolls under them.
 *
 * Above the lanes the track is the slider: a click moves the playhead there, a drag pans the 视窗, the wheel zooms
 * around the instant under the pointer, a double-click shows the whole day; ← / → move the playhead 1 minute
 * (Shift: 10), + / − halve and double the 视窗 around it. The lanes take their own pointer.
 */
export function TimelineTrack({
  day,
  view: viewProp,
  onViewChange,
  playhead,
  onPlayheadChange,
  spotlightKey = null,
  onSpotlight,
  hoverKey = null,
  onHoverKey,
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

  // ---- the playhead and 此刻
  const atNow = day.isToday && Math.abs(playhead - now) < 1000;
  const playX = px(playhead);
  const nowX = px(now);
  const showPlay = width > 0 && playhead >= view.start && playhead <= view.end;
  const showNow = width > 0 && day.isToday && now >= view.start && now <= view.end && !atNow;
  const playLabel = isExact(view) ? formatReadoutClock(day, playhead) : clockLabel(day, playhead);
  const pillHalf = (playLabel.length * 6.8 + 18 + (atNow ? 14 : 0)) / 2;
  const nowLabel = showNow && (!showPlay || Math.abs(nowX - playX) > pillHalf + 40);
  // At an end of the plot the playhead's pill stays inside the groove's width; its line goes on to the instant.
  const pillShift = Math.max(0, pillHalf - 6 - playX) - Math.max(0, playX + pillHalf - (width + 6));
  const edges = useMemo(() => (auto ? autoFit(day) : null), [auto, day]);

  // ---- ruler (laid out once per layout; the labels under the playhead's pill and 此刻's give way, see below)
  const laidX = useCallback((time: number) => ((time - layout.view.start) / laidSpan) * width, [layout, laidSpan, width]);
  const plan = tickPlan(laidSpan);
  const ticks = useMemo(() => (width > 0 ? ticksIn(day, layout.range.start, layout.range.end, plan) : []), [layout, width, plan.major, plan.minor, day]);
  const laidPlayX = laidX(playhead);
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
  // The labels the playhead's pill or 此刻's label would cover step aside: an attribute on the laid-out labels (and
  // their bright copies in the hover's lens), so the ruler is not built again as the playhead or a zoom moves.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    for (const label of root.querySelectorAll<HTMLElement>(".tl-tick em[data-x]")) {
      const x = Number(label.dataset.x);
      const covered =
        (showPlay && Math.abs(x - (laidPlayX + pillShift)) < pillHalf + 18) ||
        (nowLabel && Math.abs(x - laidNowX) < 64) ||
        (showNow && !nowLabel && Math.abs(x - laidNowX) < 24);
      label.toggleAttribute("data-yield", covered);
    }
  }, [ruler, showPlay, showNow, nowLabel, laidPlayX, laidNowX, pillShift, pillHalf]);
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

  // The spotlight dims every pill but its software's; without one, the software hovered anywhere on the page quiets
  // the rest. Written onto the laid-out pills, so a hover is a few class changes, not the band built again.
  useLayoutEffect(() => {
    const host = fxRefs.band.current;
    if (!host) return;
    for (const node of host.querySelectorAll<HTMLElement>("[data-mark]")) {
      const key = node.dataset.key || null;
      node.classList.toggle("is-dim", spot !== null && key !== spot);
      node.classList.toggle("is-quiet", spot === null && hoverKey !== null && key !== hoverKey);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [band, spot, hoverKey]);

  // ---- 运行: how many software ran, as the steps the record holds; from nothing to the day's most, so the height
  // means the same at every zoom.
  const running = useMemo(() => runningSteps(day), [day]);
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
  const runStep = showPlay ? running.steps.find((step) => step.start <= playhead && playhead < step.end) : undefined;
  const runY = runStep ? RUN_H - 1 - (runStep.count / running.max) * (RUN_H - 5) : Number.NaN;
  const gradientId = useId();

  // ---- 这一刻: a card in a row of its own. The software with the 专注 sits under the playhead; at an end of the
  // plot the card stops and only its notch goes on to the playhead.
  const dockState = useMemo(() => dockAt(day, playhead), [day, playhead]);
  const dockRef = useRef<HTMLDivElement>(null);
  const [dockBox, setDockBox] = useState({ width: 0, icons: 0, focus: false });
  const dockLook = `${dockState.status}|${dockState.items.map((item) => `${item.key}:${item.tier}`).join(",")}|${dockState.overflow}|${dockState.line1}|${dockState.line2}`;
  useLayoutEffect(() => {
    const node = dockRef.current;
    if (!node) return;
    const next = {
      width: node.offsetWidth,
      icons: node.querySelector<HTMLElement>(".tl-dock-icons")?.offsetWidth ?? 0,
      focus: node.querySelector(".tl-dock-item.is-focus") !== null,
    };
    setDockBox((box) => (box.width === next.width && box.icons === next.icons && box.focus === next.focus ? box : next));
    // Measured when what the card says changes, never per frame of a drag.
  }, [dockLook, width, short]);
  // The card is 12px + icons + 10px + the 40px focus tile + text.
  const dockAnchor = dockBox.focus ? 12 + (dockBox.icons > 0 ? dockBox.icons + 10 : 0) + 20 : dockBox.width / 2;
  const dockLeft = Math.min(Math.max(playX - dockAnchor, -6), Math.max(-6, width + 6 - dockBox.width));
  const notchX = Math.min(Math.max(playX - dockLeft, 18), Math.max(18, dockBox.width - 18));
  const measured = width > 0 && dockBox.width > 0;
  // The playhead and the card slide to where they belong, but not into place on the first frame.
  const [live, setLive] = useState(false);
  useEffect(() => {
    if (!measured || live || typeof requestAnimationFrame !== "function") return;
    const frame = requestAnimationFrame(() => setLive(true));
    return () => cancelAnimationFrame(frame);
  }, [measured, live]);

  const valueText = `${formatReadoutClock(day, playhead)}，${dockState.status === "focus" ? `专注 ${dockState.line1}` : dockState.line1}`;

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
  const latest = useRef({ day, view, playhead, width, now, onViewChange, onPlayheadChange, onWholeDay });
  latest.current = { day, view, playhead, width, now, onViewChange, onPlayheadChange, onWholeDay };

  const changeView = (next: Viewport) => {
    latest.current.view = next;
    latest.current.onViewChange(next);
  };
  const seek = useCallback((time: number) => {
    const { day: current, now: last, onPlayheadChange: tell } = latest.current;
    const t = Math.min(Math.max(time, current.dayStart), last);
    latest.current.playhead = t;
    tell(t);
  }, []);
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

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    // A native listener: React's wheel listener is passive and cannot stop the page from scrolling. Over the lanes
    // (dozens of rows when opened) the page scrolls.
    const onWheel = (event: WheelEvent) => {
      const { width: plot, view: base, day: current } = latest.current;
      if (plot <= 0 || (event.target instanceof Element && event.target.closest(".tl-track-lanes"))) return;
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
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      root.removeEventListener("wheel", onWheel);
      document.removeEventListener("scroll", onScroll, { capture: true });
      window.clearTimeout(wheelTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const drag = useRef<{ x: number; view: Viewport; moved: boolean } | null>(null);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || latest.current.width <= 0) return;
    drag.current = { x: event.clientX, view: latest.current.view, moved: false };
    scrubRef.current?.focus({ preventScroll: true });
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
    held.moved = true;
    if (gesture.current === "wheel") settleTwill();
    gesture.current = "drag";
    const { width: plot, day: current } = latest.current;
    changeView(panBy(held.view, (-dx / plot) * (held.view.end - held.view.start), current));
  };
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>, click: boolean) => {
    const held = drag.current;
    drag.current = null;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // See onPointerDown.
    }
    if (!held) return;
    if (held.moved) {
      endGesture();
      return;
    }
    if (!click) return;
    // A click: the playhead slides there.
    const box = bandRef.current?.getBoundingClientRect();
    const { width: plot, view: current } = latest.current;
    if (!box || plot <= 0) return;
    seek(xToTime(Math.min(Math.max(event.clientX - box.left, 0), plot), current, plot));
  };
  const hit = {
    onPointerDown,
    onPointerMove,
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => endDrag(event, true),
    onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => endDrag(event, false),
    onDoubleClick: wholeDay,
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Ctrl / Alt / Meta combinations are the page's (Ctrl+← / → change the date).
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const { day: current, view: base, playhead: head } = latest.current;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const before = latest.current.playhead;
      seek(head + (event.shiftKey ? 10 : 1) * MINUTE * (event.key === "ArrowLeft" ? -1 : 1));
      const t = latest.current.playhead;
      if (t === before) return;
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
    const length = base.end - base.start;
    changeView(centeredView(head, zoomIn ? length / 2 : length * 2, current));
  };

  const range = (stretch: Interval) => `${clockLabel(day, stretch.start)}–${clockLabel(day, stretch.end)}`;
  // Stable for the lanes, which may skip rendering rows that did not change.
  const onHoverKeyRef = useRef(onHoverKey);
  onHoverKeyRef.current = onHoverKey;
  const onSpotlightRef = useRef(onSpotlight);
  onSpotlightRef.current = onSpotlight;
  const onHover = useCallback((key: string | null) => onHoverKeyRef.current?.(key), []);
  const onSpot = useCallback((key: string) => onSpotlightRef.current?.(key), []);


  return (
    <div
      ref={rootRef}
      className={`tl-track${exact ? " is-exact" : ""}${live ? " is-live" : ""}`}
      data-gesture={gesture.current ?? undefined}
      style={{ "--tl-gutter": `${GUTTER}px` } as CSSProperties}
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
          aria-valuenow={Math.round((playhead - day.dayStart) / 1000)}
          aria-valuetext={valueText}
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
          {Number.isFinite(runY) ? <i className="tl-run-dot" style={{ transform: `translate3d(${playX}px, ${runY}px, 0)` }} /> : null}
        </div>
      </div>

      <div className="tl-track-row tl-track-dock-row">
        <span className="tl-track-rowlabel">这一刻</span>
        <div className="tl-track-plot">
          <div
            className="tl-track-dock"
            ref={dockRef}
            style={{ transform: `translate3d(${dockLeft}px, 0, 0)`, visibility: measured ? "visible" : "hidden" }}
          >
            {showPlay ? (
              <span className="tl-track-notch" style={{ transform: `translate3d(${notchX}px, 0, 0)` }}>
                <i />
              </span>
            ) : null}
            <TimelineDock day={day} t={playhead} spotlightKey={spot} />
          </div>
        </div>
      </div>

      <div className="tl-track-lanes">
        <TimelineLanes
          day={day}
          view={view}
          scale={px}
          plotLeft={GUTTER}
          width={width}
          t={playhead}
          spot={spot}
          hoverKey={hoverKey}
          onHover={onHover}
          onSpot={onSpot}
          onSeek={seek}
          count={short ? 4 : 5}
          durationFormat={durationFormat}
        />
      </div>

      <div className="tl-track-overlay" aria-hidden="true">
        {showNow && (
          <div className="tl-track-now" style={{ left: nowX }}>
            <span className="lamp is-lit" />
            {nowLabel ? (
              <em>
                此刻 <span className="num">{formatClock(now, false)}</span>
              </em>
            ) : null}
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
            playX={showPlay ? playX : null}
            playHalf={pillHalf}
            hoverKey={hoverKey}
            onHoverKey={onHover}
            ruler={ruler}
            panStyle={panStyle}
            moving={gesture.current !== null}
          />
        )}
        {showPlay && (
          <div className={`tl-track-playhead${atNow ? " is-now" : ""}`} style={{ transform: `translate3d(${playX}px, 0, 0)` }}>
            <em className="num" style={{ transform: `translateX(calc(-50% + ${pillShift.toFixed(1)}px))` }}>
              {atNow ? <span className="lamp is-lit" /> : null}
              {playLabel}
            </em>
            <i className="tl-track-playhead-a" />
            <i className="tl-track-playhead-b" />
          </div>
        )}
      </div>

      {/* Everything above the lanes: a click seeks, a drag pans, the wheel zooms. */}
      <div className="tl-track-hit" {...hit} />
    </div>
  );
}
