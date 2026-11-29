// The replay page's frame loop on its own (ReplayEngine), with a fake frame clock. Hand-built fixture day, not
// real usage records.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReplayEngine } from "../components/replayEngine";
import { angleAt, playbackEnd } from "../timeline/dial";
import { at, DAY_END, timelineFixture } from "./support/timelineFixture";

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

function engineAt(t: number, day = timelineFixture()) {
  const onSay = vi.fn();
  const onStop = vi.fn();
  const engine = new ReplayEngine(day, t, { onSay, onStop });
  const hand = document.createElement("div");
  engine.attachDial({ hand, sweep: null, bars: [], lengths: [] });
  engine.reveal("shown", null, 1400);
  const handDeg = () => Number(/rotate\(([-\d.]+)deg\)/.exec(hand.style.transform)?.[1]);
  return { engine, day, onSay, onStop, handDeg };
}

const run = (ms: number) => vi.advanceTimersByTime(ms);

describe("ReplayEngine", () => {
  it("lands exactly at the day's end and says it stopped once", () => {
    const { engine, onStop, handDeg } = engineAt(at(23, 50));
    engine.setPlaying(true);
    run(5000);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(engine.isPlaying).toBe(false);
    expect(engine.playhead).toBe(DAY_END);
    expect(engine.handAt).toBe(DAY_END);
    expect(handDeg()).toBe(360);
    expect(engine.running).toBe(false);
  });

  it("sweeps a long way over, and follows a short one on a spring", () => {
    const { engine, day, handDeg } = engineAt(at(6));
    engine.seek(at(18));
    run(100);
    // Under way, through the day (never across 00:00).
    expect(engine.handAt).toBeGreaterThan(at(6));
    expect(engine.handAt).toBeLessThan(at(18));
    run(2000);
    expect(engine.handAt).toBe(at(18));
    expect(handDeg()).toBeCloseTo(angleAt(day, at(18)), 6);
    expect(engine.running).toBe(false);
    engine.seek(at(18, 15));
    run(16);
    expect(engine.handAt).toBeGreaterThan(at(18));
    expect(engine.handAt).toBeLessThan(at(18, 15));
    run(2000);
    expect(engine.handAt).toBe(at(18, 15));
  });

  it("stops its frames on dispose and starts again when moved", () => {
    const { engine } = engineAt(at(6));
    engine.seek(at(7));
    expect(engine.running).toBe(true);
    engine.dispose();
    expect(engine.running).toBe(false);
    engine.seek(at(8));
    expect(engine.running).toBe(true);
    run(3000);
    expect(engine.handAt).toBe(at(8));
    expect(engine.running).toBe(false);
  });

  it("keeps a hand resting at 此刻 at 此刻 as a refresh moves it on, and keeps any other place", () => {
    const today = timelineFixture({ generatedAt: at(12, 10) });
    const { engine } = engineAt(at(12, 10), today);
    const later = timelineFixture({ generatedAt: at(12, 11) });
    engine.setDay(later, at(12, 11));
    run(2000);
    expect(engine.playhead).toBe(playbackEnd(later));
    expect(engine.handAt).toBe(at(12, 11));

    const elsewhere = engineAt(at(11), today).engine;
    elsewhere.setDay(later, at(12, 11));
    run(2000);
    expect(elsewhere.playhead).toBe(at(11));
  });

  it("puts the hand in place at once when shown, waits at 00 when hidden", () => {
    const { engine, day, handDeg } = engineAt(at(12));
    expect(handDeg()).toBeCloseTo(angleAt(day, at(12)), 6);
    engine.reveal("hidden", null, 1400);
    expect(handDeg()).toBe(0);
    engine.reveal("shown", null, 1400);
    expect(handDeg()).toBeCloseTo(180, 6);
  });
});
