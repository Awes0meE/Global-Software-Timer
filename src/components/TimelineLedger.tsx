import { Fragment, useEffect, useMemo, useRef, type CSSProperties } from "react";
import type { DurationFormat } from "../api";
import { formatDurationZh } from "../i18n";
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

/**
 * 视窗台账: a table of the software in the view (软件 / 专注 / 其中活跃 / 窗口 / 切换进入; before per-segment
 * collection 软件 / 运行), the view's range in the title, and under it the 切换 and 最长一段连续专注 lines. A
 * row's click spotlights its software. Each row has a bar in its software's colour (the page's palette): its
 * 专注 against the row with the most, the 其中活跃 part solid (before collection: 运行, all solid).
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

  if (isEmptyDay(day)) return null;

  const runOnly = ledger.columns === "run_only";
  const range = windowRangeLabel(day, a, b);
  const columns = runOnly ? ["软件", "运行"] : ["软件", "专注", "其中活跃", "窗口", "切换进入"];
  const barOf = (row: LedgerRow) => (runOnly ? row.runSeconds : row.focusSeconds);
  // Bars are scaled to the software with the most.
  const most = Math.max(1, ...ledger.rows.map(barOf));
  // The other rows step back only while the spotlit software has a row in the 视窗.
  const spotInView = spotlightKey !== null && ledger.rows.some((row) => row.key === spotlightKey);

  return (
    <section className="panel tl-ledger" aria-labelledby="tl-ledger-title">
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
        <tbody>
          {ledger.rows.map((row) => {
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
