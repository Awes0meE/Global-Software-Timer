import { memo, useMemo, type CSSProperties } from "react";
import type { DurationFormat } from "../api";
import { formatDurationPartsZh } from "../i18n";
import { focusStretches, longestFocus, nowOf, softwareKey } from "../timeline/dayShape";
import { clockLabel, ledgerForWindow, softwareName, windowSummary, type TimelineDay } from "../timeline/model";
import { colorProperty } from "../timeline/palette";
import { SoftwareIcon } from "./SoftwareIcon";
import { TowerHand } from "./TowerHand";
import "./TimelineHero.css";

/**
 * The e-ink screen at the top of 时间轴 (v0.5.0 redesign): the 回放 key, then 最长连续专注 (with whose stretch it
 * was and when), 专注软件, 挂机 and 切换. The figures are about the whole day: they follow neither the 视窗 nor the
 * playhead (the ledger carries the 视窗's). Before per-segment collection the day only knows what ran: 运行 N 个.
 *
 * The key: a thin ring of the day's 专注 (00:00 at the top, clockwise; the hours nothing was recorded keep only a
 * dotted orbit), a soft glow of the same arcs behind it, the play glyph and, from under it, the tower-clock hand
 * pointing at 此刻. Under the pointer the hand sweeps once round the day back to 此刻 and the glow brightens; the
 * ring never turns. Colours are the day palette's custom properties (`colorProperty`), set by the page.
 */
export interface TimelineHeroProps {
  day: TimelineDay;
  durationFormat: DurationFormat;
  /** Opens the replay page. Without it the key is shown but unavailable (aria-disabled, no hover motion). */
  onOpenReplay?: () => void;
}

// The key's ring is drawn in a square of 96 units; one turn is the whole day, 00:00 at the top, clockwise.
const UNITS = 96;
const C = UNITS / 2;
const HALO_R = 43;
/** Half the gap between two arcs, in degrees (about 0.8px on the ring). */
const HALO_PAD = 1.05;
/** The hand: three quarters of the drawing about the hub, so it stops well short of the ring. */
const HAND_HEAD = 0.76;
const HAND_REACH = 39.7 * HAND_HEAD;

const point = (radius: number, degrees: number): string => {
  const radians = (degrees * Math.PI) / 180;
  return `${(C + radius * Math.sin(radians)).toFixed(2)} ${(C - radius * Math.cos(radians)).toFixed(2)}`;
};

/** `--c`: a software's colour from the page's palette properties, neutral until the page sets them. */
function colorStyle(day: TimelineDay, key: string | null): CSSProperties {
  const property = colorProperty(day, key);
  return { "--c": property ? `var(${property}, var(--tl-hero-neutral))` : "var(--tl-hero-neutral)" } as CSSProperties;
}

interface Arc {
  start: number;
  d: string;
  idle: boolean;
  style: CSSProperties;
}

/** The day's 专注 seen from as far away as the ring is long: stretches of at least about 6px, one arc each. */
function haloArcs(day: TimelineDay): Arc[] {
  const span = day.dayEnd - day.dayStart;
  if (!(span > 0)) return [];
  const angle = (at: number) => ((at - day.dayStart) / span) * 360;
  return focusStretches(day, span / (2 * Math.PI * HALO_R), 6).map((stretch) => {
    let a0 = angle(stretch.start) + HALO_PAD;
    let a1 = angle(stretch.end) - HALO_PAD;
    if (a1 - a0 < 2) {
      const middle = (a0 + a1) / 2;
      a0 = middle - 1;
      a1 = middle + 1;
    }
    return {
      start: stretch.start,
      d: `M${point(HALO_R, a0)}A${HALO_R} ${HALO_R} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${point(HALO_R, a1)}`,
      idle: stretch.idleShare > 0.5,
      style: colorStyle(day, softwareKey(stretch.id)),
    };
  });
}

/** The play glyph: a triangle with softened corners, in the key's ink. */
const Glyph = () => (
  <svg className="tl-key-glyph" viewBox="0 0 20 20" aria-hidden="true">
    <path d="M5.4 3.2v13.6a1.1 1.1 0 0 0 1.69.93l10.7-6.8a1.1 1.1 0 0 0 0-1.86L7.09 2.27a1.1 1.1 0 0 0-1.69.93Z" fill="currentColor" />
  </svg>
);

function ReplayKey({ day, onOpen }: { day: TimelineDay; onOpen?: () => void }) {
  const arcs = useMemo(() => haloArcs(day), [day]);
  const span = day.dayEnd - day.dayStart;
  const now = span > 0 ? ((nowOf(day) - day.dayStart) / span) * 360 : 0;
  const paths = (className: string) =>
    arcs.map((arc) => <path key={arc.start} d={arc.d} className={arc.idle ? `${className} is-idle` : className} style={arc.style} />);
  return (
    <button type="button" className="tl-key" aria-disabled={onOpen ? undefined : "true"} onClick={onOpen}>
      <span className="tl-key-dial">
        <span className="tl-key-ring">
          <svg className="tl-key-glow" viewBox={`0 0 ${UNITS} ${UNITS}`} aria-hidden="true">
            {paths("tl-key-arc-glow")}
          </svg>
          <svg viewBox={`0 0 ${UNITS} ${UNITS}`} aria-hidden="true">
            <circle cx={C} cy={C} r={HALO_R} className="tl-key-orbit" />
            {paths("tl-key-arc")}
          </svg>
        </span>
        {/* The shadow stays put while the hand turns inside it. */}
        <span className="tl-key-tower">
          <span className="tl-key-tower-hand" style={{ "--now": `${now.toFixed(2)}deg` } as CSSProperties}>
            <TowerHand size={UNITS} reach={HAND_REACH} head={HAND_HEAD} boss />
          </span>
        </span>
        <Glyph />
      </span>
      <b className="tl-key-word">回放</b>
    </button>
  );
}

type Part = { value: string; unit: string };

interface Reading {
  label: string;
  parts: Part[];
}

export const TimelineHero = memo(function TimelineHero({ day, durationFormat, onOpenReplay }: TimelineHeroProps) {
  const summary = useMemo(() => windowSummary(day, day.dayStart, day.dayEnd), [day]);
  const longest = summary ? longestFocus(day) : null;
  const focused = useMemo(
    () => (summary ? ledgerForWindow(day, day.dayStart, day.dayEnd).rows.filter((row) => row.focusSeconds > 0).length : 0),
    [day, summary],
  );
  const duration = (seconds: number) => formatDurationPartsZh(seconds, durationFormat);
  const readings: Reading[] = summary
    ? [
        { label: "最长连续专注", parts: longest ? duration(longest.seconds) : [{ value: "—", unit: "" }] },
        { label: "专注软件", parts: [{ value: String(focused), unit: "个" }] },
        { label: "挂机", parts: duration(summary.idleSeconds) },
        { label: "切换", parts: [{ value: String(summary.switches), unit: "次" }] },
      ]
    : [{ label: "运行", parts: [{ value: String(day.running.size), unit: "个" }] }];
  const longestKey = longest?.focusKey ?? null;
  const info = longestKey === null ? undefined : day.software.get(longestKey);

  return (
    <section className="panel tl-hero" aria-label="当日概况">
      <div className="lcd tl-hero-screen">
        <ReplayKey day={day} onOpen={onOpenReplay} />
        {readings.map((reading, index) => (
          <div className={index === 0 ? "tl-hero-reading is-lead" : "tl-hero-reading"} key={reading.label}>
            <span className="tl-hero-label">{reading.label}</span>
            <p className="tl-hero-value">
              {reading.parts.map((part, partIndex) => (
                <span key={partIndex}>
                  <b>{part.value}</b>
                  {part.unit ? <small>{part.unit}</small> : null}
                </span>
              ))}
            </p>
            {/* Under the lead figure: whose stretch it was and when. The others keep the empty line, so all stand level. */}
            <span className="tl-hero-note">
              {index === 0 && longest && longestKey !== null ? (
                <>
                  <SoftwareIcon app={{ display_name: info?.name ?? longestKey, icon_url: info?.iconUrl ?? null }} size="sm" />
                  <span className="tl-hero-name">{softwareName(day, longestKey)}</span>
                  <span className="tl-hero-range">
                    {clockLabel(day, longest.start)}–{clockLabel(day, longest.end)}
                  </span>
                </>
              ) : null}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
});
