import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { formatClock } from "../i18n";
import { motionReduced, motionScale } from "../motion";
import {
  centeredView,
  clampTime,
  clampView,
  fullDayView,
  panBy,
  timeToX,
  wheelZoom,
  xToTime,
  type Viewport,
} from "../timeline/geometry";
import {
  blanksForDay,
  dockAt,
  formatReadoutClock,
  lanesForView,
  runningSteps,
  segmentAt,
  segmentLabelsShown,
  visibleBlanks,
  type Interval,
  type TimelineDay,
} from "../timeline/model";
import { SoftwareIcon } from "./SoftwareIcon";
import "./TimelineTrack.css";

export interface TimelineTrackProps {
  /** The parsed day (`parseTimeline`). A new object for the same date (a refresh) keeps the view as it is drawn. */
  day: TimelineDay;
  /**
   * The visible window, controlled; changes from outside (presets) are eased in, like the wheel's. Apply every
   * `onViewChange` to this prop synchronously (set state, no throttling or debouncing): the track draws and
   * zooms from it. Throttle derived work instead (the ledger, at most once per frame).
   */
  view: Viewport;
  onViewChange: (view: Viewport) => void;
  /** Epoch ms, controlled. */
  playhead: number;
  onPlayheadChange: (t: number) => void;
  /** The software kept as drawn; every other software's focus and lanes fade to .25 (the ledger's 聚光). */
  spotlightKey?: string | null;
  /**
   * Rendered in the 「这一刻」 row over the plot (pointer events off; turn them on for children if needed).
   * The track sets `--tl-playhead-x` (the playhead's x in the plot, px, kept current every frame) and
   * `--tl-plot-width` on itself, so the dock can follow the playhead in CSS without re-rendering.
   */
  dock?: ReactNode;
}

// Rows, top to bottom (CSS px). The label column is 124px wide (spec 主视图布局).
const RULER_H = 28;
const FOCUS_Y = 34;
const FOCUS_H = 34;
const ACTIVE_Y = 76;
const ACTIVE_H = 10;
const WAVE_Y = 94;
const WAVE_H = 30;
const DOCK_Y = 130;
const DOCK_H = 84;
const LANES_Y = DOCK_Y + DOCK_H;
const LANE_H = 28;
const BOTTOM_PAD = 6;

const MINUTE = 60_000;
const HOUR = 3_600_000;
const TICK_STEPS = [MINUTE, 2 * MINUTE, 5 * MINUTE, 10 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR];
/** Segments that end this close to the next one's start are drawn touching it (no seam). */
const SEAM_MS = 1000;
const DRAG_THRESHOLD_PX = 3;
const AFTERGLOW_MS = 300;
/** Zoom easing: exponential approach with this time constant, about 95% there after 150ms. */
const ZOOM_TAU_MS = 50;
const SPOTLIGHT_MS = 180;
/** Lanes opening when the span drops to 8 hours: each springs out over 320ms, 40ms after the one above. */
const LANE_SPRING_MS = 320;
const LANE_STAGGER_MS = 40;
const DIMMED = 0.25;
const IDLE_HINT = "停手后的前 5 分钟仍算活跃";

/** `<html>` attributes that change the drawn colours: theme, 主题色 (inline vars), 墨水屏配色. */
const PALETTE_ATTRIBUTES = ["data-theme", "data-accent", "data-eink", "style"];

interface Palette {
  ink2: string;
  muted: string;
  faint: string;
  chip: string;
  accent: string;
  wash: string;
  mix: Map<string, string>;
  /** Dark theme's same-colour glow on identity colours (`--mix-glow`), 0–1. */
  glow: number;
  fontNum: string;
  fontUi: string;
}

interface Scene {
  ctx: CanvasRenderingContext2D | null;
  palette: Palette | null;
  fontsReady: boolean;
  width: number;
  height: number;
  dpr: number;
  day: TimelineDay;
  target: Viewport;
  shown: Viewport;
  /** Set by a drag so its pan is drawn at once instead of eased. */
  immediate: boolean;
  laneKeys: string[];
  lanesCollapsed: boolean;
  /** Lanes from index `from` on are springing out of the `+N 个` row since `start` (performance.now()). */
  laneSpring: { start: number; from: number; count: number } | null;
  /** Recent playhead instants, for the afterglow's tail. */
  trail: { at: number; t: number }[];
  spotFrom: string | null;
  spotTo: string | null;
  /** 0 → 1 over the spotlight's fade. */
  spotProgress: number;
  playhead: number;
  raf: number;
  lastFrame: number;
  /** A frame was skipped while the page was hidden. */
  stale: boolean;
}

interface DayCache {
  steps: ReturnType<typeof runningSteps>;
  /** 挂机 segments by focused software; `null` collects hidden software's. */
  idleByKey: Map<string | null, Interval[]>;
}

const dayCaches = new WeakMap<TimelineDay, DayCache>();

function cacheFor(day: TimelineDay): DayCache {
  let cache = dayCaches.get(day);
  if (!cache) {
    const idleByKey = new Map<string | null, Interval[]>();
    for (const segment of day.segments) {
      if (segment.isActive || (segment.focusKey === null && !segment.focusHidden)) continue;
      const key = segment.focusHidden ? null : segment.focusKey;
      const list = idleByKey.get(key) ?? [];
      list.push(segment);
      idleByKey.set(key, list);
    }
    cache = { steps: runningSteps(day), idleByKey };
    dayCaches.set(day, cache);
  }
  return cache;
}

/**
 * 全天轨迹: one canvas draws the ruler, 专注带, 活跃带, 运行波形 and the lanes; the labels, the playhead, 此刻 and
 * the dock slot are DOM. The track is the slider: it moves the playhead (pointer, ← / →) and the view (wheel,
 * drag, double-click, + / −), both controlled by the page.
 */
export function TimelineTrack({
  day,
  view,
  onViewChange,
  playhead,
  onPlayheadChange,
  spotlightKey = null,
  dock,
}: TimelineTrackProps) {
  // Kept across pointer moves (which change only the playhead), so the lanes and their labels are not redone.
  const target = useMemo(() => clampView(view, day), [view.start, view.end, day]);
  const lanes = useMemo(() => lanesForView(day, target), [day, target]);
  const height = LANES_Y + (lanes.keys.length + (lanes.moreLabel ? 1 : 0)) * LANE_H + BOTTOM_PAD;
  const dayLengthSeconds = Math.round((day.dayEnd - day.dayStart) / 1000);
  const valueText = useMemo(() => {
    const state = dockAt(day, playhead);
    const what = state.status === "focus" ? `专注 ${state.line1}` : state.line1;
    return `${formatReadoutClock(day, playhead)}，${what}`;
  }, [day, playhead]);

  const rootRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const chipRef = useRef<HTMLSpanElement>(null);
  const nowRef = useRef<HTMLDivElement>(null);
  const trailRef = useRef<HTMLDivElement>(null);
  const trailAnimation = useRef<Animation | null>(null);
  const drag = useRef<{ x: number; view: Viewport; moved: boolean } | null>(null);
  const scene = useRef<Scene | null>(null);
  if (scene.current === null) {
    scene.current = {
      ctx: null,
      palette: null,
      fontsReady: false,
      width: 0,
      height,
      dpr: 1,
      day,
      target,
      shown: target,
      immediate: false,
      laneKeys: lanes.keys,
      lanesCollapsed: lanes.collapsed,
      laneSpring: null,
      trail: [],
      spotFrom: spotlightKey,
      spotTo: spotlightKey,
      spotProgress: 1,
      playhead,
      raf: 0,
      lastFrame: 0,
      stale: false,
    };
  }
  // What the input handlers act on: the latest props, moved ahead by the handlers' own changes so two wheel
  // ticks before the page re-renders both count.
  const latest = useRef({ day, target, playhead, onViewChange, onPlayheadChange });
  latest.current = { day, target, playhead, onViewChange, onPlayheadChange };

  // ---- drawing loop -------------------------------------------------------------------------------------

  const placeOverlays = () => {
    const s = scene.current!;
    const width = s.width;
    const x = (t: number) => Math.round(timeToX(t, s.shown, width) * s.dpr) / s.dpr;
    const root = rootRef.current;
    const head = playheadRef.current;
    if (head) {
      const px = x(s.playhead);
      head.style.transform = `translateX(${px}px)`;
      head.style.visibility = px < 0 || px > width ? "hidden" : "";
      root?.style.setProperty("--tl-playhead-x", `${px}px`);
      const chip = chipRef.current;
      if (chip) {
        const half = chip.offsetWidth / 2;
        const shift = Math.min(Math.max(-half, -px), width - px - 2 * half);
        chip.style.transform = `translateX(${shift}px)`;
      }
    }
    root?.style.setProperty("--tl-plot-width", `${width}px`);
    const now = nowRef.current;
    if (now) {
      const px = x(s.day.generatedAt);
      now.style.transform = `translateX(${px}px)`;
      now.style.visibility = px < 0 || px > width ? "hidden" : "";
    }
  };

  const frame = (time: number) => {
    const s = scene.current!;
    s.raf = 0;
    if (document.hidden) {
      s.stale = true;
      s.lastFrame = 0;
      return;
    }
    const dt = s.lastFrame ? Math.min(time - s.lastFrame, 50) : 16;
    const reduced = motionReduced();
    let moving = false;
    if (!sameView(s.shown, s.target)) {
      const k = reduced ? 1 : 1 - Math.exp(-dt / (ZOOM_TAU_MS * motionScale()));
      const next = {
        start: s.shown.start + (s.target.start - s.shown.start) * k,
        end: s.shown.end + (s.target.end - s.shown.end) * k,
      };
      // Within a quarter pixel at both edges: land.
      const close = (Math.abs(next.start - s.target.start) + Math.abs(next.end - s.target.end)) * (s.width / (next.end - next.start));
      s.shown = close < 0.25 ? s.target : next;
      moving = s.shown !== s.target;
    }
    if (s.spotProgress < 1) {
      s.spotProgress = reduced ? 1 : Math.min(1, s.spotProgress + dt / (SPOTLIGHT_MS * motionScale()));
      moving ||= s.spotProgress < 1;
    }
    if (s.laneSpring) {
      if (reduced || laneSpringDone(s.laneSpring, performance.now())) s.laneSpring = null;
      else moving = true;
    }
    s.lastFrame = moving ? time : 0;
    paint(s);
    placeOverlays();
    if (moving) schedule();
  };

  const schedule = () => {
    const s = scene.current!;
    if (s.raf) return;
    s.raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame(frame) : window.setTimeout(() => frame(performance.now()), 16);
  };

  // ---- props into the scene -----------------------------------------------------------------------------

  // Runs after every render but repaints only when something drawn changed (not for the playhead, which is DOM).
  useLayoutEffect(() => {
    const s = scene.current!;
    let dirty = false;
    const newDate = s.day.date !== day.date;
    if (s.day !== day) {
      // Another date jumps; a refresh of the same date keeps the view as it is drawn.
      if (newDate) s.shown = target;
      s.day = day;
      dirty = true;
    }
    if (s.laneKeys !== lanes.keys) {
      // Crossing into 8 hours or less: the lanes that join spring out of the `+N 个` row, one after another.
      const from = s.laneKeys.length;
      if (s.lanesCollapsed && !lanes.collapsed && lanes.keys.length > from && !newDate && !motionReduced()) {
        s.laneSpring = { start: performance.now(), from, count: lanes.keys.length };
        springLaneLabels(rootRef.current, from);
      } else {
        s.laneSpring = null;
      }
      s.laneKeys = lanes.keys;
      dirty = true;
    }
    s.lanesCollapsed = lanes.collapsed;
    if (s.height !== height) {
      s.height = height;
      resizeCanvas(s, canvasRef.current);
      dirty = true;
    }
    if (!sameView(s.target, target)) {
      s.target = target;
      if (s.immediate || motionReduced()) s.shown = target;
      dirty = true;
    }
    s.immediate = false;
    if (spotlightKey !== s.spotTo) {
      s.spotFrom = s.spotTo;
      s.spotTo = spotlightKey;
      s.spotProgress = motionReduced() ? 1 : 0;
      dirty = true;
    }
    if (!dirty) return;
    // What is already final is drawn now; easing goes on in frames.
    paint(s);
    placeOverlays();
    if (!sameView(s.shown, s.target) || s.spotProgress < 1 || s.laneSpring) schedule();
  });

  // The playhead and its afterglow: the trail reaches back to where the playhead was ~300ms ago.
  const trailDate = useRef(day.date);
  useLayoutEffect(() => {
    const s = scene.current!;
    const previous = s.playhead;
    s.playhead = playhead;
    placeOverlays();
    const trail = trailRef.current;
    if (trailDate.current !== day.date) {
      // Another day: the playhead jumps to its start position without a trail.
      trailDate.current = day.date;
      s.trail = [];
      trailAnimation.current?.cancel();
      return;
    }
    if (!trail || previous === playhead || motionReduced() || typeof trail.animate !== "function") return;
    const now = performance.now();
    const reach = AFTERGLOW_MS * motionScale();
    s.trail = s.trail.filter((sample) => now - sample.at <= reach);
    if (s.trail.length === 0) s.trail.push({ at: now, t: previous });
    s.trail.push({ at: now, t: playhead });
    const from = timeToX(s.trail[0].t, s.shown, s.width);
    const to = timeToX(playhead, s.shown, s.width);
    if (Math.abs(to - from) < 1) return;
    trailAnimation.current?.cancel();
    trail.style.transform = `translateX(${Math.min(from, to)}px)`;
    trail.style.width = `${Math.abs(to - from)}px`;
    trail.classList.toggle("is-leftward", to < from);
    trailAnimation.current = trail.animate([{ opacity: 0.6 }, { opacity: 0 }], {
      duration: reach,
      easing: "ease-out",
      fill: "forwards",
    });
  }, [playhead, day.date]);

  // ---- canvas setup: context, size, DPR, colours, fonts, visibility ----------------------------------------

  useLayoutEffect(() => {
    const s = scene.current!;
    const canvas = canvasRef.current;
    const plot = plotRef.current;
    if (!canvas || !plot) return;
    s.ctx = canvas.getContext("2d");
    s.dpr = window.devicePixelRatio || 1;
    s.width = plot.clientWidth || plot.getBoundingClientRect().width;
    const refreshPalette = () => {
      s.palette = s.ctx ? readPalette(canvas, s.ctx) : null;
      paint(s);
    };
    resizeCanvas(s, canvas);
    refreshPalette();
    placeOverlays();

    const cleanups: (() => void)[] = [];
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver((entries) => {
        const width = entries[entries.length - 1]?.contentRect.width ?? 0;
        if (width <= 0 || width === s.width) return;
        s.width = width;
        resizeCanvas(s, canvas);
        paint(s);
        placeOverlays();
      });
      observer.observe(plot);
      cleanups.push(() => observer.disconnect());
    }

    // Moving to a screen at another scale changes devicePixelRatio; the query for the old ratio stops matching.
    let resolution: MediaQueryList | null = null;
    const onResolution = () => {
      s.dpr = window.devicePixelRatio || 1;
      resizeCanvas(s, canvas);
      paint(s);
      placeOverlays();
      listenResolution();
    };
    const listenResolution = () => {
      resolution?.removeEventListener("change", onResolution);
      if (typeof window.matchMedia !== "function") return;
      resolution = window.matchMedia(`(resolution: ${s.dpr}dppx)`);
      resolution.addEventListener("change", onResolution);
    };
    listenResolution();
    cleanups.push(() => resolution?.removeEventListener("change", onResolution));

    if (typeof MutationObserver !== "undefined") {
      const observer = new MutationObserver(refreshPalette);
      observer.observe(document.documentElement, { attributes: true, attributeFilter: PALETTE_ATTRIBUTES });
      cleanups.push(() => observer.disconnect());
    }

    const onVisibility = () => {
      if (!document.hidden && s.stale) {
        s.stale = false;
        schedule();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    cleanups.push(() => document.removeEventListener("visibilitychange", onVisibility));

    // Text waits for the bundled fonts; shapes are drawn at once.
    let alive = true;
    const fonts = document.fonts;
    if (!fonts || !s.palette) {
      s.fontsReady = true;
      paint(s);
    } else {
      const { fontNum, fontUi } = s.palette;
      Promise.all([fonts.load(`500 11px ${fontNum}`), fonts.load(`400 12px ${fontUi}`)])
        .catch(() => undefined)
        .then(() => fonts.ready)
        .then(() => {
          if (!alive) return;
          s.fontsReady = true;
          paint(s);
        });
    }
    cleanups.push(() => {
      alive = false;
    });

    return () => {
      cleanups.forEach((cleanup) => cleanup());
      if (s.raf) {
        if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(s.raf);
        window.clearTimeout(s.raf);
        s.raf = 0;
      }
    };
  }, []);

  // ---- input ---------------------------------------------------------------------------------------------

  const local = (event: { clientX: number; clientY: number }) => {
    const rect = plotRef.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top, width: rect.width || scene.current!.width };
  };

  const changeView = (next: Viewport) => {
    latest.current.target = next;
    latest.current.onViewChange(next);
  };

  const movePlayhead = (t: number) => {
    latest.current.playhead = t;
    latest.current.onPlayheadChange(t);
  };

  useEffect(() => {
    const plot = plotRef.current;
    if (!plot) return;
    // A native listener: React's wheel listener is passive and cannot stop the page from scrolling.
    // Only over the rows above the lanes: over the lanes (30 and more at 8 hours or less) the page scrolls.
    const onWheel = (event: WheelEvent) => {
      const { x, y, width } = local(event);
      if (width <= 0 || y >= LANES_Y) return;
      event.preventDefault();
      const { day: current, target: base } = latest.current;
      const deltaY = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaMode === 2 ? event.deltaY * width : event.deltaY;
      changeView(wheelZoom(base, xToTime(x, base, width), deltaY, current));
    };
    plot.addEventListener("wheel", onWheel, { passive: false });
    return () => plot.removeEventListener("wheel", onWheel);
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    drag.current = { x: event.clientX, view: latest.current.target, moved: false };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // No capture (an inactive pointer, or a test DOM): the drag still ends on pointerup over the plot.
    }
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const { x, y, width } = local(event);
    if (width <= 0) return;
    const current = latest.current.day;
    let held = drag.current;
    if (held && event.buttons === 0) {
      // The button came up where the plot could not see it.
      endDrag(event);
      held = null;
    }
    if (held) {
      const dx = event.clientX - held.x;
      if (!held.moved && Math.abs(dx) < DRAG_THRESHOLD_PX) return;
      held.moved = true;
      event.currentTarget.classList.add("is-dragging");
      scene.current!.immediate = true;
      changeView(panBy(held.view, (-dx / width) * (held.view.end - held.view.start), current));
      return;
    }
    const t = clampTime(xToTime(x, scene.current!.shown, width), current);
    movePlayhead(t);
    const hint = y >= FOCUS_Y && y < FOCUS_Y + FOCUS_H ? hintAt(current, t) : null;
    if (hint) event.currentTarget.title = hint;
    else event.currentTarget.removeAttribute("title");
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    drag.current = null;
    event.currentTarget.classList.remove("is-dragging");
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // See onPointerDown.
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Ctrl / Alt / Meta combinations are the page's (Ctrl+← / → change the date).
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const { day: current, target: base, playhead: head } = latest.current;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const step = (event.shiftKey ? 10 : 1) * MINUTE * (event.key === "ArrowLeft" ? -1 : 1);
      const t = clampTime(head + step, current);
      movePlayhead(t);
      // Keep it in sight with the least pan.
      if (t < base.start) changeView(panBy(base, t - base.start, current));
      else if (t > base.end) changeView(panBy(base, t - base.end, current));
      return;
    }
    const zoomIn = event.key === "+" || event.key === "=" || event.code === "NumpadAdd";
    const zoomOut = event.key === "-" || event.key === "_" || event.code === "NumpadSubtract";
    if (!zoomIn && !zoomOut) return;
    event.preventDefault();
    const span = base.end - base.start;
    changeView(centeredView(head, zoomIn ? span / 2 : span * 2, current));
  };

  // ---- markup --------------------------------------------------------------------------------------------

  const laneLabels = useMemo(
    () => (
      <>
        {lanes.keys.map((key, index) => {
          const info = day.software.get(key);
          const name = info?.name ?? key;
          const dimmed = spotlightKey !== null && key !== spotlightKey;
          return (
            <span
              key={key}
              className={dimmed ? "tl-lane-label is-dimmed" : "tl-lane-label"}
              style={{ top: LANES_Y + index * LANE_H, height: LANE_H }}
            >
              <SoftwareIcon app={{ display_name: name, icon_url: info?.iconUrl ?? null }} size="sm" />
              <span>{name}</span>
            </span>
          );
        })}
        {lanes.moreLabel && (
          <span className="tl-lane-more" style={{ top: LANES_Y + lanes.keys.length * LANE_H, height: LANE_H }}>
            {lanes.moreLabel}
          </span>
        )}
      </>
    ),
    [lanes, day, spotlightKey],
  );

  return (
    <div
      ref={rootRef}
      className="tl-track"
      role="slider"
      tabIndex={0}
      aria-label="全天轨迹"
      aria-valuemin={0}
      aria-valuemax={dayLengthSeconds}
      aria-valuenow={Math.round((playhead - day.dayStart) / 1000)}
      aria-valuetext={valueText}
      onKeyDown={onKeyDown}
      style={{ height }}
    >
      <div className="tl-track-labels">
        <span className="tl-row-label" style={{ top: FOCUS_Y, height: FOCUS_H }}>
          专注
        </span>
        <span className="tl-row-label" style={{ top: ACTIVE_Y - 6, height: ACTIVE_H + 12 }}>
          活跃
        </span>
        <span className="tl-row-label" style={{ top: WAVE_Y, height: WAVE_H }}>
          运行
        </span>
        <span className="tl-row-label" style={{ top: DOCK_Y, height: 28 }}>
          这一刻
        </span>
        {laneLabels}
      </div>
      <div
        ref={plotRef}
        className="tl-track-plot"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={() => changeView(fullDayView(latest.current.day))}
      >
        <canvas ref={canvasRef} aria-hidden="true" />
        <div className="tl-track-dock" style={{ top: DOCK_Y, height: DOCK_H }}>
          {dock}
        </div>
        {day.isToday && (
          <div ref={nowRef} className="tl-track-now" style={{ top: RULER_H - 4 }}>
            <i className="lamp is-lit is-breathing" />
          </div>
        )}
        <div ref={trailRef} className="tl-track-trail" style={{ top: RULER_H }} />
        <div ref={playheadRef} className="tl-track-playhead">
          <span ref={chipRef} className="tl-track-chip">
            {formatReadoutClock(day, playhead)}
          </span>
        </div>
      </div>
    </div>
  );
}

const sameView = (left: Viewport, right: Viewport) => left.start === right.start && left.end === right.end;

/** The hover text of the 专注带 at t: a blank's, or 挂机's. */
function hintAt(day: TimelineDay, t: number): string | null {
  const segment = segmentAt(day, t);
  if (segment) return !segment.isActive && (segment.focusKey !== null || segment.focusHidden) ? IDLE_HINT : null;
  return blanksForDay(day).find((blank) => blank.start <= t && t < blank.end)?.hint ?? null;
}

// ---------------------------------------------------------------------------------------------------------------
// The lanes' spring

/** 0 → 1 with a small overshoot (back-out). */
function springOut(p: number): number {
  const c1 = 1.2;
  const q = p - 1;
  return 1 + (c1 + 1) * q ** 3 + c1 * q ** 2;
}

/** How far lane `index` is through its spring, 0–1 (1 for lanes that were already there). */
function laneProgress(spring: Scene["laneSpring"], index: number, now: number): number {
  if (!spring || index < spring.from) return 1;
  const scale = motionScale();
  const p = (now - spring.start - (index - spring.from) * LANE_STAGGER_MS * scale) / (LANE_SPRING_MS * scale);
  return Math.min(Math.max(p, 0), 1);
}

function laneSpringDone(spring: NonNullable<Scene["laneSpring"]>, now: number): boolean {
  return laneProgress(spring, spring.count - 1, now) >= 1;
}

/** A springing lane's lift (px, from the `+N 个` row at index `from`) and opacity at progress p. */
function laneLift(index: number, from: number, p: number): { dy: number; opacity: number } {
  return { dy: (from - index) * LANE_H * (1 - springOut(p)), opacity: Math.min(1, p * 2.5) };
}

/** The DOM half of the spring: the label rows from `from` on, sampled from the same curve as the canvas. */
function springLaneLabels(root: HTMLElement | null, from: number) {
  if (!root) return;
  const scale = motionScale();
  root.querySelectorAll<HTMLElement>(".tl-lane-label").forEach((label, index) => {
    if (index < from || typeof label.animate !== "function") return;
    const keyframes = Array.from({ length: 9 }, (_, step) => {
      const p = step / 8;
      const { dy, opacity } = laneLift(index, from, p);
      return { offset: p, transform: `translateY(${dy}px)`, opacity };
    });
    label.animate(keyframes, {
      duration: LANE_SPRING_MS * scale,
      delay: (index - from) * LANE_STAGGER_MS * scale,
      easing: "linear",
      fill: "backwards",
    });
  });
}

function resizeCanvas(s: Scene, canvas: HTMLCanvasElement | null) {
  if (!canvas) return;
  const width = Math.max(1, Math.round(s.width * s.dpr));
  const height = Math.max(1, Math.round(s.height * s.dpr));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  canvas.style.height = `${s.height}px`;
}

// ---------------------------------------------------------------------------------------------------------------
// Colours

/** A colour the canvas understands, normalised by the canvas itself (`#rrggbb` or `rgba(…)`). */
function canvasColor(ctx: CanvasRenderingContext2D, value: string, fallback: string): string {
  ctx.fillStyle = fallback;
  if (value) ctx.fillStyle = value;
  return ctx.fillStyle as string;
}

/** `#rrggbb` or `rgba(r, g, b, a)` with its alpha multiplied by `alpha`. */
function withAlpha(color: string, alpha: number): string {
  if (color.startsWith("#") && color.length === 7) {
    const value = Number.parseInt(color.slice(1), 16);
    return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
  }
  const match = color.match(/rgba?\(([^)]+)\)/);
  if (!match) return color;
  const [r, g, b, a = "1"] = match[1].split(",").map((part) => part.trim());
  return `rgba(${r}, ${g}, ${b}, ${Number(a) * alpha})`;
}

/** Dark text on light colours, white on the rest (the segment clocks). */
function textOn(color: string, dark: string): string {
  if (!color.startsWith("#") || color.length !== 7) return dark;
  const value = Number.parseInt(color.slice(1), 16);
  const luminance = (0.299 * ((value >> 16) & 255) + 0.587 * ((value >> 8) & 255) + 0.114 * (value & 255)) / 255;
  return luminance > 0.62 ? "#17191d" : "#ffffff";
}

function readPalette(element: Element, ctx: CanvasRenderingContext2D): Palette {
  const style = window.getComputedStyle(element);
  const read = (name: string) => style.getPropertyValue(name).trim();
  const color = (name: string, fallback: string) => canvasColor(ctx, read(name), fallback);
  const mix = new Map<string, string>();
  for (let index = 1; index <= 7; index += 1) mix.set(`--mix-${index}`, color(`--mix-${index}`, "#7b8594"));
  const glow = Number.parseFloat(read("--mix-glow"));
  return {
    ink2: color("--ink-2", "#33373e"),
    muted: color("--muted", "#5a606c"),
    faint: color("--faint", "#868b93"),
    chip: color("--chip", "rgba(20, 30, 60, 0.06)"),
    accent: color("--accent", "#2f7de1"),
    wash: color("--glass-solid", "#f6f7f9"),
    mix,
    glow: Number.isFinite(glow) ? glow / 100 : 0,
    fontNum: read("--font-num") || "sans-serif",
    fontUi: read("--font-ui") || "sans-serif",
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Painting

function spotAlpha(s: Scene, key: string | null): number {
  const alphaFor = (spot: string | null) => (spot === null || key === spot ? 1 : DIMMED);
  const p = s.spotProgress;
  const eased = p >= 1 ? 1 : 1 - (1 - p) ** 3;
  return alphaFor(s.spotFrom) + (alphaFor(s.spotTo) - alphaFor(s.spotFrom)) * eased;
}

function paint(s: Scene) {
  const { ctx, palette } = s;
  if (!ctx || !palette || s.width <= 0) return;
  const { width, height, dpr, day } = s;
  const view = s.shown;
  const span = view.end - view.start;
  const X = (t: number) => ((t - view.start) / span) * width;
  const snap = (x: number) => Math.round(x * dpr) / dpr;
  const hair = 1 / dpr;
  const inView = (item: Interval) => item.end > view.start && item.start < view.end;
  const identity = (key: string | null) => {
    const token = key === null ? undefined : day.colors.get(key);
    return token ? (palette.mix.get(token) ?? palette.faint) : palette.faint;
  };
  /** Snapped [x0, x1), at least one physical pixel wide. */
  const extent = (start: number, end: number): [number, number] => {
    const x0 = snap(X(start));
    return [x0, Math.max(snap(X(end)), x0 + hair)];
  };
  /** A row of `h` CSS px centred on `mid`, on whole physical pixels: [top, height]. */
  const band = (mid: number, h: number): [number, number] => {
    const rows = Math.max(1, Math.round(h * dpr));
    return [Math.round(mid * dpr - rows / 2) / dpr, rows / dpr];
  };
  const [fy, fh] = band(FOCUS_Y + FOCUS_H / 2, FOCUS_H);
  const [ay, ah] = band(ACTIVE_Y + ACTIVE_H / 2, ACTIVE_H);
  const cache = cacheFor(day);

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.textBaseline = "middle";

  // Ruler.
  const withSeconds = segmentLabelsShown(span);
  const pxPer = (ms: number) => (ms / span) * width;
  const major = TICK_STEPS.find((step) => pxPer(step) >= (withSeconds ? 76 : 56)) ?? TICK_STEPS[TICK_STEPS.length - 1];
  const minor = [...TICK_STEPS].reverse().find((step) => step < major && major % step === 0 && pxPer(step) >= 8) ?? major;
  if (s.fontsReady) ctx.font = `500 11px ${palette.fontNum}`;
  // Ticks sit on local wall-clock boundaries: walk real time in steps of at most an hour and keep the instants
  // whose local minute of the day is a multiple of the step. On a DST day a repeated hour is ticked twice and a
  // skipped one not at all.
  const walk = Math.min(minor, HOUR);
  const minuteOfDay = (t: number) => {
    const date = new Date(t);
    return date.getHours() * 60 + date.getMinutes();
  };
  const first = day.dayStart + Math.ceil((view.start - day.dayStart) / walk) * walk;
  for (let t = first; t <= view.end; t += walk) {
    const minutes = t === day.dayEnd ? 0 : minuteOfDay(t);
    if (minutes % (minor / MINUTE) !== 0) continue;
    const isMajor = minutes % (major / MINUTE) === 0;
    const x = Math.floor(X(t) * dpr) / dpr;
    ctx.fillStyle = withAlpha(palette.muted, isMajor ? 0.6 : 0.35);
    ctx.fillRect(Math.min(x, width - hair), isMajor ? 20 : 24, hair, isMajor ? 8 : 4);
    if (!isMajor || !s.fontsReady) continue;
    const label = t === day.dayEnd ? (withSeconds ? "24:00:00" : "24:00") : formatClock(t, withSeconds);
    if (X(t) + 3 + ctx.measureText(label).width > width) continue;
    ctx.fillStyle = palette.muted;
    ctx.fillText(label, X(t) + 3, 11);
  }

  // 专注带: the day's empty track (fainter after 此刻), then the focus segments.
  const dayX0 = X(day.dayStart);
  const dayX1 = X(day.dayEnd);
  const liveEnd = day.isToday ? Math.min(Math.max(day.generatedAt, day.dayStart), day.dayEnd) : day.dayEnd;
  ctx.save();
  ctx.beginPath();
  roundedRect(ctx, dayX0, fy, dayX1 - dayX0, fh, 6);
  ctx.clip();
  ctx.fillStyle = palette.chip;
  ctx.fillRect(dayX0, fy, X(liveEnd) - dayX0, fh);
  ctx.fillStyle = withAlpha(palette.chip, 0.5);
  ctx.fillRect(X(liveEnd), fy, dayX1 - X(liveEnd), fh);

  const focus = day.focusSegments;
  const rects: { x0: number; x1: number; key: string | null; hidden: boolean; desktop: boolean }[] = [];
  for (let index = 0; index < focus.length; index += 1) {
    const segment = focus[index];
    if (!inView(segment)) continue;
    const next = focus[index + 1];
    const end = next && next.start > segment.end && next.start - segment.end < SEAM_MS ? next.start : segment.end;
    const [x0, x1] = extent(segment.start, end);
    const desktop = segment.focusKey === null && !segment.focusHidden;
    rects.push({ x0, x1, key: segment.focusHidden ? null : segment.focusKey, hidden: segment.focusHidden, desktop });
  }
  // No glow on the band: its segments touch and the band is clipped, so a glow would only be painted over (and a
  // second fill would leave dimmed segments above .25). The lanes' focus segments carry the dark-theme glow.
  // In the command's order, so after a clock rollback the later segment covers the earlier one.
  const desktopPath = new Path2D();
  let desktopBounds: [number, number] | null = null;
  for (const rect of rects) {
    ctx.globalAlpha = spotAlpha(s, rect.hidden || rect.desktop ? "" : rect.key);
    if (rect.desktop) {
      ctx.fillStyle = withAlpha(palette.faint, 0.16);
      desktopPath.rect(rect.x0, fy, rect.x1 - rect.x0, fh);
      desktopBounds = [Math.min(desktopBounds?.[0] ?? rect.x0, rect.x0), Math.max(desktopBounds?.[1] ?? rect.x1, rect.x1)];
    } else {
      ctx.fillStyle = rect.hidden ? withAlpha(palette.faint, 0.5) : identity(rect.key);
    }
    ctx.fillRect(rect.x0, fy, rect.x1 - rect.x0, fh);
  }
  ctx.globalAlpha = spotAlpha(s, "");
  if (desktopBounds) hatch(ctx, desktopPath, desktopBounds, FOCUS_Y, FOCUS_H, withAlpha(palette.faint, 0.55));
  ctx.globalAlpha = 1;

  // 挂机: washed and hatched in the software's colour (hidden software in grey).
  const idleLabels: [number, number, string][] = [];
  for (const [key, list] of cache.idleByKey) {
    const path = new Path2D();
    let bounds: [number, number] | null = null;
    for (const segment of list) {
      if (!inView(segment)) continue;
      const [x0, x1] = extent(segment.start, segment.end);
      path.rect(x0, fy, x1 - x0, fh);
      bounds = [Math.min(bounds?.[0] ?? x0, x0), Math.max(bounds?.[1] ?? x1, x1)];
      idleLabels.push([x0, x1, key ?? ""]);
    }
    if (!bounds) continue;
    ctx.globalAlpha = spotAlpha(s, key ?? "");
    ctx.fillStyle = withAlpha(palette.wash, 0.6);
    ctx.fill(path);
    hatch(ctx, path, bounds, FOCUS_Y, FOCUS_H, key === null ? palette.faint : identity(key));
  }
  ctx.globalAlpha = 1;
  ctx.restore();

  // Band texts, each only where it fits and nothing earlier took the place: 已隐藏软件 and 桌面或未识别软件, 挂机,
  // the blanks, then at ≤ 1.5 hours each segment's start and end clocks.
  if (s.fontsReady) {
    const midY = FOCUS_Y + FOCUS_H / 2;
    const taken: [number, number][] = [];
    const free = (x0: number, x1: number) => taken.every(([a, b]) => x1 <= a || x0 >= b);
    const widths = new Map<string, number>();
    /** Text width in the current font, measured once per paint. */
    const measure = (text: string) => {
      const key = `${ctx.font}\u0000${text}`;
      let value = widths.get(key);
      if (value === undefined) {
        value = ctx.measureText(text).width;
        widths.set(key, value);
      }
      return value;
    };
    /** Writes `text` in [x0, x1) of the band, aligned as asked; false when it does not fit or is in the way. */
    const label = (text: string, x0: number, x1: number, color: string, align: CanvasTextAlign = "center") => {
      const left = Math.max(x0, 0) + 6;
      const right = Math.min(x1, width) - 6;
      // No text is narrower than two 12px characters: skip slivers without measuring.
      if (right - left < 20) return false;
      const textWidth = measure(text);
      if (textWidth > right - left) return false;
      const start = align === "left" ? left : align === "right" ? right - textWidth : (left + right - textWidth) / 2;
      if (!free(start - 4, start + textWidth + 4)) return false;
      taken.push([start - 4, start + textWidth + 4]);
      ctx.fillStyle = color;
      ctx.textAlign = "left";
      ctx.fillText(text, start, midY);
      return true;
    };
    ctx.font = `400 12px ${palette.fontUi}`;
    // Texts fade with what they name under a spotlight; the blanks belong to no software and stay.
    ctx.globalAlpha = spotAlpha(s, "");
    for (const rect of rects) {
      if (rect.hidden) label("已隐藏软件", rect.x0, rect.x1, palette.ink2);
      else if (rect.desktop) label("桌面或未识别软件", rect.x0, rect.x1, palette.ink2);
    }
    for (const [x0, x1, key] of idleLabels) {
      ctx.globalAlpha = spotAlpha(s, key);
      label("挂机", x0, x1, palette.ink2);
    }
    ctx.globalAlpha = 1;
    for (const blank of visibleBlanks(blanksForDay(day), view, width, dpr)) {
      if (blank.kind === "before_segments" && day.status === "collection_started") {
        // The note sits where per-segment records begin: before that point, or else just after it.
        if (!label(blank.label, X(blank.start), X(blank.end), palette.muted, "right")) {
          label(blank.label, X(blank.end), width, palette.ink2, "left");
        }
      } else {
        label(blank.label, X(blank.start), X(blank.end), palette.muted);
      }
    }
    if (withSeconds) {
      ctx.font = `500 11px ${palette.fontNum}`;
      const onIdle = (x0: number, x1: number) => idleLabels.some(([a, b]) => x1 > a && x0 < b);
      for (const segment of focus) {
        if (!inView(segment)) continue;
        const startText = formatClock(segment.start, true);
        const endText = segment.end === day.dayEnd ? "24:00:00" : formatClock(segment.end, true);
        const x0 = Math.max(X(segment.start), 0);
        const x1 = Math.min(X(segment.end), width);
        if (x1 - x0 < 60) continue;
        const startWidth = measure(startText);
        const endWidth = measure(endText);
        // Both clocks or neither.
        if (startWidth + endWidth + 24 > x1 - x0) continue;
        if (!free(x0 + 2, x0 + 10 + startWidth) || !free(x1 - 10 - endWidth, x1 - 2)) continue;
        const key = segment.focusHidden ? null : segment.focusKey;
        // On a solid identity colour, white or dark by its lightness; on 挂机's hatch or grey, the band's ink.
        const colorAt = (a: number, b: number) =>
          key === null || onIdle(a, b) ? palette.ink2 : textOn(identity(key), palette.ink2);
        ctx.globalAlpha = spotAlpha(s, key ?? "");
        label(startText, x0, x1, colorAt(x0, x0 + 6 + startWidth), "left");
        label(endText, x0, x1, colorAt(x1 - 6 - endWidth, x1), "right");
      }
      ctx.globalAlpha = 1;
    }
  }

  // 活跃带: machine-level, never dimmed. Active filled, recorded idle a faint track, nothing where unrecorded.
  const active = day.activeSegments;
  for (let index = 0; index < active.length; index += 1) {
    const segment = active[index];
    if (!inView(segment)) continue;
    const next = active[index + 1];
    const end = next && next.start > segment.end && next.start - segment.end < SEAM_MS ? next.start : segment.end;
    const [x0, x1] = extent(segment.start, end);
    ctx.fillStyle = segment.isActive ? withAlpha(palette.muted, 0.75) : palette.chip;
    ctx.fillRect(x0, ay, x1 - x0, ah);
  }

  // 运行波形: running count as steps, normalised to the day's maximum, in the accent colour.
  const base = WAVE_Y + WAVE_H;
  ctx.fillStyle = withAlpha(palette.accent, 0.4);
  ctx.fillRect(0, Math.round(base * dpr) / dpr - hair, width, hair);
  const { steps, max } = cache.steps;
  if (max > 0) {
    // The area on snapped pixels; the outline as whole-physical-pixel lines centred on pixel rows and columns.
    const linePx = Math.max(1, Math.round(dpr));
    const crisp = (v: number) => (Math.round(v * dpr - linePx / 2) + linePx / 2) / dpr;
    const snapY = (v: number) => Math.round(v * dpr) / dpr;
    const area = new Path2D();
    const outline = new Path2D();
    let open = false;
    let lastX = -Infinity;
    for (const step of steps) {
      if (!inView(step)) continue;
      const x0 = X(step.start);
      const x1 = X(step.end);
      const y = base - (step.count / max) * (WAVE_H - 2);
      if (!open || x0 > lastX + 0.01) {
        if (open) {
          area.lineTo(snap(lastX), snapY(base));
          outline.lineTo(crisp(lastX), crisp(base));
        }
        area.moveTo(snap(x0), snapY(base));
        outline.moveTo(crisp(x0), crisp(base));
        open = true;
      }
      area.lineTo(snap(x0), snapY(y));
      area.lineTo(snap(x1), snapY(y));
      outline.lineTo(crisp(x0), crisp(y));
      outline.lineTo(crisp(x1), crisp(y));
      lastX = x1;
    }
    if (open) {
      area.lineTo(snap(lastX), snapY(base));
      outline.lineTo(crisp(lastX), crisp(base));
      ctx.fillStyle = withAlpha(palette.accent, 0.16);
      ctx.fill(area);
      ctx.strokeStyle = palette.accent;
      ctx.lineWidth = linePx / dpr;
      ctx.stroke(outline);
    }
  }

  // Lanes: 2px 运行 (后台 at .4), 10px 专注 with 挂机 hatched, on whole physical pixels. Lanes joining at
  // 8 hours or less spring out of the `+N 个` row.
  const now = performance.now();
  s.laneKeys.forEach((key, index) => {
    const lift = s.laneSpring ? laneLift(index, s.laneSpring.from, laneProgress(s.laneSpring, index, now)) : null;
    if (lift && lift.opacity <= 0) return;
    const mid = LANES_Y + index * LANE_H + LANE_H / 2 + (lift?.dy ?? 0);
    const color = identity(key);
    const alpha = spotAlpha(s, key) * (lift?.opacity ?? 1);
    const entry = day.running.get(key);
    const [thinY, thinH] = band(mid, 2);
    for (const piece of entry?.pieces ?? []) {
      if (!inView(piece)) continue;
      const [x0, x1] = extent(piece.start, piece.end);
      ctx.globalAlpha = alpha * (piece.kind === "background" ? 0.4 : 1);
      ctx.fillStyle = color;
      ctx.fillRect(x0, thinY, x1 - x0, thinH);
    }
    const [thickY, thickH] = band(mid, 10);
    const thick = new Path2D();
    let bounds: [number, number] | null = null;
    for (const span of day.focusByKey.get(key) ?? []) {
      if (!inView(span)) continue;
      const [x0, x1] = extent(span.start, span.end);
      thick.rect(x0, thickY, x1 - x0, thickH);
      bounds = [Math.min(bounds?.[0] ?? x0, x0), Math.max(bounds?.[1] ?? x1, x1)];
    }
    if (bounds) {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      if (palette.glow > 0 && day.colors.has(key)) {
        ctx.shadowColor = withAlpha(color, palette.glow);
        ctx.shadowBlur = 8;
      }
      ctx.fill(thick);
      ctx.shadowBlur = 0;
      ctx.shadowColor = "transparent";
      const idle = new Path2D();
      let idleBounds: [number, number] | null = null;
      for (const segment of cache.idleByKey.get(key) ?? []) {
        if (!inView(segment)) continue;
        const [x0, x1] = extent(segment.start, segment.end);
        idle.rect(x0, thickY, x1 - x0, thickH);
        idleBounds = [Math.min(idleBounds?.[0] ?? x0, x0), Math.max(idleBounds?.[1] ?? x1, x1)];
      }
      if (idleBounds) {
        ctx.fillStyle = withAlpha(palette.wash, 0.6);
        ctx.fill(idle);
        hatch(ctx, idle, idleBounds, thickY, thickH, color);
      }
    }
    ctx.globalAlpha = 1;
  });
}

/** Diagonal hatching inside `path`. */
function hatch(ctx: CanvasRenderingContext2D, path: Path2D, [x0, x1]: [number, number], y: number, h: number, color: string) {
  ctx.save();
  ctx.clip(path);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  for (let x = Math.floor(x0 / 5) * 5 - h; x < x1; x += 5) {
    ctx.moveTo(x, y + h);
    ctx.lineTo(x + h, y);
  }
  ctx.stroke();
  ctx.restore();
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}
