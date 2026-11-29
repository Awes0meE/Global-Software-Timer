import { useEffect, useRef, useState } from "react";
import type { Viewport } from "./geometry";

/**
 * While the view keeps moving, what is derived from it is recounted at most this often, ms. A busy day's drag spent
 * a large part of every frame laying the ledger's table out again (task 7 measurement, 4× CPU throttle).
 */
export const MOVING_RECOUNT_MS = 100;

/**
 * The view for numbers derived from it (the ledger, the panel's summary), recounted at most once a frame, and while
 * a wheel or drag keeps moving it at most every MOVING_RECOUNT_MS (spec 视窗台账 重算: at most once a frame): the
 * latest view arrives on an animation frame, and the last one always does. A new `day` (another date, a refresh)
 * takes the live view at once, so a day is never counted over the range of the one before.
 */
export function useFrameView(view: Viewport, day: object): Viewport {
  const [shown, setShown] = useState({ view, day });
  const latest = useRef({ view, day });
  latest.current = { view, day };
  const frame = useRef(0);
  /** When the shown view last changed (a frame's time); a first change shows on the next frame. */
  const shownAt = useRef(Number.NEGATIVE_INFINITY);
  const live = shown.day !== day;

  useEffect(() => {
    if (live) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      shownAt.current = Number.NEGATIVE_INFINITY;
      setShown({ view, day });
      return;
    }
    if (frame.current !== 0) return;
    if (shown.view.start === view.start && shown.view.end === view.end) return;
    const show = (at: number) => {
      if (at - shownAt.current < MOVING_RECOUNT_MS) {
        frame.current = requestAnimationFrame(show);
        return;
      }
      frame.current = 0;
      shownAt.current = at;
      setShown(latest.current);
    };
    frame.current = requestAnimationFrame(show);
  });

  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    },
    [],
  );

  return live ? view : shown.view;
}
