// The software lanes under the 专注 band (v0.5.0 redesign, task 4): one row per software, drawn by LaneStrip.tsx.
//
// What the list owns:
//   - Which software get a row. Collapsed: the software with the most 专注 in the 视窗, cut to `count` (the ledger's
//     rows, with the spotlit one and, while 这一刻 is on, the one under the line swapped in when they rank lower). 「展开其他窗口 N 个」
//     adds every other software with a 窗口 in the 视窗; under those, 「展开后台 N 个」 adds the ones that only ran in
//     the background there. Inside each of the three groups the rows follow the day's list (palette.ts `dayList`),
//     so the rainbow always runs downward. Before per-segment collection 窗口 and 后台 cannot be told apart: the
//     rest is one group, 「展开其他 N 个」.
//   - The label column (icon and full name), the row heights by tier, the plate under the hovered or spotlit row
//     (the hovered one framed in the accent colour; nothing else changes), and the fading of every other row under
//     a spotlight.
//   - The readout of the block under the pointer: its time range, the name of that time and how long it was.
//   - Pointer and keyboard: a click on a row (its label or its plot) toggles the spotlight; the two keys are real
//     buttons. A drag in the plot pans the 视窗 and the wheel zooms it: the track's (TimelineTrack.tsx), which also
//     keeps a drag from counting as a click.
//   - Motion: opening lets the new rows cascade in while the panel grows; closing is quicker, and when the page is
//     scrolled further than the shorter page allows, it scrolls the page back over the closing instead of jumping
//     after it (foldGlide.ts, shared with the ledger). Only transform, opacity and clip-path move (Web Animations,
//     or frame by frame for that scroll-back; scaled by 动画速度); with 减少动画 the rows just dissolve.
// The expand state lives here for the visit only; it is not stored. The pinned ruler and band are the track's.
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import type { DurationFormat } from "../api";
import { formatDurationZh } from "../i18n";
import { MOTION_EASE, MOTION_EASE_IN, motionReduced, motionScale } from "../motion";
import { paintedTheme } from "../theme";
import type { Viewport } from "../timeline/geometry";
import { levelsOf, toPx, type LevelKind, type PxSeg } from "../timeline/levels";
import {
  clockLabel,
  dockAt,
  formatReadoutClock,
  ledgerForWindow,
  softwareName,
  type Interval,
  type TimelineDay,
} from "../timeline/model";
import { frameKeys, type HoverStore } from "../timeline/hoverStore";
import { markSoftwareClick } from "../timeline/softwareClick";
import { colorProperty, dayList, swatch, type ThemeId } from "../timeline/palette";
import { useFrameView } from "../timeline/useFrameView";
import { edgeOf, glide, scrollBack, scrollerOf, type Glide } from "./foldGlide";
import { LaneStrip, type LaneStripSeg, type LaneTier } from "./LaneStrip";
import { SoftwareIcon } from "./SoftwareIcon";
import { useShortWindow } from "./TimelineTrackParts";
import "./TimelineLanes.css";

export interface TimelineLanesProps {
  /** The day shown. */
  day: TimelineDay;
  /** The 视窗 the band shows. */
  view: Viewport;
  /** Time (epoch ms) → x in px inside the plot: scale(view.start) = 0, scale(view.end) = width. Not clamped. */
  scale: (t: number) => number;
  /** The plot's left offset inside the lanes' own box, px: the label column's width, the same for every row. */
  plotLeft: number;
  /** The plot's width in px; 0 until it is measured (draw nothing that needs x then). */
  width: number;
  /**
   * The line's instant while 这一刻 is on (epoch ms): the software with the 专注 then is swapped into the collapsed
   * list. Null while it is off. The track draws the line itself, over the lanes.
   */
  t: number | null;
  /** The spotlit software, or null. Everything else steps back. */
  spot: string | null;
  /**
   * The page's hover (hoverStore.ts): the hovered software's row gets the frame (written to the DOM, no render), and
   * the row under the pointer is reported as a track hover.
   */
  hover: HoverStore;
  /** Toggle the spotlight on a software (clicking the spotlit one again clears it). */
  onSpot: (key: string) => void;
  /** How many software the collapsed list shows: 5, or 4 in a short window. */
  count: number;
  durationFormat: DurationFormat;
}

const HOUR = 3_600_000;

/** The panels after the lanes' panel: they move up with its edge while the list closes. */
function panelsAfter(panel: HTMLElement): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (let node = panel.nextElementSibling; node; node = node.nextElementSibling) found.push(node as HTMLElement);
  return found;
}
/** Above this span the collapsed list also takes software with only a 窗口 in the 视窗 (the ledger's whole-day rule). */
const WHOLE_SPAN_MS = 8 * HOUR;

/** Row heights by tier, px; a short window (height ≤ 820px, as 1180×760) is a little tighter. */
export const LANE_ROW_HEIGHT: Record<"regular" | "compact", Record<LaneTier, number>> = {
  regular: { top: 24, window: 20, background: 16 },
  compact: { top: 22, window: 18, background: 16 },
};
const ICON_SIZE: Record<LaneTier, number> = { top: 16, window: 14, background: 12 };
/** The pointer picks a block this far outside its edges too, px (a 2px block is hard to hit). */
const REACH = 3;
/** Opening: the rows cascade in over at most this long, ms, one at most this far after the one above. */
const CASCADE_MS = 240;
const CASCADE_STEP_MS = 26;
const ROW_IN_MS = 200;
const GROW_MS = 320;
const SHUT_MS = 170;
/** 减少动画: the new rows just dissolve. */
const DISSOLVE_MS = 120;

const NO_SEGS: PxSeg[] = [];

// ---------------------------------------------------------------------------------------------------------------
// The theme, followed live (the window height: useShortWindow, shared with the track and the ledger)

function watchTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

/** The theme painted on <html>, followed live. */
export function usePaintedTheme(): ThemeId {
  return useSyncExternalStore(watchTheme, paintedTheme, () => "dark");
}

// ---------------------------------------------------------------------------------------------------------------
// Which software get a row

/** Whether sorted, non-overlapping `spans` reach into [a, b). */
function intersects(spans: Interval[] | undefined, a: number, b: number): boolean {
  if (!spans || spans.length === 0) return false;
  // The first span that ends after a.
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (spans[middle].end <= a) low = middle + 1;
    else high = middle;
  }
  // Spans may overlap a little (a clock set back): look on while they still start before b.
  for (let index = low; index < spans.length && spans[index].start < b; index += 1) if (spans[index].end > a) return true;
  return false;
}

/**
 * The software the collapsed list shows by the 视窗 alone, most 专注 first, cut to `count`: the ledger's rows (above
 * 8 hours, and before per-segment collection, any row; otherwise only rows with 专注), with the spotlit software
 * swapped in for the last one when it ranks lower.
 */
function rankedKeys(day: TimelineDay, view: Viewport, spot: string | null, count: number): string[] {
  const ledger = ledgerForWindow(day, view.start, view.end);
  const whole = view.end - view.start > WHOLE_SPAN_MS;
  const ranked = ledger.columns === "run_only" || whole ? ledger.rows : ledger.rows.filter((row) => row.focusSeconds > 0);
  const keys = ranked.slice(0, count).map((row) => row.key);
  if (spot !== null && !keys.includes(spot) && ledger.rows.some((row) => row.key === spot)) return [...keys.slice(0, count - 1), spot];
  return keys;
}

/** `keys` with the software that has the 专注 at the line swapped in for the last one, when it is not there. */
function withHeld(day: TimelineDay, view: Viewport, t: number | null, keys: string[], count: number): string[] {
  if (t === null || t < view.start || t > view.end) return keys;
  const held = dockAt(day, t).items.find((item) => item.tier === "focus")?.key;
  return held === undefined || keys.includes(held) ? keys : [...keys.slice(0, count - 1), held];
}

/**
 * The software the collapsed list shows: `rankedKeys`, and (这一刻 on) the software with the 专注 at the line
 * swapped in for the last one when it ranks lower. The same software as the ledger's rows, plus that one.
 */
export function laneKeys(day: TimelineDay, view: Viewport, t: number | null, spot: string | null, count: number): string[] {
  return withHeld(day, view, t, rankedKeys(day, view, spot, count), count);
}

export interface LaneGroups {
  /** The collapsed list. */
  top: string[];
  /** Behind 「展开其他窗口 N 个」 (「展开其他 N 个」 before per-segment collection). */
  window: string[];
  /** Behind 「展开后台 N 个」. */
  background: string[];
}

/** The three groups of rows, each in the day's list order. */
export function laneGroups(day: TimelineDay, view: Viewport, top: readonly string[]): LaneGroups {
  const picked = new Set(top);
  const runOnly = day.status === "before_collection";
  const out: LaneGroups = { top: [], window: [], background: [] };
  for (const entry of dayList(day)) {
    const running = day.running.get(entry.key);
    if (picked.has(entry.key)) out.top.push(entry.key);
    // 窗口 includes the software's 专注 (model.ts), so a tray-only software with 专注 lands here, not under 后台.
    else if (intersects(running?.windows, view.start, view.end)) out.window.push(entry.key);
    else if (intersects(running?.run, view.start, view.end)) out[runOnly ? "window" : "background"].push(entry.key);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The readout of a block

/** A length as the readout writes it: seconds under a minute, else hours and minutes. */
function lengthText(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds}秒` : formatDurationZh(seconds, "hours_minutes");
}

/** What a block was: 「活跃 12分钟」, 「挂机 9分钟」, 「窗口 20分钟」 or 「窗口 20分钟 · 后台 3分钟」. */
export function blockReadout(seg: Pick<PxSeg, "level" | "kind" | "ms" | "byKind">): { word: LevelKind; length: string }[] {
  const order: LevelKind[] = seg.level === 3 ? ["活跃"] : seg.level === 2 ? ["挂机"] : ["运行", "窗口", "后台"];
  const parts = order
    .map((word) => ({ word, ms: seg.byKind[word] ?? 0 }))
    // A part too short to matter beside the rest is left out.
    .filter((part) => part.ms >= 1000 && part.ms >= seg.ms * 0.02);
  if (parts.length === 0) parts.push({ word: seg.kind, ms: seg.ms });
  return parts.map((part) => ({ word: part.word, length: lengthText(part.ms) }));
}

// ---------------------------------------------------------------------------------------------------------------
// A row

/** The custom property of a software's colour as a CSS value. */
const colorOf = (day: TimelineDay, key: string) => `var(${colorProperty(day, key) ?? "--faint"})`;

interface RowProps {
  id: string;
  name: string;
  iconUrl: string | null;
  tier: LaneTier;
  height: number;
  segs: PxSeg[];
  width: number;
  color: string;
  /** Spotlit (the plate under the row and its strip drawn bright). A hover only frames the row (`is-hover`, on the DOM). */
  hot: boolean;
  pinned: boolean;
  /** Another software is spotlit. */
  dim: boolean;
  onSpot: (key: string) => void;
  onFocus: (key: string) => void;
  onBlur: (key: string) => void;
}

const Row = memo(function Row({ id, name, iconUrl, tier, height, segs, width, color, hot, pinned, dim, onSpot, onFocus, onBlur }: RowProps) {
  const state = (hot ? " is-hot" : "") + (pinned ? " is-spot" : "") + (dim ? " is-dim" : "");
  // A click anywhere on the row, its label (also from the keyboard) or its plot, toggles the spotlight.
  return (
    <div className={`tl-lanes-row is-${tier}${state}`} data-key={id} style={{ "--tl-lane-c": color, height } as CSSProperties}
      onClick={(event) => {
        markSoftwareClick(event.nativeEvent);
        onSpot(id);
      }}
    >
      <i className="tl-lanes-plate" aria-hidden="true" />
      <button
        type="button"
        className="tl-lanes-label"
        aria-pressed={pinned}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) onFocus(id);
        }}
        onBlur={() => onBlur(id)}
      >
        <span className="tl-lanes-ico" style={{ "--tl-lanes-ico": `${ICON_SIZE[tier]}px` } as CSSProperties}>
          <SoftwareIcon app={{ display_name: name, icon_url: iconUrl }} size="sm" />
        </span>
        <span className="tl-lanes-name">{name}</span>
      </button>
      <div className="tl-lanes-strip">
        {width > 0 ? <LaneStrip segs={segs} width={width} height={height} color={color} tier={tier} hot={hot} /> : null}
      </div>
    </div>
  );
});

const Chevron = () => (
  <svg className="tl-lanes-chevron" viewBox="0 0 12 12" width="11" height="11" aria-hidden="true" focusable="false">
    <path d="M2.6 4.4 6 7.8l3.4-3.4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

interface Tip {
  key: string;
  seg: PxSeg;
  /** The row's top and height inside the list, px. */
  top: number;
  height: number;
}

type Open = 0 | 1 | 2;

interface SegEntry {
  day: TimelineDay;
  start: number;
  end: number;
  width: number;
  segs: PxSeg[];
}

// ---------------------------------------------------------------------------------------------------------------
// The list

// Memoised: the track renders again as the 这一刻 card changes under a moving pointer, and none of that is the lanes'.
export const TimelineLanes = memo(function TimelineLanes({ day, view, scale, plotLeft, width, t, spot, hover, onSpot, count }: TimelineLanesProps) {
  const heights = LANE_ROW_HEIGHT[useShortWindow() ? "compact" : "regular"];
  const exact = view.end - view.start <= 2 * HOUR;
  const runOnly = day.status === "before_collection";
  const [open, setOpen] = useState<Open>(0);

  // ---- which software get a row, in the day's list order inside each group
  // The ledger is worked out once per 视窗 the ledger counts (useFrameView: while a drag or the wheel keeps moving
  // it, every MOVING_RECOUNT_MS), so the rows are always the ledger's; the line only swaps one software in. The
  // strips themselves follow the live 视窗.
  const counted = useFrameView(view, day);
  const ranked = useMemo(() => rankedKeys(day, counted, spot, count), [day, counted.start, counted.end, spot, count]);
  const picked = withHeld(day, counted, t, ranked, count).join("\n");
  const groups = useMemo(
    () => laneGroups(day, counted, picked === "" ? [] : picked.split("\n")),
    [day, counted.start, counted.end, picked],
  );
  const showWindows = open >= 1 && groups.window.length > 0;
  const keyTwo = groups.background.length > 0 && (open >= 1 || groups.window.length === 0);
  const showBackground = open === 2 && keyTwo;

  // ---- each row's segments in px, kept per software for one (day, 视窗, width): opening the list or a hover never
  // works out the rows already shown again. `scale` is a new function on every render; it changes with the 视窗.
  const segCache = useRef(new Map<string, SegEntry>());
  const segsOf = (key: string): PxSeg[] => {
    if (width <= 0) return NO_SEGS;
    const known = segCache.current.get(key);
    if (known && known.day === day && known.start === view.start && known.end === view.end && known.width === width) return known.segs;
    const segs = toPx(levelsOf(day, key), view, scale, width);
    segCache.current.set(key, { day, start: view.start, end: view.end, width, segs });
    return segs;
  };

  // ---- pointer: the row and the block under it. The handlers the rows get never change.
  const rootRef = useRef<HTMLDivElement>(null);
  const live = useRef({ plotLeft, hover, onSpot });
  live.current = { plotLeft, hover, onSpot };
  /** The block the readout describes (it keeps the last one while it fades), and whether it shows. */
  const [tip, setTip] = useState<Tip | null>(null);
  const [tipOn, setTipOn] = useState(false);
  const tipRef = useRef<HTMLDivElement>(null);
  const tipWas = useRef(false);
  const aim = useRef<{ key: string | null; x0: number }>({ key: null, x0: -1 });
  const mine = useRef<string | null>(null);

  const handlers = useRef({
    spot: (key: string) => live.current.onSpot(key),
    focus: (key: string) => {
      mine.current = key;
      live.current.hover.set(key, "track");
    },
    blur: (key: string) => {
      if (mine.current === key) {
        mine.current = null;
        live.current.hover.release(key, "track");
      }
    },
  }).current;

  const clearTip = () => {
    if (aim.current.key === null) return;
    aim.current = { key: null, x0: -1 };
    setTipOn(false);
  };
  const unhover = () => {
    clearTip();
    if (mine.current !== null) {
      const key = mine.current;
      mine.current = null;
      live.current.hover.release(key, "track");
    }
  };
  const moved = (event: ReactPointerEvent<HTMLDivElement>) => {
    const now = live.current;
    const root = rootRef.current;
    if (!root || event.pointerType === "touch") return;
    const row = (event.target as HTMLElement).closest<HTMLElement>(".tl-lanes-row");
    const key = row?.dataset.key;
    if (!row || key === undefined) {
      unhover();
      return;
    }
    if (mine.current !== key || now.hover.get().key !== key) {
      mine.current = key;
      now.hover.set(key, "track");
    }
    const box = root.getBoundingClientRect();
    const x = event.clientX - box.left - now.plotLeft;
    let found: PxSeg | null = null;
    if (x >= 0) {
      // The block under the pointer; a level-2/3 block wins over the line it sits on when both are in reach.
      for (const seg of segCache.current.get(key)?.segs ?? NO_SEGS) {
        if (seg.x0 - REACH > x) break;
        if (x >= seg.x1 + REACH) continue;
        const inside = x >= seg.x0 && x < seg.x1;
        if (found === null || (inside && seg.level >= found.level) || (!(x >= found.x0 && x < found.x1) && seg.level > found.level)) found = seg;
      }
    }
    if (found === null) {
      clearTip();
      return;
    }
    if (aim.current.key === key && aim.current.x0 === found.x0) return;
    aim.current = { key, x0: found.x0 };
    const rowBox = row.getBoundingClientRect();
    setTip({ key, seg: found, top: rowBox.top - box.top, height: rowBox.height });
    setTipOn(true);
  };

  // The hovered software's row is framed straight on the DOM (no render), and framed again after every render of
  // the list (a row opened or built anew).
  useLayoutEffect(() => {
    frameKeys(rootRef.current, ".tl-lanes-row", hover.get().key);
  });
  useEffect(() => hover.subscribe((next) => frameKeys(rootRef.current, ".tl-lanes-row", next.key)), [hover]);

  // The readout sits right under its row (above it at the end of the list), centred on the block and kept inside
  // the plot. From block to block it glides; it never slides in from where it was last shown.
  useLayoutEffect(() => {
    const node = tipRef.current;
    const root = rootRef.current;
    if (!node || !root || !tip) return;
    const w = node.offsetWidth;
    const h = node.offsetHeight;
    const centre = plotLeft + (tip.seg.x0 + tip.seg.x1) / 2;
    const x = Math.min(Math.max(centre - w / 2, plotLeft - 6), Math.max(plotLeft - 6, plotLeft + width + 6 - w));
    const below = tip.top + tip.height + 4;
    const y = below + h > root.offsetHeight + 4 ? tip.top - h - 4 : below;
    const place = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    if (tipOn && !tipWas.current) {
      node.style.transition = "none";
      node.style.transform = place;
      void node.offsetWidth;
      node.style.transition = "";
    } else if (tipOn) {
      node.style.transform = place;
    }
    tipWas.current = tipOn;
  }, [tip, tipOn, plotLeft, width]);

  // A new 视窗 or day: the block the readout described is gone.
  useLayoutEffect(() => {
    aim.current = { key: null, x0: -1 };
    setTipOn(false);
  }, [day, view.start, view.end, width]);

  // ---- opening and closing
  /** Set right before an opening: the list's height then, and how far it was open. */
  const opening = useRef<{ height: number; from: Open } | null>(null);
  const busy = useRef(false);
  /** A closing under way: its animations (on the panel and the panels after it), its frame-by-frame part, and its
   * fallback timer. */
  const closing = useRef<{ made: Animation[]; glide: Glide | null; timer: number } | null>(null);
  // Leaving mid-closing (another date, an empty day, another page): nothing is left held on the panels below.
  useEffect(
    () => () => {
      const running = closing.current;
      closing.current = null;
      busy.current = false;
      if (!running) return;
      window.clearTimeout(running.timer);
      running.glide?.stop();
      for (const animation of running.made) animation.cancel();
    },
    [],
  );

  /**
   * The panel and everything under it, moved as if the list were `from`..`to` px shorter than it is laid out. The
   * panel's own edge is a clip-path, as in the approved mock: the one property here that is not a transform or an
   * opacity (measured on ?stress: the frames of an opening or closing stay at the display's rate).
   */
  const slide = (from: number, to: number, duration: number, easing: string, hold: boolean): Animation[] => {
    const panel = rootRef.current?.closest<HTMLElement>(".panel");
    if (!panel || typeof panel.animate !== "function") return [];
    const edge = edgeOf(panel);
    const options: KeyframeAnimationOptions = { duration, easing, fill: hold ? "forwards" : "none" };
    const made = [panel.animate([{ clipPath: edge(from) }, { clipPath: edge(to) }], options)];
    for (const node of panelsAfter(panel)) made.push(node.animate([{ transform: `translateY(${-from}px)` }, { transform: `translateY(${-to}px)` }], options));
    return made;
  };

  const openTo = (next: Open) => {
    if (busy.current) return;
    opening.current = { height: rootRef.current?.offsetHeight ?? 0, from: open };
    setOpen(next);
  };

  useLayoutEffect(() => {
    const start = opening.current;
    opening.current = null;
    const root = rootRef.current;
    if (!start || !root || typeof root.animate !== "function") return;
    const fresh = Array.from(root.querySelectorAll<HTMLElement>("[data-open]")).filter((node) => Number(node.dataset.open) > start.from);
    if (motionReduced()) {
      for (const node of fresh) node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: DISSOLVE_MS });
      return;
    }
    const items = fresh.flatMap((node) => (node.matches(".tl-lanes-fold") ? Array.from(node.children) : [node])) as HTMLElement[];
    const pace = motionScale();
    const step = Math.min(CASCADE_STEP_MS, CASCADE_MS / Math.max(1, items.length)) * pace;
    items.forEach((node, index) => {
      node.animate(
        [
          { opacity: 0, transform: "translateY(-5px)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: ROW_IN_MS * pace, delay: index * step, easing: MOTION_EASE, fill: "backwards" },
      );
    });
    const delta = root.offsetHeight - start.height;
    if (delta > 0) slide(delta, 0, GROW_MS * pace, MOTION_EASE, false);
  }, [open]);

  const shutTo = (next: Open) => {
    const root = rootRef.current;
    if (busy.current || !root) return;
    const going = Array.from(root.querySelectorAll<HTMLElement>("[data-open]")).filter((node) => Number(node.dataset.open) > next);
    const delta = going.reduce((sum, node) => sum + node.offsetHeight, 0);
    if (motionReduced() || delta <= 0 || typeof root.animate !== "function") {
      setOpen(next);
      return;
    }
    busy.current = true;
    clearTip();
    const duration = SHUT_MS * motionScale();
    // Scrolled further than the shorter page allows (「收起」 near the bottom of the page): the page scrolls back
    // over the closing instead of jumping back after it (foldGlide.ts, as the ledger does).
    const panel = root.closest<HTMLElement>(".panel");
    const scroller = panel ? scrollerOf(panel) : null;
    const lift = scroller ? scrollBack(scroller, delta) : 0;
    const glided = panel && scroller && lift > 0 ? glide(panel, panelsAfter(panel), scroller, delta, lift, duration) : null;
    const made = glided ? [] : slide(0, delta, duration, MOTION_EASE_IN, true);
    for (const node of going) made.push(node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: duration * 0.7, easing: "linear", fill: "forwards" }));
    const running = { made, glide: glided, timer: 0 };
    const end = () => {
      // Done already, or the lanes are gone (the unmount cancelled everything).
      if (closing.current !== running) return;
      closing.current = null;
      window.clearTimeout(running.timer);
      // The shorter list is laid out in the very frame the animations let go.
      flushSync(() => setOpen(next));
      glided?.stop();
      for (const animation of made) animation.cancel();
      busy.current = false;
    };
    closing.current = running;
    // A window that draws no frames ends it by the clock.
    running.timer = window.setTimeout(end, duration + 400);
    void Promise.all([...made.map((animation) => animation.finished), glided?.done]).then(end, end);
  };

  const row = (key: string, tier: LaneTier) => (
    <Row
      key={key}
      id={key}
      name={softwareName(day, key)}
      iconUrl={day.software.get(key)?.iconUrl ?? null}
      tier={tier}
      height={heights[tier]}
      segs={segsOf(key)}
      width={width}
      color={colorOf(day, key)}
      hot={spot === key}
      pinned={spot === key}
      dim={spot !== null && spot !== key}
      onSpot={handlers.spot}
      onFocus={handlers.focus}
      onBlur={handlers.blur}
    />
  );

  let tipNode: ReactNode = null;
  if (tip) {
    const clock = (time: number) => (exact ? formatReadoutClock(day, time) : clockLabel(day, time));
    tipNode = (
      <div className={`tl-lanes-tip${tipOn ? " is-on" : ""}`} ref={tipRef} style={{ "--tl-lane-c": colorOf(day, tip.key) } as CSSProperties} aria-hidden="true">
        <div className="tl-lanes-tip-in">
          <span className="num">
            {clock(tip.seg.from)}–{clock(tip.seg.to)}
          </span>
          {blockReadout(tip.seg).map((part) => (
            <span key={part.word} className="tl-lanes-tip-part">
              {part.word} <strong className="num">{part.length}</strong>
            </span>
          ))}
        </div>
      </div>
    );
  }

  const other = runOnly ? "其他" : "其他窗口";
  return (
    <div
      className={`tl-lanes${spot !== null ? " has-spot" : ""}`}
      ref={rootRef}
      style={{ "--tl-lanes-gutter": `${plotLeft}px` } as CSSProperties}
      onPointerMove={moved}
      onPointerLeave={unhover}
    >
      <div className="tl-lanes-rows">{groups.top.map((key) => row(key, "top"))}</div>
      {groups.window.length > 0 ? (
        <button type="button" className={`tl-lanes-key${open >= 1 ? " is-open" : ""}`} aria-expanded={open >= 1} onClick={() => (open >= 1 ? shutTo(0) : openTo(1))}>
          <Chevron />
          {open >= 1 ? (
            <span>收起</span>
          ) : (
            <span>
              展开{other} <span className="num">{groups.window.length}</span> 个
            </span>
          )}
        </button>
      ) : null}
      {showWindows ? (
        <div className="tl-lanes-fold tl-lanes-rows" data-open="1">
          {groups.window.map((key) => row(key, "window"))}
        </div>
      ) : null}
      {keyTwo ? (
        <button
          type="button"
          className={`tl-lanes-key${showBackground ? " is-open" : ""}`}
          data-open={groups.window.length > 0 ? "1" : undefined}
          aria-expanded={showBackground}
          onClick={() => (showBackground ? shutTo(1) : openTo(2))}
        >
          <Chevron />
          {showBackground ? (
            <span>收起后台</span>
          ) : (
            <span>
              展开后台 <span className="num">{groups.background.length}</span> 个
            </span>
          )}
        </button>
      ) : null}
      {showBackground ? (
        <div className="tl-lanes-fold tl-lanes-rows" data-open="2">
          {groups.background.map((key) => row(key, "background"))}
        </div>
      ) : null}
      {tipNode}
    </div>
  );
});

// ---------------------------------------------------------------------------------------------------------------
// The legend in the track's 「?」 popover

const LEGEND_WIDTH = 72;
const line = (x0: number, x1: number): LaneStripSeg => ({ x0, x1, level: 1, joinL: false, joinR: false });
const LEGEND: { word: string; segs: LaneStripSeg[] }[] = [
  { word: "运行", segs: [line(0, LEGEND_WIDTH)] },
  { word: "挂机", segs: [line(0, 14), { x0: 14, x1: 58, level: 2, joinL: false, joinR: false }, line(58, LEGEND_WIDTH)] },
  { word: "活跃", segs: [line(0, 14), { x0: 14, x1: 58, level: 3, joinL: false, joinR: false }, line(58, LEGEND_WIDTH)] },
];

/**
 * The three drawn levels as the 「?」 popover shows them: a live sample of each, drawn by the lanes' own strip in
 * the day's first colour, and its name. The popover lives outside the page, so the sample takes its colour as a
 * literal.
 */
export function LaneLegend({ day }: { day: TimelineDay }) {
  const theme = usePaintedTheme();
  const color = swatch(day, dayList(day)[0]?.key ?? null, theme) ?? "currentColor";
  const height = LANE_ROW_HEIGHT.regular.top;
  return (
    <div className="tl-lanes-legend">
      {LEGEND.map((sample) => (
        <div key={sample.word} className="tl-lanes-legend-row">
          <span className="tl-lanes-legend-strip" style={{ width: LEGEND_WIDTH, height }}>
            <LaneStrip segs={sample.segs} width={LEGEND_WIDTH} height={height} color={color} tier="top" hot={false} />
          </span>
          <span>{sample.word}</span>
        </div>
      ))}
    </div>
  );
}
