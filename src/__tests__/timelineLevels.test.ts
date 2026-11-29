import { describe, expect, it } from "vitest";
import { levelsOf, rectRadius, toPx, type LevelSeg, type PxSeg } from "../timeline/levels";
import { buildDay, h, HOUR, MINUTE, stressSpec, T0, T_END } from "./support/timelineDayBuilder";

const plain = (segs: LevelSeg[]) => segs.map(({ start, end, level, kind }) => ({ start, end, level, kind }));

/** A 视窗 of the whole fixture day, `width` px wide. */
function fullView(width: number) {
  const view = { start: T0, end: T_END };
  const scale = (t: number) => ((t - view.start) / (view.end - view.start)) * width;
  return { view, scale, width };
}

function expectClean(px: PxSeg[], width: number) {
  px.forEach((seg, index) => {
    expect(Number.isInteger(seg.x0) && Number.isInteger(seg.x1)).toBe(true);
    expect(seg.x0).toBeGreaterThanOrEqual(0);
    expect(seg.x1).toBeLessThanOrEqual(width);
    expect(seg.x1 - seg.x0).toBeGreaterThanOrEqual(seg.level === 1 ? 1 : 2);
    if (index > 0) expect(seg.x0).toBeGreaterThanOrEqual(px[index - 1].x1);
  });
}

describe("levelsOf", () => {
  it("is empty on an empty day", () => {
    expect(levelsOf(buildDay({}), "app:a")).toEqual([]);
  });

  it("runs to the end of a 25-hour day and stops at the end of a 23-hour one", () => {
    const long = buildDay({
      dayHours: 25,
      segments: [{ start: h(22), end: T0 + 25 * HOUR, key: "app:a", reason: "tracker_started" }],
      running: [{ key: "app:a", run: [[h(22), T0 + 25 * HOUR]], windows: [[h(22), T0 + 25 * HOUR]] }],
    });
    expect(plain(levelsOf(long, "app:a"))).toEqual([{ start: h(22), end: T0 + 25 * HOUR, level: 3, kind: "活跃" }]);
    const short = buildDay({
      dayHours: 23,
      segments: [{ start: h(21), end: T0 + 23 * HOUR, key: "app:b", reason: "tracker_started" }],
      running: [{ key: "app:a", run: [[h(21), T0 + 24 * HOUR]] }],
    });
    expect(plain(levelsOf(short, "app:a"))).toEqual([{ start: h(21), end: T0 + 23 * HOUR, level: 1, kind: "后台" }]);
  });

  it("shows the highest level that holds: 活跃 over 挂机 over 窗口 / 后台, nothing where it did not run", () => {
    const day = buildDay({
      segments: [
        { start: h(9), end: h(9, 30), key: "app:a", reason: "tracker_started" },
        { start: h(9, 30), end: h(10), key: "app:a", active: false, reason: "activity_changed" },
        { start: h(10), end: h(11), key: null },
      ],
      running: [{ key: "app:a", run: [[h(9), h(12)], [h(13), h(14)]], windows: [[h(9), h(10, 30)]] }],
    });
    expect(plain(levelsOf(day, "app:a"))).toEqual([
      { start: h(9), end: h(9, 30), level: 3, kind: "活跃" },
      { start: h(9, 30), end: h(10), level: 2, kind: "挂机" },
      { start: h(10), end: h(10, 30), level: 1, kind: "窗口" },
      { start: h(10, 30), end: h(12), level: 1, kind: "后台" },
      { start: h(13), end: h(14), level: 1, kind: "后台" },
    ]);
    expect(levelsOf(day, "app:a")).toBe(levelsOf(day, "app:a"));
    expect(levelsOf(day, "app:none")).toEqual([]);
  });

  it("calls time before per-segment collection 运行", () => {
    const before = buildDay({ status: "before_collection", running: [{ key: "app:a", run: [[h(8), h(10)]] }] });
    expect(plain(levelsOf(before, "app:a"))).toEqual([{ start: h(8), end: h(10), level: 1, kind: "运行" }]);

    const started = buildDay({
      status: "collection_started",
      collectionStartedAt: h(12),
      segments: [{ start: h(12), end: h(13), key: "app:a", reason: "tracker_started" }],
      running: [{ key: "app:a", run: [[h(11), h(14)]], windows: [[h(12), h(13)]] }],
    });
    expect(plain(levelsOf(started, "app:a"))).toEqual([
      { start: h(11), end: h(12), level: 1, kind: "运行" },
      { start: h(12), end: h(13), level: 3, kind: "活跃" },
      { start: h(13), end: h(14), level: 1, kind: "后台" },
    ]);
  });

  it("lets the higher level win where a clock change makes records overlap", () => {
    const day = buildDay({
      segments: [
        { start: h(10), end: h(11), key: "app:a", reason: "tracker_started" },
        // The clock is set back: rows overlapping the hour before.
        { start: h(10, 30), end: h(10, 45), key: "app:a", active: false, reason: "clock_rollback" },
        { start: h(10, 45), end: h(11, 15), key: "app:b" },
        { start: h(11, 15), end: h(11, 40), key: "app:a", active: false },
      ],
      running: [
        { key: "app:a", run: [[h(10), h(12)]], windows: [[h(10), h(12)]] },
        { key: "app:b", run: [[h(10), h(12)]], windows: [[h(10, 45), h(11, 15)]] },
      ],
    });
    expect(plain(levelsOf(day, "app:a"))).toEqual([
      { start: h(10), end: h(11), level: 3, kind: "活跃" },
      { start: h(11), end: h(11, 15), level: 1, kind: "窗口" },
      { start: h(11, 15), end: h(11, 40), level: 2, kind: "挂机" },
      { start: h(11, 40), end: h(12), level: 1, kind: "窗口" },
    ]);
    for (const key of ["app:a", "app:b"]) {
      const segs = levelsOf(day, key);
      segs.forEach((seg, index) => index > 0 && expect(seg.start).toBeGreaterThanOrEqual(segs[index - 1].end));
    }
  });

  it("cuts today at 此刻", () => {
    const day = buildDay({
      generatedAt: h(11),
      segments: [{ start: h(9), end: h(11), key: "app:a", reason: "tracker_started" }],
      running: [{ key: "app:a", run: [[h(9), h(11)]], windows: [[h(9), h(11)]] }, { key: "app:b", run: [[h(8), h(12)]] }],
    });
    expect(plain(levelsOf(day, "app:b"))).toEqual([{ start: h(8), end: h(11), level: 1, kind: "后台" }]);
  });

  it("gives no software a level for a hidden software's 专注", () => {
    const day = buildDay({
      segments: [{ start: h(9), end: h(10), key: "app:secret", hidden: true, reason: "tracker_started" }],
      running: [{ key: "app:a", run: [[h(9), h(10)]] }],
    });
    expect(plain(levelsOf(day, "app:a"))).toEqual([{ start: h(9), end: h(10), level: 1, kind: "后台" }]);
    expect(levelsOf(day, "app:secret")).toEqual([]);
  });
});

describe("toPx", () => {
  // 1440 px for the day: one minute per px.
  const { view, scale, width } = fullView(1440);
  const seg = (start: number, end: number, level: 1 | 2 | 3, kind: LevelSeg["kind"]): LevelSeg => ({ start, end, level, kind });

  it("draws nothing without a width or a 视窗", () => {
    expect(toPx([seg(h(9), h(10), 1, "后台")], view, scale, 0)).toEqual([]);
    expect(toPx([seg(h(9), h(10), 1, "后台")], { start: T0, end: T0 }, scale, width)).toEqual([]);
  });

  it("clips to the 视窗 and rounds to whole pixels", () => {
    const narrow = { start: h(9, 30), end: h(10, 30) };
    const narrowScale = (t: number) => ((t - narrow.start) / (narrow.end - narrow.start)) * 600;
    const px = toPx([seg(h(9), h(10), 3, "活跃"), seg(h(10), h(11), 1, "窗口")], narrow, narrowScale, 600);
    expect(px.map(({ x0, x1, level, kind, from, to }) => ({ x0, x1, level, kind, from, to }))).toEqual([
      { x0: 0, x1: 300, level: 3, kind: "活跃", from: h(9, 30), to: h(10) },
      { x0: 300, x1: 600, level: 1, kind: "窗口", from: h(10), to: h(10, 30) },
    ]);
  });

  it("joins neighbours of one level under 1px apart and drops slivers under 0.5px", () => {
    const px = toPx(
      [
        seg(h(9), h(9, 10), 1, "窗口"),
        // 18 s later (0.3 px): one line, the kind that holds most of it.
        seg(h(9, 10, 18), h(9, 30), 1, "后台"),
        seg(h(10), h(10, 10), 3, "活跃"),
        // A 12 s sliver of 挂机 (0.2 px) is dropped, and the two 活跃 blocks around it join.
        seg(h(10, 10), h(10, 10, 12), 2, "挂机"),
        seg(h(10, 10, 12), h(10, 20), 3, "活跃"),
      ],
      view,
      scale,
      width,
    );
    expect(px.map(({ x0, x1, level, kind }) => ({ x0, x1, level, kind }))).toEqual([
      { x0: 540, x1: 570, level: 1, kind: "后台" },
      { x0: 600, x1: 620, level: 3, kind: "活跃" },
    ]);
    expect(px[0].byKind).toEqual({ 窗口: 10 * MINUTE, 后台: 20 * MINUTE - 18_000 });
    expect(px[1].ms).toBe(20 * MINUTE - 12_000);
  });

  it("widens a short block to 2px and lets it cut back the line beside it, flagging blocks that touch", () => {
    const px = toPx(
      [
        seg(h(9), h(10), 1, "窗口"),
        // 48 s of 活跃 (0.8 px) grows to 2 px.
        seg(h(10), h(10, 0, 48), 3, "活跃"),
        seg(h(10, 0, 48), h(10, 30), 2, "挂机"),
        seg(h(10, 30), h(11), 1, "后台"),
      ],
      view,
      scale,
      width,
    );
    expectClean(px, width);
    expect(px.map(({ x0, x1, level, joinL, joinR }) => ({ x0, x1, level, joinL, joinR }))).toEqual([
      // Widened about its centre (600.4 px), so the line before it gives up a pixel.
      { x0: 540, x1: 599, level: 1, joinL: false, joinR: false },
      { x0: 599, x1: 601, level: 3, joinL: false, joinR: true },
      { x0: 601, x1: 630, level: 2, joinL: true, joinR: false },
      { x0: 630, x1: 660, level: 1, joinL: false, joinR: false },
    ]);
  });

  it("keeps the higher level in place where rounding makes two segments meet", () => {
    const px = toPx([seg(h(9), h(9, 3, 40), 1, "后台"), seg(h(9, 3, 40), h(9, 4, 10), 3, "活跃")], view, scale, width);
    expectClean(px, width);
    const block = px.find((item) => item.level === 3)!;
    expect(block.x1 - block.x0).toBe(2);
    const line = px.find((item) => item.level === 1)!;
    expect(line.x1).toBeLessThanOrEqual(block.x0);
  });
});

describe("rectRadius", () => {
  it("is a rounded rectangle at every size, never a pill", () => {
    expect(rectRadius(2, 24)).toBe(0);
    expect(rectRadius(24, 2)).toBe(0);
    expect(rectRadius(3, 24)).toBe(0.75);
    expect(rectRadius(5, 24)).toBe(1);
    expect(rectRadius(6, 24)).toBe(1.5);
    expect(rectRadius(40, 24)).toBe(3);
    expect(rectRadius(40, 8)).toBe(2);
  });
});

describe("专注 counts as 窗口", () => {
  // app:stream is tray-only (no taskbar window) and has the 专注 10:00–11:00, 挂机 10:40–11:00.
  const day = () =>
    buildDay({
      segments: [
        { start: h(10), end: h(10, 40), key: "app:stream", reason: "tracker_started" },
        { start: h(10, 40), end: h(11), key: "app:stream", active: false, reason: "activity_changed" },
      ],
      running: [{ key: "app:stream", run: [[h(9), h(12)]] }],
    });

  it("draws 窗口 under the 专注 of a software without a taskbar window, and 后台 only around it", () => {
    const stream = day().running.get("app:stream")!;
    expect(stream.pieces.filter((piece) => piece.kind === "window")).toEqual([{ start: h(10), end: h(11), kind: "window" }]);
    expect(plain(levelsOf(day(), "app:stream"))).toEqual([
      { start: h(9), end: h(10), level: 1, kind: "后台" },
      { start: h(10), end: h(10, 40), level: 3, kind: "活跃" },
      { start: h(10, 40), end: h(11), level: 2, kind: "挂机" },
      { start: h(11), end: h(12), level: 1, kind: "后台" },
    ]);
  });

  it("keeps 运行 ⊇ 窗口 ⊇ 专注 for every software of the ?stress-sized day", () => {
    const stress = buildDay(stressSpec(5000));
    const inside = (span: { start: number; end: number }, list: { start: number; end: number }[]) =>
      list.some((item) => item.start <= span.start && span.end <= item.end);
    for (const [key, focus] of stress.focusByKey) {
      const entry = stress.running.get(key)!;
      for (const span of focus) expect(inside(span, entry.windows)).toBe(true);
      for (const span of entry.windows) expect(inside(span, entry.run)).toBe(true);
    }
  });
});

describe("the ?stress-sized day", () => {
  it("draws every software's lane for a full-day 视窗 without an algorithmic blow-up, the same every time", () => {
    const { view, scale, width } = fullView(1400);
    // Warm the JIT on one day, then time a fresh one (levelsOf memoises per day). About 20 ms here; the limit only
    // catches a slower algorithm, since the suite runs at low priority beside other load. The frame budget itself
    // is measured in the app (plan task 9), not in this suite.
    const warm = buildDay(stressSpec(5000));
    for (const key of warm.running.keys()) toPx(levelsOf(warm, key), view, scale, width);
    const day = buildDay(stressSpec(5000));
    expect(day.segments).toHaveLength(5000);
    const keys = [...day.running.keys()];

    const started = performance.now();
    const drawn = keys.map((key) => toPx(levelsOf(day, key), view, scale, width));
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(250);

    drawn.forEach((px) => expectClean(px, width));
    expect(drawn.some((px) => px.some((item) => item.level === 3))).toBe(true);
    expect(drawn.some((px) => px.some((item) => item.level === 2))).toBe(true);

    const again = buildDay(stressSpec(5000));
    expect(keys.map((key) => levelsOf(again, key))).toEqual(keys.map((key) => levelsOf(day, key)));
    expect(keys.map((key) => toPx(levelsOf(again, key), view, scale, width))).toEqual(drawn);
  });
});
