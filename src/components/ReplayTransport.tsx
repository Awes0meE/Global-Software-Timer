import { memo, useLayoutEffect, useRef } from "react";
import { useSelectionGlide } from "../motion";
import { playIn } from "./replayEntrance";

/** The replay speeds, in minutes of the day per second. */
export const REPLAY_SPEEDS = [
  { id: 10, label: "10分钟/秒" },
  { id: 30, label: "30分钟/秒" },
  { id: 60, label: "1小时/秒" },
] as const;

export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number]["id"];

export interface ReplayTransportProps {
  playing: boolean;
  speed: ReplaySpeed;
  onToggle: () => void;
  onRestart: () => void;
  onSpeed: (speed: ReplaySpeed) => void;
}

/** 播放 and 暂停 are one glyph: the triangle's two halves straighten into the two bars. */
const PlayPause = ({ playing }: { playing: boolean }) => (
  <svg className="tl-rp-pp" viewBox="0 0 14 14" width="14" height="14" aria-hidden="true">
    <path d={playing ? "M2.9 2.2L5.7 2.2L5.7 11.8L2.9 11.8Z" : "M3.6 2L7.7 4.5L7.7 9.5L3.6 12Z"} />
    <path d={playing ? "M8.3 2.2L11.1 2.2L11.1 11.8L8.3 11.8Z" : "M7.7 4.5L11.8 7L11.8 7L7.7 9.5Z"} />
  </svg>
);

export const RestartGlyph = () => (
  <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M2.4 7a4.6 4.6 0 1 0 1.5-3.4" />
    <path d="M2.2 1.8v2.6h2.6" />
  </svg>
);

/** The play key's word rises in when it changes. */
function KeyWord({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    playIn(ref.current, [{ offset: 0, opacity: 0, transform: "translateY(5px)" }], 220);
  }, [text]);
  return (
    <span className="tl-rp-play-word">
      <span ref={ref}>{text}</span>
    </span>
  );
}

/** Under the readout: play / pause, 从头开始 and the three speeds. */
export const ReplayTransport = memo(function ReplayTransport({ playing, speed, onToggle, onRestart, onSpeed }: ReplayTransportProps) {
  const speeds = useRef<HTMLDivElement>(null);
  useSelectionGlide(speeds, ".segmented-option.is-selected", speed);
  const turnRef = useRef<HTMLSpanElement>(null);
  return (
    <>
      <div className="tl-rp-keys">
        <button type="button" className="button button-primary tl-rp-key tl-rp-play" aria-pressed={playing} onClick={onToggle}>
          <PlayPause playing={playing} />
          <KeyWord text={playing ? "暂停" : "播放"} />
        </button>
        <button
          type="button"
          className="button tl-rp-key tl-rp-restart"
          onClick={() => {
            // Each press turns the arrow once round.
            playIn(turnRef.current, [{ offset: 0, transform: "rotate(360deg)" }], 620, "cubic-bezier(0.3, 0, 0.2, 1)");
            onRestart();
          }}
        >
          <span ref={turnRef} className="tl-rp-turn">
            <RestartGlyph />
          </span>
          从头开始
        </button>
      </div>
      <div className="segmented tl-rp-speeds" role="group" aria-label="回放速度" ref={speeds}>
        {REPLAY_SPEEDS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`segmented-option${speed === item.id ? " is-selected" : ""}`}
            aria-pressed={speed === item.id}
            onClick={() => onSpeed(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
    </>
  );
});
