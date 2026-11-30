import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { getTimelineSummary, TIMELINE_INVALID_DATE, type DurationFormat } from "../api";
import { motionReduced, useContentSwap, useSelectionGlide } from "../motion";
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
import {
  MORPH_DISSOLVE_MS,
  morphHold,
  phaseAt,
  revealProgress,
  type MorphDirection,
  type MorphPhase,
} from "../timeline/morph";
import { createHoverStore } from "../timeline/hoverStore";
import { paletteProperties } from "../timeline/palette";
import { CONTROL_SELECTOR, isSoftwareClick } from "../timeline/softwareClick";
import { startVisiblePolling } from "../visiblePolling";
import { TimelineDayPanel } from "./TimelineDayPanel";
import { TimelineHero } from "./TimelineHero";
import { usePaintedTheme } from "./TimelineLanes";
import { TimelineLedger } from "./TimelineLedger";
import { prepareMorph, TimelineMorph } from "./TimelineMorph";
import { REPLAY_REVEAL_MS, TimelineReplay, type ReplayReveal } from "./TimelineReplay";
import {
  clearMorphFlags,
  measureMorph,
  startDissolve,
  startPageFades,
  startThud,
  writeMorphFlags,
  type MorphGeometry,
} from "./replayShell";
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

/**
 * Which view the page shows: the main view (`track`: hero, 全天轨迹, 视窗台账), the replay page, or on the way from
 * one to the other, when both are mounted, stacked in `.tl-stack`, each laid out as it is alone.
 */
type Stage = "track" | "opening" | "replay" | "closing";

/** How many frames the page waits for both views to be laid out before it takes the plain dissolve instead. */
const MEASURE_TRIES = 40;
const directionOf = (stage: Stage): MorphDirection => (stage === "closing" ? "close" : "open");
/** The beats from which an opening's 回放 page is in charge of itself. */
const isRevealed = (phase: MorphPhase) => phase === "reveal" || phase === "done";

/** On the way nothing in a view takes input (one place for how React spells `inert`). */
const inertProps = (on: boolean): { inert?: "" } => (on ? { inert: "" } : {});

/**
 * Where the main view was when 回放 opened: how far the page was scrolled and how wide its scrollbar was. On the
 * way the main view is held exactly there (it lies over 回放, which never scrolls), and the page scrolls back there
 * when it returns. `noBand`: there was no 专注 band to draw the train from, so the way is a plain dissolve.
 */
interface Held {
  scrolled: number;
  gutter: number;
  noBand: boolean;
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
 * and the 聚光 stay through a refresh and the switch. The 这一刻 switch (the line on the track that follows the
 * pointer) is off on every visit and kept for the visit only, never stored.
 *
 * The hero's 回放 key swaps the main view for the replay page (TimelineReplay) and its 返回时间轴 swaps it back,
 * through the train (TimelineMorph; under 减少动画 a plain dissolve); the replay starts at the 这一刻 line while it
 * is on, else where a fresh page's playhead is (`initialPlayhead`: 此刻 today, the last record on a past day), and
 * leaves the playhead where the hand stopped. On the way both views are mounted, laid out as they are alone, and inert; the
 * page fades them on the train's clock and hands the keyboard over at the end. Esc, or the window changing size,
 * jumps to the end.
 *
 * The page owns the day palette: the `--tl-sw-<index>` custom properties for the painted theme, on its root, so the
 * hero, the band, the lanes and the ledger all read the same colours. It also owns the software hovered anywhere on
 * the page (a store, hoverStore.ts: a hover in the track frames it in the track, a hover on a ledger row frames
 * that row and the track), and the 聚光, which a click on a software (band, lanes, ledger) toggles, and a click on
 * anything that is neither a software nor a control, or Esc, ends.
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
  const [follow, setFollow] = useState(false);
  const [spotlightKey, setSpotlightKey] = useState<string | null>(null);
  /** The software under the pointer anywhere on the page: a store, not state, so a hover renders nothing. */
  const [hover] = useState(createHoverStore);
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
  const [stage, setStage] = useState<Stage>("track");
  const stageRef = useRef(stage);
  stageRef.current = stage;
  /** On the way: what the train is drawn from, once both views are measured. */
  const [geometry, setGeometry] = useState<MorphGeometry | null>(null);
  /** On the way under 减少动画: the views just dissolve. */
  const [plain, setPlain] = useState(false);
  /** Opening: the train has reached `reveal`, the 回放 page comes in. */
  const [arrived, setArrived] = useState(false);
  /** The preview's held frame (morphHold): this way never starts, ends or reacts. */
  const [frozen, setFrozen] = useState<number | null>(null);
  const frozenRef = useRef(frozen);
  frozenRef.current = frozen;
  const rootRef = useRef<HTMLElement>(null);
  const keysRef = useRef<HTMLDivElement>(null);
  const heldRef = useRef<Held>({ scrolled: 0, gutter: 0, noBand: false });
  /** The beat the running transition has reported; null before the first one. */
  const phaseRef = useRef<MorphPhase | null>(null);
  /** The pages' fades and the dial's thud of the running transition. */
  const fadesRef = useRef<Animation[]>([]);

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
          hover.set(null, "track");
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

  // ---- The way between the two views -------------------------------------------------------------------------

  // The train's wave textures are made while the browser is idle, a slice per idle period (each encoding waited
  // for), not on the first press of 回放.
  const hasDay = shown !== null;
  useEffect(() => {
    if (!hasDay || motionReduced() || typeof window.requestIdleCallback !== "function") return undefined;
    let idle = 0;
    let alive = true;
    const next = () => {
      idle = window.requestIdleCallback((deadline) => {
        const step = prepareMorph(() => deadline.timeRemaining());
        if (step === false) next();
        else if (step !== true) void step.then(() => alive && next());
      });
    };
    next();
    return () => {
      alive = false;
      window.cancelIdleCallback(idle);
    };
  }, [hasDay]);

  const transitStage = stage === "opening" || stage === "closing";

  /** The way is over: the destination view stays alone. */
  const finish = useCallback(() => {
    if (frozenRef.current !== null) return;
    setStage((now) => (now === "opening" ? "replay" : now === "closing" ? "track" : now));
    setGeometry(null);
  }, []);

  /** Sets off for the other view. */
  const begin = useCallback((next: "opening" | "closing") => {
    const direction = directionOf(next);
    const hold = morphHold.current;
    const root = rootRef.current;
    phaseRef.current = null;
    if (next === "opening") {
      heldRef.current = {
        scrolled: root?.scrollTop ?? 0,
        gutter: root ? Math.max(0, root.offsetWidth - root.clientWidth) : 0,
        noBand: !root?.querySelector(".tl-view-track .tl-track-band"),
      };
    }
    setPlain(motionReduced() || heldRef.current.noBand);
    setArrived(false);
    setGeometry(null);
    setFrozen(hold && hold.direction === direction ? Math.min(1, Math.max(0, hold.p)) : null);
    setStage(next);
  }, []);

  const openReplay = useCallback(() => {
    if (stageRef.current !== "track") return;
    begin("opening");
  }, [begin]);

  const closeReplay = useCallback(
    (t: number) => {
      if (stageRef.current !== "replay") return;
      cachedPlayheadRef.current = false;
      setPlayhead(t);
      begin("closing");
    },
    [begin],
  );

  const stopFades = useCallback(() => {
    for (const animation of fadesRef.current) animation.cancel();
    fadesRef.current = [];
  }, []);

  /** The pages' fades, on the train's clock; started with the first beat. */
  const startFades = useCallback(() => {
    const root = rootRef.current;
    if (!root || fadesRef.current.length > 0) return;
    fadesRef.current = startPageFades(root, keysRef.current, directionOf(stageRef.current), frozenRef.current);
  }, []);

  // On the way: the state attributes are there before the first beat, and gone (with the fades) in the very commit
  // that leaves the destination view alone.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!transitStage || !root) return undefined;
    if (root.scrollTop !== 0) root.scrollTop = 0;
    if (plain) return undefined;
    writeMorphFlags(root, directionOf(stageRef.current), null);
    return () => {
      stopFades();
      phaseRef.current = null;
      clearMorphFlags(root);
    };
  }, [transitStage, plain, stopFades]);

  // 减少动画: the two views dissolve into each other and that is all.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!transitStage || !plain || !root || !hasDay) return undefined;
    const made = startDissolve(root, keysRef.current, directionOf(stageRef.current));
    // Over when the dissolve has really played; a window that draws no frames ends it by the clock.
    made[0]?.finished.then(finish, () => undefined);
    const timer = window.setTimeout(finish, MORPH_DISSOLVE_MS + (made.length > 0 ? 600 : 0));
    return () => {
      window.clearTimeout(timer);
      for (const animation of made) animation.cancel();
    };
  }, [transitStage, plain, hasDay, finish]);

  // On the way: measure the band and the dial's ring as soon as both views are laid out.
  const measured = geometry !== null;
  useLayoutEffect(() => {
    if (!transitStage || plain || measured || !hasDay) return undefined;
    let alive = true;
    let frame = 0;
    let tries = 0;
    const attempt = () => {
      if (!alive) return;
      const found = rootRef.current ? measureMorph(rootRef.current) : null;
      if (found) setGeometry(found);
      else if ((tries += 1) < MEASURE_TRIES) frame = requestAnimationFrame(attempt);
      else setPlain(true);
    };
    queueMicrotask(attempt);
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
    };
  }, [transitStage, plain, measured, hasDay]);

  // A held frame: its beat, its fades and its thud, set once it is measured.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (frozen === null || !measured || !root) return undefined;
    const direction = directionOf(stageRef.current);
    phaseRef.current = phaseAt(frozen, direction);
    writeMorphFlags(root, direction, phaseRef.current);
    startFades();
    const thud = direction === "open" ? startThud(root, frozen) : null;
    return () => thud?.cancel();
  }, [frozen, measured, startFades]);

  // Esc, or the window changing size, jumps to the end.
  useEffect(() => {
    if (!transitStage || frozen !== null) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      finish();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", finish);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", finish);
    };
  }, [transitStage, frozen, finish]);

  const onPhase = useCallback(
    (phase: MorphPhase) => {
      const root = rootRef.current;
      const now = stageRef.current;
      if (!root || frozenRef.current !== null || phase === "done" || (now !== "opening" && now !== "closing")) return;
      phaseRef.current = phase;
      writeMorphFlags(root, directionOf(now), phase);
      startFades();
      if (now === "opening" && phase === "reveal") {
        setArrived(true);
        const thud = startThud(root, null);
        if (thud) fadesRef.current.push(thud);
      }
    },
    [startFades],
  );

  // Back on the main view: the page scrolls to where it was when 回放 opened, before it is painted.
  const settledRef = useRef<Stage>(stage);
  useLayoutEffect(() => {
    const from = settledRef.current;
    settledRef.current = stage;
    const root = rootRef.current;
    if (root && stage === "track" && from === "closing" && heldRef.current.scrolled > 0) root.scrollTop = heldRef.current.scrolled;
  }, [stage]);

  // Arrived: the keyboard goes to the view now shown (the replay's root, or back to the 回放 key).
  const arrivedRef = useRef<Stage>(stage);
  useEffect(() => {
    const root = rootRef.current;
    const from = arrivedRef.current;
    arrivedRef.current = stage;
    if (stage === "replay") root?.querySelector<HTMLElement>(".tl-replay")?.focus({ preventScroll: true });
    else if (stage === "track" && from === "closing") root?.querySelector<HTMLElement>(".tl-key")?.focus({ preventScroll: true });
  }, [stage]);

  const toggleSpotlight = useCallback((key: string) => setSpotlightKey((current) => (current === key ? null : key)), []);

  // While a spotlight is on, a plain click anywhere that is not on a software item nor on a control ends it. The
  // items mark their own clicks (softwareClick.ts), and this hears the click after them, on the document; the click
  // that ends a drag never gets here (the track swallows it). Esc ends it too (TimelineLedger).
  const spotlit = spotlightKey !== null;
  useEffect(() => {
    if (!spotlit) return undefined;
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || isSoftwareClick(event)) return;
      if (event.target instanceof Element && event.target.closest(CONTROL_SELECTOR)) return;
      setSpotlightKey(null);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [spotlit]);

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
    // Around the 这一刻 line; with it off, around where a fresh page's playhead is (as 回放 and the + / − keys).
    setView(id === "auto" ? autoFit(day).view : presetView(id, follow ? playhead : initialPlayhead(day), day));
  };

  const palette = useMemo(() => (day ? (paletteProperties(day)[theme] as CSSProperties) : undefined), [day, theme]);
  /** Where 回放 opens: the line while 这一刻 is on, else a fresh page's playhead. */
  const replayFrom = day ? (follow ? playhead : initialPlayhead(day)) : 0;
  const selected: ZoomId | null = day ? (auto ? "auto" : activePreset(view, day)) : null;

  // Without a day there is nothing to replay.
  const shownStage: Stage = day ? stage : "track";
  const showTrack = shownStage !== "replay";
  const showReplay = shownStage !== "track";
  const transit = shownStage === "opening" || shownStage === "closing";
  /** On the way nothing on the page takes input. */
  const still = inertProps(transit);
  // The 回放 page's entrance: held back while the train travels, let go at `reveal`. A plain dissolve brings the
  // page in as a whole, with no entrance of its own.
  const replayIn =
    shownStage !== "opening" || plain || (frozen !== null ? isRevealed(phaseAt(frozen, "open")) : arrived);
  const replayReveal: ReplayReveal = plain ? "shown" : replayIn ? "in" : "hidden";
  const replayAt =
    frozen === null || !replayIn ? null : shownStage === "closing" ? 1 : revealProgress(frozen, REPLAY_REVEAL_MS);
  // On the way the main view keeps its place and its width: scrolled as it was, its scrollbar's room kept.
  const held = heldRef.current;
  const trackHold: CSSProperties | undefined =
    transit && (held.scrolled > 0 || held.gutter > 0) ? { top: -held.scrolled, right: held.gutter } : undefined;

  return (
    <main
      ref={rootRef}
      className={`timeline-page${stale ? " is-stale" : ""}${showReplay ? " is-replay" : ""}`}
      id="timeline-content"
      aria-busy={stale || undefined}
      data-stage={shownStage}
      style={palette}
    >
      {failed ? (
        <div className="warning" role="alert">
          无法读取时间轴
        </div>
      ) : null}
      {day ? (
        <div className="tl-stack">
          {showTrack ? (
            <div
              key="track"
              className="tl-view tl-view-track"
              style={trackHold}
              {...still}
            >
              <TimelineHero day={day} durationFormat={durationFormat} onOpenReplay={openReplay} />
              <TimelineDayPanel
                day={day}
                view={view}
                onViewChange={moveView}
                playhead={playhead}
                onPlayheadChange={movePlayhead}
                follow={follow}
                onFollowChange={setFollow}
                spotlightKey={spotlightKey}
                onSpotlight={toggleSpotlight}
                hover={hover}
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
                hover={hover}
              />
            </div>
          ) : null}
          {showReplay ? (
            <div key="replay" className="tl-view tl-view-replay" {...still}>
              <TimelineReplay
                day={day}
                durationFormat={durationFormat}
                initialT={replayFrom}
                onClose={closeReplay}
                reveal={replayReveal}
                revealAt={replayAt}
              />
            </div>
          ) : null}
        </div>
      ) : failed ? null : (
        <p role="status" className="empty-state">
          正在读取时间轴…
        </p>
      )}
      {day && transit && !plain && geometry ? (
        <TimelineMorph
          day={day}
          direction={directionOf(shownStage)}
          t={shownStage === "closing" ? playhead : replayFrom}
          band={geometry.band}
          view={view}
          ring={geometry.ring}
          frozen={frozen ?? undefined}
          onPhase={onPhase}
          onDone={finish}
        />
      ) : null}
      {/* On the replay page the zoom keys keep their place, unseen, so the header keeps its height. */}
      {headerSlot
        ? createPortal(
            <div
              ref={keysRef}
              className="tl-zoom-keys"
              data-off={shownStage === "replay" || shownStage === "closing" ? "" : undefined}
              {...inertProps(shownStage !== "track")}
            >
              <ZoomSelector selected={selected} disabled={day === null || isEmptyDay(day)} onSelect={pickZoom} />
            </div>,
            headerSlot,
          )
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
