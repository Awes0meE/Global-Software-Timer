import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import type { DurationFormat } from "../api";
import { formatDurationZh } from "../i18n";
import { MOTION_EASE, MOTION_EASE_IN, motionReduced, motionScale } from "../motion";
import type { Viewport } from "../timeline/geometry";
import {
  clockLabel,
  isEmptyDay,
  ledgerForWindow,
  type LedgerRow,
  longestActiveBlocks,
  softwareName,
  switchSummary,
  windowRangeLabel,
  type TimelineDay,
} from "../timeline/model";
import { colorProperty } from "../timeline/palette";
import { useFrameView } from "../timeline/useFrameView";
import { SoftwareIcon } from "./SoftwareIcon";
import "./TimelinePanels.css";

export interface TimelineLedgerProps {
  /** The parsed day (`parseTimeline`). Renders nothing for a day without any record (`isEmptyDay`). */
  day: TimelineDay;
  /** The track's visible window; the ledger and its summary lines follow it, recounted at most once a frame. */
  view: Viewport;
  durationFormat?: DurationFormat;
  /**
   * 聚光, controlled: the software kept as drawn on the track and in the dock. The page must clear it itself
   * when it changes the date (the ledger may be unmounted while the new day loads); the ledger also asks for
   * null when it sees another `day.date`, and when the key is not software of the day (包含隐藏软件 turned off
   * while a hidden app was spotlit).
   */
  spotlightKey: string | null;
  /** A row's click (its key, or null on the spotlit row), Esc anywhere on the page, and the cases above. */
  onSpotlightChange: (key: string | null) => void;
  /** The software hovered anywhere on the page (band, lanes, ledger): its row lifts. */
  hoverKey?: string | null;
  /** The pointer came onto a row (its key) or left it (null). */
  onHoverKey?: (key: string | null) => void;
}

const BEFORE_COLLECTION_HINT = "这一天还没窗口记录，运行含后台运行";

/** How many rows the closed table shows. */
const TOP = 5;
/** Opening, as the lanes: the new rows cascade in over at most this long, ms, one at most this far after the one above. */
const CASCADE_MS = 240;
const CASCADE_STEP_MS = 26;
const ROW_IN_MS = 200;
const GROW_MS = 320;
const SHUT_MS = 170;
/** Closing: the rows that go fade over this share of it. */
const LEAVE_SHARE = 0.5;
/** 减少动画: the new rows just dissolve. */
const DISSOLVE_MS = 120;

/**
 * The rows the closed table shows: the first five, or, when the spotlit software ranks lower, the first four and
 * its row (the lanes' rule, so a spotlight is never hidden).
 */
function topRows(rows: LedgerRow[], spot: string | null): LedgerRow[] {
  if (rows.length <= TOP) return rows;
  const top = rows.slice(0, TOP);
  const spotRow = spot === null || top.some((row) => row.key === spot) ? undefined : rows.find((row) => row.key === spot);
  return spotRow ? [...rows.slice(0, TOP - 1), spotRow] : top;
}

/** The box the page scrolls in: the nearest ancestor that scrolls up and down, else the document's. */
function scrollerOf(node: Element): Element | null {
  for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    if (/^(auto|scroll|overlay)$/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return document.scrollingElement;
}

/**
 * How far `scroller` will move back by itself once the page is `shorter` px shorter: it is scrolled further than
 * the shorter page allows (the usual case for 「收起」, which sits at the very bottom when the table is open).
 */
function scrollBack(scroller: Element, shorter: number): number {
  const { scrollTop, scrollHeight, clientHeight } = scroller;
  return Math.min(shorter, Math.max(0, scrollTop - Math.max(0, scrollHeight - shorter - clientHeight)));
}

/** A CSS `cubic-bezier(...)` as a function of time 0..1, for motion driven frame by frame. */
function bezierOf(easing: string): (t: number) => number {
  const [x1, y1, x2, y2] = (easing.match(/-?[\d.]+/g) ?? ["0", "0", "1", "1"]).map(Number);
  const at = (p1: number, p2: number, s: number) => 3 * (1 - s) * (1 - s) * s * p1 + 3 * (1 - s) * s * s * p2 + s * s * s;
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let low = 0;
    let high = 1;
    for (let step = 0; step < 24; step += 1) {
      const mid = (low + high) / 2;
      if (at(x1, x2, mid) < t) low = mid;
      else high = mid;
    }
    return at(y1, y2, (low + high) / 2);
  };
}
const easeIn = bezierOf(MOTION_EASE_IN);

/** What follows the table and moves with the panel's edge: the key and the lines in the panel, anything after it. */
function followers(panel: HTMLElement): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (let node = panel.querySelector(".tl-ledger-table")?.nextElementSibling; node; node = node.nextElementSibling) found.push(node as HTMLElement);
  for (let node = panel.nextElementSibling; node; node = node.nextElementSibling) found.push(node as HTMLElement);
  return found;
}

/** The frame-by-frame part of a closing (`glide`). */
interface Glide {
  done: Promise<void>;
  stop: () => void;
}

const Chevron = () => (
  <svg className="tl-ledger-chevron" viewBox="0 0 12 12" width="11" height="11" aria-hidden="true" focusable="false">
    <path d="M2.6 4.4 6 7.8l3.4-3.4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/**
 * 视窗台账: a table of the software in the view (软件 / 专注 / 其中活跃 / 窗口 / 切换进入; before per-segment
 * collection 软件 / 运行), the view's range in the title, and under it the 切换 and 最长一段连续专注 lines. A
 * row's click spotlights its software. Each row has a bar in its software's colour (the page's palette): its
 * 专注 against the row with the most, the 其中活跃 part solid (before collection: 运行, all solid).
 *
 * The table shows the first five rows (`topRows`); 「展开其他 N 个」 under them opens every row and reads 「收起」.
 * The open state is for the visit only, not stored: another 视窗 keeps it, another date starts closed. Opening
 * lets the new rows cascade in while the panel grows; closing is quicker, and when the page is scrolled further
 * than the shorter page allows, it scrolls back over the closing instead of jumping after it. Rows move by
 * transform and opacity, the panel's edge by clip-path, as the lanes (scaled by 动画速度); with 减少动画 the new
 * rows just dissolve and closing is at once. A key that goes while it has the focus hands it to the last row.
 */
export function TimelineLedger({
  day,
  view,
  durationFormat = "decimal_hours",
  spotlightKey,
  onSpotlightChange,
  hoverKey = null,
  onHoverKey,
}: TimelineLedgerProps) {
  const { start: a, end: b } = useFrameView(view, day);
  const ledger = useMemo(() => ledgerForWindow(day, a, b), [day, a, b]);
  const switches = useMemo(() => switchSummary(day, a, b), [day, a, b]);
  const blocks = useMemo(() => longestActiveBlocks(day, a, b), [day, a, b]);
  const duration = (seconds: number) => formatDurationZh(seconds, durationFormat);

  // Open or closed, for the date it was set on: a new date starts closed, and so does coming back to this one.
  const [fold, setFold] = useState({ open: false, date: day.date });
  if (fold.date !== day.date) setFold({ open: false, date: day.date });
  const open = fold.open && fold.date === day.date;

  const change = useRef(onSpotlightChange);
  change.current = onSpotlightChange;
  const spotlit = spotlightKey !== null;

  // Esc anywhere cancels the spotlight, unless something open on the page (a popover, the calendar) took it.
  // On window, after the document's own listeners have had their say.
  useEffect(() => {
    if (!spotlit) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) change.current(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [spotlit]);

  // Another date cancels it, and so does a day without that software; a refresh of the same date keeps it.
  const shownDate = useRef(day.date);
  useEffect(() => {
    const dateChanged = shownDate.current !== day.date;
    shownDate.current = day.date;
    if (spotlightKey !== null && (dateChanged || !day.software.has(spotlightKey))) change.current(null);
  }, [day, spotlightKey]);

  // ---- opening and closing
  const panelRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  /** Set right before an opening: the panel's height and where each row was. */
  const opening = useRef<{ height: number; tops: Map<string, number> } | null>(null);
  const busy = useRef(false);
  /** A closing under way: its animations, its frame-by-frame part, and its fallback timer. */
  const closing = useRef<{ made: Animation[]; glide: Glide | null; timer: number } | null>(null);
  // Leaving mid-closing (an empty day, another page): nothing is left held.
  useEffect(
    () => () => {
      const running = closing.current;
      closing.current = null;
      busy.current = false;
      if (!running) return;
      window.clearTimeout(running.timer);
      running.glide?.stop();
      for (const animation of running.made) animation.cancel();
    },
    [],
  );

  const rowNodes = () => Array.from(bodyRef.current?.rows ?? []);
  const keyOf = (node: HTMLTableRowElement) => node.dataset.key ?? "";

  const edgeAt = (panel: HTMLElement) => {
    const radius = getComputedStyle(panel).borderTopLeftRadius || "16px";
    return (inset: number) => `inset(0 0 ${inset}px 0 round ${radius})`;
  };

  /**
   * The panel's edge and what follows the table, moved as if the panel were `from`..`to` px shorter than it is laid
   * out (the lanes' slide: the edge is a clip-path, the rest transforms).
   */
  const slide = (from: number, to: number, duration: number, easing: string, hold: boolean): Animation[] => {
    const panel = panelRef.current;
    if (!panel) return [];
    const edge = edgeAt(panel);
    const options: KeyframeAnimationOptions = { duration, easing, fill: hold ? "forwards" : "none" };
    const made = [panel.animate([{ clipPath: edge(from) }, { clipPath: edge(to) }], options)];
    for (const node of followers(panel)) made.push(node.animate([{ transform: `translateY(${-from}px)` }, { transform: `translateY(${-to}px)` }], options));
    return made;
  };

  /**
   * Closing when the page is scrolled further than the shorter page allows: the page scrolls back by `lift` over
   * the closing, while the edge and what follows the table slide up by `delta`, so the last frame is the layout
   * the shorter table gets. Frame by frame on one clock, so the scrolling and the slide never drift apart; nothing
   * above the ledger is moved but by the page's own scrolling, so the sticky heads up there stay right.
   */
  const glide = (panel: HTMLElement, scroller: Element, delta: number, lift: number, duration: number): Glide => {
    const edge = edgeAt(panel);
    const movers = followers(panel);
    const from = scroller.scrollTop;
    let frame = 0;
    let first: number | null = null;
    let finish = () => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const tick = (now: number) => {
      first ??= now;
      const t = Math.min(1, (now - first) / duration);
      const e = easeIn(t);
      panel.style.clipPath = edge(delta * e);
      for (const node of movers) node.style.transform = `translateY(${-delta * e}px)`;
      scroller.scrollTop = from - lift * e;
      if (t < 1) frame = requestAnimationFrame(tick);
      else finish();
    };
    frame = requestAnimationFrame(tick);
    return {
      done,
      stop: () => {
        cancelAnimationFrame(frame);
        panel.style.clipPath = "";
        for (const node of movers) node.style.transform = "";
      },
    };
  };

  const openUp = () => {
    if (busy.current) return;
    const panel = panelRef.current;
    if (panel && typeof panel.animate === "function") {
      opening.current = {
        height: panel.getBoundingClientRect().height,
        tops: new Map(rowNodes().map((node) => [keyOf(node), node.getBoundingClientRect().top])),
      };
    }
    setFold({ open: true, date: day.date });
  };

  useLayoutEffect(() => {
    const start = opening.current;
    opening.current = null;
    const panel = panelRef.current;
    if (!start || !panel || !open) return;
    const nodes = rowNodes();
    const fresh = nodes.filter((node) => !start.tops.has(keyOf(node)));
    if (motionReduced()) {
      for (const node of fresh) node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: DISSOLVE_MS });
      return;
    }
    const pace = motionScale();
    const step = Math.min(CASCADE_STEP_MS, CASCADE_MS / Math.max(1, fresh.length)) * pace;
    let index = 0;
    for (const node of nodes) {
      const was = start.tops.get(keyOf(node));
      if (was === undefined) {
        node.animate(
          [
            { opacity: 0, transform: "translateY(-5px)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: ROW_IN_MS * pace, delay: index * step, easing: MOTION_EASE, fill: "backwards" },
        );
        index += 1;
        continue;
      }
      // A row that was swapped in moves down to its own place.
      const dy = was - node.getBoundingClientRect().top;
      if (Math.abs(dy) >= 0.5) node.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: GROW_MS * pace, easing: MOTION_EASE });
    }
    const delta = panel.getBoundingClientRect().height - start.height;
    if (delta > 0) slide(delta, 0, GROW_MS * pace, MOTION_EASE, false);
  }, [open]);

  const shut = () => {
    const panel = panelRef.current;
    if (busy.current) return;
    const close = () => setFold({ open: false, date: day.date });
    if (!panel || typeof panel.animate !== "function" || motionReduced()) {
      close();
      return;
    }
    const nodes = rowNodes();
    const kept = new Set(topRows(ledger.rows, spotlightKey).map((row) => row.key));
    const keptCount = nodes.filter((node) => kept.has(keyOf(node))).length;
    const delta =
      nodes.length > keptCount && keptCount > 0
        ? nodes[nodes.length - 1].getBoundingClientRect().bottom - nodes[keptCount - 1].getBoundingClientRect().bottom
        : 0;
    if (delta <= 0) {
      close();
      return;
    }
    busy.current = true;
    const duration = SHUT_MS * motionScale();
    const scroller = scrollerOf(panel);
    const lift = scroller ? scrollBack(scroller, delta) : 0;
    const glided = scroller && lift > 0 ? glide(panel, scroller, delta, lift, duration) : null;
    const made = glided ? [] : slide(0, delta, duration, MOTION_EASE_IN, true);
    const leaving = nodes.filter((node) => !kept.has(keyOf(node)));
    let place = 0;
    for (const node of nodes) {
      if (!kept.has(keyOf(node))) {
        // Gone before the key and the lines below pass over it, and no longer a row to click or hover.
        node.setAttribute("inert", "");
        made.push(node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: duration * LEAVE_SHARE, easing: "linear", fill: "forwards" }));
        continue;
      }
      // A spotlit row swapped back in moves up to the place it will have.
      const dy = nodes[place].getBoundingClientRect().top - node.getBoundingClientRect().top;
      place += 1;
      if (Math.abs(dy) >= 0.5) {
        made.push(node.animate([{ transform: "none" }, { transform: `translateY(${dy}px)` }], { duration, easing: MOTION_EASE_IN, fill: "forwards" }));
      }
    }
    const running = { made, glide: glided, timer: 0 };
    const end = () => {
      // Done already, or the ledger is gone (the unmount cancelled everything).
      if (closing.current !== running) return;
      closing.current = null;
      window.clearTimeout(running.timer);
      // The shorter table is laid out in the very frame the animations let go.
      flushSync(close);
      glided?.stop();
      for (const animation of made) animation.cancel();
      // A row the closed table still shows (the 视窗 moved meanwhile) takes input again.
      for (const node of leaving) node.removeAttribute("inert");
      busy.current = false;
    };
    closing.current = running;
    // A window that draws no frames ends it by the clock.
    running.timer = window.setTimeout(end, duration + 400);
    void Promise.all([...made.map((animation) => animation.finished), glided?.done]).then(end, end);
  };

  // The key goes when the 视窗 holds five rows or fewer (the open state stays, as for any other 视窗). If it had
  // the focus, the focus moves to the last row instead of falling to the page. React lets go of the ref while the
  // key is still in the document, so the focus can still be seen there.
  const keyNode = useRef<HTMLButtonElement | null>(null);
  const refocus = useRef(false);
  const keyRef = useCallback((node: HTMLButtonElement | null) => {
    if (!node && keyNode.current !== null && document.activeElement === keyNode.current) refocus.current = true;
    keyNode.current = node;
  }, []);
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    if (keyNode.current) return;
    const rows = bodyRef.current?.rows;
    rows?.[rows.length - 1]?.querySelector("button")?.focus();
  });

  if (isEmptyDay(day)) return null;

  const runOnly = ledger.columns === "run_only";
  const range = windowRangeLabel(day, a, b);
  const columns = runOnly ? ["软件", "运行"] : ["软件", "专注", "其中活跃", "窗口", "切换进入"];
  const barOf = (row: LedgerRow) => (runOnly ? row.runSeconds : row.focusSeconds);
  // Bars are scaled to the software with the most.
  const most = Math.max(1, ...ledger.rows.map(barOf));
  // The other rows step back only while the spotlit software has a row in the 视窗.
  const spotInView = spotlightKey !== null && ledger.rows.some((row) => row.key === spotlightKey);
  const shownRows = open ? ledger.rows : topRows(ledger.rows, spotlightKey);
  const foldable = ledger.rows.length > TOP;

  return (
    <section ref={panelRef} className={`panel tl-ledger${spotInView ? " has-spot" : ""}`} aria-labelledby="tl-ledger-title">
      <header className="panel-head">
        <h2 id="tl-ledger-title">视窗台账</h2>
        <span className="panel-count">{ledger.note ? `${range} · ${ledger.note}` : range}</span>
      </header>
      <table className={`tl-ledger-table${runOnly ? " is-run-only" : ""}`}>
        <thead>
          <tr>
            {columns.map((label, index) => (
              <Fragment key={label}>
                <th scope="col" title={runOnly && label === "运行" ? BEFORE_COLLECTION_HINT : undefined}>
                  {label}
                </th>
                {index === 0 && <th className="tl-ledger-bar" aria-hidden="true" />}
              </Fragment>
            ))}
          </tr>
        </thead>
        <tbody id="tl-ledger-rows" ref={bodyRef}>
          {shownRows.map((row) => {
            const pressed = row.key === spotlightKey;
            const color = colorProperty(day, row.key);
            const tint = { "--c": color ? `var(${color}, var(--tl-ledger-neutral))` : "var(--tl-ledger-neutral)" } as CSSProperties;
            const share = barOf(row) / most;
            const solid = runOnly || row.focusSeconds <= 0 ? 1 : row.activeSeconds / row.focusSeconds;
            const state = pressed ? "is-spotlit" : spotInView ? "is-dim" : "";
            const classes = `${state}${hoverKey === row.key ? " is-hover" : ""}`.trim();
            return (
              <tr
                key={row.key}
                data-key={row.key}
                className={classes || undefined}
                style={tint}
                onClick={() => onSpotlightChange(pressed ? null : row.key)}
                onPointerEnter={onHoverKey ? () => onHoverKey(row.key) : undefined}
                onPointerLeave={onHoverKey ? () => onHoverKey(null) : undefined}
              >
                <td>
                  <span className="tl-ledger-name">
                    <SoftwareIcon app={{ display_name: row.name, icon_url: row.iconUrl }} size="sm" />
                    <button type="button" aria-pressed={pressed}>
                      {row.name}
                    </button>
                  </span>
                </td>
                <td className="tl-ledger-bar" aria-hidden="true">
                  <span className="tl-ledger-track">
                    {share > 0 ? (
                      <i style={{ width: `${(share * 100).toFixed(2)}%` }}>
                        <u style={{ width: `${(solid * 100).toFixed(2)}%` }} />
                      </i>
                    ) : null}
                  </span>
                </td>
                {runOnly ? (
                  <td className="num is-strong">{duration(row.runSeconds)}</td>
                ) : (
                  <>
                    <td className="num is-strong">{duration(row.focusSeconds)}</td>
                    <td className="num">{duration(row.activeSeconds)}</td>
                    <td className="num">{duration(row.windowSeconds)}</td>
                    <td className="num">{row.switchIns} 次</td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {foldable && (
        <button
          ref={keyRef}
          type="button"
          className={`tl-ledger-key${open ? " is-open" : ""}`}
          aria-expanded={open}
          aria-controls="tl-ledger-rows"
          onClick={open ? shut : openUp}
        >
          <Chevron />
          {open ? (
            <span>收起</span>
          ) : (
            <span>
              展开其他 <span className="num">{ledger.rows.length - shownRows.length}</span> 个
            </span>
          )}
        </button>
      )}
      {ledger.rows.length === 0 && (
        <div className="empty-state tl-ledger-empty">
          <strong>这段时间没有软件记录</strong>
        </div>
      )}
      {switches && (
        <div className="tl-ledger-foot">
          <p>
            切换 <span className="num">{switches.count}</span> 次
            {switches.pairs.length > 0 && " · 最常见："}
            {switches.pairs.map((pair, index) => (
              <Fragment key={pair.keys.join("\u0000")}>
                {index > 0 && "、"}
                {softwareName(day, pair.keys[0])} ⇄ {softwareName(day, pair.keys[1])}{" "}
                <span className="num">{pair.count}</span> 次
              </Fragment>
            ))}
          </p>
          {blocks && blocks.length > 0 && (
            <p>
              最长一段连续专注：
              {blocks.map((block, index) => (
                <Fragment key={`${block.key}@${block.start}`}>
                  {index > 0 && " · "}
                  {softwareName(day, block.key)}{" "}
                  <span className="num">
                    {clockLabel(day, block.start)}–{clockLabel(day, block.end)}
                  </span>
                  ，<span className="num">{duration(block.seconds)}</span>
                </Fragment>
              ))}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
