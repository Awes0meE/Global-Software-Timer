import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { DurationFormat } from "../api";
import { formatDurationZh } from "../i18n";
import { motionReduced, motionScale } from "../motion";
import { HIDDEN, nowOf } from "../timeline/dayShape";
import {
  CELL_DEG,
  DIAL_C,
  DIAL_CELLS,
  DIAL_UNITS,
  HAND_HEAD,
  HAND_REACH,
  HAND_ROOT,
  HAND_STEM,
  KEY_STEP_MS,
  R_ACTIVE,
  R_FACE,
  R_HUB,
  R_LABEL,
  R_ORBIT,
  R_RAIL,
  R_TICK_IN,
  R_TICK_OUT,
  RING_OUT,
  BAR_RX,
  angleAt,
  barRect,
  cellAtAngle,
  dialBars,
  dialMarks,
  dialNumerals,
  dragAngle,
  inBarBand,
  inSeekZone,
  locate,
  onHand,
  playbackEnd,
  polar,
  timeAtAngle,
  type DialBar,
} from "../timeline/dial";
import { clockLabel, softwareName, type DockStatus, type DockTier, type TimelineDay } from "../timeline/model";
import type { Moment } from "../timeline/replayMoment";
import type { ReplayEngine } from "./replayEngine";
import { orbitTransform, playIn, playOut } from "./replayEntrance";
import { SoftwareIcon } from "./SoftwareIcon";
import { TrackIcon, tintStyle } from "./TimelineTrackParts";
import { TowerHand } from "./TowerHand";
import "./ReplayDial.css";

/**
 * The replay dial (回放页): one turn is the whole day, 00:00 at the top, clockwise. Round the face, a bar per quarter
 * hour something had the 专注 in, standing on a fine rail (timeline/dial.ts): full colour up to the hand, the same
 * hue faded after it, hollow where 挂机 held most of it. The tower-clock hand is the playhead. In the middle the
 * software in 专注 at this instant; round it, everything running then: windowed larger, background smaller, the one
 * in 专注 with a ring in its colour.
 *
 * What moves every frame (the hand, the lit bars, the swell, the inked scale) belongs to the ReplayEngine; this
 * component renders again only when the moment it describes changes or the pointer reads another cell.
 *
 * DOM hooks (for a transition that measures the dial and fades its parts):
 *   [data-replay-dial]            the dial's square root; `ringInViewport(rect)` gives the ring in viewport px
 *   [data-replay-ring]            the rail and the bars (rect[data-cell] by cell index): the part a transition takes
 *   [data-replay-scale]           the face, the scale, the numerals and 此刻: the dial's ground
 *   [data-replay-core="…"]        hub, hand, orbit (each running software), mark: what the dial says about the instant
 */
export interface ReplayDialProps {
  day: TimelineDay;
  engine: ReplayEngine;
  moment: Moment;
  /** Playback runs (the hub shows the fast-forward through a stretch without a record). */
  playing: boolean;
  durationFormat: DurationFormat;
}

const MINUTE = 60_000;

const f = (value: number) => value.toFixed(2);
const pct = (value: number) => `${(value / DIAL_UNITS) * 100}%`;
const C = DIAL_C;

// ---------------------------------------------------------------------------------------------------------------
// The face: everything that does not change while the hand moves

const DialFace = memo(function DialFace({ day, bars, uid }: { day: TimelineDay; bars: DialBar[]; uid: string }) {
  const nowAngle = angleAt(day, nowOf(day));
  const turn = `rotate(-90 ${C} ${C})`;
  const marks = dialMarks(day);
  const ticks = (past: boolean) => {
    const lines: ReactNode[] = [];
    for (let index = 0; index < marks.length; index += 1) {
      const { deg, minute } = marks[index];
      const hour = minute === 0;
      const major = hour && marks[index].hour % 3 === 0;
      // The tick under the 此刻 dot yields to it.
      if (day.isToday && Math.abs(deg - nowAngle) < 2) continue;
      const [x0, y0] = polar(major ? R_TICK_IN - 2 : hour ? R_TICK_IN : R_TICK_IN + 3.5, deg);
      const [x1, y1] = polar(major ? R_TICK_OUT + 1 : hour ? R_TICK_OUT : R_TICK_OUT - 2.5, deg);
      lines.push(
        <line
          key={index}
          x1={f(x0)}
          y1={f(y0)}
          x2={f(x1)}
          y2={f(y1)}
          className={`tl-rp-tick${major ? " is-major" : hour ? " is-hour" : ""}${past ? " is-past" : ""}`}
        />,
      );
    }
    return lines;
  };
  const [nx, ny] = polar((R_TICK_IN + R_TICK_OUT) / 2, nowAngle);

  return (
    <svg className="tl-rp-face" viewBox={`0 0 ${DIAL_UNITS} ${DIAL_UNITS}`} aria-hidden="true">
      <defs>
        <radialGradient id={`${uid}face`} cx="0.5" cy="0.3" r="0.75">
          <stop offset="0" className="tl-rp-face-hi" />
          <stop offset="1" className="tl-rp-face-lo" />
        </radialGradient>
        {/* Everything up to the hand: the engine sets the dash to the hand's angle. */}
        <mask id={`${uid}sweep`} maskUnits="userSpaceOnUse" x="0" y="0" width={DIAL_UNITS} height={DIAL_UNITS}>
          <circle
            data-sweep=""
            cx={C}
            cy={C}
            r="288"
            fill="none"
            stroke="#fff"
            strokeWidth="96"
            pathLength="360"
            strokeDasharray="0 720"
            transform={turn}
          />
        </mask>
        {/* The entrance draws the scale clockwise from 00. */}
        <mask id={`${uid}draw`} maskUnits="userSpaceOnUse" x="0" y="0" width={DIAL_UNITS} height={DIAL_UNITS}>
          <circle
            data-rv="draw"
            cx={C}
            cy={C}
            r="318"
            fill="none"
            stroke="#fff"
            strokeWidth="40"
            pathLength="360"
            strokeDasharray="360 360"
            transform={turn}
          />
        </mask>
      </defs>

      <g data-rv="face" data-replay-scale="">
        <circle cx={C} cy={C} r={R_FACE} className="tl-rp-face-disc" fill={`url(#${uid}face)`} />
        <circle cx={C} cy={C} r={R_ORBIT} className="tl-rp-orbit-path" />
      </g>

      {/* The scale: quiet all round, inked where the hand has been. */}
      <g mask={`url(#${uid}draw)`} data-replay-scale="">
        {ticks(false)}
        <g mask={`url(#${uid}sweep)`}>{ticks(true)}</g>
      </g>

      {/* 专注: a fine rail, and a bar per quarter hour something had it. */}
      <g data-replay-ring="">
        <circle cx={C} cy={C} r={R_RAIL} className="tl-rp-rail" />
        {bars.map((bar) => {
          const rect = barRect(bar.length, 0);
          return (
            <rect
              key={bar.index}
              data-cell={bar.index}
              x={f(rect.x)}
              y={f(rect.y)}
              width={f(rect.width)}
              height={f(rect.height)}
              rx={BAR_RX}
              transform={`rotate(${((bar.index + 0.5) * CELL_DEG).toFixed(3)} ${C} ${C})`}
              className={`tl-rp-bar${bar.idle ? " is-idle" : ""}${bar.plain ? " is-plain" : ""}`}
              style={tintStyle(day, bar.key)}
            />
          );
        })}
      </g>

      {/* 此刻 */}
      {day.isToday ? (
        <g data-rv="now" data-rv-at={Math.round(60 + (760 * nowAngle) / 360)} data-replay-scale="">
          <circle cx={f(nx)} cy={f(ny)} r="9" className="tl-rp-now-halo" />
          <circle cx={f(nx)} cy={f(ny)} r="4.5" className="tl-rp-now-dot" />
        </g>
      ) : null}

      {/* The hub: only a very faint neutral disc. */}
      <g data-rv="hub" className="tl-rp-hub-disc-group">
        <circle cx={C} cy={C} r={R_HUB} className="tl-rp-hub-disc" />
      </g>
    </svg>
  );
});

/** The hour numerals at a fixed size, where those hours of the local clock are, and 此刻. */
const Numerals = memo(function Numerals({ day }: { day: TimelineDay }) {
  const nowAngle = angleAt(day, nowOf(day));
  const nearNow = (deg: number) => {
    const distance = Math.abs(deg - nowAngle) % 360;
    return day.isToday && Math.min(distance, 360 - distance) < 7;
  };
  const [lx, ly] = polar(R_LABEL, nowAngle);
  return (
    <>
      {dialNumerals(day).map(({ hour, deg }, index) => {
        if (nearNow(deg)) return null;
        const [x, y] = polar(R_LABEL, deg);
        return (
          <span
            key={hour}
            className="tl-rp-hour num"
            data-rv="numeral"
            data-rv-at={60 + index * 95}
            data-replay-scale=""
            style={{ left: pct(x), top: pct(y) }}
          >
            {String(hour).padStart(2, "0")}
          </span>
        );
      })}
      {day.isToday ? (
        <span
          className="tl-rp-now-label"
          data-rv="numeral"
          data-rv-at={Math.round(60 + (760 * nowAngle) / 360)}
          data-replay-scale=""
          style={{ left: pct(lx), top: pct(ly) }}
        >
          此刻
        </span>
      ) : null}
    </>
  );
});

// ---------------------------------------------------------------------------------------------------------------
// The hand: the 回放 key's tower-clock hand in the dial's finer cut, straight out of the hub's edge, its spade short
// of the bars

const HandLayer = memo(function HandLayer({ handRef }: { handRef: RefObject<HTMLDivElement> }) {
  return (
    <div className="tl-rp-hand-layer" data-rv="hand" data-replay-core="hand" aria-hidden="true">
      <div className="tl-rp-hand" ref={handRef}>
        <TowerHand size={DIAL_UNITS} reach={HAND_REACH} root={HAND_ROOT} head={HAND_HEAD} stem={HAND_STEM} cut="dial" />
      </div>
    </div>
  );
});

// ---------------------------------------------------------------------------------------------------------------
// The hub: the software in 专注, or what else this instant is

const GLYPHS: Record<string, ReactNode> = {
  // nothing recorded: an empty, dashed dial
  blank: <circle cx="12" cy="12" r="7.5" strokeDasharray="2.6 3.3" />,
  fast: (
    <>
      <path d="M5 6.5 11 12l-6 5.5" />
      <path d="M13 6.5 19 12l-6 5.5" />
    </>
  ),
  desktop: (
    <>
      <rect x="4" y="5.5" width="16" height="10.5" rx="2" />
      <path d="M9 19.5h6M12 16v3.5" />
    </>
  ),
  hidden: (
    <>
      <path d="M4 12s3-5 8-5 8 5 8 5-3 5-8 5-8-5-8-5Z" />
      <path d="m6 18.5 12-13" />
    </>
  ),
};

/** What the hub shows: a software key, or one of the glyphs. */
const faceOf = (status: DockStatus, focusKey: string | null, fast: boolean) =>
  focusKey ?? (status === "blank" ? (fast ? "\u0000fast" : "\u0000blank") : `\u0000${status}`);

function HubFace({ day, face, leaving }: { day: TimelineDay; face: string; leaving?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (leaving) playOut(ref.current, [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(1.16)" }], 240);
    else playIn(ref.current, [{ offset: 0, opacity: 0, transform: "scale(0.7)" }], 280);
  }, [leaving]);
  let content: ReactNode;
  if (!face.startsWith("\u0000")) {
    const info = day.software.get(face);
    content = (
      <span className="tl-ico tl-rp-hub-ico">
        <SoftwareIcon app={{ display_name: info?.name ?? face, icon_url: info?.iconUrl ?? null }} size="sm" />
      </span>
    );
  } else {
    const glyph = face === "\u0000fast" ? "fast" : face === "\u0000desktop" || face === "\u0000hidden" ? face.slice(1) : "blank";
    content = (
      <span className={`tl-rp-hub-glyph${glyph === "fast" ? " is-fast" : ""}`}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          {GLYPHS[glyph]}
        </svg>
      </span>
    );
  }
  return (
    <span ref={ref} className={`tl-rp-hub-face${leaving ? " is-out" : ""}`} aria-hidden={leaving ? "true" : undefined}>
      {content}
    </span>
  );
}

/** The fast-forward chevrons breathe one after the other. */
function useFastPulse(root: RefObject<HTMLElement>, on: boolean) {
  useLayoutEffect(() => {
    const paths = root.current?.querySelectorAll<SVGPathElement>(".tl-rp-hub-face:not(.is-out) .tl-rp-hub-glyph.is-fast path");
    if (!on || !paths || motionReduced()) return;
    const made: Animation[] = [];
    paths.forEach((path, index) => {
      if (typeof path.animate !== "function") return;
      made.push(
        path.animate([{ opacity: 0.35 }, { opacity: 1, offset: 0.45 }, { opacity: 0.35 }], {
          duration: 1100 * motionScale(),
          delay: index * 180 * motionScale(),
          iterations: Infinity,
          easing: "cubic-bezier(0.4, 0, 0.6, 1)",
        }),
      );
    });
    return () => made.forEach((animation) => animation.cancel());
  }, [root, on]);
}

interface HubProps {
  day: TimelineDay;
  status: DockStatus;
  focusKey: string | null;
  idle: boolean;
  title: string;
  fast: boolean;
}

const Hub = memo(function Hub({ day, status, focusKey, idle, title, fast }: HubProps) {
  const face = faceOf(status, focusKey, fast);
  // The icon that just left stays a moment, fading under the new one.
  const [left, setLeft] = useState<string | null>(null);
  const shown = useRef(face);
  useLayoutEffect(() => {
    if (shown.current === face) return;
    const previous = shown.current;
    shown.current = face;
    if (motionReduced()) return;
    setLeft(previous);
    const timer = window.setTimeout(() => setLeft(null), 260 * motionScale());
    return () => window.clearTimeout(timer);
  }, [face]);
  const rootRef = useRef<HTMLDivElement>(null);
  useFastPulse(rootRef, fast);
  const nameRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    playIn(nameRef.current, [{ offset: 0, opacity: 0 }], 240, "linear");
  }, [title]);
  const tag = fast ? "快进 8×" : idle ? "挂机" : null;
  const tagRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (tag) playIn(tagRef.current, [{ offset: 0, opacity: 0, transform: "translateX(-50%) translateY(-5px) scale(0.8)" }], 260, "cubic-bezier(0.34, 1.4, 0.64, 1)");
  }, [tag]);

  return (
    <div className="tl-rp-hub-wrap" data-rv="hub" data-replay-core="hub" ref={rootRef}>
      <div className={`tl-rp-hub${idle ? " is-idle" : ""}`} data-status={status}>
        <span className="tl-rp-hub-icon">
          {left !== null && left !== face ? <HubFace key={`out-${left}`} day={day} face={left} leaving /> : null}
          <HubFace key={face} day={day} face={face} />
          {tag ? (
            <em key={tag} ref={tagRef} className="tl-rp-hub-tag">
              {tag}
            </em>
          ) : null}
        </span>
        <strong key={title} ref={nameRef} className="tl-rp-hub-name">
          {title}
        </strong>
      </div>
    </div>
  );
});

// ---------------------------------------------------------------------------------------------------------------
// The orbit: everything running at this instant

interface OrbitEntry {
  key: string;
  tier: DockTier;
}

interface Leaving extends OrbitEntry {
  id: number;
  angle: number;
}

let leavingId = 0;

function OrbitItem({ day, entry, angle, index, first }: { day: TimelineDay; entry: OrbitEntry; angle: number; index: number; first: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  // A newcomer springs out of the hub; whatever was there when the page came in takes part in the entrance.
  useLayoutEffect(() => {
    if (!first) playIn(ref.current, [{ offset: 0, opacity: 0, transform: orbitTransform(angle, "0px", 0.3) }], 480, "cubic-bezier(0.34, 1.42, 0.64, 1)");
    // Only on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <span
      ref={ref}
      className={`tl-rp-orbit-item is-${entry.tier}`}
      data-rv={first ? "orbit" : undefined}
      data-rv-at={first ? 380 + index * 45 : undefined}
      data-a={angle.toFixed(2)}
      data-replay-core="orbit"
      style={{ "--a": `${angle.toFixed(2)}deg`, ...tintStyle(day, entry.key) } as CSSProperties}
      title={softwareName(day, entry.key)}
    >
      <TrackIcon day={day} id={entry.key} size={28} />
    </span>
  );
}

function LeavingItem({ day, item }: { day: TimelineDay; item: Leaving }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    playOut(ref.current, [{ opacity: 1 }, { opacity: 0, transform: orbitTransform(item.angle, "0px", 0.3) }], 280);
  }, [item.angle]);
  return (
    <span
      ref={ref}
      className={`tl-rp-orbit-item is-${item.tier} is-out`}
      style={{ "--a": `${item.angle.toFixed(2)}deg` } as CSSProperties}
      aria-hidden="true"
      data-replay-core="orbit"
    >
      <TrackIcon day={day} id={item.key} size={28} />
    </span>
  );
}

interface OrbitProps {
  day: TimelineDay;
  entries: OrbitEntry[];
  overflow: number;
  /** `entries` and `overflow` as one string: the orbit renders again only when it changes. */
  signature: string;
}

const Orbit = memo(
  function Orbit({ day, entries, overflow }: OrbitProps) {
    const slots = entries.length + (overflow > 0 ? 1 : 0);
    const slotAngle = (index: number) => ((index + 0.5) / Math.max(1, slots)) * 360;
    // What was running when the page came in takes part in the entrance; anything that comes (back) later springs
    // out of the hub by itself. Another date has no entrance: everything it brings in springs.
    const first = useRef<{ date: string; keys: Set<string> } | null>(null);
    if (first.current === null) first.current = { date: day.date, keys: new Set(entries.map((entry) => entry.key)) };
    else if (first.current.date !== day.date) first.current = { date: day.date, keys: new Set() };
    const before = useRef(new Map<string, { tier: DockTier; angle: number }>());
    const [leaving, setLeaving] = useState<Leaving[]>([]);

    useLayoutEffect(() => {
      const current = new Map(entries.map((entry, index) => [entry.key, { tier: entry.tier, angle: slotAngle(index) }]));
      const gone: Leaving[] = [];
      for (const [key, was] of before.current) {
        if (current.has(key)) continue;
        first.current?.keys.delete(key);
        if (!motionReduced()) gone.push({ key, tier: was.tier, angle: was.angle, id: (leavingId += 1) });
      }
      before.current = current;
      if (gone.length === 0) return;
      setLeaving((list) => [...list, ...gone]);
      const ids = new Set(gone.map((item) => item.id));
      const timer = window.setTimeout(() => setLeaving((list) => list.filter((item) => !ids.has(item.id))), 300 * motionScale());
      return () => window.clearTimeout(timer);
      // The entries' identity changes exactly when the signature does (the memo below).
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [entries]);

    return (
      <>
        {leaving.map((item) => (
          <LeavingItem key={`out-${item.id}`} day={day} item={item} />
        ))}
        {entries.map((entry, index) => (
          <OrbitItem key={entry.key} day={day} entry={entry} angle={slotAngle(index)} index={index} first={first.current?.keys.has(entry.key) ?? false} />
        ))}
        {overflow > 0 ? (
          <span
            key="more"
            className="tl-rp-orbit-item is-more num"
            data-rv="orbit"
            data-rv-at={380 + (slots - 1) * 45}
            data-a={slotAngle(slots - 1).toFixed(2)}
            data-replay-core="orbit"
            style={{ "--a": `${slotAngle(slots - 1).toFixed(2)}deg` } as CSSProperties}
          >
            +{overflow}
          </span>
        ) : null}
      </>
    );
  },
  (previous, next) => previous.day === next.day && previous.signature === next.signature,
);

/** The ring round the orbit icon of the software in 专注: one element, so it travels when the 专注 changes hands. */
const FocusMark = memo(function FocusMark({ angle, style }: { angle: number | null; style: CSSProperties }) {
  // It keeps its last place while fading out, and always takes the short way round.
  const place = useRef<number | null>(null);
  if (angle !== null) {
    place.current = place.current === null ? angle : place.current + ((((angle - place.current) % 360) + 540) % 360) - 180;
  }
  return (
    <span className="tl-rp-mark-wrap" data-rv="mark" data-replay-core="mark" aria-hidden="true">
      <span
        className={`tl-rp-mark${angle !== null ? " is-on" : ""}`}
        style={{ "--a": `${(place.current ?? 0).toFixed(2)}deg`, ...style } as CSSProperties}
      />
    </span>
  );
});

// ---------------------------------------------------------------------------------------------------------------
// The card of the bar under the pointer

function BarCard({ day, bar, durationFormat }: { day: TimelineDay; bar: DialBar; durationFormat: DurationFormat }) {
  const ref = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const id = bar.key ?? HIDDEN;
  // 本段: the stretch of this software's 专注 that holds most of the cell.
  let band: { start: number; end: number; seconds: number } | null = null;
  let most = 0;
  for (const segment of day.focusSegments) {
    if (segment.end <= bar.start) continue;
    if (segment.start >= bar.end) break;
    if ((segment.focusHidden ? HIDDEN : segment.focusKey) !== id) continue;
    const overlap = Math.min(segment.end, bar.end) - Math.max(segment.start, bar.start);
    if (overlap > most) {
      most = overlap;
      band = segment;
    }
  }
  const from = band?.start ?? bar.start;
  const to = Math.min(band?.end ?? bar.end, nowOf(day));
  const seconds = band?.seconds ?? (to - from) / 1000;
  const name = bar.key === null ? "已隐藏软件" : softwareName(day, bar.key);
  const mid = (bar.index + 0.5) * CELL_DEG;

  // Beside its bar: outside the ring where the panel has room for it (towards the top and the bottom), else just
  // inside the ring. From bar to bar it glides; it pops up afresh when it first shows or changes sides.
  const side = useRef<"in" | "out" | null>(null);
  useLayoutEffect(() => {
    const card = ref.current;
    const dial = card?.parentElement;
    if (!card || !dial) return;
    const box = dial.getBoundingClientRect();
    const size = box.width;
    const unit = size / DIAL_UNITS;
    const rad = (mid * Math.PI) / 180;
    const [sin, cos] = [Math.sin(rad), Math.cos(rad)];
    const [w, h] = [card.offsetWidth, card.offsetHeight];
    const reach = Math.abs(sin) * (w / 2) + Math.abs(cos) * (h / 2);
    const spot = (radius: number) => ({ x: size / 2 + radius * sin - w / 2, y: size / 2 - radius * cos - h / 2 });
    const outer = spot((RING_OUT + 12) * unit + reach);
    const room = (card.closest("[data-replay-part='panel']") ?? dial).getBoundingClientRect();
    const fits =
      box.left + outer.x >= room.left + 10 &&
      box.left + outer.x + w <= room.right - 10 &&
      box.top + outer.y >= room.top + 10 &&
      box.top + outer.y + h <= room.bottom - 10;
    const next = fits ? "out" : "in";
    const { x, y } = fits ? outer : spot((R_ACTIVE - 6) * unit - reach);
    // It grows out of the edge nearest its bar.
    const towards = fits ? -1 : 1;
    const inner = innerRef.current;
    if (inner) inner.style.transformOrigin = `${(50 + towards * sin * 50).toFixed(0)}% ${(50 - towards * cos * 50).toFixed(0)}%`;
    const jump = side.current !== next;
    if (jump) card.style.transition = "none";
    card.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    if (jump) {
      void card.offsetWidth;
      card.style.transition = "";
      side.current = next;
      playIn(inner, [{ offset: 0, opacity: 0, transform: "scale(0.86)" }], 220);
    }
  }, [mid, name]);

  return (
    <div className="tl-rp-card" ref={ref} style={tintStyle(day, bar.key)}>
      <div className="tl-rp-card-in" ref={innerRef}>
        {bar.key !== null ? <TrackIcon day={day} id={bar.key} size={26} /> : null}
        <div>
          <b>{name}</b>
          <span>
            {bar.idle ? <em>挂机</em> : null}
            <i className="num">
              {clockLabel(day, from)}–{clockLabel(day, to)}
            </i>
            <i className="num">{formatDurationZh(seconds, durationFormat)}</i>
          </span>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// The dial

export function ReplayDial({ day, engine, moment, playing, durationFormat }: ReplayDialProps) {
  const uid = `tl-rp-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const rootRef = useRef<HTMLDivElement>(null);
  const handRef = useRef<HTMLDivElement>(null);
  const bars = useMemo(() => dialBars(day), [day]);
  const byCell = useMemo(() => {
    const cells: (DialBar | undefined)[] = new Array(DIAL_CELLS);
    for (const bar of bars) cells[bar.index] = bar;
    return cells;
  }, [bars]);
  const [hover, setHover] = useState<number | null>(null);
  const drag = useRef<{ deg: number } | null>(null);

  // The face was drawn (again): hand the engine what it writes to.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const hand = handRef.current;
    if (!root || !hand) return;
    const nodes: (SVGRectElement | undefined)[] = new Array(DIAL_CELLS);
    const lengths: number[] = new Array(DIAL_CELLS).fill(0);
    root.querySelectorAll<SVGRectElement>("rect[data-cell]").forEach((node) => {
      const index = Number(node.dataset.cell);
      nodes[index] = node;
      lengths[index] = byCell[index]?.length ?? 0;
    });
    engine.attachDial({ hand, sweep: root.querySelector<SVGElement>("[data-sweep]"), bars: nodes, lengths, slider: root });
    return () => engine.attachDial(null);
  }, [engine, byCell]);
  useLayoutEffect(() => engine.setSliderTitle(moment.title), [engine, moment.title]);

  // While the engine turns the hand (playback, a drag, a glide or sweep, the entrance's swing) the dial carries
  // `data-moving` and the hand turns as a layer of its own; once the engine's loop stops it is drawn from its
  // outline again, as crisp at rest as the mock's.
  useEffect(() => {
    const root = rootRef.current;
    const hand = handRef.current;
    if (!root || !hand || typeof MutationObserver === "undefined") return;
    let frame = 0;
    const watch = () => {
      if (engine.running || root.dataset.drag !== undefined) {
        frame = requestAnimationFrame(watch);
        return;
      }
      frame = 0;
      delete root.dataset.moving;
    };
    const observer = new MutationObserver(() => {
      root.dataset.moving = "";
      if (frame === 0) frame = requestAnimationFrame(watch);
    });
    observer.observe(hand, { attributes: true, attributeFilter: ["style"] });
    return () => {
      observer.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
      delete root.dataset.moving;
    };
  }, [engine]);

  const where = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return locate(event.clientX - (box.left + box.width / 2), event.clientY - (box.top + box.height / 2), box.width);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const { radius, deg } = where(event);
    const handDeg = angleAt(day, engine.handAt);
    const takesHand = onHand(radius, deg, handDeg);
    if (!takesHand && !inSeekZone(radius)) return;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // A pointer that cannot be captured still seeks where it went down.
    }
    const start = takesHand ? handDeg : deg;
    drag.current = { deg: start };
    engine.setDragging(true);
    event.currentTarget.dataset.drag = "";
    setHover(null);
    engine.seek(timeAtAngle(day, start));
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const { radius, deg } = where(event);
    if (drag.current) {
      const next = dragAngle(drag.current.deg, deg);
      // Across the top the hand stops at the end it came from, and stays there until the pointer comes back.
      if (next === deg) drag.current.deg = deg;
      engine.seek(timeAtAngle(day, next));
      return;
    }
    const band = inBarBand(radius);
    engine.hover(band ? deg / CELL_DEG : null);
    const cell = band ? cellAtAngle(deg) : -1;
    const next = cell >= 0 && byCell[cell] ? cell : null;
    const zone = inSeekZone(radius) ? "ring" : "";
    if (event.currentTarget.dataset.zone !== zone) event.currentTarget.dataset.zone = zone;
    if (next !== hover) setHover(next);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    engine.setDragging(false);
    delete event.currentTarget.dataset.drag;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Released already.
    }
  };

  const entries: OrbitEntry[] = moment.items.map((item) => ({ key: item.key, tier: item.tier }));
  const signature = `${entries.map((entry) => `${entry.key}\u0001${entry.tier}`).join("\u0002")}\u0003${moment.overflow}`;
  // The orbit's entries keep their identity while the signature does, so the orbit's effect runs only on a change.
  const stable = useRef({ signature: "", entries });
  if (stable.current.signature !== signature) stable.current = { signature, entries };
  const slots = entries.length + (moment.overflow > 0 ? 1 : 0);
  const focusAt = moment.focus === null ? -1 : entries.findIndex((entry) => entry.key === moment.focus?.key);
  const hovered = hover !== null ? byCell[hover] : undefined;
  const focusTint = tintStyle(day, moment.focus?.key ?? null);

  // For assistive technology the dial is a slider over the day's minutes. Its value (aria-valuenow, -valuetext) is
  // the engine's to write, at the readout's pace, not every frame. ← / → (the page's keys) step it; ↑ / ↓, Home
  // and End too.
  const minuteOf = (t: number) => Math.round((t - day.dayStart) / MINUTE);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const next =
      event.key === "Home"
        ? day.dayStart
        : event.key === "End"
          ? playbackEnd(day)
          : event.key === "ArrowUp"
            ? engine.playhead + (event.shiftKey ? MINUTE : KEY_STEP_MS)
            : event.key === "ArrowDown"
              ? engine.playhead - (event.shiftKey ? MINUTE : KEY_STEP_MS)
              : null;
    if (next === null) return;
    event.preventDefault();
    engine.seek(next);
  };

  return (
    <div
      className="tl-rp-dial"
      ref={rootRef}
      role="slider"
      tabIndex={0}
      aria-label="回放时刻"
      aria-valuemin={0}
      aria-valuemax={minuteOf(day.dayEnd)}
      onKeyDown={onKeyDown}
      data-replay-dial=""
      data-status={moment.status}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={() => {
        setHover(null);
        engine.hover(null);
      }}
    >
      <DialFace day={day} bars={bars} uid={uid} />
      <Numerals day={day} />
      <Orbit day={day} entries={stable.current.entries} overflow={moment.overflow} signature={signature} />
      <FocusMark angle={focusAt < 0 ? null : ((focusAt + 0.5) / Math.max(1, slots)) * 360} style={focusTint} />
      <HandLayer handRef={handRef} />
      <Hub
        day={day}
        status={moment.status}
        focusKey={moment.focus?.key ?? null}
        idle={moment.idle}
        title={moment.title}
        fast={playing && moment.blank}
      />
      {hovered ? <BarCard day={day} bar={hovered} durationFormat={durationFormat} /> : null}
    </div>
  );
}
