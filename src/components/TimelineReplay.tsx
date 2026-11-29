import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DurationFormat } from "../api";
import { motionReduced, motionScale } from "../motion";
import { KEY_STEP_MS, playbackEnd, playbackStart, sweepMs } from "../timeline/dial";
import { initialPlayhead, type TimelineDay } from "../timeline/model";
import { momentAt, momentKey, type Moment } from "../timeline/replayMoment";
import { HelpPopover } from "./ActiveTimeHelpPopover";
import { ReplayDial } from "./ReplayDial";
import { ReplayEngine } from "./replayEngine";
import { REPLAY_REVEAL_MS, runEntrance } from "./replayEntrance";
import { ReplayReadout } from "./ReplayReadout";
import { ReplayTransport, type ReplaySpeed } from "./ReplayTransport";
import "./TimelineReplay.css";

export { REPLAY_REVEAL_MS };

/**
 * 回放 (v0.5.0 redesign): the day replayed on a dial (ReplayDial), an e-ink readout of the instant the hand shows
 * (ReplayReadout) and the transport (ReplayTransport). The timeline page shows it in place of its main view.
 *
 * Playback runs the day at 10 minutes, 30 minutes or an hour a second, fast-forwards through stretches nothing was
 * recorded in, and eases to a stop at 此刻 (today) or the day's end. A click on the outer band or a drag of the hand
 * seeks; the pointer over the bars reads a cell. Keys (outside fields and dialogs): Space plays or pauses, ← / →
 * step a quarter hour of the clock (Shift: a minute), Esc returns. For assistive technology the dial is a slider.
 *
 * Performance: one ReplayEngine writes everything that moves frame by frame (the hand, the lit and swollen bars,
 * the inked scale, the clock, the 本段 bar) straight to the DOM; this component renders again only when what the
 * readout says changes (`momentKey`), at most every HOLD_MS while playing. Paused with the pointer away, no
 * animation frame is asked for.
 *
 * DOM hooks for a transition (see also ReplayDial):
 *   .tl-replay[data-reveal="hidden|in|shown"]   the page root; `hidden` shows only the dial's 专注 ring
 *   [data-replay-part="panel"]            the dial panel's box; its glass is [data-replay-part="glass"]
 *   [data-replay-part="back" | "help"]    返回时间轴 and the ? key, over the panel
 *   [data-replay-part="dial"]             the dial's box (a size container); the dial is [data-replay-dial] inside
 *   [data-replay-part="readout" | "transport"]   the two panels on the right
 *   [data-rv]                             every part the entrance brings in (replayEntrance.ts REVEAL_PARTS)
 */
export interface TimelineReplayProps {
  day: TimelineDay;
  durationFormat: DurationFormat;
  /** 返回时间轴 (the key or Esc), with the instant the hand shows. */
  onClose: (t: number) => void;
  /** Where the hand starts; the day's initial playhead (此刻 today) by default. */
  initialT?: number;
  /**
   * The entrance. `in` (default): it plays when the page mounts, and again when this turns from `hidden`.
   * `hidden`: only the dial's 专注 ring shows and the hand waits at 00, for a transition to land on.
   * `shown`: no entrance, everything is simply there (the page dissolves in as a whole, 减少动画); turning from
   * `shown` to `in` plays nothing either.
   */
  reveal?: ReplayReveal;
  /** 0..1 of REPLAY_REVEAL_MS: the entrance held at that point (a transition's frozen frames). */
  revealAt?: number | null;
}

export type ReplayReveal = "hidden" | "in" | "shown";

const MINUTE = 60_000;

export function TimelineReplay({ day, durationFormat, onClose, initialT, reveal = "in", revealAt = null }: TimelineReplayProps) {
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<ReplaySpeed>(60);
  const live = useRef({ day, durationFormat, onClose });
  live.current = { day, durationFormat, onClose };

  // The engine lives as long as the page. It tells the page what to say; the page renders only when that changes.
  const keyRef = useRef("");
  const [moment, setMoment] = useState<Moment | null>(null);
  const describe = useCallback((t: number) => {
    const { day: current, durationFormat: format } = live.current;
    const next = momentAt(current, t);
    const key = momentKey(current, next, format);
    if (key === keyRef.current) return;
    keyRef.current = key;
    setMoment(next);
  }, []);
  const engineRef = useRef<ReplayEngine | null>(null);
  if (engineRef.current === null) {
    engineRef.current = new ReplayEngine(day, initialT ?? initialPlayhead(day), {
      onSay: (t) => describe(t),
      onStop: () => setPlaying(false),
    });
  }
  const engine = engineRef.current;
  const shown = moment ?? momentAt(day, engine.playhead);

  // A new read: another date starts over at its initial playhead, a refresh of the same day keeps the playhead.
  const dayRef = useRef(day);
  useLayoutEffect(() => {
    if (dayRef.current !== day) {
      if (dayRef.current.date !== day.date) setPlaying(false);
      dayRef.current = day;
      engine.setDay(day, initialPlayhead(day));
    }
    describe(engine.playhead);
  }, [engine, day, durationFormat, describe]);

  useLayoutEffect(() => engine.setPlaying(playing), [engine, playing]);
  useLayoutEffect(() => engine.setSpeed(speed), [engine, speed]);
  useLayoutEffect(() => engine.setRange(shown.range), [engine, shown.range]);

  const clockRef = useRef<HTMLElement>(null);
  const zoneRef = useRef<HTMLElement>(null);
  const segmentRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    engine.attachReadout({ clock: clockRef.current, zone: zoneRef.current, segment: segmentRef.current });
  }, [engine]);
  useEffect(() => () => engine.dispose(), [engine]);

  // The entrance: the CSS-free part (replayEntrance.ts) and the hand's swing (the engine). A page that was simply
  // there (`shown`) never plays it afterwards.
  const rootRef = useRef<HTMLDivElement>(null);
  const revealedRef = useRef<ReplayReveal | null>(null);
  useLayoutEffect(() => {
    const was = revealedRef.current;
    revealedRef.current = reveal === "in" && was === "shown" ? "shown" : reveal;
    if (revealedRef.current === "shown") {
      engine.reveal("shown", null, REPLAY_REVEAL_MS);
      return;
    }
    engine.reveal(reveal, revealAt, REPLAY_REVEAL_MS);
    const root = rootRef.current;
    if (reveal !== "in" || !root) return;
    const made = runEntrance(root, revealAt);
    return () => made.forEach((animation) => animation.cancel());
  }, [engine, reveal, revealAt]);

  // Transport. 从头开始 sweeps the hand back to the day's first record; what was playing plays on from there.
  const resume = useRef(0);
  const restart = useCallback(
    (thenPlay: boolean) => {
      const current = live.current.day;
      const first = playbackStart(current);
      window.clearTimeout(resume.current);
      const deg = (Math.abs(engine.handAt - first) / (current.dayEnd - current.dayStart)) * 360;
      engine.setPlaying(false);
      setPlaying(false);
      engine.seek(first);
      if (!thenPlay) return;
      const wait = motionReduced() ? 0 : sweepMs(deg) * motionScale();
      resume.current = window.setTimeout(() => setPlaying(true), wait);
    },
    [engine],
  );
  const toggle = useCallback(() => {
    window.clearTimeout(resume.current);
    if (engine.isPlaying) {
      engine.setPlaying(false);
      setPlaying(false);
      return;
    }
    // At the end there is nothing left to play: start over.
    if (engine.playhead >= playbackEnd(live.current.day) - 1000) restart(true);
    else setPlaying(true);
  }, [engine, restart]);
  const onRestart = useCallback(() => restart(engine.isPlaying), [engine, restart]);
  const close = useCallback(() => {
    window.clearTimeout(resume.current);
    engine.setPlaying(false);
    live.current.onClose(engine.handAt);
  }, [engine]);
  useEffect(() => () => window.clearTimeout(resume.current), []);

  // Keys, while the page is shown and no field, dialog or popover takes them.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
      if (rootRef.current?.closest("[inert]")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        return;
      }
      if (event.key === " " || event.key === "Spacebar") {
        // A focused key answers Space itself.
        if (target?.closest("button, a, [role='button']")) return;
        event.preventDefault();
        toggle();
        return;
      }
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        const step = event.shiftKey ? MINUTE : KEY_STEP_MS;
        engine.seek(engine.playhead + (event.key === "ArrowLeft" ? -step : step));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [engine, toggle, close]);

  return (
    <div className="tl-replay" ref={rootRef} data-reveal={reveal} tabIndex={-1} role="region" aria-label="回放">
      <section className="tl-rp-panel" data-replay-part="panel" aria-label="回放表盘">
        <div className="panel tl-rp-glass" data-rv="glass" data-replay-part="glass" aria-hidden="true" />
        <button type="button" className="button tl-rp-key tl-rp-back" data-rv="key" data-replay-part="back" onClick={close}>
          <BackGlyph />
          返回时间轴
        </button>
        <span className="tl-rp-help" data-rv="key" data-replay-part="help">
          <HelpPopover label="回放表盘怎么看" title="回放表盘怎么看？" align="end">
            <p>外圈一根条是一刻钟，颜色是这一刻钟里专注最多的软件。条越长，活跃越多；镂空的条以挂机为主；没有专注的时段不画条。指针走过的条是全色的。</p>
            <p>中间是这一刻专注的软件，围着它的是同时在运行的软件：大的有窗口，小的在后台，带色环的正在专注。</p>
            <p>点外圈或拖动指针可以跳到任意时刻；空格播放或暂停，方向键前后一刻钟，Esc 返回时间轴。橙点是此刻，没在记录的时段会自动快进。</p>
          </HelpPopover>
        </span>
        <div className="tl-rp-dial-box" data-replay-part="dial">
          <ReplayDial day={day} engine={engine} moment={shown} playing={playing} durationFormat={durationFormat} />
        </div>
      </section>

      <div className="tl-rp-side">
        <section className="panel tl-rp-readout" data-rv="side" data-replay-part="readout" aria-label="回放读数">
          <ReplayReadout day={day} moment={shown} durationFormat={durationFormat} playing={playing} clockRef={clockRef} zoneRef={zoneRef} segmentRef={segmentRef} />
        </section>
        <section className="panel tl-rp-transport" data-rv="side" data-rv-at="710" data-replay-part="transport" aria-label="回放控制">
          <ReplayTransport playing={playing} speed={speed} onToggle={toggle} onRestart={onRestart} onSpeed={setSpeed} />
        </section>
      </div>
    </div>
  );
}

const BackGlyph = () => (
  <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M7.5 2 3.5 6l4 4" />
  </svg>
);
