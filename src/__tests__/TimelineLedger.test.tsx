import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DurationFormat } from "../api";
import { TimelineLedger } from "../components/TimelineLedger";
import type { Viewport } from "../timeline/geometry";
import { parseTimeline, type TimelineDay } from "../timeline/model";
import { colorProperty } from "../timeline/palette";
import { at, BANNED_WORDS, DAY_END, DAY_START, timelineFixture } from "./support/timelineFixture";
import panelsCss from "../components/TimelinePanels.css?raw";
import { parseRules } from "./support/css";
import { createHoverStore } from "../timeline/hoverStore";
import { buildSummary, h, HOUR, MINUTE, T0, T_END } from "./support/timelineDayBuilder";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const FULL: Viewport = { start: DAY_START, end: DAY_END };

function setup({
  day = timelineFixture(),
  view = FULL,
  spotlightKey = null,
  durationFormat = "decimal_hours",
}: {
  day?: TimelineDay;
  view?: Viewport;
  spotlightKey?: string | null;
  durationFormat?: DurationFormat;
} = {}) {
  const onSpotlightChange = vi.fn();
  const props = { day, view, spotlightKey, durationFormat, onSpotlightChange };
  const result = render(<TimelineLedger {...props} />);
  return { ...result, props, onSpotlightChange };
}

const headers = () => screen.getAllByRole("columnheader").map((cell) => cell.textContent);
const body = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    // The 软件 cell reads its name button (the icon's initial stands in for a missing icon).
    .map((row) =>
      within(row)
        .getAllByRole("cell")
        .map((cell) => (cell.querySelector("button") ?? cell).textContent),
    );
const footLines = () =>
  Array.from(document.querySelectorAll(".tl-ledger-foot p")).map((line) => line.textContent);
const nextFrame = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

describe("TimelineLedger table", () => {
  it("is a real table of 软件 / 专注 / 其中活跃 / 窗口 / 切换进入, by 专注", () => {
    setup();
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(headers()).toEqual(["软件", "专注", "其中活跃", "窗口", "切换进入"]);
    expect(body()).toEqual([
      ["编辑器", "1.3小时", "1.3小时", "3.7小时", "1 次"],
      ["浏览器", "1.2小时", "0.7小时", "3.0小时", "2 次"],
      ["聊天", "0.5小时", "0.5小时", "0.5小时", "1 次"],
    ]);
  });

  it("follows the duration format setting", () => {
    setup({ durationFormat: "hours_minutes" });
    expect(body()[0]).toEqual(["编辑器", "1小时20分钟", "1小时20分钟", "3小时40分钟", "1 次"]);
  });

  it("titles the view's range", () => {
    setup({ view: { start: at(9), end: at(15) } });
    expect(screen.getByRole("heading", { name: "视窗台账" })).toBeInTheDocument();
    expect(screen.getByText("09:00 – 15:00")).toBeInTheDocument();
  });

  it("counts only the view, at most once a frame", async () => {
    const { rerender, props } = setup();
    rerender(<TimelineLedger {...props} view={{ start: at(10), end: at(11) }} />);
    rerender(<TimelineLedger {...props} view={{ start: at(10), end: at(10, 30) }} />);
    await nextFrame();
    expect(screen.getByText("10:00 – 10:30")).toBeInTheDocument();
    // 编辑器 has a window in view without the focus: it stays in the ledger.
    expect(body()).toEqual([
      ["浏览器", "0.5小时", "0.5小时", "0.5小时", "1 次"],
      ["编辑器", "0.0小时", "0.0小时", "0.5小时", "0 次"],
    ]);
  });

  // Task 7 measurement: on a busy day, laying the table out again every frame of a drag cost a large part of each
  // frame under a 4× CPU throttle. While the view keeps moving it is counted at most every MOVING_RECOUNT_MS.
  it("while the view keeps moving, counts it at most every 100 ms, and always counts where it stops", async () => {
    const { rerender, props } = setup();
    const shown = new Set<string>();
    const began = performance.now();
    let minute = 0;
    while (performance.now() - began < 350) {
      minute += 1;
      rerender(<TimelineLedger {...props} view={{ start: at(9, minute), end: at(10, minute) }} />);
      await nextFrame();
      shown.add(screen.getByText(/^\d\d:\d\d – \d\d:\d\d$/).textContent ?? "");
    }
    const elapsed = performance.now() - began;
    expect(minute).toBeGreaterThan(8);
    expect(shown.size).toBeLessThanOrEqual(Math.ceil(elapsed / 100) + 1);
    // It stops: the last view is counted.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 150)));
    await nextFrame();
    expect(screen.getByText(`09:${String(minute).padStart(2, "0")} – 10:${String(minute).padStart(2, "0")}`)).toBeInTheDocument();
  });

  it("counts a new day over its own view at once, not the day before's range", () => {
    const { rerender, props } = setup({ view: { start: at(10), end: at(10, 30) } });
    rerender(<TimelineLedger {...props} view={{ start: at(10), end: at(10, 30) }} />);
    // Another date and its full-day view arrive in one render (the page's date change).
    rerender(<TimelineLedger {...props} day={timelineFixture({ date: "2026-11-26" })} view={FULL} />);
    expect(screen.getByText("00:00 – 24:00")).toBeInTheDocument();
    expect(body()).toHaveLength(3);
  });

  it("says so when nothing is in view", () => {
    setup({ view: { start: at(14), end: at(15) } });
    expect(screen.getByText("这段时间没有软件记录")).toBeInTheDocument();
  });

  it("lists only 软件 and 运行 before per-segment collection, by 运行, without the summary", () => {
    setup({ day: timelineFixture({ status: "before_collection" }) });
    expect(headers()).toEqual(["软件", "运行"]);
    expect(screen.getByRole("columnheader", { name: "运行" })).toHaveAttribute(
      "title",
      "这一天还没窗口记录，运行含后台运行",
    );
    expect(body()).toEqual([
      ["编辑器", "3.7小时"],
      ["音乐", "3.5小时"],
      ["浏览器", "3.0小时"],
      ["聊天", "1.5小时"],
    ]);
    expect(document.querySelector(".tl-ledger-foot")).toBeNull();
  });

  it("adds where per-segment collection starts to the title when the view reaches before it", async () => {
    const day = timelineFixture({ status: "collection_started", collectionStartedAt: at(10) });
    const { rerender, props } = setup({ day });
    expect(headers()).toEqual(["软件", "专注", "其中活跃", "窗口", "切换进入"]);
    expect(screen.getByText("00:00 – 24:00 · 10:00 之前没有逐段记录")).toBeInTheDocument();
    rerender(<TimelineLedger {...props} view={{ start: at(11), end: at(12) }} />);
    await nextFrame();
    expect(screen.getByText("11:00 – 12:00")).toBeInTheDocument();
    expect(screen.queryByText(/之前没有逐段记录/)).toBeNull();
  });

  it("renders nothing for a day without any record", () => {
    const { container } = setup({ day: timelineFixture({ empty: true }) });
    expect(container).toBeEmptyDOMElement();
  });
});

describe("TimelineLedger look", () => {
  const rowOf = (name: string) => screen.getByRole("button", { name }).closest("tr")!;

  it("tints each row with its software's palette colour, neutral without one", () => {
    const day = timelineFixture();
    setup({ day });
    const property = colorProperty(day, "app:editor");
    expect(property).toMatch(/^--tl-sw-\d+$/);
    expect(rowOf("编辑器").style.getPropertyValue("--c")).toBe(`var(${property}, var(--tl-ledger-neutral))`);
  });

  it("draws a bar of 专注 against the most, its 其中活跃 part solid, outside the table's cells", () => {
    setup();
    const bar = (name: string) => rowOf(name).querySelector<HTMLElement>(".tl-ledger-track i")!;
    // 编辑器 1.3小时 has the most; 聊天 0.5小时.
    expect(bar("编辑器").style.width).toBe("100%");
    expect(Number.parseFloat(bar("聊天").style.width)).toBeCloseTo((30 / 80) * 100, 1);
    expect(bar("编辑器").querySelector("u")!.style.width).toBe("100%");
    expect(rowOf("编辑器").querySelector(".tl-ledger-bar")).toHaveAttribute("aria-hidden", "true");
  });

  it("bars 运行 before per-segment collection", () => {
    setup({ day: timelineFixture({ status: "before_collection" }) });
    expect(rowOf("编辑器").querySelector<HTMLElement>(".tl-ledger-track i")!.style.width).toBe("100%");
    expect(rowOf("编辑器").querySelector<HTMLElement>(".tl-ledger-track u")!.style.width).toBe("100%");
  });

  it("keeps the bar a normal day's width when the run-only table drops three number columns", () => {
    const { rules } = parseRules(panelsCss);
    const pad = (atRules: string[]) =>
      rules.find((rule) => rule.selector === ".tl-ledger-table.is-run-only .tl-ledger-bar" && rule.atRules.join() === atRules.join())?.declarations[
        "padding-right"
      ];
    const width = (atRules: string[]) =>
      rules.find((rule) => rule.selector.includes(":not(:first-child, .tl-ledger-bar)") && rule.atRules.join() === atRules.join())?.declarations.width;
    // The three dropped columns: 专注, 其中活跃, 窗口.
    expect(pad([])).toBe(`calc(3 * ${width([])})`);
    expect(pad(["@media (max-height: 820px)"])).toBe(`calc(3 * ${width(["@media (max-height: 820px)"])})`);
    setup({ day: timelineFixture({ status: "before_collection" }) });
    expect(document.querySelector(".tl-ledger-table")).toHaveClass("is-run-only");
  });

  it("frames its own hovered row only (not a hover in the track), dims no other row, and reports it as a ledger hover", () => {
    const hover = createHoverStore();
    const { rerender, props } = setup();
    rerender(<TimelineLedger {...props} hover={hover} />);
    // A hover in the track (band, lanes) does not mark the ledger.
    act(() => hover.set("app:browser", "track"));
    expect(document.querySelectorAll(".tl-ledger .is-hover")).toHaveLength(0);
    // Its own row under the pointer: the frame, and the page hears it as a ledger hover.
    fireEvent.pointerEnter(rowOf("聊天"));
    expect(hover.get()).toEqual({ key: "app:chat", source: "ledger" });
    expect(rowOf("聊天")).toHaveClass("is-hover");
    expect(rowOf("编辑器")).not.toHaveClass("is-hover");
    expect(document.querySelectorAll(".tl-ledger tbody tr.is-dim")).toHaveLength(0);
    // A render keeps the frame.
    rerender(<TimelineLedger {...props} hover={hover} durationFormat="hours_minutes" />);
    expect(rowOf("聊天")).toHaveClass("is-hover");
    fireEvent.pointerLeave(rowOf("聊天"));
    expect(hover.get().key).toBeNull();
    expect(rowOf("聊天")).not.toHaveClass("is-hover");

    // The frame: the row's ring alone, after the spotlight's so a spotlit row shows it too; no face, no lift.
    const rules = parseRules(panelsCss).rules.filter((rule) => rule.atRules.length === 0);
    const hovered = rules.filter((rule) => rule.selector === ".tl-ledger-table tbody tr:is(:hover, .is-hover)");
    expect(hovered.map((rule) => rule.declarations)).toEqual([{ "--tl-ledger-ring": "var(--tl-frame)" }]);
    const spot = rules.findIndex((rule) => rule.selector === ".tl-ledger-table tbody tr.is-spotlit");
    expect(rules.indexOf(hovered[0])).toBeGreaterThan(spot);
  });

  it("steps the other rows back under a spotlight in the 视窗", () => {
    setup({ spotlightKey: "app:browser" });
    expect(rowOf("浏览器")).toHaveClass("is-spotlit");
    expect(rowOf("编辑器")).toHaveClass("is-dim");
    expect(rowOf("聊天")).toHaveClass("is-dim");
  });
});

describe("TimelineLedger summary lines", () => {
  it("counts the switches with the commonest pairs, and the longest continuous 活跃", () => {
    setup();
    expect(footLines()).toEqual([
      "切换 5 次 · 最常见：编辑器 ⇄ 浏览器 3 次",
      "最长连续活跃：编辑器 09:00–10:00，1.0小时 · 浏览器 10:00–10:30，0.5小时 · 聊天 12:00–12:30，0.5小时",
    ]);
  });

  it("sets only the counts, times and durations in GST Num, never a name", () => {
    setup();
    const foot = document.querySelector(".tl-ledger-foot")!;
    expect(foot).not.toHaveClass("num");
    expect(Array.from(foot.querySelectorAll(".num")).map((part) => part.textContent)).toEqual([
      "5",
      "3",
      "09:00–10:00",
      "1.0小时",
      "10:00–10:30",
      "0.5小时",
      "12:00–12:30",
      "0.5小时",
    ]);
  });

  it("writes only the count without pairs and leaves out an empty 活跃 line", () => {
    setup({ view: { start: at(11, 30), end: at(12) } });
    expect(footLines()).toEqual(["切换 1 次"]);
  });

  it("uses none of the banned words", () => {
    const { container } = setup();
    for (const word of BANNED_WORDS) expect(container.textContent).not.toContain(word);
  });
});

describe("TimelineLedger spotlight", () => {
  const rowButton = (name: string) => screen.getByRole("button", { name });

  it("spotlights a row on click and reports it pressed", () => {
    const { onSpotlightChange } = setup();
    expect(rowButton("编辑器")).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(screen.getAllByRole("row")[2]);
    expect(onSpotlightChange).toHaveBeenLastCalledWith("app:browser");
    fireEvent.click(rowButton("编辑器"));
    expect(onSpotlightChange).toHaveBeenLastCalledWith("app:editor");
    expect(onSpotlightChange).toHaveBeenCalledTimes(2);
  });

  it("cancels on a second click of the same row", () => {
    const { onSpotlightChange } = setup({ spotlightKey: "app:browser" });
    expect(rowButton("浏览器")).toHaveAttribute("aria-pressed", "true");
    expect(rowButton("编辑器")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getAllByRole("row")[2]).toHaveClass("is-spotlit");
    fireEvent.click(rowButton("浏览器"));
    expect(onSpotlightChange).toHaveBeenLastCalledWith(null);
  });

  it("cancels on Esc from anywhere, unless something else took the key", () => {
    const { onSpotlightChange } = setup({ spotlightKey: "app:browser" });
    // An open popover closes on Esc and takes it (usePopover calls preventDefault on the document).
    const take = (event: KeyboardEvent) => event.preventDefault();
    document.addEventListener("keydown", take);
    fireEvent.keyDown(document.body, { key: "Escape" });
    document.removeEventListener("keydown", take);
    expect(onSpotlightChange).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onSpotlightChange).toHaveBeenLastCalledWith(null);
  });

  it("ignores Esc without a spotlight", () => {
    const { onSpotlightChange } = setup();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onSpotlightChange).not.toHaveBeenCalled();
  });

  it("cancels when the date changes, and not on a refresh of the same date", () => {
    const { rerender, props, onSpotlightChange } = setup({ spotlightKey: "app:browser" });
    rerender(<TimelineLedger {...props} day={timelineFixture()} />);
    expect(onSpotlightChange).not.toHaveBeenCalled();
    rerender(<TimelineLedger {...props} day={timelineFixture({ date: "2026-11-26" })} />);
    expect(onSpotlightChange).toHaveBeenLastCalledWith(null);
  });

  it("cancels when the spotlit software is not on the day (包含隐藏软件 turned off)", () => {
    const { onSpotlightChange } = setup({ spotlightKey: "app:hidden" });
    expect(onSpotlightChange).toHaveBeenLastCalledWith(null);
  });

  it("keeps the spotlight when the view changes", async () => {
    const { rerender, props, onSpotlightChange } = setup({ spotlightKey: "app:browser" });
    rerender(<TimelineLedger {...props} view={{ start: at(10), end: at(11) }} />);
    await nextFrame();
    expect(onSpotlightChange).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The top five, and 「展开其他 N 个」 for the rest

// Eight software: s1 with the most 专注 (and 运行) down to s8 with the least, each with a window over its stretch.
const MANY = 8;
const keysOf = (count: number) => Array.from({ length: count }, (_, index) => `app:s${index + 1}`);
const manyKeys = keysOf(MANY);
function manySpec(status: "collected" | "before_collection", count: number) {
  let start = h(9);
  const segments = keysOf(count).map((key, index) => {
    const end = start + (count - index) * 10 * MINUTE;
    const row = { start, end, key, reason: "focus_changed" as const };
    start = end;
    return row;
  });
  const running = segments.map((row, index) => ({
    key: row.key,
    run: [[h(8), h(9) + (count + 1 - index) * HOUR]] as [number, number][],
    windows: [[row.start, row.end]] as [number, number][],
  }));
  return { segments, running, status };
}
function manyDay(status: "collected" | "before_collection" = "collected", date?: string, count = MANY): TimelineDay {
  const summary = buildSummary(manySpec(status, count));
  return parseTimeline(date ? { ...summary, date } : summary);
}
const WHOLE: Viewport = { start: T0, end: T_END };

function setupMany(options: { day?: TimelineDay; spotlightKey?: string | null; container?: HTMLElement } = {}) {
  const onSpotlightChange = vi.fn();
  const props = {
    day: options.day ?? manyDay(),
    view: WHOLE,
    spotlightKey: options.spotlightKey ?? null,
    durationFormat: "decimal_hours" as DurationFormat,
    onSpotlightChange,
  };
  const result = render(<TimelineLedger {...props} />, options.container ? { container: options.container } : undefined);
  return { ...result, props, onSpotlightChange };
}

const shownKeys = () =>
  Array.from(document.querySelectorAll<HTMLElement>(".tl-ledger-table tbody tr")).map((row) => row.dataset.key);
const ledgerKey = () => document.querySelector<HTMLButtonElement>(".tl-ledger-key");

describe("TimelineLedger top five", () => {
  it("shows the first five rows by 专注, and 「展开其他 N 个」 for the rest", () => {
    setupMany();
    expect(shownKeys()).toEqual(manyKeys.slice(0, 5));
    const key = screen.getByRole("button", { name: "展开其他 3 个" });
    expect(key).toBe(ledgerKey());
    expect(key).toHaveAttribute("type", "button");
    expect(key).toHaveAttribute("aria-expanded", "false");
  });

  it("opens to every row and reads 「收起」, and closes back to five", async () => {
    const user = userEvent.setup();
    setupMany();
    await user.click(screen.getByRole("button", { name: "展开其他 3 个" }));
    expect(shownKeys()).toEqual(manyKeys);
    expect(ledgerKey()).toHaveTextContent(/^收起$/);
    expect(ledgerKey()).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("button", { name: "收起" }));
    expect(shownKeys()).toEqual(manyKeys.slice(0, 5));
  });

  it("swaps a spotlit software that ranks lower in for the fifth row", () => {
    setupMany({ spotlightKey: "app:s7" });
    expect(shownKeys()).toEqual(["app:s1", "app:s2", "app:s3", "app:s4", "app:s7"]);
    expect(screen.getByRole("button", { name: "展开其他 3 个" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "app:s7" })).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps the top five when the spotlit software is one of them", () => {
    setupMany({ spotlightKey: "app:s3" });
    expect(shownKeys()).toEqual(manyKeys.slice(0, 5));
  });

  it("has no key with five rows or fewer", () => {
    setup();
    expect(ledgerKey()).toBeNull();
    expect(screen.queryByRole("button", { name: /展开|收起/ })).toBeNull();
  });

  it("has no key at exactly five rows, and 「展开其他 1 个」 at six", () => {
    setupMany({ day: manyDay("collected", undefined, 5) });
    expect(shownKeys()).toEqual(keysOf(5));
    expect(ledgerKey()).toBeNull();
    cleanup();
    setupMany({ day: manyDay("collected", undefined, 6) });
    expect(shownKeys()).toEqual(keysOf(5));
    expect(ledgerKey()).toHaveAccessibleName("展开其他 1 个");
  });

  it("swaps a spotlit sixth row in for the fifth, and still counts one more", () => {
    setupMany({ day: manyDay("collected", undefined, 6), spotlightKey: "app:s6" });
    expect(shownKeys()).toEqual(["app:s1", "app:s2", "app:s3", "app:s4", "app:s6"]);
    expect(ledgerKey()).toHaveAccessibleName("展开其他 1 个");
  });

  it("shows four rows in a short window (the lanes' query), swapping a spotlit one in for the fourth, live", () => {
    const original = window.matchMedia;
    const listeners = new Set<() => void>();
    let short = true;
    window.matchMedia = ((query: string) => ({
      get matches() {
        return query === "(max-height: 820px)" && short;
      },
      media: query,
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    })) as unknown as typeof window.matchMedia;
    try {
      const { rerender, props } = setupMany();
      expect(shownKeys()).toEqual(manyKeys.slice(0, 4));
      expect(ledgerKey()).toHaveAccessibleName("展开其他 4 个");
      rerender(<TimelineLedger {...props} spotlightKey="app:s7" />);
      expect(shownKeys()).toEqual(["app:s1", "app:s2", "app:s3", "app:s7"]);
      expect(ledgerKey()).toHaveAccessibleName("展开其他 4 个");
      short = false;
      act(() => listeners.forEach((listener) => listener()));
      expect(shownKeys()).toEqual(["app:s1", "app:s2", "app:s3", "app:s4", "app:s7"]);
      expect(ledgerKey()).toHaveAccessibleName("展开其他 3 个");
      cleanup();
      short = true;
      // Five rows fold in a short window: four and 「展开其他 1 个」.
      setupMany({ day: manyDay("collected", undefined, 5) });
      expect(shownKeys()).toEqual(keysOf(4));
      expect(ledgerKey()).toHaveAccessibleName("展开其他 1 个");
    } finally {
      window.matchMedia = original;
    }
  });

  it("keeps the top five when the first row is spotlit", () => {
    setupMany({ spotlightKey: "app:s1" });
    expect(shownKeys()).toEqual(manyKeys.slice(0, 5));
    expect(ledgerKey()).toHaveAccessibleName("展开其他 3 个");
  });

  it("hands the focus to the last row when a narrower 视窗 takes the key away, and stays open", async () => {
    const user = userEvent.setup();
    const { rerender, props } = setupMany();
    await user.click(screen.getByRole("button", { name: "展开其他 3 个" }));
    expect(ledgerKey()).toHaveFocus();
    // 09:00 – 12:00 holds s1, s2 and s3 only.
    rerender(<TimelineLedger {...props} view={{ start: h(9), end: h(12) }} />);
    await nextFrame();
    expect(shownKeys()).toEqual(manyKeys.slice(0, 3));
    expect(ledgerKey()).toBeNull();
    expect(screen.getByRole("button", { name: "app:s3" })).toHaveFocus();
    // Wider again (counted once the recount interval is over): the open state was kept, as for any other 视窗.
    rerender(<TimelineLedger {...props} />);
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 120)));
    await nextFrame();
    expect(shownKeys()).toEqual(manyKeys);
    expect(ledgerKey()).toHaveAccessibleName("收起");
  });

  it("points the key at the rows it opens", () => {
    setupMany();
    const id = ledgerKey()!.getAttribute("aria-controls");
    expect(id).toBeTruthy();
    expect(document.getElementById(id!)).toBe(document.querySelector(".tl-ledger-table tbody"));
  });

  it("is a real button a keyboard reaches, and keeps the focus after a press", async () => {
    const user = userEvent.setup();
    setupMany();
    // Tab: the five names, then the key.
    for (let index = 0; index < 6; index += 1) await user.tab();
    expect(ledgerKey()).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(shownKeys()).toHaveLength(MANY);
    expect(screen.getByRole("button", { name: "收起" })).toHaveFocus();
    await user.keyboard(" ");
    expect(shownKeys()).toHaveLength(5);
    expect(screen.getByRole("button", { name: "展开其他 3 个" })).toHaveFocus();
  });

  it("keeps the summary lines under the key, open or closed", async () => {
    const user = userEvent.setup();
    setupMany();
    const below = () =>
      Boolean(ledgerKey()!.compareDocumentPosition(document.querySelector(".tl-ledger-foot")!) & Node.DOCUMENT_POSITION_FOLLOWING);
    const lines = footLines();
    expect(lines.length).toBeGreaterThan(0);
    expect(below()).toBe(true);
    await user.click(ledgerKey()!);
    expect(footLines()).toEqual(lines);
    expect(below()).toBe(true);
  });

  it("works the same before per-segment collection", async () => {
    const user = userEvent.setup();
    setupMany({ day: manyDay("before_collection") });
    expect(headers()).toEqual(["软件", "运行"]);
    // By 运行: s1 ran the longest.
    expect(shownKeys()).toEqual(manyKeys.slice(0, 5));
    await user.click(screen.getByRole("button", { name: "展开其他 3 个" }));
    expect(shownKeys()).toEqual(manyKeys);
    expect(document.querySelector(".tl-ledger-table")).toHaveClass("is-run-only");
  });

  it("stays open when the 视窗 changes, and opens closed on another date", async () => {
    const user = userEvent.setup();
    const { rerender, props } = setupMany();
    await user.click(screen.getByRole("button", { name: "展开其他 3 个" }));
    const range = () => document.querySelector(".tl-ledger .panel-count")?.textContent;
    const wholeRange = range();
    const narrower = { start: h(8), end: h(20) };
    rerender(<TimelineLedger {...props} view={narrower} />);
    await nextFrame();
    expect(range()).not.toBe(wholeRange);
    expect(shownKeys()).toEqual(manyKeys);
    expect(ledgerKey()).toHaveTextContent(/^收起$/);
    // A refresh of the same date keeps it open.
    rerender(<TimelineLedger {...props} day={manyDay()} view={narrower} />);
    expect(shownKeys()).toEqual(manyKeys);
    rerender(<TimelineLedger {...props} day={manyDay("collected", "2026-11-28")} />);
    expect(shownKeys()).toEqual(manyKeys.slice(0, 5));
    expect(ledgerKey()).toHaveAttribute("aria-expanded", "false");
    // Back on the first date: still closed.
    rerender(<TimelineLedger {...props} />);
    expect(shownKeys()).toEqual(manyKeys.slice(0, 5));
  });

  it("uses none of the banned words, open or closed", async () => {
    const user = userEvent.setup();
    const { container } = setupMany();
    for (const word of BANNED_WORDS) expect(container.textContent).not.toContain(word);
    await user.click(ledgerKey()!);
    for (const word of BANNED_WORDS) expect(container.textContent).not.toContain(word);
  });
});

describe("TimelineLedger opening and closing motion", () => {
  interface Call {
    node: Element;
    keyframes: Keyframe[];
    options: KeyframeAnimationOptions;
  }
  let calls: Call[];

  beforeEach(() => {
    calls = [];
    Object.defineProperty(Element.prototype, "animate", {
      configurable: true,
      value: function animate(this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
        calls.push({ node: this, keyframes, options });
        return { finished: Promise.resolve(), cancel: vi.fn() } as unknown as Animation;
      },
    });
    // Rows 26px apart (25px and the 1px spacing), so an opening and a closing have a distance to travel.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function rect(this: Element) {
      const isRow = this instanceof HTMLTableRowElement;
      const top = isRow ? 40 + (this as HTMLTableRowElement).sectionRowIndex * 26 : 0;
      const height = isRow ? 25 : 0;
      return { top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
  });
  afterEach(() => {
    delete (Element.prototype as { animate?: unknown }).animate;
    delete document.documentElement.dataset.motion;
    delete document.documentElement.dataset.speed;
  });

  const rowCalls = () => calls.filter((call) => call.node instanceof HTMLTableRowElement);
  const keyOf = (call: Call) => (call.node as HTMLElement).dataset.key;

  it("lets the new rows cascade in, by transform and opacity only", async () => {
    const user = userEvent.setup();
    setupMany();
    await user.click(screen.getByRole("button", { name: "展开其他 3 个" }));
    const rows = rowCalls();
    expect(rows.map(keyOf)).toEqual(manyKeys.slice(5));
    expect(rows.map((call) => call.options.delay)).toEqual([0, 26, 52]);
    for (const call of rows) {
      expect(call.keyframes).toEqual([
        { opacity: 0, transform: "translateY(-5px)" },
        { opacity: 1, transform: "none" },
      ]);
      expect(call.options.duration).toBe(200);
    }
  });

  it("scales the durations by 动画速度", async () => {
    const user = userEvent.setup();
    document.documentElement.dataset.speed = "slow";
    setupMany();
    await user.click(screen.getByRole("button", { name: "展开其他 3 个" }));
    expect(rowCalls()[0].options.duration).toBe(300);
    expect(rowCalls()[1].options.delay).toBe(39);
  });

  it("moves a spotlit row that was swapped in down to its own place", async () => {
    const user = userEvent.setup();
    setupMany({ spotlightKey: "app:s7" });
    await user.click(screen.getByRole("button", { name: "展开其他 3 个" }));
    const moved = rowCalls().find((call) => keyOf(call) === "app:s7")!;
    // From the fifth row to the seventh: it starts 52px higher.
    expect(moved.keyframes).toEqual([{ transform: "translateY(-52px)" }, { transform: "none" }]);
    expect(rowCalls().filter((call) => call !== moved).map(keyOf)).toEqual(["app:s5", "app:s6", "app:s8"]);
  });

  it("closes quicker: the rows fade, then leave the table", async () => {
    const user = userEvent.setup();
    setupMany();
    await user.click(screen.getByRole("button", { name: "展开其他 3 个" }));
    calls = [];
    ledgerKey()!.focus();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "收起" }));
      await Promise.resolve();
      await Promise.resolve();
    });
    const fades = rowCalls().filter((call) => call.keyframes[0]?.opacity === 1 && call.keyframes[1]?.opacity === 0);
    expect(fades.map(keyOf)).toEqual(manyKeys.slice(5));
    expect(calls.length).toBeGreaterThan(fades.length);
    for (const call of calls) expect(Number(call.options.duration)).toBeLessThan(200);
    expect(shownKeys()).toEqual(manyKeys.slice(0, 5));
    expect(ledgerKey()).toHaveFocus();
  });

  /** The ledger in a page that scrolls (`overflow-y: auto`), with a panel above it. */
  function inScroller(metrics: { scrollTop: number; scrollHeight: number; clientHeight: number }) {
    const scroller = document.createElement("div");
    scroller.style.overflowY = "auto";
    const before = document.createElement("section");
    const host = document.createElement("div");
    scroller.append(before, host);
    document.body.append(scroller);
    for (const [name, value] of Object.entries(metrics)) {
      Object.defineProperty(scroller, name, { configurable: true, writable: true, value });
    }
    return { scroller, before, host };
  }
  const closeNow = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "收起" }));
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  const callsOn = (node: Element | null) => calls.filter((call) => call.node === node);

  it("closing at the bottom of the page scrolls it back on the way, and ends where the shorter page sits", async () => {
    const user = userEvent.setup();
    // Scrolled to 480 of 500; the three extra rows are 78px, so the shorter page can only scroll to 422.
    const { scroller, before, host } = inScroller({ scrollTop: 480, scrollHeight: 1000, clientHeight: 500 });
    try {
      setupMany({ container: host });
      await user.click(screen.getByRole("button", { name: "展开其他 3 个" }));
      calls = [];
      fireEvent.click(screen.getByRole("button", { name: "收起" }));
      const panel = document.querySelector<HTMLElement>(".tl-ledger")!;
      const key = ledgerKey()!;
      const foot = document.querySelector<HTMLElement>(".tl-ledger-foot")!;
      // Part way: the page has scrolled back some of the 58px, and the key and the lines below have risen the
      // same share of 78px, as has the edge.
      for (let frame = 0; frame < 30 && !(scroller.scrollTop < 470); frame += 1) await nextFrame();
      const back = (480 - scroller.scrollTop) / 58;
      expect(back).toBeGreaterThan(0);
      expect(back).toBeLessThan(1);
      const rise = -Number(/translateY\((-?[\d.]+)px\)/.exec(key.style.transform)?.[1]) / 78;
      expect(rise).toBeCloseTo(back, 5);
      expect(foot.style.transform).toBe(key.style.transform);
      expect(Number(/^inset\(0 0 ([\d.]+)px 0/.exec(panel.style.clipPath)?.[1]) / 78).toBeCloseTo(back, 5);
      await waitFor(() => expect(shownKeys()).toEqual(manyKeys.slice(0, 5)));
      // The last frame was the shorter page's own scroll position; nothing is left on the elements.
      expect(scroller.scrollTop).toBe(422);
      expect(panel.style.clipPath).toBe("");
      expect(key.style.transform).toBe("");
      expect(foot.style.transform).toBe("");
      // Nothing above the ledger is moved but by the page's scrolling, and the panel itself is not moved.
      expect(callsOn(before)).toEqual([]);
      expect(callsOn(panel)).toEqual([]);
      expect(ledgerKey()).toBe(key);
    } finally {
      cleanup();
      scroller.remove();
    }
  });

  it("closing higher up the page only slides the edge and what follows the table", async () => {
    const user = userEvent.setup();
    const { scroller, before, host } = inScroller({ scrollTop: 100, scrollHeight: 1000, clientHeight: 500 });
    try {
      setupMany({ container: host });
      await user.click(screen.getByRole("button", { name: "展开其他 3 个" }));
      calls = [];
      await closeNow();
      const [edge] = callsOn(document.querySelector(".tl-ledger"));
      expect(edge.keyframes.every((frame) => frame.transform === undefined)).toBe(true);
      expect(callsOn(before)).toEqual([]);
    } finally {
      cleanup();
      scroller.remove();
    }
  });

  it("while closing, the rows that go fade in half the time and are inert", async () => {
    const user = userEvent.setup();
    setupMany();
    await user.click(screen.getByRole("button", { name: "展开其他 3 个" }));
    const done: (() => void)[] = [];
    Object.defineProperty(Element.prototype, "animate", {
      configurable: true,
      value: function animate(this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
        calls.push({ node: this, keyframes, options });
        return { finished: new Promise<void>((resolve) => done.push(resolve)), cancel: vi.fn() } as unknown as Animation;
      },
    });
    calls = [];
    fireEvent.click(screen.getByRole("button", { name: "收起" }));
    const rows = Array.from(document.querySelectorAll<HTMLElement>(".tl-ledger-table tbody tr"));
    expect(rows.filter((row) => row.hasAttribute("inert")).map((row) => row.dataset.key)).toEqual(manyKeys.slice(5));
    const fades = rowCalls().filter((call) => call.keyframes[1]?.opacity === 0);
    expect(fades.map((call) => call.options.duration)).toEqual([85, 85, 85]);
    await act(async () => {
      for (const resolve of done) resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(shownKeys()).toEqual(manyKeys.slice(0, 5));
    expect(document.querySelectorAll(".tl-ledger-table tbody tr[inert]")).toHaveLength(0);
  });

  it("with 减少动画 the new rows only dissolve, and closing is at once", async () => {
    const user = userEvent.setup();
    document.documentElement.dataset.motion = "reduced";
    setupMany({ spotlightKey: "app:s7" });
    await user.click(screen.getByRole("button", { name: "展开其他 3 个" }));
    expect(rowCalls().map(keyOf)).toEqual(["app:s5", "app:s6", "app:s8"]);
    for (const call of calls) {
      expect(call.keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);
      expect(call.options.delay ?? 0).toBe(0);
    }
    calls = [];
    await user.click(screen.getByRole("button", { name: "收起" }));
    expect(calls).toEqual([]);
    expect(shownKeys()).toHaveLength(5);
  });
});
