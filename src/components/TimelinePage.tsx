import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { getTimelineSummary, TIMELINE_INVALID_DATE, type DurationFormat } from "../api";
import { useContentSwap, useSelectionGlide } from "../motion";
import { pageReads } from "../pageReads";
import { autoFit } from "../timeline/dayShape";
import {
  activePreset,
  fullDayView,
  presetView,
  ZOOM_PRESETS,
  type Viewport,
  type ZoomPresetId,
} from "../timeline/geometry";
import { initialPlayhead, isEmptyDay, parseTimeline, type TimelineDay } from "../timeline/model";
import { paletteProperties } from "../timeline/palette";
import { startVisiblePolling } from "../visiblePolling";
import { TimelineDayPanel } from "./TimelineDayPanel";
import { TimelineHero } from "./TimelineHero";
import { usePaintedTheme } from "./TimelineLanes";
import { TimelineLedger } from "./TimelineLedger";
import "./TimelinePanels.css";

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

/** 自动, then the presets. */
type ZoomId = "auto" | ZoomPresetId;
const ZOOM_KEYS: readonly { id: ZoomId; label: string }[] = [
  { id: "auto", label: "自动" },
  ...ZOOM_PRESETS.map(({ id, label }) => ({ id, label })),
];

/** A read and the request it answers, `date|includeHidden` (as kept in `pageReads.timeline`). */
interface Shown {
  key: string;
  day: TimelineDay;
}

const readKey = (date: string, includeHidden: boolean) => `${date}|${includeHidden}`;
const sameView = (left: Viewport, right: Viewport) => left.start === right.start && left.end === right.end;

const isInvalidDate = (reason: unknown) =>
  reason === TIMELINE_INVALID_DATE || (reason instanceof Error && reason.message === TIMELINE_INVALID_DATE);

/**
 * 时间轴: the e-ink hero over 全天轨迹 over 视窗台账 for one day, and the zoom selector in the page header.
 *
 * Each visit, and each other date, opens at 自动 (the 视窗 fits what the day holds, `autoFit`) with the playhead at
 * its default, without the 聚光. While 自动 is on, a refresh or 包含隐藏软件 fits the 视窗 again to what the day now
 * holds; any 视窗 the user picks (a preset, the wheel, a drag) leaves 自动 and stays through a refresh. The playhead
 * and the 聚光 stay through a refresh and the switch.
 *
 * The page owns the day palette: the `--tl-sw-<index>` custom properties for the painted theme, on its root, so the
 * hero, the band, the lanes and the ledger all read the same colours. It also owns the software hovered anywhere on
 * the page (band, lanes, ledger), which quiets the others everywhere.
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
  const [auto, setAuto] = useState(true);
  const [view, setView] = useState<Viewport>(() => (cached ? autoFit(cached.day).view : NO_VIEW));
  const [playhead, setPlayhead] = useState(() => (cached ? initialPlayhead(cached.day) : 0));
  const [spotlightKey, setSpotlightKey] = useState<string | null>(null);
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const swapContent = useContentSwap(cached?.key ?? null);
  const theme = usePaintedTheme();
  // The date the view and the playhead belong to: a read of another date sets them anew.
  const viewDateRef = useRef(cached?.day.date ?? null);
  // A cached today puts the playhead at that read's 此刻; the first fresh read moves it on, unless it was moved.
  const cachedPlayheadRef = useRef(cached?.day.isToday === true);
  const autoRef = useRef(auto);
  autoRef.current = auto;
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
          setAuto(true);
          setView(autoFit(next).view);
          setPlayhead(initialPlayhead(next));
          setSpotlightKey(null);
          setHoverKey(null);
          return;
        }
        if (autoRef.current) {
          const fitted = autoFit(next).view;
          setView((current) => (sameView(current, fitted) ? current : fitted));
        }
        if (cachedPlayheadRef.current) {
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

  // The user moved the 视窗 by hand: 自动 is off.
  const moveView = useCallback((next: Viewport) => {
    setAuto(false);
    setView(next);
  }, []);

  const toggleSpotlight = useCallback((key: string) => setSpotlightKey((current) => (current === key ? null : key)), []);

  // Until the new read lands, the figures on screen answer another date or switch: they dim (after 300 ms) and
  // are busy. If a new date fails only the warning shows, so the header date never heads another day's figures;
  // if only the switch's read fails, the day stays under the warning so the switch can be turned back.
  const pending = shown !== null && shown.key !== requestKey;
  const failed = failedKey === requestKey;
  const day = pending && failed && shown.day.date !== requestDate ? null : (shown?.day ?? null);
  const stale = day !== null && pending;

  const showWholeDay = useCallback(() => {
    if (!day) return;
    setAuto(false);
    setView(fullDayView(day));
  }, [day]);

  const pickZoom = (id: ZoomId) => {
    if (!day) return;
    setAuto(id === "auto");
    setView(id === "auto" ? autoFit(day).view : presetView(id, playhead, day));
  };

  const palette = useMemo(() => (day ? (paletteProperties(day)[theme] as CSSProperties) : undefined), [day, theme]);
  const selected: ZoomId | null = day ? (auto ? "auto" : activePreset(view, day)) : null;

  return (
    <main
      className={`timeline-page${stale ? " is-stale" : ""}`}
      id="timeline-content"
      aria-busy={stale || undefined}
      style={palette}
    >
      {failed ? (
        <div className="warning" role="alert">
          无法读取时间轴
        </div>
      ) : null}
      {day ? (
        <>
          <TimelineHero day={day} durationFormat={durationFormat} />
          <TimelineDayPanel
            day={day}
            view={view}
            onViewChange={moveView}
            playhead={playhead}
            onPlayheadChange={movePlayhead}
            spotlightKey={spotlightKey}
            onSpotlight={toggleSpotlight}
            hoverKey={hoverKey}
            onHoverKey={setHoverKey}
            auto={auto}
            onWholeDay={showWholeDay}
            includeHidden={includeHidden}
            onIncludeHiddenChange={setIncludeHidden}
            durationFormat={durationFormat}
          />
          <TimelineLedger
            day={day}
            view={view}
            durationFormat={durationFormat}
            spotlightKey={spotlightKey}
            onSpotlightChange={setSpotlightKey}
            hoverKey={hoverKey}
            onHoverKey={setHoverKey}
          />
        </>
      ) : failed ? null : (
        <p role="status" className="empty-state">
          正在读取时间轴…
        </p>
      )}
      {headerSlot
        ? createPortal(<ZoomSelector selected={selected} disabled={day === null || isEmptyDay(day)} onSelect={pickZoom} />, headerSlot)
        : null}
    </main>
  );
}

/** 自动 / 24小时 / 6小时 / 1小时 / 10分钟; a hand-picked span that is none of them highlights none. */
function ZoomSelector({
  selected,
  disabled,
  onSelect,
}: {
  selected: ZoomId | null;
  disabled: boolean;
  onSelect: (id: ZoomId) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useSelectionGlide(ref, ".segmented-option.is-selected", selected);
  return (
    <div className="segmented" role="radiogroup" aria-label="缩放" ref={ref}>
      {ZOOM_KEYS.map((key) => (
        <button
          key={key.id}
          className={`segmented-option${key.id === selected ? " is-selected" : ""}`}
          type="button"
          role="radio"
          aria-checked={key.id === selected}
          disabled={disabled}
          onClick={() => onSelect(key.id)}
        >
          {key.label}
        </button>
      ))}
    </div>
  );
}
