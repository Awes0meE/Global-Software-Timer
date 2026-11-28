import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { MOTION_EASE, MOTION_EASE_IN, motionReduced, motionScale } from "../motion";
import { dockAt, type DockItem, type TimelineDay } from "../timeline/model";
import { SoftwareIcon } from "./SoftwareIcon";
import "./TimelineDock.css";

export interface TimelineDockProps {
  /** The parsed day (`parseTimeline`). */
  day: TimelineDay;
  /** The playhead, epoch ms: the dock shows what runs at this instant (`dockAt`). */
  t: number;
  /** The ledger's 聚光: every other software's icon fades to .25. */
  spotlightKey?: string | null;
}

// Spec「这一刻」图标坞 动画, each × 动画速度.
const ENTER_MS = 300;
const LEAVE_MS = 220;
const MOVE_MS = 280;
const ENTER_EASE = "cubic-bezier(0.2, 0.8, 0.2, 1.3)";
const MORE_KEY = "+more";
/** 聚光: the other software's icons. */
const DIMMED = 0.25;

const TIER_CLASS: Record<DockItem["tier"], string> = {
  focus: "is-focus",
  window: "is-window",
  background: "is-background",
  running: "is-running",
};

interface Placed {
  left: number;
  top: number;
  width: number;
  node: HTMLElement;
}

/** The x translation and x scale of a computed `transform` (`matrix(a, b, c, d, e, f)`), else none. */
function readTransform(value: string): { tx: number; sx: number } {
  const match = /^matrix\(([^)]+)\)$/.exec(value.trim());
  if (!match) return { tx: 0, sx: 1 };
  const parts = match[1].split(",").map(Number);
  return { tx: parts[4] || 0, sx: parts[0] || 1 };
}

/** Clocks, ranges and counts in a readout line, each set in GST Num; the words between stay in the UI font. */
const READOUT_NUMBER = /(\d[\d:.]*(?: \(UTC[+−]\d\d:\d\d\))?(?:[–−]\d[\d:.]*(?: \(UTC[+−]\d\d:\d\d\))?)?)/;

function ReadoutText({ text }: { text: string }) {
  return (
    <>
      {text.split(READOUT_NUMBER).map((part, index) =>
        index % 2 === 1 ? (
          <span key={index} className="num">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}

/**
 * 「这一刻」: an opaque card of fixed size in the track's dock row that follows the playhead (`--tl-playhead-x`,
 * set by the track) and stays inside the plot. Icons in three tiers (专注 40px, 窗口 28px, 后台 22px; before
 * per-segment collection all 28px), at most 9 and `+N`, and the two readout lines. Icons pop in, fade out and
 * slide to their new place or tier (FLIP); under reduced motion they just land.
 */
export function TimelineDock({ day, t, spotlightKey = null }: TimelineDockProps) {
  const state = dockAt(day, t);
  const rowRef = useRef<HTMLDivElement>(null);
  const placed = useRef(new Map<string, Placed>());
  const moving = useRef(new Map<string, Animation>());
  const mounted = useRef(false);
  // The icons' order and tiers: only a change there moves anything, so a playhead move within one segment
  // measures nothing.
  const layout = `${state.items.map((item) => `${item.key}:${item.tier}`).join("|")}|+${state.overflow}`;

  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const animate = mounted.current && typeof row.animate === "function" && !motionReduced();
    mounted.current = true;
    const scale = motionScale();
    const previous = placed.current;
    const next = new Map<string, Placed>();
    for (const node of Array.from(row.querySelectorAll<HTMLElement>(":scope > [data-dock-key]"))) {
      const key = node.dataset.dockKey!;
      const box: Placed = { left: node.offsetLeft, top: node.offsetTop, width: node.offsetWidth, node };
      next.set(key, box);
      if (!animate) continue;
      const before = previous.get(key);
      if (!before) {
        const opacity = node.classList.contains("is-dimmed") ? DIMMED : 1;
        node.animate(
          [
            { opacity: 0, transform: "scale(0.6)", transformOrigin: "50% 100%" },
            { opacity, transform: "none", transformOrigin: "50% 100%" },
          ],
          { duration: ENTER_MS * scale, easing: ENTER_EASE },
        );
        continue;
      }
      if (before.left === box.left && before.width === box.width) continue;
      // Start from where the icon is drawn now, part way through an earlier slide if one runs.
      let shift = { tx: 0, sx: 1 };
      const running = moving.current.get(key);
      if (running && running.playState === "running") {
        shift = readTransform(window.getComputedStyle(node).transform);
        running.cancel();
      }
      const dx = before.left + shift.tx - box.left;
      // `+N` only slides: scaling it would squash its digits.
      const sx = key === MORE_KEY || box.width <= 0 ? 1 : (before.width * shift.sx) / box.width;
      if (Math.abs(dx) < 0.5 && Math.abs(sx - 1) < 0.01) continue;
      const animation = node.animate(
        [{ transform: sx === 1 ? `translateX(${dx}px)` : `translateX(${dx}px) scale(${sx})` }, { transform: "none" }],
        { duration: MOVE_MS * scale, easing: MOTION_EASE },
      );
      moving.current.set(key, animation);
    }
    if (animate) {
      for (const [key, before] of previous) {
        if (next.has(key)) continue;
        moving.current.delete(key);
        const ghost = before.node.cloneNode(true) as HTMLElement;
        ghost.removeAttribute("data-dock-key");
        ghost.dataset.dockGhost = "";
        ghost.setAttribute("aria-hidden", "true");
        Object.assign(ghost.style, { position: "absolute", left: `${before.left}px`, top: `${before.top}px` });
        row.append(ghost);
        const duration = LEAVE_MS * scale;
        const fade = ghost.animate([{ opacity: 1 }, { opacity: 0, transform: "scale(0.8)" }], {
          duration,
          easing: MOTION_EASE_IN,
          fill: "forwards",
        });
        const remove = () => ghost.remove();
        fade.addEventListener("finish", remove);
        fade.addEventListener("cancel", remove);
        // A hidden window draws no frames, so the fade may never finish: the copy goes anyway.
        window.setTimeout(remove, duration + 200);
      }
    }
    placed.current = next;
  }, [layout]);

  return (
    <div className="tl-dock">
      <div ref={rowRef} className="tl-dock-icons">
        {state.items.map((item) => {
          const classes = ["tl-dock-item", TIER_CLASS[item.tier]];
          if (item.idle) classes.push("is-idle");
          if (spotlightKey !== null && item.key !== spotlightKey) classes.push("is-dimmed");
          const color = day.colors.get(item.key);
          const style = { "--tl-dock-color": `var(${color ?? "--faint"})` } as CSSProperties;
          return (
            <span key={item.key} data-dock-key={item.key} className={classes.join(" ")} style={style}>
              <SoftwareIcon app={{ display_name: item.name, icon_url: item.iconUrl }} size="sm" />
            </span>
          );
        })}
        {state.overflow > 0 && (
          <span data-dock-key={MORE_KEY} className="tl-dock-more num">
            +{state.overflow}
          </span>
        )}
      </div>
      <p className="tl-dock-name">{state.line1}</p>
      <p className="tl-dock-meta">
        <ReadoutText text={state.line2} />
      </p>
    </div>
  );
}
