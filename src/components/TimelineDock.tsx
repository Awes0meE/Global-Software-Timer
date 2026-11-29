import { dockAt, type DockItem, type DockState, type TimelineDay } from "../timeline/model";
import { TrackIcon, tintStyle } from "./TimelineTrackParts";
import "./TimelineDock.css";

export interface TimelineDockProps {
  /** The parsed day (`parseTimeline`). */
  day: TimelineDay;
  /** The playhead, epoch ms: the card shows what runs at this instant (`dockAt`). */
  t: number;
  /** The spotlit software: every other software's icon steps back. */
  spotlightKey?: string | null;
}

/** Icon sizes, px: the software with the 专注 in its 40px tile, 窗口, 后台 (before per-segment collection: 窗口). */
const ICON = { focus: 30, window: 24, running: 24, background: 18 } as const;

/** Clocks, ranges and counts in a readout line, each set in GST Num; the words between stay in the UI font. */
const READOUT_NUMBER = /(\d[\d:.]*(?: \(UTC[+−]\d\d:\d\d\))?(?:[–−]\d[\d:.]*(?: \(UTC[+−]\d\d:\d\d\))?)?)/;

function ReadoutText({ text }: { text: string }) {
  return (
    <>
      {text.split(READOUT_NUMBER).map((part, index) =>
        index % 2 === 1 ? (
          <span key={index} className="num">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** The card's two lines: what this moment is, then its range and how many software run and have a 窗口. */
export function dockLines(dock: DockState): { title: string; detail: string } {
  if (dock.status === "future") return { title: dock.line1, detail: "" };
  if (dock.status === "before_segments") return { title: dock.line1, detail: dock.line2 };
  const range = dock.line2.split(" · ")[0];
  const counts = [
    dock.runningCount > 0 ? `运行 ${dock.runningCount} 个` : null,
    dock.windowCount !== null && dock.runningCount > 0 ? `窗口 ${dock.windowCount} 个` : null,
  ];
  return { title: dock.line1, detail: [range === "—" ? null : range, ...counts].filter(Boolean).join(" · ") };
}

/**
 * 「这一刻」: the software with the 专注 in its tile, which the track keeps under the playhead; the others trail to
 * its left (窗口 nearer, 后台 smaller and dim, then +N); its name and the moment's range and counts to its right.
 * Without a 专注 the icons lead and the text follows. The order never changes with the playhead's place.
 */
export function TimelineDock({ day, t, spotlightKey = null }: TimelineDockProps) {
  const dock = dockAt(day, t);
  const lines = dockLines(dock);
  const focus = dock.items.find((item) => item.tier === "focus") ?? null;
  const others = dock.items.filter((item) => item !== focus);
  const trail = focus ? others.slice().reverse() : others;
  const dimmed = (item: DockItem) => (spotlightKey !== null && item.key !== spotlightKey ? " is-dimmed" : "");
  const more = dock.overflow > 0 ? <span className="tl-dock-more num">+{dock.overflow}</span> : null;
  return (
    <div className="tl-dock">
      {trail.length > 0 || more ? (
        <div className="tl-dock-icons">
          {focus ? more : null}
          {trail.map((item) => (
            <span key={item.key} className={`tl-dock-item is-${item.tier}${dimmed(item)}`}>
              <TrackIcon day={day} id={item.key} size={ICON[item.tier]} />
            </span>
          ))}
          {focus ? null : more}
        </div>
      ) : null}
      {focus ? (
        <span
          className={`tl-dock-item is-focus${focus.idle ? " is-idle" : ""}${dimmed(focus)}`}
          style={tintStyle(day, focus.key)}
        >
          <TrackIcon day={day} id={focus.key} size={ICON.focus} />
        </span>
      ) : null}
      <div className="tl-dock-text">
        <strong className="tl-dock-name">{lines.title}</strong>
        {lines.detail ? (
          <span className="tl-dock-meta">
            <ReadoutText text={lines.detail} />
          </span>
        ) : null}
      </div>
    </div>
  );
}
