/**
 * The replay page's motion without keyframes in the stylesheet (Web Animations API): the entrance of the whole page
 * and the small arrivals inside it (a new icon in the hub, an e-ink line printing). Every duration is × 动画速度;
 * under 减少动画 nothing travels and whatever appears does so in a short dissolve. Where `Element.animate` is
 * missing (tests) nothing animates.
 *
 * THE ENTRANCE. Every part that comes in carries `data-rv="<part>"` (REVEAL_PARTS says how and when) and, where its
 * moment depends on where it is, `data-rv-at` (ms). `runEntrance(root, frozen)` plays them all; with `frozen` (0..1
 * of REPLAY_REVEAL_MS) it holds them at that instant. While the page's root has `data-reveal="hidden"` the
 * stylesheet keeps every `[data-rv]` part unseen: only the dial's 专注 ring (`[data-replay-ring]`) is there.
 */
import { motionReduced, motionScale } from "../motion";

/** How long the entrance takes, ms before 动画速度. */
export const REPLAY_REVEAL_MS = 1400;

type Kind = "fade" | "pop" | "scale" | "draw" | "slide" | "orbit";

interface Part {
  kind: Kind;
  at: number;
  dur: number;
  ease: string;
}

const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";
const SPRING = "cubic-bezier(0.34, 1.42, 0.64, 1)";

/** How each part of the page comes in: ms from the start of the entrance (before 动画速度), and how long. */
export const REVEAL_PARTS: Record<string, Part> = {
  /** The dial panel's glass, and the face with its orbit path. */
  glass: { kind: "fade", at: 0, dur: 420, ease: EASE_OUT },
  face: { kind: "fade", at: 0, dur: 520, ease: EASE_OUT },
  /** The scale is drawn clockwise from 00 (its mask's dash). */
  draw: { kind: "draw", at: 60, dur: 760, ease: "cubic-bezier(0.45, 0, 0.25, 1)" },
  /** The hour numerals pop up in turn, and 此刻 when the scale reaches it (data-rv-at). */
  numeral: { kind: "pop", at: 60, dur: 360, ease: "cubic-bezier(0.34, 1.5, 0.64, 1)" },
  now: { kind: "fade", at: 60, dur: 300, ease: EASE_OUT },
  /** The hub grows out of the centre, the disc and its content. */
  hub: { kind: "scale", at: 160, dur: 560, ease: "cubic-bezier(0.34, 1.3, 0.64, 1)" },
  /** The hand shows as it sets off (the replay engine swings it, HAND_AT). */
  hand: { kind: "fade", at: 300, dur: 220, ease: EASE_OUT },
  /** The running software spring out of the hub one after the other (data-rv-at). */
  orbit: { kind: "orbit", at: 380, dur: 480, ease: SPRING },
  mark: { kind: "fade", at: 900, dur: 300, ease: EASE_OUT },
  /** 返回时间轴 and the ? key. */
  key: { kind: "fade", at: 760, dur: 380, ease: EASE_OUT },
  /** The readout and the transport slide in from the right (the transport a beat later, data-rv-at). */
  side: { kind: "slide", at: 600, dur: 560, ease: EASE_OUT },
};

/** The orbit item's transform at angle `a` degrees, `out` px from the centre, scaled `k`. */
export const orbitTransform = (a: number, out: string, k: number | string) =>
  `translate(-50%, -50%) rotate(${a}deg) translateY(calc(${out} * -1)) rotate(${-a}deg) scale(${k})`;

function frames(kind: Kind, node: Element): Keyframe[] {
  switch (kind) {
    case "pop":
      return [
        { offset: 0, opacity: 0, transform: "translate(-50%, -50%) scale(0.4)" },
        { offset: 1, opacity: 1, transform: "translate(-50%, -50%)" },
      ];
    case "scale":
      return [
        { offset: 0, opacity: 0, transform: "scale(0.6)" },
        { offset: 1, opacity: 1, transform: "none" },
      ];
    case "draw":
      return [
        { offset: 0, strokeDashoffset: "360" },
        { offset: 1, strokeDashoffset: "0" },
      ];
    case "slide":
      return [
        { offset: 0, opacity: 0, transform: "translateX(26px)" },
        { offset: 1, opacity: 1, transform: "none" },
      ];
    case "orbit": {
      const a = Number((node as HTMLElement).dataset.a ?? 0);
      // From the hub's centre to the item's own place (its stylesheet transform).
      return [{ offset: 0, opacity: 0, transform: orbitTransform(a, "0px", 0.3) }];
    }
    default:
      return [
        { offset: 0, opacity: 0 },
        { offset: 1, opacity: 1 },
      ];
  }
}

const canAnimate = (node: Element | null | undefined): node is Element =>
  node !== null && node !== undefined && typeof (node as HTMLElement).animate === "function";

/**
 * Plays the entrance of every `[data-rv]` part under `root`; with `frozen` (0..1) holds it at that point. Returns
 * the animations, to cancel them when the page leaves or the entrance starts over.
 */
export function runEntrance(root: Element, frozen: number | null): Animation[] {
  const reduced = motionReduced() && frozen === null;
  const scale = motionScale();
  const made: Animation[] = [];
  root.querySelectorAll<HTMLElement | SVGElement>("[data-rv]").forEach((node) => {
    if (!canAnimate(node)) return;
    const part = REVEAL_PARTS[node.dataset.rv ?? ""];
    if (!part) return;
    const at = node.dataset.rvAt === undefined ? part.at : Number(node.dataset.rvAt);
    const animation = reduced
      ? node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "linear", fill: "backwards" })
      : node.animate(frames(part.kind, node), {
          duration: part.dur * scale,
          delay: at * scale,
          easing: part.ease,
          fill: "backwards",
        });
    if (frozen !== null) {
      animation.pause();
      animation.currentTime = frozen * REPLAY_REVEAL_MS * scale;
    }
    made.push(animation);
  });
  return made;
}

/**
 * One arrival: `keyframes` over `ms` (× 动画速度) after `delay`, holding the first frame until it starts. Under
 * 减少动画 a 160ms dissolve instead; nothing where the node cannot animate.
 */
export function playIn(
  node: Element | null | undefined,
  keyframes: Keyframe[],
  ms: number,
  easing: string = EASE_OUT,
  delay = 0,
): Animation | null {
  if (!canAnimate(node)) return null;
  if (motionReduced()) return node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "linear", fill: "backwards" });
  const scale = motionScale();
  return node.animate(keyframes, { duration: ms * scale, delay: delay * scale, easing, fill: "backwards" });
}

/** One departure: `keyframes` over `ms` (× 动画速度), holding the last frame. Nothing under 减少动画. */
export function playOut(node: Element | null | undefined, keyframes: Keyframe[], ms: number, easing = "cubic-bezier(0.4, 0, 1, 1)"): Animation | null {
  if (!canAnimate(node) || motionReduced()) return null;
  return node.animate(keyframes, { duration: ms * motionScale(), easing, fill: "forwards" });
}

/** E-ink printing: the new ink settles in two steps (0, 40%, then full). */
export const EINK_PRINT: Keyframe[] = [
  { offset: 0, opacity: 0, easing: "steps(1, end)" },
  { offset: 0.35, opacity: 0.4, easing: "steps(1, end)" },
  { offset: 0.7, opacity: 1 },
  { offset: 1, opacity: 1 },
];

/** The ghost of the line before: 2px off, wearing away in steps (its own opacity is the final 0.06). */
export const EINK_GHOST: Keyframe[] = [
  { offset: 0, opacity: 0.3, easing: "steps(1, end)" },
  { offset: 0.14, opacity: 0.14, easing: "steps(1, end)" },
  { offset: 0.34, opacity: 0.06 },
  { offset: 1, opacity: 0.06 },
];
