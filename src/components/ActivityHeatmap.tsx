import { useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { AchievementsSummary, DurationFormat, HeatmapDay, HeatmapDays } from "../api";
import { formatDurationPartsZh, formatDurationZh } from "../i18n";
import { useWeekStart, weekOffset, type WeekStart } from "../weekStart";

export const HEATMAP_RANGE_LABELS: Record<HeatmapDays, string> = {
  90: "近 90 天",
  180: "近半年",
  365: "近一年",
};

/** A used day's ink grows in a straight line with its active time and is full from 10 hours (v0.4.9). */
export const HEAT_FULL_SECONDS = 10 * 3600;
/** The faintest used day, so it never reads as 没用's empty frame. */
export const HEAT_MIN_PERCENT = 30;
/** Indexed by `getDay()`: Sunday first. */
const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];
/** Months per row before the normal-size dot matrices wrap; 近一年 switches to small cells, seven a row. */
const MONTHS_PER_ROW = 4;
const COMPACT_MIN_DAYS = 200;
/** Appended to a day's name when its cell opens that day's timeline (v0.5.0). */
export const OPEN_DAY_SUFFIX = "，打开这一天的时间轴";
/** Days moved by the arrow keys; a column of every month block is one weekday, so ↑ / ↓ move a week. */
const ARROW_STEPS = new Map([["ArrowLeft", -1], ["ArrowRight", 1], ["ArrowUp", -7], ["ArrowDown", 7]]);

/**
 * The ink of a day, in percent of --eink-ink: null for 没用 (below the streak filter), otherwise from
 * HEAT_MIN_PERCENT up to 100 at HEAT_FULL_SECONDS, in proportion to the active time.
 */
export function heatPercent(activeSeconds: number, thresholdSeconds: number): number | null {
  if (activeSeconds < thresholdSeconds) return null;
  const share = Math.min(activeSeconds / HEAT_FULL_SECONDS, 1);
  return Math.round(HEAT_MIN_PERCENT + (100 - HEAT_MIN_PERCENT) * share);
}

type Cell =
  | { kind: "blank" }
  | { kind: "future" }
  | { kind: "outside"; date: string }
  | { kind: "norecord"; date: string }
  | { kind: "day"; day: HeatmapDay; heat: number | null; isToday: boolean };

interface MonthBlock {
  key: string;
  label: string;
  cells: Cell[];
  recorded: boolean;
  usedDays: number;
  activeSeconds: number;
}

/** Accepts a first-record date once the summary reports one; until then it is inferred. */
type HeatmapSummary = AchievementsSummary & { data_start_date?: string | null };

/**
 * The first day with local records, or null when nothing has been recorded yet. Days before it
 * are 无记录, not 没用. The summary zero-fills the heatmap, so without `data_start_date` the zero
 * days that open the range count as 无记录, unless a streak, record, milestone or software date
 * shows history from before the range.
 */
export function recordStartDate(summary: HeatmapSummary): string | null {
  if (summary.data_start_date !== undefined) return summary.data_start_date;
  const rangeStart = summary.heatmap[0]?.date ?? summary.today;
  const known = [
    summary.longest_streak_start,
    summary.best_active_day?.date,
    summary.best_software_day?.date,
    ...summary.milestones.map((row) => row.reached_on),
    ...summary.new_software.map((row) => row.date),
    ...summary.dormant_software.map((row) => row.date),
    summary.heatmap.find((day) => day.active_seconds > 0)?.date,
  ].filter((date): date is string => Boolean(date));
  if (known.length === 0) return null;
  const earliest = known.reduce((min, date) => (date < min ? date : min));
  return earliest < rangeStart ? rangeStart : earliest;
}

interface Props {
  summary: AchievementsSummary;
  durationFormat: DurationFormat;
  /** Opens a day's timeline. Without it the cells stay marks inside an image, as before v0.5.0. */
  onOpenDate?: (date: string) => void;
}

/** The header row, starting from the first day of the week. */
function weekdayHeader(weekStart: WeekStart = 1): string[] {
  return WEEKDAYS.map((_, index) => WEEKDAYS[(weekStart + index) % 7]);
}

export function ActivityHeatmap({ summary, durationFormat, onOpenDate }: Props) {
  const weekStart = useWeekStart();
  const monthsRef = useRef<HTMLDivElement>(null);
  const [focusDate, setFocusDate] = useState<string | null>(null);
  const { heatmap, today, streak_threshold_seconds: threshold } = summary;
  const rangeLabel = HEATMAP_RANGE_LABELS[summary.heatmap_days as HeatmapDays] ?? `近 ${heatmap.length} 天`;
  const recordStart = recordStartDate(summary);
  const isRecorded = (date: string) => recordStart !== null && date >= recordStart;
  const months = buildMonths(heatmap, today, threshold, isRecorded, weekStart);
  const usedDays = heatmap.filter((day) => isRecorded(day.date) && day.active_seconds >= threshold).length;
  const activeTotal = heatmap.reduce((sum, day) => sum + day.active_seconds, 0);
  const hasNoRecordDays = heatmap.some((day) => !isRecorded(day.date));
  const compact = heatmap.length > COMPACT_MIN_DAYS;
  const rows = Math.max(Math.ceil(months.length / MONTHS_PER_ROW), 1);
  const perRow = compact ? 7 : Math.max(Math.ceil(months.length / rows), 1);
  const fillers = months.length > perRow ? (perRow - (months.length % perRow)) % perRow : 0;
  const start = heatmap[0]?.date ?? today;
  const end = heatmap[heatmap.length - 1]?.date ?? today;
  const recordNote = !hasNoRecordDays ? "" : recordStart === null ? "，还没有记录" : `，${recordStart} 之前无记录`;
  const chartLabel = `${rangeLabel}活跃热力图：${start} 至 ${end}，用过 ${usedDays} 天，活跃 ${formatDurationZh(activeTotal, durationFormat)}${recordNote}`;
  // Every recorded day of the range up to today opens; they run without gaps, oldest first.
  const openDates = onOpenDate ? heatmap.map((day) => day.date).filter((date) => isRecorded(date) && date <= today) : [];
  const openSet = new Set(openDates);
  // Roving tabindex: one day in the tab order, today until the arrows or a press move it.
  const tabDate = focusDate !== null && openSet.has(focusDate)
    ? focusDate
    : openSet.has(today) ? today : openDates[openDates.length - 1] ?? null;

  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = (event.target as HTMLElement).dataset.date;
    if (!from || !openSet.has(from)) return;
    let to: string | undefined;
    if (event.key === "Home") to = openDates[0];
    else if (event.key === "End") to = openDates[openDates.length - 1];
    else if (ARROW_STEPS.has(event.key)) {
      // Days that cannot be opened are never focused; past the first or last open day the focus stays.
      to = addDays(from, ARROW_STEPS.get(event.key) as number);
      if (!openSet.has(to)) to = from;
    } else return;
    event.preventDefault();
    setFocusDate(to);
    monthsRef.current?.querySelector<HTMLElement>(`button[data-date="${to}"]`)?.focus();
  };

  return (
    <>
      <div className={`lcd ach-dial${compact ? " is-compact" : ""}`}>
        <div
          className="ach-months"
          // img hides its children from screen readers; buttons need a group around them.
          role={onOpenDate ? "group" : "img"}
          aria-label={chartLabel}
          style={{ "--ach-per-row": perRow } as CSSProperties}
          ref={monthsRef}
          onKeyDown={onOpenDate ? moveFocus : undefined}
        >
          {months.map((month, index) => {
            const usedCaption = `用过 ${month.usedDays} 天`;
            const durationCaption = formatDurationZh(month.activeSeconds, durationFormat);
            const caption = `${usedCaption} · ${durationCaption}`;
            const classes = ["ach-month"];
            if (index % perRow === 0) classes.push("is-row-start");
            if (index >= perRow) classes.push("is-wrapped");
            return (
              <div
                className={classes.join(" ")}
                key={month.key}
                title={month.recorded ? `${month.key} ${caption}` : `${month.key} 无记录`}
              >
                <div className="ach-month-head">
                  <b>{month.label}</b>
                  {month.recorded ? (
                    <span className="lcd-note">
                      {/* Two unbreakable parts; the CSS separator in front of a part that starts a line is clipped. */}
                      <span className="ach-month-caption">
                        <span>{usedCaption}</span>
                        {compact ? null : <span>{durationCaption}</span>}
                      </span>
                    </span>
                  ) : null}
                </div>
                <div className="ach-month-grid">
                  {compact ? null : weekdayHeader(weekStart).map((weekday) => <span className="ach-weekday" key={weekday}>{weekday}</span>)}
                  {month.cells.map((cell, cellIndex) => (
                    <HeatCell
                      key={cellIndex}
                      cell={cell}
                      durationFormat={durationFormat}
                      open={cell.kind === "day" && openSet.has(cell.day.date) ? onOpenDate : undefined}
                      tabbable={cell.kind === "day" && cell.day.date === tabDate}
                      onFocusDay={setFocusDate}
                    />
                  ))}
                </div>
              </div>
            );
          })}
          {Array.from({ length: fillers }, (_, index) => (
            <div className="ach-month-filler" aria-hidden="true" key={`filler-${index}`} />
          ))}
        </div>

        <div className="ach-readings">
          <div className="lcd-cell">
            <span className="lcd-label">当前连续</span>
            <p className="lcd-value"><b>{summary.current_streak_days}</b><small>天</small></p>
            <span className="lcd-note">
              {streakNote(summary.current_streak_start, summary.current_streak_days, today)}
            </span>
          </div>
          <div className="lcd-cell">
            <span className="lcd-label">最长连续</span>
            <p className="lcd-value"><b>{summary.longest_streak_days}</b><small>天</small></p>
            <span className="lcd-note">
              {streakNote(summary.longest_streak_start, summary.longest_streak_days, today)}
            </span>
          </div>
          <div className="lcd-cell">
            <span className="lcd-label">{rangeLabel}里用过</span>
            <p className="ach-dial-stat">{usedDays}<small>天</small></p>
          </div>
          <div className="lcd-cell">
            <span className="lcd-label">{rangeLabel}活跃</span>
            <p className="ach-dial-stat">
              {formatDurationPartsZh(activeTotal, durationFormat).map((part) => (
                <span key={part.unit}>{part.value}<small>{part.unit}</small></span>
              ))}
            </p>
          </div>
          <div className="ach-legend" aria-hidden="true">
            <span><i className="ach-cell l0" />没用</span>
            <span><i className="ach-heat-ramp" />10小时</span>
            <span><i className="ach-cell is-future" />未到</span>
            {hasNoRecordDays ? <span><i className="ach-cell is-norecord" />无记录</span> : null}
          </div>
        </div>
      </div>

      <table className="ach-sr-only">
        <caption>{rangeLabel}逐日活跃</caption>
        <thead>
          <tr>
            <th scope="col">日期</th>
            <th scope="col">活跃</th>
            <th scope="col">记录</th>
          </tr>
        </thead>
        <tbody>
          {heatmap.map((day) => (
            <tr key={day.date}>
              <th scope="row">{day.date}</th>
              <td>{formatDurationZh(day.active_seconds, durationFormat)}</td>
              <td>{!isRecorded(day.date) ? "无记录" : day.active_seconds >= threshold ? "用过" : "没用"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

interface HeatCellProps {
  cell: Cell;
  durationFormat: DurationFormat;
  /** Set on a day that opens its timeline: the cell becomes a button. */
  open?: (date: string) => void;
  tabbable: boolean;
  onFocusDay: (date: string) => void;
}

function HeatCell({ cell, durationFormat, open, tabbable, onFocusDay }: HeatCellProps) {
  if (cell.kind === "blank") return <i className="ach-cell is-blank" />;
  if (cell.kind === "future") return <i className="ach-cell is-future" />;
  if (cell.kind === "outside") return <i className="ach-cell is-outside" title={`${cell.date} 不在范围内`} />;
  if (cell.kind === "norecord") {
    const label = `${cell.date} 无记录`;
    return <i className="ach-cell is-norecord" aria-label={label} title={label} />;
  }
  const { date } = cell.day;
  const label = `${date} 活跃 ${formatDurationZh(cell.day.active_seconds, durationFormat)}`;
  const today = cell.isToday ? " is-today" : "";
  const look =
    cell.heat === null
      ? { className: `ach-cell l0${today}`, "data-heat": 0 }
      : {
          className: `ach-cell is-used${today}`,
          "data-heat": cell.heat,
          style: { "--heat": `${cell.heat}%` } as CSSProperties,
        };
  if (!open) return <i {...look} aria-label={label} title={label} />;
  return (
    <button
      {...look}
      type="button"
      data-date={date}
      tabIndex={tabbable ? 0 : -1}
      aria-label={`${label}${OPEN_DAY_SUFFIX}`}
      title={label}
      onFocus={() => onFocusDay(date)}
      onClick={() => open(date)}
    />
  );
}

function buildMonths(
  heatmap: HeatmapDay[],
  today: string,
  threshold: number,
  isRecorded: (date: string) => boolean,
  weekStart: WeekStart = 1,
): MonthBlock[] {
  const byDate = new Map(heatmap.map((day) => [day.date, day]));
  const keys = [...new Set(heatmap.map((day) => day.date.slice(0, 7)))];
  const lastYear = Number(keys[keys.length - 1]?.slice(0, 4));

  return keys.map((key, index) => {
    const year = Number(key.slice(0, 4));
    const month = Number(key.slice(5, 7));
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const leadingBlanks = weekOffset(new Date(Date.UTC(year, month - 1, 1)).getUTCDay(), weekStart);
    const cells: Cell[] = Array.from({ length: leadingBlanks }, () => ({ kind: "blank" }));
    let recorded = false;
    let usedDays = 0;
    let activeSeconds = 0;

    for (let dayOfMonth = 1; dayOfMonth <= daysInMonth; dayOfMonth += 1) {
      const date = `${key}-${String(dayOfMonth).padStart(2, "0")}`;
      const day = byDate.get(date);
      if (day && !isRecorded(date)) {
        cells.push({ kind: "norecord", date });
      } else if (day) {
        recorded = true;
        const heat = heatPercent(day.active_seconds, threshold);
        if (day.active_seconds >= threshold) usedDays += 1;
        activeSeconds += day.active_seconds;
        cells.push({ kind: "day", day, heat, isToday: date === today });
      } else {
        // Every month keeps its whole calendar shape: days before the range are faint placeholders.
        cells.push(date > today ? { kind: "future" } : { kind: "outside", date });
      }
    }

    const withYear = (month === 1 && index > 0) || (index === 0 && year !== lastYear);
    return {
      key,
      label: withYear ? `${String(year % 100).padStart(2, "0")}年${month}月` : `${month}月`,
      cells,
      recorded,
      usedDays,
      activeSeconds,
    };
  });
}

function streakNote(start: string | null, days: number, today: string): string {
  if (!start || days <= 0) return "—";
  const end = addDays(start, days - 1);
  const year = today.slice(0, 4);
  const short = (date: string) => (date.slice(0, 4) === year ? date.slice(5) : date);
  return end === today ? `${short(start)} 至今天` : `${short(start)} 至 ${short(end)}`;
}

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}
