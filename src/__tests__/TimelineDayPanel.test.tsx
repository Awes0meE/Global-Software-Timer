import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DurationFormat } from "../api";
import { TimelineDayPanel } from "../components/TimelineDayPanel";
import type { Viewport } from "../timeline/geometry";
import type { TimelineDay } from "../timeline/model";
import { at, BANNED_WORDS, DAY_END, DAY_START, timelineFixture } from "./support/timelineFixture";

beforeEach(() => {
  // jsdom has no canvas: getContext answers null, as it does without the canvas package.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setup({
  day = timelineFixture(),
  readFailed = false,
  view = { start: DAY_START, end: DAY_END },
  includeHidden = false,
  durationFormat = "decimal_hours",
}: {
  day?: TimelineDay | null;
  readFailed?: boolean;
  view?: Viewport;
  includeHidden?: boolean;
  durationFormat?: DurationFormat;
} = {}) {
  const onIncludeHiddenChange = vi.fn();
  const props = {
    day,
    readFailed,
    view,
    onViewChange: vi.fn(),
    playhead: at(10, 15),
    onPlayheadChange: vi.fn(),
    spotlightKey: null,
    includeHidden,
    onIncludeHiddenChange,
    durationFormat,
  };
  const result = render(<TimelineDayPanel {...props} />);
  return { ...result, props, onIncludeHiddenChange };
}

describe("TimelineDayPanel head", () => {
  it("titles the panel and sums the view: 专注 · 其中活跃 · 挂机 · 切换", () => {
    setup();
    expect(screen.getByRole("heading", { name: "全天轨迹" })).toBeInTheDocument();
    expect(screen.getByText("专注 3.0小时 · 其中活跃 2.5小时 · 挂机 0.5小时 · 切换 5 次")).toBeInTheDocument();
  });

  it("sums only the view, in the duration format setting", () => {
    setup({ view: { start: at(10), end: at(11) }, durationFormat: "hours_minutes" });
    expect(screen.getByText("专注 1小时 · 其中活跃 30分钟 · 挂机 30分钟 · 切换 1 次")).toBeInTheDocument();
  });

  it("has no summary before per-segment collection", () => {
    setup({ day: timelineFixture({ status: "before_collection" }) });
    expect(screen.queryByText(/专注 .*切换/)).toBeNull();
    expect(screen.getByRole("slider")).toBeInTheDocument();
  });

  it("explains the focus band, 挂机 and the 5-second sampling in a ? popover", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "全天轨迹怎么看" }));
    const popover = screen.getByRole("dialog", { name: "全天轨迹怎么看？" });
    expect(popover).toHaveTextContent("挂机");
    expect(popover).toHaveTextContent("每 5 秒记一次，更短的切换记不下来。");
  });

  it("has the 包含隐藏软件 switch, controlled by the page", () => {
    const { onIncludeHiddenChange, rerender, props } = setup();
    const toggle = screen.getByRole("switch", { name: "包含隐藏软件" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle).toHaveClass("toggle");
    fireEvent.click(toggle);
    expect(onIncludeHiddenChange).toHaveBeenLastCalledWith(true);
    rerender(<TimelineDayPanel {...props} includeHidden />);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(toggle).toHaveClass("is-on");
    fireEvent.click(toggle);
    expect(onIncludeHiddenChange).toHaveBeenLastCalledWith(false);
  });

  it("puts the dock in the track's 这一刻 row", () => {
    const { container } = setup();
    const dock = container.querySelector(".tl-track-dock .tl-dock");
    expect(dock).not.toBeNull();
    expect(dock).toHaveTextContent("浏览器");
  });
});

describe("TimelineDayPanel states", () => {
  it("shows 这一天没有记录 instead of the track for a day without any record", () => {
    setup({ day: timelineFixture({ empty: true }) });
    expect(screen.getByText("这一天没有记录")).toBeInTheDocument();
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.queryByText(/切换/)).toBeNull();
    // The switch stays: a day may have only hidden software.
    expect(screen.getByRole("switch", { name: "包含隐藏软件" })).toBeInTheDocument();
  });

  it("warns when the read fails, over the last day read", () => {
    setup({ readFailed: true });
    expect(screen.getByRole("alert")).toHaveTextContent("无法读取时间轴");
    expect(screen.getByRole("slider")).toBeInTheDocument();
  });

  it("warns alone when the first read fails", () => {
    setup({ day: null, readFailed: true });
    expect(screen.getByRole("alert")).toHaveTextContent("无法读取时间轴");
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("says it is reading before the first read", () => {
    setup({ day: null });
    expect(screen.getByRole("status")).toHaveTextContent("正在读取时间轴…");
  });

  it("uses none of the banned words, in any state", () => {
    const days = [
      timelineFixture(),
      timelineFixture({ status: "before_collection" }),
      timelineFixture({ status: "collection_started" }),
      timelineFixture({ empty: true }),
    ];
    for (const day of days) {
      const { container, unmount } = setup({ day, readFailed: true });
      fireEvent.click(screen.getByRole("button", { name: "全天轨迹怎么看" }));
      const text = `${container.textContent} ${document.body.textContent}`;
      for (const word of BANNED_WORDS) expect(text, word).not.toContain(word);
      unmount();
    }
  });
});
