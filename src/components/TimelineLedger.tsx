import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { DurationFormat } from "../api";
import { formatClock, formatDurationZh } from "../i18n";
import type { Viewport } from "../timeline/geometry";
import {
  isEmptyDay,
  ledgerForWindow,
  longestActiveBlocks,
  switchSummary,
  windowRangeLabel,
  type TimelineDay,
} from "../timeline/model";
import { SoftwareIcon } from "./SoftwareIcon";
import "./TimelinePanels.css";

export interface TimelineLedgerProps {
  /** The parsed day (`parseTimeline`). Renders nothing for a day without any record (`isEmptyDay`). */
  day: TimelineDay;
  /** The track's visible window; the ledger and its summary lines follow it, recounted at most once a frame. */
  view: Viewport;
  durationFormat?: DurationFormat;
  /** 聚光, controlled: the software kept as drawn on the track and in the dock. */
  spotlightKey: string | null;
  /**
   * A row's click (the key, or null on the spotlit row), Esc anywhere on the page and a change of date (a new
   * `day.date`) ask for a change; the page applies it.
   */
  onSpotlightChange: (key: string | null) => void;
}

/**
 * The view at most once a frame: the first value at once, then during a wheel or drag the latest value on the
 * next animation frame, so the ledger is recounted at most once per frame (spec 视窗台账 重算).
 */
export function useFrameView(view: Viewport): Viewport {
  const [shown, setShown] = useState(view);
  const latest = useRef(view);
  latest.current = view;
  const frame = useRef(0);
  useEffect(() => {
    if (frame.current !== 0) return;
    if (shown.start === view.start && shown.end === view.end) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      setShown(latest.current);
    });
  });
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  return shown;
}

const BEFORE_COLLECTION_HINT = "这一天还没窗口记录，运行含后台运行";

/** `HH:MM`, and 24:00 at the day's end. */
const clockAt = (day: TimelineDay, t: number) => (t >= day.dayEnd ? "24:00" : formatClock(t, false));
const nameOf = (day: TimelineDay, key: string) => day.software.get(key)?.name ?? key;

/**
 * 视窗台账: a table of the software in the view (软件 / 专注 / 其中活跃 / 窗口 / 切换进入; before per-segment
 * collection 软件 / 运行), the view's range in the title, and under it the 切换 and 最长一段连续专注 lines. A
 * row's click spotlights its software.
 */
export function TimelineLedger({
  day,
  view,
  durationFormat = "decimal_hours",
  spotlightKey,
  onSpotlightChange,
}: TimelineLedgerProps) {
  const { start: a, end: b } = useFrameView(view);
  const ledger = useMemo(() => ledgerForWindow(day, a, b), [day, a, b]);
  const switches = useMemo(() => switchSummary(day, a, b), [day, a, b]);
  const blocks = useMemo(() => longestActiveBlocks(day, a, b), [day, a, b]);
  const duration = (seconds: number) => formatDurationZh(seconds, durationFormat);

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

  // Another date cancels it; a refresh of the same date keeps it.
  const shownDate = useRef(day.date);
  useEffect(() => {
    if (shownDate.current === day.date) return;
    shownDate.current = day.date;
    if (spotlit) change.current(null);
  }, [day.date, spotlit]);

  if (isEmptyDay(day)) return null;

  const runOnly = ledger.columns === "run_only";
  const range = windowRangeLabel(day, a, b);
  const columns = runOnly ? ["软件", "运行"] : ["软件", "专注", "其中活跃", "窗口", "切换进入"];

  return (
    <section className="panel tl-ledger" aria-labelledby="tl-ledger-title">
      <header className="panel-head">
        <h2 id="tl-ledger-title">视窗台账</h2>
        <span className="panel-count">{ledger.note ? `${range} · ${ledger.note}` : range}</span>
      </header>
      <table className={`tl-ledger-table${runOnly ? " is-run-only" : ""}`}>
        <thead>
          <tr>
            {columns.map((label) => (
              <th key={label} scope="col" title={runOnly && label === "运行" ? BEFORE_COLLECTION_HINT : undefined}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ledger.rows.map((row) => {
            const pressed = row.key === spotlightKey;
            const color = day.colors.get(row.key);
            const swatch = { "--tl-swatch": `var(${color ?? "--faint"})` } as CSSProperties;
            return (
              <tr
                key={row.key}
                className={pressed ? "is-spotlit" : undefined}
                onClick={() => onSpotlightChange(pressed ? null : row.key)}
              >
                <td>
                  <span className="tl-ledger-name" style={swatch}>
                    <i className="tl-swatch" aria-hidden="true" />
                    <SoftwareIcon app={{ display_name: row.name, icon_url: row.iconUrl }} size="sm" />
                    <button type="button" aria-pressed={pressed}>
                      {row.name}
                    </button>
                  </span>
                </td>
                {runOnly ? (
                  <td className="num">{duration(row.runSeconds)}</td>
                ) : (
                  <>
                    <td className="num">{duration(row.focusSeconds)}</td>
                    <td className="num tl-ledger-dim">{duration(row.activeSeconds)}</td>
                    <td className="num tl-ledger-dim">{duration(row.windowSeconds)}</td>
                    <td className="num tl-ledger-dim">{row.switchIns} 次</td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {ledger.rows.length === 0 && (
        <div className="empty-state tl-ledger-empty">
          <strong>这段时间没有软件记录</strong>
        </div>
      )}
      {switches && (
        <div className="tl-ledger-foot num">
          <p>
            {`切换 ${switches.count} 次`}
            {switches.pairs.length > 0 &&
              ` · 最常见：${switches.pairs
                .map((pair) => `${nameOf(day, pair.keys[0])} ⇄ ${nameOf(day, pair.keys[1])} ${pair.count} 次`)
                .join("、")}`}
          </p>
          {blocks && blocks.length > 0 && (
            <p>
              {`最长一段连续专注：${blocks
                .map(
                  (block) =>
                    `${nameOf(day, block.key)} ${clockAt(day, block.start)}–${clockAt(day, block.end)}，${duration(block.seconds)}`,
                )
                .join(" · ")}`}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
