import type { DurationFormat } from "../api";
import type { Viewport } from "../timeline/geometry";
import type { HoverStore } from "../timeline/hoverStore";
import { isEmptyDay, windowRangeLabel, type TimelineDay } from "../timeline/model";
import { useFrameView } from "../timeline/useFrameView";
import { HelpPopover } from "./ActiveTimeHelpPopover";
import { LaneLegend } from "./TimelineLanes";
import { TimelineTrack } from "./TimelineTrack";
import "./TimelinePanels.css";

export interface TimelineDayPanelProps {
  /** The parsed day (`parseTimeline`). */
  day: TimelineDay;
  /** Controlled, as on `TimelineTrack` (apply every `onViewChange` synchronously). */
  view: Viewport;
  onViewChange: (view: Viewport) => void;
  /** Epoch ms, controlled: where the 这一刻 line stands. */
  playhead: number;
  onPlayheadChange: (t: number) => void;
  /** The 这一刻 switch, controlled: the line follows the pointer over the track (`TimelineTrack.follow`). */
  follow?: boolean;
  onFollowChange?: (follow: boolean) => void;
  /** 聚光 (the ledger's), for the track, the lanes and the dock; a key that is not software of the day counts as none. */
  spotlightKey?: string | null;
  /** A software was clicked on the track (a pill, a lane): the page toggles the 聚光 on it. */
  onSpotlight?: (key: string) => void;
  /** The page's hover (hoverStore.ts), for the band and the lanes. */
  hover?: HoverStore;
  /** The 视窗 is 自动's: the track marks a short lone stretch left outside it at that end of the axis. */
  auto?: boolean;
  /** An edge mark or a double-click asked for the whole day. */
  onWholeDay?: () => void;
  /** 包含隐藏软件, controlled: the page reads the day again with the new value. */
  includeHidden: boolean;
  onIncludeHiddenChange: (includeHidden: boolean) => void;
  durationFormat?: DurationFormat;
}

/** Over this span the panel is about the day (全天轨迹); closer in it is 轨迹 with the 视窗's range. */
const WHOLE_SPAN_MS = 8 * 3_600_000;

/**
 * 全天轨迹: the panel head (title, the ? popover with the lanes' legend, the 这一刻 switch, the 视窗's range when
 * zoomed in, the 包含隐藏软件 switch), then the track with its lanes, or 这一天没有记录 (and no 这一刻 switch: there
 * is no track for its line).
 */
export function TimelineDayPanel({
  day,
  view,
  onViewChange,
  playhead,
  onPlayheadChange,
  follow = false,
  onFollowChange,
  spotlightKey = null,
  onSpotlight,
  hover,
  auto = false,
  onWholeDay,
  includeHidden,
  onIncludeHiddenChange,
  durationFormat = "decimal_hours",
}: TimelineDayPanelProps) {
  const empty = isEmptyDay(day);
  const spot = spotlightKey !== null && day.software.has(spotlightKey) ? spotlightKey : null;
  // The head says what the ledger counts (useFrameView): its range text changing on every frame of a drag laid the
  // panel out again each time.
  const counted = useFrameView(view, day);
  const whole = empty || counted.end - counted.start > WHOLE_SPAN_MS;
  return (
    <section className="panel tl-day-panel" aria-labelledby="tl-day-title">
      <header className="panel-head">
        <h2 id="tl-day-title">{whole ? "全天轨迹" : "轨迹"}</h2>
        <HelpPopover label="轨迹怎么看" title="轨迹怎么看？" align="start">
          {empty ? null : <LaneLegend day={day} />}
          <p>挂机：窗口在最前面，但 5 分钟以上没有键鼠操作。停手后的前 5 分钟仍算活跃。</p>
          <p>每 5 秒记一次，更短的切换记不下来。</p>
        </HelpPopover>
        {empty ? null : (
          <button
            className={`tl-check${follow ? " is-on" : ""}`}
            type="button"
            role="checkbox"
            aria-checked={follow}
            onClick={() => onFollowChange?.(!follow)}
          >
            <span className="tl-check-box" aria-hidden="true">
              <svg viewBox="0 0 12 12" width="12" height="12">
                <path d="M2.6 6.2 4.9 8.5 9.4 3.6" />
              </svg>
            </span>
            这一刻
          </button>
        )}
        {whole ? null : <span className="panel-count">{windowRangeLabel(day, counted.start, counted.end)}</span>}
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
        <TimelineTrack
          day={day}
          view={view}
          onViewChange={onViewChange}
          playhead={playhead}
          onPlayheadChange={onPlayheadChange}
          follow={follow}
          spotlightKey={spot}
          onSpotlight={onSpotlight}
          hover={hover}
          durationFormat={durationFormat}
          auto={auto}
          onWholeDay={onWholeDay}
        />
      )}
    </section>
  );
}
