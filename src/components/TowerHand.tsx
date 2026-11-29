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
 * The 回放 key draws it at `size` 96, `reach` 30.2, `head` 0.76, with the boss. The replay dial draws it at its own
 * size (a longer `reach`, a `root` at its hub disc's edge and a bigger `head`) in its own cut, `cut="dial"`: a
 * slightly narrower leaf with wider windows, so its rims and rib stay fine at that size, a smaller spade and a wider
 * collar that the stem runs into.
 */
export interface TowerHandProps {
  /** The side of the square drawing, in its own units (the svg's viewBox); the hub is its centre. */
  size: number;
  /** From the hub to the spade's point, in the drawing's units. */
  reach: number;
  /**
   * The scale of the head (collar, leaf and spade): at 1 the key's cut is 12.6 units wide and 24 long from the
   * spade's point to the bottom of the collar, the dial's 12 wide and 27.2 long. Default 1.
   */
  head?: number;
  /** Which cut of the head: the 回放 key's or the replay dial's. Default `key`. */
  cut?: TowerHandCut;
  /** Where the stem starts, from the hub, in the drawing's units: 0 comes out of the hub itself. Default 0. */
  root?: number;
  /** The stem's width at its root and where it meets the head. Default 4 × head and 2.6 × head. */
  stem?: readonly [number, number];
  /** A pierced boss on the stem below the collar (the 回放 key's). Default false. */
  boss?: boolean;
  /** Extra classes on the svg. */
  className?: string;
}

export type TowerHandCut = "key" | "dial";

/** A cut of the head, in its own units: the spade's point at the origin, the hub straight down (+y). */
interface HeadCut {
  spade: string;
  leaf: string;
  /** The leaf's two windows, either side of its rib. */
  windows: readonly [string, string];
  collar: { x: number; y: number; width: number; height: number; rx: number };
  /** Where the stem ends inside the head. */
  stemTop: number;
  /** Half the gradient's width: across the leaf. */
  metalHalf: number;
  /**
   * The head has its own gradient, in its own units, so the metal runs across the leaf as it does across the stem
   * (the dial's). Without it the head takes the stem's gradient in its scaled units, which lie wholly short of the
   * gradient, so the head stays the first stop's colour all over (the key's look).
   */
  headMetal: boolean;
}

const CUTS: Record<TowerHandCut, HeadCut> = {
  // The 回放 key's: its stem runs up under the spade.
  key: {
    spade: "M0 0C1.2 2.5 3.5 4.1 3.5 6C3.5 7.3 2 7.9 0 8C-2 7.9 -3.5 7.3 -3.5 6C-3.5 4.1 -1.2 2.5 0 0Z",
    leaf: "M0 23.7C3 22.1 6.3 19.4 6.3 16.1C6.3 12.3 2.4 8.9 0 5.1C-2.4 8.9 -6.3 12.3 -6.3 16.1C-6.3 19.4 -3 22.1 0 23.7Z",
    windows: [
      "M0.9 20.5C2.4 19.4 3.8 17.9 3.8 16.1C3.8 14 2.2 12.1 0.9 10.3Z",
      "M-0.9 20.5C-2.4 19.4 -3.8 17.9 -3.8 16.1C-3.8 14 -2.2 12.1 -0.9 10.3Z",
    ],
    collar: { x: -3.5, y: 22.1, width: 7, height: 1.9, rx: 0.7 },
    stemTop: 6.2,
    metalHalf: 6.5,
    headMetal: false,
  },
  // The replay dial's, drawn at head 2: windows 3.5 wide in a 12-wide leaf; its stem stops in the collar.
  dial: {
    spade: "M0 0C1.15 2.4 3.3 3.9 3.3 5.7C3.3 7 1.85 7.55 0 7.65C-1.85 7.55 -3.3 7 -3.3 5.7C-3.3 3.9 -1.15 2.4 0 0Z",
    leaf: "M0 26.2C3.1 24.8 6 22.1 6 18.5C6 14.4 2.3 10.8 0 6.7C-2.3 10.8 -6 14.4 -6 18.5C-6 22.1 -3.1 24.8 0 26.2Z",
    windows: [
      "M0.75 23.7C2.6 22.6 4.25 20.8 4.25 18.5C4.25 15.9 2.2 13.6 0.75 11.4Z",
      "M-0.75 23.7C-2.6 22.6 -4.25 20.8 -4.25 18.5C-4.25 15.9 -2.2 13.6 -0.75 11.4Z",
    ],
    collar: { x: -4.25, y: 25, width: 8.5, height: 2.2, rx: 0.8 },
    stemTop: 26,
    metalHalf: 6,
    headMetal: true,
  },
};
const BOSS = { y: 27.3, r: 3.3, eye: 1.45 };

const n = (value: number) => Number(value.toFixed(3));

const METAL_STOPS = (
  <>
    <stop offset="0" className="tl-hand-stop-a" />
    <stop offset="0.45" className="tl-hand-stop-b" />
    <stop offset="1" className="tl-hand-stop-c" />
  </>
);

export function TowerHand({ size, reach, head = 1, root = 0, stem, cut = "key", boss = false, className }: TowerHandProps) {
  const shape = CUTS[cut];
  const id = `tl-hand-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const c = size / 2;
  const [stemRoot, stemTop] = stem ?? [4 * head, 2.6 * head];
  const tipY = c - reach;
  const headTransform = `translate(${n(c)} ${n(tipY)}) scale(${n(head)})`;
  const stemFrom = c - root;
  const stemTo = tipY + shape.stemTop * head;
  const stemPath =
    `M${n(c - stemRoot / 2)} ${n(stemFrom)}L${n(c - stemTop / 2)} ${n(stemTo)}` +
    `H${n(c + stemTop / 2)}L${n(c + stemRoot / 2)} ${n(stemFrom)}Z`;
  return (
    <svg className={className ? `tl-hand ${className}` : "tl-hand"} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <defs>
        <linearGradient
          id={`${id}-metal`}
          gradientUnits="userSpaceOnUse"
          x1={n(c - shape.metalHalf * head)}
          y1={0}
          x2={n(c + shape.metalHalf * head)}
          y2={0}
        >
          {METAL_STOPS}
        </linearGradient>
        {shape.headMetal ? (
          <linearGradient id={`${id}-head-metal`} gradientUnits="userSpaceOnUse" x1={-shape.metalHalf} y1={0} x2={shape.metalHalf} y2={0}>
            {METAL_STOPS}
          </linearGradient>
        ) : null}
        <mask id={`${id}-pierce`} maskUnits="userSpaceOnUse" x={0} y={0} width={size} height={size}>
          <rect width={size} height={size} fill="#fff" />
          <g transform={headTransform} fill="#000">
            {shape.windows.map((d) => (
              <path key={d} d={d} />
            ))}
            {boss ? <circle cx={0} cy={BOSS.y} r={BOSS.eye} /> : null}
          </g>
        </mask>
      </defs>
      <g className="tl-hand-metal" mask={`url(#${id}-pierce)`} fill={`url(#${id}-metal)`}>
        <path d={stemPath} />
        <g transform={headTransform} fill={shape.headMetal ? `url(#${id}-head-metal)` : undefined}>
          {boss ? <circle cx={0} cy={BOSS.y} r={BOSS.r} /> : null}
          <rect {...shape.collar} />
          <path d={shape.leaf} />
          <path d={shape.spade} />
        </g>
      </g>
    </svg>
  );
}
