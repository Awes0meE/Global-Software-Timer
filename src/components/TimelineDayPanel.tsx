import { useMemo } from "react";
import type { DurationFormat } from "../api";
import { formatDurationZh } from "../i18n";
import type { Viewport } from "../timeline/geometry";
import { isEmptyDay, windowSummary, type TimelineDay } from "../timeline/model";
import { useFrameView } from "../timeline/useFrameView";
import { HelpPopover } from "./ActiveTimeHelpPopover";
import { TimelineDock } from "./TimelineDock";
import { TimelineTrack } from "./TimelineTrack";
import "./TimelinePanels.css";

export interface TimelineDayPanelProps {
  /** The parsed day (`parseTimeline`); null until the first read lands. */
  day: TimelineDay | null;
  /** The last read failed: a warning above the panel, which keeps the last day read. */
  readFailed?: boolean;
  /** Controlled, as on `TimelineTrack` (apply every `onViewChange` synchronously). */
  view: Viewport;
  onViewChange: (view: Viewport) => void;
  /** Epoch ms, controlled. */
  playhead: number;
  onPlayheadChange: (t: number) => void;
  /** 聚光 (the ledger's), for the track and the dock; a key that is not software of the day counts as none. */
  spotlightKey?: string | null;
  /** 包含隐藏软件, controlled: the page reads the day again with the new value. */
  includeHidden: boolean;
  onIncludeHiddenChange: (includeHidden: boolean) => void;
  durationFormat?: DurationFormat;
}

/**
 * 全天轨迹: the panel head (title, ? popover, the view's 专注 · 其中活跃 · 挂机 · 切换, the 包含隐藏软件 switch),
 * then the track with the 「这一刻」 dock, or 这一天没有记录. The read-failure warning sits above it.
 */
export function TimelineDayPanel({
  day,
  readFailed = false,
  view,
  onViewChange,
  playhead,
  onPlayheadChange,
  spotlightKey = null,
  includeHidden,
  onIncludeHiddenChange,
  durationFormat = "decimal_hours",
}: TimelineDayPanelProps) {
  const warning = readFailed ? (
    <div className="warning" role="alert">
      无法读取时间轴
    </div>
  ) : null;

  if (!day) {
    return (
      warning ?? (
        <p role="status" className="empty-state">
          正在读取时间轴…
        </p>
      )
    );
  }

  const empty = isEmptyDay(day);
  const spot = spotlightKey !== null && day.software.has(spotlightKey) ? spotlightKey : null;
  return (
    <>
      {warning}
      <section className="panel tl-day-panel" aria-labelledby="tl-day-title">
        <header className="panel-head">
          <h2 id="tl-day-title">全天轨迹</h2>
          <HelpPopover label="全天轨迹怎么看" title="全天轨迹怎么看？" align="start">
            <p>专注带的彩条是每一段时间专注在哪个软件；斜纹是挂机：窗口在最前面，但 5 分钟以上没有键鼠操作。停手后的前 5 分钟仍算活跃。</p>
            <p>每 5 秒记一次，更短的切换记不下来。</p>
          </HelpPopover>
          {!empty && <DaySummary day={day} view={view} durationFormat={durationFormat} />}
          <span className="tl-hidden-toggle">
            <span aria-hidden="true">包含隐藏软件</span>
            <button
              className={`toggle${includeHidden ? " is-on" : ""}`}
              type="button"
              role="switch"
              aria-checked={includeHidden}
              aria-label="包含隐藏软件"
              onClick={() => onIncludeHiddenChange(!includeHidden)}
            >
              <span className="toggle-knob" aria-hidden="true" />
            </button>
          </span>
        </header>
        {empty ? (
          <div className="empty-state tl-day-empty">
            <strong>这一天没有记录</strong>
          </div>
        ) : (
          <div className="tl-day-body">
            <TimelineTrack
              day={day}
              view={view}
              onViewChange={onViewChange}
              playhead={playhead}
              onPlayheadChange={onPlayheadChange}
              spotlightKey={spot}
              dock={<TimelineDock day={day} t={playhead} spotlightKey={spot} />}
            />
          </div>
        )}
      </section>
    </>
  );
}

/** `专注 · 其中活跃 · 挂机 · 切换` of the view, recounted at most once a frame; none before per-segment collection. */
function DaySummary({ day, view, durationFormat }: { day: TimelineDay; view: Viewport; durationFormat: DurationFormat }) {
  const { start, end } = useFrameView(view, day);
  const summary = useMemo(() => windowSummary(day, start, end), [day, start, end]);
  if (!summary) return null;
  const duration = (seconds: number) => <span className="num">{formatDurationZh(seconds, durationFormat)}</span>;
  return (
    <span className="tl-day-summary">
      专注 {duration(summary.focusSeconds)} · 其中活跃 {duration(summary.activeSeconds)} · 挂机{" "}
      {duration(summary.idleSeconds)} · 切换 <span className="num">{summary.switches}</span> 次
    </span>
  );
}
