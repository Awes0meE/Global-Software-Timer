import { useId } from "react";
import "./TowerHand.css";

/**
 * The tower-clock hand of the timeline page (v0.5.0 redesign): one hand cut from sheet metal, flat, in a metal
 * gradient that follows the theme (TowerHand.css). From the hub out: the stem, an optional pierced boss, a collar,
 * a pierced gothic leaf with a centre rib and a spade tip. It has no tail: nothing comes out on the far side of
 * the hub.
 *
 * The hand is drawn pointing up (12 o'clock) from the centre of a square `<svg>` that fills its box; the holder
 * turns it (a CSS transform on a wrapper, or a `rotate()` on the svg) and casts any shadow on a wrapper that does
 * not turn, so the shadow keeps falling the same way.
 *
 * The 回放 key draws it at `size` 96, `reach` 30.2, `head` 0.76, with the boss. The replay dial draws the same hand
 * at its own size: a longer `reach`, a `root` at its hub disc's edge and a bigger `head`.
 */
export interface TowerHandProps {
  /** The side of the square drawing, in its own units (the svg's viewBox); the hub is its centre. */
  size: number;
  /** From the hub to the spade's point, in the drawing's units. */
  reach: number;
  /**
   * The scale of the head (collar, leaf and spade): at 1 it is 12.6 units wide and 25.6 long from the spade's
   * point to the bottom of the collar. Default 1.
   */
  head?: number;
  /** Where the stem starts, from the hub, in the drawing's units: 0 comes out of the hub itself. Default 0. */
  root?: number;
  /** The stem's width at its root and where it meets the head. Default 4 × head and 2.6 × head. */
  stem?: readonly [number, number];
  /** A pierced boss on the stem below the collar (the 回放 key's). Default false. */
  boss?: boolean;
  /** Extra classes on the svg. */
  className?: string;
}

// The head, in its own units: the spade's point at the origin, the hub straight down (+y).
const SPADE = "M0 0C1.2 2.5 3.5 4.1 3.5 6C3.5 7.3 2 7.9 0 8C-2 7.9 -3.5 7.3 -3.5 6C-3.5 4.1 -1.2 2.5 0 0Z";
const LEAF = "M0 23.7C3 22.1 6.3 19.4 6.3 16.1C6.3 12.3 2.4 8.9 0 5.1C-2.4 8.9 -6.3 12.3 -6.3 16.1C-6.3 19.4 -3 22.1 0 23.7Z";
/** The leaf's two windows, either side of its rib. */
const WINDOWS = [
  "M0.9 20.5C2.4 19.4 3.8 17.9 3.8 16.1C3.8 14 2.2 12.1 0.9 10.3Z",
  "M-0.9 20.5C-2.4 19.4 -3.8 17.9 -3.8 16.1C-3.8 14 -2.2 12.1 -0.9 10.3Z",
];
const COLLAR = { x: -3.5, y: 22.1, width: 7, height: 1.9, rx: 0.7 };
const BOSS = { y: 27.3, r: 3.3, eye: 1.45 };
/** Where the stem ends inside the head, under the spade. */
const STEM_TOP = 6.2;
/** Half the gradient's width: across the leaf. */
const METAL_HALF = 6.5;

const n = (value: number) => Number(value.toFixed(3));

export function TowerHand({ size, reach, head = 1, root = 0, stem, boss = false, className }: TowerHandProps) {
  const id = `tl-hand-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const c = size / 2;
  const [stemRoot, stemTop] = stem ?? [4 * head, 2.6 * head];
  const tipY = c - reach;
  const headTransform = `translate(${n(c)} ${n(tipY)}) scale(${n(head)})`;
  const stemFrom = c - root;
  const stemTo = tipY + STEM_TOP * head;
  const stemPath =
    `M${n(c - stemRoot / 2)} ${n(stemFrom)}L${n(c - stemTop / 2)} ${n(stemTo)}` +
    `H${n(c + stemTop / 2)}L${n(c + stemRoot / 2)} ${n(stemFrom)}Z`;
  return (
    <svg className={className ? `tl-hand ${className}` : "tl-hand"} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <defs>
        <linearGradient
          id={`${id}-metal`}
          gradientUnits="userSpaceOnUse"
          x1={n(c - METAL_HALF * head)}
          y1={0}
          x2={n(c + METAL_HALF * head)}
          y2={0}
        >
          <stop offset="0" className="tl-hand-stop-a" />
          <stop offset="0.45" className="tl-hand-stop-b" />
          <stop offset="1" className="tl-hand-stop-c" />
        </linearGradient>
        <mask id={`${id}-pierce`} maskUnits="userSpaceOnUse" x={0} y={0} width={size} height={size}>
          <rect width={size} height={size} fill="#fff" />
          <g transform={headTransform} fill="#000">
            {WINDOWS.map((d) => (
              <path key={d} d={d} />
            ))}
            {boss ? <circle cx={0} cy={BOSS.y} r={BOSS.eye} /> : null}
          </g>
        </mask>
      </defs>
      <g className="tl-hand-metal" mask={`url(#${id}-pierce)`} fill={`url(#${id}-metal)`}>
        <path d={stemPath} />
        <g transform={headTransform}>
          {boss ? <circle cx={0} cy={BOSS.y} r={BOSS.r} /> : null}
          <rect {...COLLAR} />
          <path d={LEAF} />
          <path d={SPADE} />
        </g>
      </g>
    </svg>
  );
}
