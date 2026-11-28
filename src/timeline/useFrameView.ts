import { useEffect, useRef, useState } from "react";
import type { Viewport } from "./geometry";

/**
 * The view for numbers derived from it (the ledger, the panel's summary), recounted at most once a frame: during a
 * wheel or drag the latest view arrives on the next animation frame (spec 视窗台账 重算). A new `day` (another
 * date, a refresh) takes the live view at once, so a day is never counted over the range of the one before.
 */
export function useFrameView(view: Viewport, day: object): Viewport {
  const [shown, setShown] = useState({ view, day });
  const latest = useRef({ view, day });
  latest.current = { view, day };
  const frame = useRef(0);
  const live = shown.day !== day;

  useEffect(() => {
    if (live) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      setShown({ view, day });
      return;
    }
    if (frame.current !== 0) return;
    if (shown.view.start === view.start && shown.view.end === view.end) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      setShown(latest.current);
    });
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
