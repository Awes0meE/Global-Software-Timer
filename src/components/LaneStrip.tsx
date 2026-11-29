// One software's strip on the timeline's software lanes (v0.5.0 redesign, 织纹): the drawing of one row's plot,
// nothing else. The list around it (TimelineLanes.tsx) owns the rows, labels, hover, clicks and motion.
//
//   未运行  nothing at all: no groove, no track
//   运行    a dim, flat ribbon through the middle of the row
//   挂机    a full-height block: a fine 45° twill over a wash of the colour, inside a hairline frame
//   活跃    the same block, solid and bright
//
// The twill is ONE <pattern> per row in the row's own coordinates (patternUnits="userSpaceOnUse"), so it belongs to
// the lane and not to a block: when the 视窗 moves, the blocks slide over a screen that stays where it is, and
// nothing shimmers. Each level is a single <path>; a row is at most five paths and one pattern, whatever the zoom.
//
// `segs` come from levels.ts `toPx`: whole pixels, sorted, never overlapping, already merged and widened. They are
// drawn as they are. `color` is a CSS colour (a `var(--tl-sw-N)` on the page, a literal in the 「?」 legend).
import { memo, useId } from "react";
import { rectRadius, type PxSeg } from "../timeline/levels";
import "./LaneStrip.css";

/** A row's size: the top software, the other software with a 窗口, the background-only software. */
export type LaneTier = "top" | "window" | "background";

/** What the drawing needs of a segment. */
export type LaneStripSeg = Pick<PxSeg, "x0" | "x1" | "level" | "joinL" | "joinR">;

export interface LaneStripProps {
  segs: readonly LaneStripSeg[];
  /** The plot's width, px: x = 0 is the 视窗's start. */
  width: number;
  /** The row's height, px. */
  height: number;
  /** The software's colour. */
  color: string;
  tier: LaneTier;
  /** The row is hovered or spotlit: the ribbon and the frames brighten. */
  hot: boolean;
}

/** The twill: 45° hairlines, one every 5px along the lane. */
export const TWILL_PITCH = 5;
/** A 挂机 block this wide or wider gets its hairline frame; a narrower one is the twill on its wash alone. */
const FRAME_MIN = 7;

/** A box as one closed sub-path, with its own corner radius on the left and on the right side. */
function box(x0: number, y0: number, x1: number, y1: number, rl: number, rr: number): string {
  const left = rl > 0 ? `A${rl} ${rl} 0 0 1 ${x0} ${y1 - rl}V${y0 + rl}A${rl} ${rl} 0 0 1 ${x0 + rl} ${y0}` : `H${x0}V${y0}`;
  const right = rr > 0 ? `H${x1 - rr}A${rr} ${rr} 0 0 1 ${x1} ${y0 + rr}V${y1 - rr}A${rr} ${rr} 0 0 1 ${x1 - rr} ${y1}` : `H${x1}V${y1}`;
  return `M${x0 + rl} ${y0}${right}H${x0 + rl}${left}Z`;
}

/** The block's and the ribbon's place in a row of `height` px: every edge on a whole pixel. */
export function stripGeometry(height: number, tier: LaneTier) {
  // A block is an odd number of px tall and the ribbon shares its middle; background rows carry the ribbon only.
  const block = tier === "background" ? 0 : tier === "top" ? height - 11 : 9;
  const ribbon = tier === "top" ? 5 : tier === "window" ? 3 : 2;
  const top = Math.floor((height - block) / 2);
  const lineTop = block > 0 ? top + (block - ribbon) / 2 : Math.floor((height - ribbon) / 2);
  return { block, ribbon, top, bottom: top + block, lineTop, lineBottom: lineTop + ribbon };
}

function LaneStripImpl({ segs, width, height, color, tier, hot }: LaneStripProps) {
  const id = `tl-twill-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const { block, ribbon, top, bottom, lineTop, lineBottom } = stripGeometry(height, tier);

  let run = "";
  let idle = "";
  let frame = "";
  let active = "";
  for (let index = 0; index < segs.length; index += 1) {
    const seg = segs[index];
    const w = seg.x1 - seg.x0;
    // What the 视窗's edge cuts goes on beyond it: that end stays square.
    const cutL = seg.x0 <= 0;
    const cutR = seg.x1 >= width;
    if (seg.level === 1 || block === 0) {
      // The ribbon ends square where a block (or more ribbon) takes over. Where it stops, the 5px one gets a 1px
      // corner when it is long; a short one and the thinner ones stay square (a short rounded ribbon is a bead).
      const free = ribbon >= 5 && w >= 8 ? 1 : 0;
      const before = segs[index - 1];
      const after = segs[index + 1];
      const rl = cutL || (before !== undefined && before.x1 === seg.x0) ? 0 : free;
      const rr = cutR || (after !== undefined && after.x0 === seg.x1) ? 0 : free;
      run += box(seg.x0, lineTop, seg.x1, lineBottom, rl, rr);
      continue;
    }
    // Tighter than the rule allows: 2px at most, 1px on anything under 12px on its shorter side.
    const radius = Math.min(rectRadius(w, block), Math.min(w, block) >= 12 ? 2 : 1);
    const rl = seg.joinL || cutL ? 0 : radius;
    const rr = seg.joinR || cutR ? 0 : radius;
    const shape = box(seg.x0, top, seg.x1, bottom, rl, rr);
    if (seg.level === 3) {
      active += shape;
      continue;
    }
    idle += shape;
    if (w >= FRAME_MIN) frame += box(seg.x0 + 0.5, top + 0.5, seg.x1 - 0.5, bottom - 0.5, Math.max(0, rl - 0.5), Math.max(0, rr - 0.5));
  }

  return (
    <svg
      className={`tl-strip is-${tier}${hot ? " is-hot" : ""}`}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      style={{ color }}
      aria-hidden="true"
      focusable="false"
    >
      {idle ? (
        <defs>
          <pattern id={id} patternUnits="userSpaceOnUse" y={top} width={TWILL_PITCH} height={TWILL_PITCH}>
            <rect className="tl-strip-wash" width={TWILL_PITCH} height={TWILL_PITCH} />
            {/* One 45° line per tile, drawn three times so it meets itself across the tile's edges. */}
            <path
              className="tl-strip-hatch"
              d={`M-1 1L1 -1M-1 ${TWILL_PITCH + 1}L${TWILL_PITCH + 1} -1M${TWILL_PITCH - 1} ${TWILL_PITCH + 1}L${TWILL_PITCH + 1} ${TWILL_PITCH - 1}`}
            />
          </pattern>
        </defs>
      ) : null}
      {run ? <path className="tl-strip-run" data-level="1" d={run} /> : null}
      {idle ? <path className="tl-strip-idle" data-level="2" d={idle} fill={`url(#${id})`} /> : null}
      {frame ? <path className="tl-strip-frame" d={frame} /> : null}
      {active ? <path className="tl-strip-active" data-level="3" d={active} /> : null}
      {active ? <path className="tl-strip-lift" d={active} /> : null}
    </svg>
  );
}

/** One row's drawing. Memoised: a row re-draws only when its own segments, size, colour or heat change. */
export const LaneStrip = memo(LaneStripImpl);
