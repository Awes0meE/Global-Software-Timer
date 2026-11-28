import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getTimelineSummary, TIMELINE_INVALID_DATE, type DurationFormat } from "../api";
import { useContentSwap, useSelectionGlide } from "../motion";
import { pageReads } from "../pageReads";
import {
  activePreset,
  fullDayView,
  presetView,
  ZOOM_PRESETS,
  type Viewport,
  type ZoomPresetId,
} from "../timeline/geometry";
import { initialPlayhead, isEmptyDay, parseTimeline, type TimelineDay } from "../timeline/model";
import { startVisiblePolling } from "../visiblePolling";
import { TimelineDayPanel } from "./TimelineDayPanel";
import { TimelineLedger } from "./TimelineLedger";

export interface TimelinePageProps {
  /** The past day shown, local `YYYY-MM-DD`; null is today, which stays live and follows midnight. */
  date: string | null;
  /** Today, local `YYYY-MM-DD`. */
  today: string;
  durationFormat?: DurationFormat;
  /** Where the header's zoom selector goes (a slot in its `window-actions`); null until it is mounted. */
  headerSlot: HTMLElement | null;
  /** The backend refused the past date (the clock moved back, say): show today instead. */
  onInvalidDate?: () => void;
}

/** Today's records grow while the page is open. */
const REFRESH_MS = 60_000;
const NO_VIEW: Viewport = { start: 0, end: 0 };

/** A read and the request it answers, `date|includeHidden` (as kept in `pageReads.timeline`). */
interface Shown {
  key: string;
  day: TimelineDay;
}

const readKey = (date: string, includeHidden: boolean) => `${date}|${includeHidden}`;

const isInvalidDate = (reason: unknown) =>
  reason === TIMELINE_INVALID_DATE || (reason instanceof Error && reason.message === TIMELINE_INVALID_DATE);

/**
 * 时间轴: 全天轨迹 over 视窗台账 for one day, and the zoom selector in the page header. Each visit opens at
 * 24小时 with the playhead at its default; another date does too, and drops the 聚光. Refreshing today and
 * turning 包含隐藏软件 on or off keep the view, the playhead and the 聚光.
 */
export function TimelinePage({
  date,
  today,
  durationFormat = "decimal_hours",
  headerSlot,
  onInvalidDate,
}: TimelinePageProps) {
  const requestDate = date ?? today;
  const [includeHidden, setIncludeHidden] = useState(false);
  const requestKey = readKey(requestDate, includeHidden);
  // Coming back to the page shows its last read of this day at once (v0.4.8), then swaps in a fresh one.
  const [cached] = useState(() => (pageReads.timeline?.key === requestKey ? pageReads.timeline : null));
  const [shown, setShown] = useState<Shown | null>(cached);
  const [view, setView] = useState<Viewport>(() => (cached ? fullDayView(cached.day) : NO_VIEW));
  const [playhead, setPlayhead] = useState(() => (cached ? initialPlayhead(cached.day) : 0));
  const [spotlightKey, setSpotlightKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const swapContent = useContentSwap(cached?.key ?? null);
  // The date the view and the playhead belong to: a read of another date sets them anew.
  const viewDateRef = useRef(cached?.day.date ?? null);
  // A cached today puts the playhead at that read's 此刻; the first fresh read moves it on, unless it was moved.
  const cachedPlayheadRef = useRef(cached?.day.isToday === true);
  const mountedRef = useRef(false);
  const latestRequestRef = useRef(0);
  const invalidDateRef = useRef(onInvalidDate);
  invalidDateRef.current = onInvalidDate;
  const isPast = date !== null;

  const refresh = useCallback(async () => {
    const request = ++latestRequestRef.current;
    const key = readKey(requestDate, includeHidden);
    const isCurrent = () => mountedRef.current && request === latestRequestRef.current;
    try {
      const next = parseTimeline(await getTimelineSummary({ date: requestDate, includeHidden }));
      if (!isCurrent()) return;
      pageReads.timeline = { key, day: next };
      // Another date or switch dissolves in place; a refresh of the same read just updates.
      swapContent(key, requestDate, () => {
        setShown({ key, day: next });
        setFailedKey(null);
        if (viewDateRef.current !== next.date) {
          viewDateRef.current = next.date;
          cachedPlayheadRef.current = false;
          setView(fullDayView(next));
          setPlayhead(initialPlayhead(next));
          setSpotlightKey(null);
        } else if (cachedPlayheadRef.current) {
          cachedPlayheadRef.current = false;
          setPlayhead(initialPlayhead(next));
        }
      });
    } catch (reason) {
      if (!isCurrent()) return;
      if (isPast && isInvalidDate(reason)) {
        invalidDateRef.current?.();
        return;
      }
      setFailedKey(key);
    }
  }, [requestDate, includeHidden, isPast, swapContent]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Today stays live, read again every minute while the window shows; a past day's records are read once.
  useEffect(() => {
    if (isPast) {
      void refresh();
      return undefined;
    }
    return startVisiblePolling(refresh, REFRESH_MS);
  }, [isPast, refresh]);

  const movePlayhead = useCallback((t: number) => {
    cachedPlayheadRef.current = false;
    setPlayhead(t);
  }, []);

  // Until the new read lands, the figures on screen answer another date or switch: they dim (after 300 ms) and
  // are busy. If a new date fails only the warning shows, so the header date never heads another day's figures;
  // if only the switch's read fails, the day stays under the warning so the switch can be turned back.
  const pending = shown !== null && shown.key !== requestKey;
  const failed = failedKey === requestKey;
  const day = pending && failed && shown.day.date !== requestDate ? null : (shown?.day ?? null);
  const stale = day !== null && pending;

  return (
    <main
      className={`timeline-page${stale ? " is-stale" : ""}`}
      id="timeline-content"
      aria-busy={stale || undefined}
    >
      <TimelineDayPanel
        day={day}
        readFailed={failed}
        view={day ? view : NO_VIEW}
        onViewChange={setView}
        playhead={playhead}
        onPlayheadChange={movePlayhead}
        spotlightKey={spotlightKey}
        includeHidden={includeHidden}
        onIncludeHiddenChange={setIncludeHidden}
        durationFormat={durationFormat}
      />
      {day ? (
        <TimelineLedger
          day={day}
          view={view}
          durationFormat={durationFormat}
          spotlightKey={spotlightKey}
          onSpotlightChange={setSpotlightKey}
        />
      ) : null}
      {headerSlot
        ? createPortal(
            <ZoomSelector day={day} view={view} onSelect={(preset) => day && setView(presetView(preset, playhead, day))} />,
            headerSlot,
          )
        : null}
    </main>
  );
}

/** 24小时 / 6小时 / 1小时 / 10分钟; a span that is none of them highlights none. */
function ZoomSelector({
  day,
  view,
  onSelect,
}: {
  day: TimelineDay | null;
  view: Viewport;
  onSelect: (preset: ZoomPresetId) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const selected = day ? activePreset(view, day) : null;
  useSelectionGlide(ref, ".segmented-option.is-selected", selected);
  const disabled = day === null || isEmptyDay(day);
  return (
    <div className="segmented" role="radiogroup" aria-label="缩放" ref={ref}>
      {ZOOM_PRESETS.map((preset) => (
        <button
          key={preset.id}
          className={`segmented-option${preset.id === selected ? " is-selected" : ""}`}
          type="button"
          role="radio"
          aria-checked={preset.id === selected}
          disabled={disabled}
          onClick={() => onSelect(preset.id)}
        >
          {preset.label}
        </button>
      ))}
    </div>
  );
}
