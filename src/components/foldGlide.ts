// Closing a list that folds (the ledger's 「收起」, the lanes' 「收起」 and 「收起后台」) while the page is scrolled
// further than the shorter page allows. Sliding the panel's edge and what follows by the whole height that goes,
// and letting the page clamp its scroll position afterwards, makes everything jump back by that clamp in the
// frame the list gets shorter. Instead the page scrolls back by that much over the closing, frame by frame on the
// same ease as the slide, so the last frame is the layout the shorter list gets. Nothing above the panel is moved
// but by the page's own scrolling, so the sticky heads up there stay right.
import { MOTION_EASE_IN } from "../motion";

/** The box the page scrolls in: the nearest ancestor that scrolls up and down, else the document's. */
export function scrollerOf(node: Element): Element | null {
  for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    if (/^(auto|scroll|overlay)$/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return document.scrollingElement;
}

/**
 * How far `scroller` will move back by itself once the page is `shorter` px shorter: it is scrolled further than
 * the shorter page allows (the usual case for 「收起」, which sits at the very bottom when the list is open).
 */
export function scrollBack(scroller: Element, shorter: number): number {
  const { scrollTop, scrollHeight, clientHeight } = scroller;
  return Math.min(shorter, Math.max(0, scrollTop - Math.max(0, scrollHeight - shorter - clientHeight)));
}

/** A CSS `cubic-bezier(...)` as a function of time 0..1, for motion driven frame by frame. */
export function bezierOf(easing: string): (t: number) => number {
  const [x1, y1, x2, y2] = (easing.match(/-?[\d.]+/g) ?? ["0", "0", "1", "1"]).map(Number);
  const at = (p1: number, p2: number, s: number) => 3 * (1 - s) * (1 - s) * s * p1 + 3 * (1 - s) * s * s * p2 + s * s * s;
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let low = 0;
    let high = 1;
    for (let step = 0; step < 24; step += 1) {
      const mid = (low + high) / 2;
      if (at(x1, x2, mid) < t) low = mid;
      else high = mid;
    }
    return at(y1, y2, (low + high) / 2);
  };
}
const easeIn = bezierOf(MOTION_EASE_IN);

/** The panel's edge, `inset` px above its bottom, as a clip-path with the panel's own corners. */
export function edgeOf(panel: HTMLElement): (inset: number) => string {
  const radius = getComputedStyle(panel).borderTopLeftRadius || "16px";
  return (inset: number) => `inset(0 0 ${inset}px 0 round ${radius})`;
}

/** The frame-by-frame part of a closing. */
export interface Glide {
  done: Promise<void>;
  /** Stops it and takes everything it wrote off the elements. */
  stop: () => void;
}

/**
 * The closing at the bottom of the page: over `duration` ms on MOTION_EASE_IN, the panel's edge and
 * `movers` (what follows the list) slide up by `delta` while `scroller` scrolls back by `lift`. Everything is
 * written on one clock, so the scrolling and the slide never drift apart.
 */
export function glide(panel: HTMLElement, movers: readonly HTMLElement[], scroller: Element, delta: number, lift: number, duration: number): Glide {
  const edge = edgeOf(panel);
  const from = scroller.scrollTop;
  let frame = 0;
  let first: number | null = null;
  let finish = () => {};
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const tick = (now: number) => {
    first ??= now;
    const t = duration > 0 ? Math.min(1, (now - first) / duration) : 1;
    const e = easeIn(t);
    panel.style.clipPath = edge(delta * e);
    for (const node of movers) node.style.transform = `translateY(${-delta * e}px)`;
    scroller.scrollTop = from - lift * e;
    if (t < 1) frame = requestAnimationFrame(tick);
    else finish();
  };
  frame = requestAnimationFrame(tick);
  return {
    done,
    stop: () => {
      cancelAnimationFrame(frame);
      panel.style.clipPath = "";
      for (const node of movers) node.style.transform = "";
    },
  };
}
