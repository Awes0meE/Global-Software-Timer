/**
 * The page's side of the way between the timeline's main view and 回放 (TimelinePage.tsx): measuring what the train
 * is drawn from, the state attributes on the page's root, the pages' fades on the transition's clock, the dial's
 * thud at the slam, and the plain dissolve under 减少动画. The train itself is TimelineMorph.tsx; the times are
 * timeline/morph.ts. Where `Element.animate` is missing (tests) nothing animates and nothing is left behind.
 */
import { motionScale } from "../motion";
import { ringInViewport, type ViewportRing } from "../timeline/dial";
import {
  MORPH_DISSOLVE_MS,
  MORPH_MS,
  THUD_EASE,
  THUD_FRAMES,
  THUD_MS,
  pageFades,
  thudProgress,
  type MorphDirection,
  type MorphPhase,
  type MorphRect,
  type PageFade,
} from "../timeline/morph";

/** What fades as a page: each panel by itself, so its glass keeps what is behind it. */
export const TRACK_PARTS = ".tl-view-track > *";
export const REPLAY_PARTS = '.tl-view-replay [data-replay-part]:not([data-replay-part="panel"])';
/** What the dial says about the instant shown: it goes first when the dial lets go. */
export const REPLAY_CORE = ".tl-view-replay [data-replay-core]";

/** The attributes a transition writes on the page's root. */
const FLAGS = ["data-morph-dir", "data-morph", "data-morph-ring"] as const;

export interface MorphGeometry {
  /** The 专注 band's plot in viewport px. */
  band: MorphRect;
  /** The dial's 专注 ring in viewport px. */
  ring: ViewportRing;
}

/** The band and the dial's ring, once both views are laid out; null until then. */
export function measureMorph(root: ParentNode): MorphGeometry | null {
  const band = root.querySelector(".tl-view-track .tl-track-band");
  const dial = root.querySelector(".tl-view-replay [data-replay-dial]");
  if (!band || !dial) return null;
  const box = band.getBoundingClientRect();
  const dialBox = dial.getBoundingClientRect();
  if (box.width <= 0 || dialBox.width <= 0) return null;
  return { band: { x: box.left, y: box.top, width: box.width, height: box.height }, ring: ringInViewport(dialBox) };
}

/**
 * The transition's state on the page's root: its direction, the beat it is in (none before the first one) and
 * whether the dial's real ring is hidden. The ring is the dial's own only where the 回放 page is in charge of it:
 * from `reveal` on when opening, before the first beat when closing.
 */
export function writeMorphFlags(root: HTMLElement, direction: MorphDirection, phase: MorphPhase | null): void {
  root.setAttribute("data-morph-dir", direction);
  if (phase === null) root.removeAttribute("data-morph");
  else root.setAttribute("data-morph", phase);
  const own = direction === "open" ? phase === "reveal" || phase === "done" : phase === null;
  if (own) root.removeAttribute("data-morph-ring");
  else root.setAttribute("data-morph-ring", "taken");
}

export function clearMorphFlags(root: HTMLElement): void {
  for (const name of FLAGS) root.removeAttribute(name);
}

const canAnimate = (node: Element | null | undefined): node is Element =>
  node !== null && node !== undefined && typeof (node as HTMLElement).animate === "function";

function nodesOf(root: ParentNode, keys: Element | null, parts: PageFade["parts"]): Element[] {
  switch (parts) {
    case "keys":
      return keys ? [keys] : [];
    case "track":
      return Array.from(root.querySelectorAll(TRACK_PARTS));
    case "core":
      return Array.from(root.querySelectorAll(REPLAY_CORE));
    default:
      return Array.from(root.querySelectorAll(REPLAY_PARTS));
  }
}

/**
 * The pages' fades of a transition (pageFades), over MORPH_MS × 动画速度; with `frozen` (0..1) held at that point.
 * The 回放 page's entrance is its own (TimelineReplay `reveal`).
 */
export function startPageFades(root: ParentNode, keys: Element | null, direction: MorphDirection, frozen: number | null): Animation[] {
  const duration = Math.max(1, MORPH_MS[direction] * motionScale());
  const made: Animation[] = [];
  for (const fade of pageFades(direction)) {
    for (const node of nodesOf(root, keys, fade.parts)) {
      if (!canAnimate(node)) continue;
      const animation = node.animate(fade.frames, { duration, fill: "both" });
      if (frozen !== null) {
        animation.pause();
        animation.currentTime = frozen * duration;
      }
      made.push(animation);
    }
  }
  return made;
}

/**
 * The landing in the dial itself: pressed down by the slam, back up a little past its size, still (THUD_FRAMES, each
 * step on THUD_EASE). With `frozen` (an opening's progress) held where it is then, or nothing outside it.
 */
export function startThud(root: ParentNode, frozen: number | null): Animation | null {
  const dial = root.querySelector(".tl-view-replay [data-replay-dial]");
  if (!canAnimate(dial)) return null;
  const at = frozen === null ? 0 : thudProgress(frozen);
  if (at === null) return null;
  const duration = THUD_MS * motionScale();
  const animation = dial.animate(
    THUD_FRAMES.map(({ offset, scale }) => ({ offset, transform: scale === 1 ? "none" : `scale(${scale})`, easing: THUD_EASE })),
    { duration, fill: "none" },
  );
  if (frozen !== null) {
    animation.pause();
    animation.currentTime = at * duration;
  }
  return animation;
}

/** 减少动画: the view going fades out as the one coming in fades in, MORPH_DISSOLVE_MS (never scaled). */
export function startDissolve(root: ParentNode, keys: Element | null, direction: MorphDirection): Animation[] {
  const incoming = direction === "open" ? REPLAY_PARTS : TRACK_PARTS;
  const outgoing = direction === "open" ? TRACK_PARTS : REPLAY_PARTS;
  const made: Animation[] = [];
  const run = (nodes: Iterable<Element>, from: number, to: number) => {
    for (const node of nodes) {
      if (canAnimate(node)) made.push(node.animate([{ opacity: from }, { opacity: to }], { duration: MORPH_DISSOLVE_MS, fill: "both" }));
    }
  };
  run(root.querySelectorAll(outgoing), 1, 0);
  run(root.querySelectorAll(incoming), 0, 1);
  // The zoom keys belong to the main view.
  if (keys) run([keys], direction === "open" ? 1 : 0, direction === "open" ? 0 : 1);
  return made;
}
