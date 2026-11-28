import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DurationFormat } from "../api";
import { TimelineLedger } from "../components/TimelineLedger";
import type { Viewport } from "../timeline/geometry";
import type { TimelineDay } from "../timeline/model";
import { at, BANNED_WORDS, DAY_END, DAY_START, timelineFixture } from "./support/timelineFixture";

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

describe("TimelineLedger summary lines", () => {
  it("counts the switches with the commonest pairs, and the longest continuous 专注", () => {
    setup();
    expect(footLines()).toEqual([
      "切换 5 次 · 最常见：编辑器 ⇄ 浏览器 3 次",
      "最长一段连续专注：编辑器 09:00–10:00，1.0小时 · 浏览器 10:00–10:30，0.5小时 · 聊天 12:00–12:30，0.5小时",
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

  it("writes only the count without pairs and leaves out an empty 专注 line", () => {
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
