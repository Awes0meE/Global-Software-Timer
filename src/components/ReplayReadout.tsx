import { memo, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { DurationFormat } from "../api";
import { formatDurationPartsZh } from "../i18n";
import { motionReduced } from "../motion";
import { formatReadoutClock, type TimelineDay } from "../timeline/model";
import type { Moment } from "../timeline/replayMoment";
import { EINK_GHOST, EINK_PRINT, playIn } from "./replayEntrance";
import { TrackIcon } from "./TimelineTrackParts";

/**
 * The replay page's e-ink screen (回放页): 回放到 and the clock of the instant the hand shows, the software of this
 * moment with 本段, 运行 N 个 / 窗口 N 个, and 截至这一刻专注, 挂机, 切换. The clock and the 本段 bar follow the hand
 * frame by frame: the replay engine writes them (`clockRef`, `segmentRef`); the rest renders when the moment does.
 */
export interface ReplayReadoutProps {
  day: TimelineDay;
  moment: Moment;
  durationFormat: DurationFormat;
  playing: boolean;
  clockRef: RefObject<HTMLElement>;
  /** The clock's UTC offset on the hour a 25-hour day repeats; the engine writes it with the clock. */
  zoneRef?: RefObject<HTMLElement>;
  segmentRef: RefObject<HTMLElement>;
}

const HOUR = 3_600_000;
const GHOST_MS = 1300;

function dateLabel(day: TimelineDay): string {
  const at = new Date(day.dayStart + 12 * HOUR);
  return `${at.getMonth() + 1}月${at.getDate()}日 周${"日一二三四五六"[at.getDay()]}`;
}

/** A part of the screen that prints like e-ink when it appears (unless `quiet`). */
function Printed({ className, children, quiet = false }: { className: string; children: ReactNode; quiet?: boolean }) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!quiet) playIn(ref.current, EINK_PRINT, 200, "linear");
  }, [quiet]);
  return (
    <em ref={ref} className={className}>
      {children}
    </em>
  );
}

/** The icon of the software in 专注, printed afresh when the 专注 changes hands. */
function PrintedIcon({ day, id, idle }: { day: TimelineDay; id: string; idle: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    playIn(ref.current, EINK_PRINT, 180, "linear");
  }, []);
  return (
    <span ref={ref} className={`tl-rp-s-ico${idle ? " is-idle" : ""}`}>
      <TrackIcon day={day} id={id} size={40} />
    </span>
  );
}

/** A line that refreshes like e-ink: the new text settles in two steps over a ghost of the old. */
function EinkSwap({ text }: { text: string }) {
  const [ghost, setGhost] = useState<string | null>(null);
  const last = useRef(text);
  const nowRef = useRef<HTMLElement>(null);
  const ghostRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (last.current === text) return;
    const previous = last.current;
    last.current = text;
    playIn(nowRef.current, EINK_PRINT, 200, "linear");
    if (motionReduced()) return;
    setGhost(previous);
    const timer = window.setTimeout(() => setGhost(null), GHOST_MS);
    return () => window.clearTimeout(timer);
  }, [text]);
  useLayoutEffect(() => {
    const node = ghostRef.current;
    if (ghost !== null && node && typeof node.animate === "function") node.animate(EINK_GHOST, { duration: GHOST_MS });
  }, [ghost]);
  return (
    <span className="tl-rp-swap">
      {ghost !== null && ghost !== text ? (
        <i key={`ghost-${ghost}`} ref={ghostRef} className="tl-rp-ghost" aria-hidden="true">
          {ghost}
        </i>
      ) : null}
      <b ref={nowRef} className="tl-rp-swap-now">
        {text}
      </b>
    </span>
  );
}

export const ReplayReadout = memo(function ReplayReadout({ day, moment, durationFormat, playing, clockRef, zoneRef, segmentRef }: ReplayReadoutProps) {
  const fast = playing && moment.blank;
  const parts = (seconds: number | undefined) =>
    seconds === undefined ? (
      <b>—</b>
    ) : (
      formatDurationPartsZh(seconds, durationFormat).map((part) => (
        <span key={part.unit}>
          <b>{part.value}</b>
          <small>{part.unit}</small>
        </span>
      ))
    );
  const { range, focus, sofar } = moment;
  const state = fast ? "快进 8×" : playing ? "播放中" : "已暂停";

  return (
    <div className="lcd tl-rp-screen" data-status={moment.status}>
      <section className="tl-rp-s-clock">
        <header>
          <span>回放到</span>
          <Printed key={state} className={`tl-rp-s-state${fast ? " is-fast" : ""}`} quiet={!fast}>
            {state}
          </Printed>
        </header>
        <b className="tl-rp-s-time" ref={clockRef} />
        <span className="tl-rp-s-date">
          {dateLabel(day)}
          <span className="tl-rp-s-zone" ref={zoneRef} />
        </span>
      </section>

      <section className="tl-rp-s-focus">
        <header>
          <span>这一刻</span>
          {moment.idle ? (
            <Printed key="idle" className="tl-rp-s-tag">
              挂机
            </Printed>
          ) : focus ? (
            <em key="focus" className="tl-rp-s-tag is-plain">
              专注
            </em>
          ) : null}
        </header>
        <div className="tl-rp-s-who">
          {focus ? <PrintedIcon key={focus.key} day={day} id={focus.key} idle={moment.idle} /> : null}
          <EinkSwap text={moment.title} />
        </div>
        <p className="tl-rp-s-seg">
          {range ? (
            <>
              {moment.blank ? null : <span>本段</span>}
              <span>
                {formatReadoutClock(day, range.start)}–{formatReadoutClock(day, range.end)}
              </span>
            </>
          ) : (
            <span>—</span>
          )}
        </p>
        <div className={`tl-rp-s-bar${range ? "" : " is-off"}`}>
          <i ref={segmentRef} />
        </div>
      </section>

      <section className="tl-rp-s-counts">
        <div>
          <span>运行</span>
          <p>
            <b>{moment.runningCount}</b>
            <small>个</small>
          </p>
        </div>
        <div>
          <span>窗口</span>
          <p>
            <b>{moment.windowCount ?? "—"}</b>
            {moment.windowCount === null ? null : <small>个</small>}
          </p>
        </div>
      </section>

      <section className="tl-rp-s-sofar">
        <div className="tl-rp-s-main">
          <span>截至这一刻专注</span>
          <p>{parts(sofar?.focusSeconds)}</p>
        </div>
        <div className="tl-rp-s-pair">
          <div>
            <span>挂机</span>
            <p>{parts(sofar?.idleSeconds)}</p>
          </div>
          <div>
            <span>切换</span>
            <p>
              <b>{sofar ? sofar.switches : "—"}</b>
              {sofar ? <small>次</small> : null}
            </p>
          </div>
        </div>
      </section>
    </div>
  );
});
