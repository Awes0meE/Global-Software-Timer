// What the pointer does over the 全天轨迹 track: a crosshair with a time chip that follows it smoothly and the ruler
// brightening around it (while 这一刻 is off; on, the track's own line follows the pointer instead), the 专注 pill
// under it lifting, and a small card above it with that stretch's own range and length. The page hears at once which
// software the pointer is on (its selection frame). Everything that moves per frame is written straight to the DOM
// (refs + rAF); React renders the card again only when the pointer moves on to another pill.
import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { motionReduced, motionScale } from "../motion";
import { softwareKey } from "../timeline/dayShape";
import type { HoverStore } from "../timeline/hoverStore";
import { xToTime, type Viewport } from "../timeline/geometry";
import { clockLabel, formatReadoutClock, softwareName, type TimelineDay } from "../timeline/model";
import { TrackIcon, lengthText, tintStyle } from "./TimelineTrackParts";

/** A pill or tile of the band, as the hover needs it. In the DOM it is `[data-mark="<index>"]`. */
export interface HoverMark {
  /** Its left and right edge in the band's laid-out px (see `pan` and `zoom`). */
  x0: number;
  x1: number;
  /** The time it covers, epoch ms: the stretch's own, also where the 视窗 cuts it. */
  from: number;
  to: number;
  /** A software key or HIDDEN. */
  id: string;
  idle: boolean;
}

export interface TrackHoverProps {
  day: TimelineDay;
  view: Viewport;
  /** The plot's width, px (> 0). */
  width: number;
  /** Close in: clocks carry seconds. */
  exact: boolean;
  marks: HoverMark[];
  /** The laid-out band is drawn at `pan + zoom × x` (a drag or the wheel moves it before it is laid out again). */
  pan: number;
  zoom: number;
  /** The track's root: the pointer is read over all of it. */
  rootRef: RefObject<HTMLDivElement>;
  /** The band's plot: a pill is hovered only inside its height. */
  bandRef: RefObject<HTMLDivElement>;
  /** Draw the crosshair and the bright ruler (这一刻 off). On, the track's line follows the pointer: one line only. */
  cross: boolean;
  /** The page's hover (hoverStore.ts): this track tells it the software under the pointer, as a track hover. */
  hover: HoverStore;
  /** The band's box for a pointer event, read once per event and shared with the track's own pointer handling. */
  measure: (event: PointerEvent) => DOMRect | null;
  /** The ruler's ticks once more, shown bright around the pointer. A new value whenever they are laid out again. */
  ruler: ReactNode;
  /** How the laid-out ruler is moved during a drag or the wheel. */
  panStyle: CSSProperties | undefined;
  /**
   * A drag or the wheel is moving the 视窗: the page's hover stays as it is until it ends (the pills under the pointer
   * change on every frame of a gesture, and each change writes the frame again across the page).
   */
  moving?: boolean;
}

/** The bright stretch of ruler around the pointer, px. */
const LENS = 240;
/** It shows at most this far past either end of the plot (the groove's own overhang), px. */
const LENS_BLEED = 6;
/** The crosshair closes most of its distance to the pointer in about this long, ms. */
const FOLLOW = 58;
/** The card sits above the ruler, in the panel head's row: it stops this far before the plot's right end, px. */
const ROOM_RIGHT = 150;

/** The mark under the laid-out x, or -1. */
export function markAt(marks: HoverMark[], x: number): number {
  for (let index = 0; index < marks.length; index += 1) {
    if (marks[index].x0 <= x && x < marks[index].x1) return index;
    if (marks[index].x0 > x) break;
  }
  return -1;
}

/**
 * How far into the plot (px from its left edge) the panel head's left-hand items reach: the title, its 「?」, the
 * 这一刻 switch and the range. The card above the ruler starts after them, 8px on.
 */
function headRoom(root: HTMLElement | null, band: HTMLElement | null): number {
  const head = root?.closest(".panel")?.querySelector(".panel-head");
  if (!head || !band) return -Infinity;
  let right = -Infinity;
  for (const item of Array.from(head.children)) {
    if (item.classList.contains("tl-hidden-toggle")) continue;
    right = Math.max(right, item.getBoundingClientRect().right);
  }
  return right - band.getBoundingClientRect().left + 8;
}

// Memoised: the track renders again as the 这一刻 card changes under a moving pointer; the hover's props stay.
export const TrackHover = memo(function TrackHover(props: TrackHoverProps) {
  const { day, width, exact, marks, rootRef, bandRef, ruler, panStyle } = props;
  const lineRef = useRef<HTMLDivElement>(null);
  const chipRef = useRef<HTMLElement>(null);
  const lensRef = useRef<HTMLDivElement>(null);
  const lensInRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  /** The mark the card describes (it keeps the last one while fading out), and whether it shows. */
  const [index, setIndex] = useState(-1);
  const [shown, setShown] = useState(false);
  const wasShown = useRef(false);

  const live = useRef(props);
  live.current = props;
  const motion = useRef({
    x: 0,
    target: 0,
    frame: 0,
    last: 0,
    on: false,
    mark: -1,
    key: null as string | null,
    told: null as string | null,
    /** A button is held (a press that may become a drag): no hover is told until it comes up. */
    pressed: false,
    text: "",
  });
  const toLaid = (x: number) => (x - live.current.pan) / live.current.zoom;

  /** The ruler's labels (and their bright copies), at their laid-out x: the one the time chip covers steps aside. */
  const labels = useRef<{ node: HTMLElement; x: number; off: boolean }[]>([]);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    for (const label of labels.current) label.node.style.opacity = "";
    labels.current = Array.from(root.querySelectorAll<HTMLElement>(".tl-tick em[data-x]")).map((node) => ({
      node,
      x: Number(node.dataset.x),
      off: false,
    }));
    if (motion.current.on) place(motion.current.x);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ruler]);
  const clearLabels = (x: number | null, reach: number) => {
    const { pan, zoom, cross } = live.current;
    if (!cross) x = null;
    for (const label of labels.current) {
      const off = x !== null && Math.abs(label.x * zoom + pan - x) < reach;
      if (off === label.off) continue;
      label.off = off;
      label.node.style.opacity = off ? "0" : "";
    }
  };

  const place = (x: number) => {
    const { day: current, view, width: plot, exact: close } = live.current;
    clearLabels(x, close ? 52 : 38);
    const line = lineRef.current;
    if (line) line.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0)`;
    // The lens's box starts LENS_BLEED px before the plot (it is clipped there, .tl-lens-clip).
    if (lensRef.current) lensRef.current.style.transform = `translate3d(${(x - LENS / 2 + LENS_BLEED).toFixed(2)}px, 0, 0)`;
    if (lensInRef.current) lensInRef.current.style.transform = `translate3d(${(LENS / 2 - x).toFixed(2)}px, 0, 0)`;
    const chip = chipRef.current;
    if (chip) {
      // The ruler's and the card's clocks: 24:00 at the day's end, the repeated hour of a 25-hour day told apart.
      const t = xToTime(Math.min(Math.max(x, 0), plot), view, plot);
      const text = close ? formatReadoutClock(current, t) : clockLabel(current, t);
      if (text !== motion.current.text) {
        motion.current.text = text;
        chip.textContent = text;
      }
    }
  };

  const aim = (x: number, snap: boolean) => {
    const state = motion.current;
    state.target = x;
    if (snap || motionReduced() || typeof requestAnimationFrame !== "function") {
      state.x = x;
      place(x);
      return;
    }
    if (state.frame !== 0) return;
    state.last = performance.now();
    const step = (at: number) => {
      const dt = Math.min(64, at - state.last);
      state.last = at;
      state.x += (state.target - state.x) * (1 - Math.exp(-dt / (FOLLOW * motionScale())));
      if (Math.abs(state.target - state.x) < 0.2) state.x = state.target;
      place(state.x);
      state.frame = state.x === state.target ? 0 : requestAnimationFrame(step);
    };
    state.frame = requestAnimationFrame(step);
  };

  /**
   * The page's hover follows the software under the pointer at once: another one is told, none clears what this
   * track told it. Never during a drag or the wheel (see `moving`), nor while a button is held.
   */
  const follow = () => {
    const state = motion.current;
    const key = state.key;
    if (live.current.moving || state.pressed || key === state.told) return;
    const before = state.told;
    state.told = key;
    if (key !== null) live.current.hover.set(key, "track");
    // Cleared only if the page still hovers it: the lanes or the ledger may have moved on.
    else if (before !== null) live.current.hover.release(before, "track");
  };

  /** The pill under the pointer changes: lift it, show its card and tell the page which software it is. */
  const setMark = (next: number) => {
    const state = motion.current;
    const root = rootRef.current;
    if (next === state.mark || !root) return;
    root.querySelector(`[data-mark="${state.mark}"]`)?.removeAttribute("data-lift");
    state.mark = next;
    const mark = next >= 0 ? live.current.marks[next] : null;
    if (mark) {
      root.querySelector(`[data-mark="${next}"]`)?.setAttribute("data-lift", "");
      setIndex(next);
    }
    setShown(mark !== null);
    const key = mark ? softwareKey(mark.id) : null;
    if (key === state.key) return;
    state.key = key;
    follow();
  };

  // A drag or the wheel lifts what this track told the page once, at its start (the pill it named is moving away),
  // and tells nothing new while it lasts; when the gesture ends the hover follows the pointer again.
  const moving = props.moving === true;
  useEffect(() => {
    const state = motion.current;
    if (moving) {
      if (state.told !== null) {
        live.current.hover.release(state.told, "track");
        state.told = null;
      }
    } else follow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moving]);

  // 这一刻 turned on: the crosshair goes, and the labels it had moved aside come back. Off, it is at the pointer.
  const cross = props.cross;
  useLayoutEffect(() => {
    const state = motion.current;
    if (!cross) clearLabels(null, 0);
    else if (state.on) aim(state.target, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cross]);

  const leave = () => {
    const state = motion.current;
    if (!state.on) return;
    state.on = false;
    rootRef.current?.removeAttribute("data-hover");
    clearLabels(null, 0);
    setMark(-1);
  };

  // The pointer, read over the whole track (the lanes included), so the crosshair runs through every row.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    // The band's box comes from the track (`measure`): read once per event, and once per drag or wheel gesture.
    const onMove = (event: PointerEvent) => {
      const plot = live.current.width;
      if (plot <= 0 || event.pointerType === "touch") return;
      const box = live.current.measure(event);
      if (!box) return;
      const x = event.clientX - box.left;
      if (x < 0 || x > plot) {
        leave();
        return;
      }
      const state = motion.current;
      state.pressed = event.buttons !== 0;
      // 这一刻 on: no crosshair to move, only the pill under the pointer to find.
      if (live.current.cross) aim(x, !state.on);
      else state.target = x;
      if (!state.on) {
        state.on = true;
        root.setAttribute("data-hover", "");
      }
      const inBand = event.clientY >= box.top && event.clientY <= box.bottom;
      setMark(inBand ? markAt(live.current.marks, toLaid(x)) : -1);
    };
    const onUp = () => {
      motion.current.pressed = false;
      follow();
    };
    root.addEventListener("pointermove", onMove);
    root.addEventListener("pointerup", onUp);
    root.addEventListener("pointerleave", leave);
    return () => {
      root.removeEventListener("pointermove", onMove);
      root.removeEventListener("pointerup", onUp);
      root.removeEventListener("pointerleave", leave);
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(motion.current.frame);
      motion.current.frame = 0;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The band was laid out again (another zoom, another day): the lifted pill is a new element.
  useLayoutEffect(() => {
    const state = motion.current;
    const root = rootRef.current;
    if (!root || !state.on || state.mark < 0) return;
    root.querySelectorAll("[data-lift]").forEach((node) => node.removeAttribute("data-lift"));
    state.mark = -1;
    setMark(markAt(marks, toLaid(state.target)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marks]);

  // The card sits over its pill, kept inside the plot; between two pills it glides, but it never slides in from
  // where it was last shown.
  const mark = index >= 0 && index < marks.length ? marks[index] : null;
  const centre = mark ? props.pan + ((mark.x0 + mark.x1) / 2) * props.zoom : 0;
  // Measured when the card says something else; a drag only moves it (no layout read per frame).
  const cardWidth = useRef(0);
  /** How far the panel head's left-hand items reach into the plot (`headRoom`), read with the card's width. */
  const headLeft = useRef(-6);
  useLayoutEffect(() => {
    if (!cardRef.current || !mark) return;
    cardWidth.current = cardRef.current.offsetWidth;
    headLeft.current = Math.max(-6, headRoom(rootRef.current, bandRef.current));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mark, shown]);
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card || !mark) return;
    const w = cardWidth.current;
    // Above the ruler it shares the row with the panel head: the title, its 「?」, the 这一刻 switch and the range on
    // the left, the 包含隐藏软件 switch in the last ROOM_RIGHT px. Pinned, the head is out of sight.
    const stuck = rootRef.current?.hasAttribute("data-stuck") ?? false;
    const least = stuck ? -6 : headLeft.current;
    const most = width + 6 - w - (stuck ? 0 : ROOM_RIGHT);
    const x = Math.min(Math.max(centre - w / 2, least), Math.max(least, most));
    card.style.setProperty("--tl-ox", `${(centre - x).toFixed(1)}px`);
    if (shown && !wasShown.current) {
      card.style.transition = "none";
      card.style.transform = `translate3d(${x.toFixed(1)}px, 0, 0)`;
      void card.offsetWidth;
      card.style.transition = "";
    } else if (shown) {
      card.style.transform = `translate3d(${x.toFixed(1)}px, 0, 0)`;
    }
    wasShown.current = shown;
  }, [mark, shown, width, centre, rootRef]);

  let card: ReactNode = null;
  if (mark) {
    const key = softwareKey(mark.id);
    const name = key === null ? "已隐藏软件" : softwareName(day, key);
    const clock = (time: number) => (exact ? formatReadoutClock(day, time) : clockLabel(day, time));
    // The stretch's own range and its own length: the two always agree.
    card = (
      <div className={`tl-hovercard${shown ? " is-on" : ""}`} ref={cardRef} style={tintStyle(day, key)}>
        <div className="tl-hovercard-in">
          {key !== null ? <TrackIcon day={day} id={key} size={18} /> : null}
          <b>{mark.idle ? `挂机 · ${name}` : name}</b>
          <span className="num">
            {clock(mark.from)}–{clock(mark.to)}
          </span>
          <strong className="num">{lengthText(mark.to - mark.from)}</strong>
        </div>
      </div>
    );
  }

  return (
    <>
      {/* What belongs to the ruler and the band stays with them when they are pinned. */}
      <div className="tl-pin">
        {/* Clipped to the plot: near its ends the lens would reach out of the page and scroll it sideways. */}
        {cross ? (
          <div className="tl-lens-clip">
            <div className="tl-lens" ref={lensRef}>
              <div ref={lensInRef} style={{ width }}>
                <div className="tl-track-pan" style={panStyle}>
                  {ruler}
                </div>
              </div>
            </div>
          </div>
        ) : null}
        {card}
      </div>
      {cross ? (
        <div className="tl-cross" ref={lineRef}>
          <em className="num" ref={chipRef} />
          <i />
        </div>
      ) : null}
    </>
  );
});
