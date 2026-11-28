import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DurationFormat } from "../api";
import { TimelineDayPanel } from "../components/TimelineDayPanel";
import { TimelineLedger } from "../components/TimelineLedger";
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
  spotlightKey = null,
  view = { start: DAY_START, end: DAY_END },
  includeHidden = false,
  durationFormat = "decimal_hours",
}: {
  day?: TimelineDay | null;
  readFailed?: boolean;
  spotlightKey?: string | null;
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
    spotlightKey,
    includeHidden,
    onIncludeHiddenChange,
    durationFormat,
  };
  const result = render(<TimelineDayPanel {...props} />);
  return { ...result, props, onIncludeHiddenChange };
}

const summaryText = () => document.querySelector(".tl-day-summary")?.textContent;

describe("TimelineDayPanel head", () => {
  it("titles the panel and sums the view: 专注 · 其中活跃 · 挂机 · 切换", () => {
    setup();
    expect(screen.getByRole("heading", { name: "全天轨迹" })).toBeInTheDocument();
    expect(summaryText()).toBe("专注 3.0小时 · 其中活跃 2.5小时 · 挂机 0.5小时 · 切换 5 次");
    // GST Num only on the numbers.
    const summary = document.querySelector(".tl-day-summary")!;
    expect(summary).not.toHaveClass("num");
    expect(Array.from(summary.querySelectorAll(".num")).map((part) => part.textContent)).toEqual([
      "3.0小时",
      "2.5小时",
      "0.5小时",
      "5",
    ]);
  });

  it("sums only the view, in the duration format setting", () => {
    setup({ view: { start: at(10), end: at(11) }, durationFormat: "hours_minutes" });
    expect(summaryText()).toBe("专注 1小时 · 其中活跃 30分钟 · 挂机 30分钟 · 切换 1 次");
  });

  it("has no summary before per-segment collection", () => {
    setup({ day: timelineFixture({ status: "before_collection" }) });
    expect(summaryText()).toBeUndefined();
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

describe("TimelineDayPanel spotlight", () => {
  it("dims the dock's other icons under a spotlight", () => {
    const { container } = setup({ spotlightKey: "app:editor" });
    expect(container.querySelectorAll(".tl-dock-item.is-dimmed")).toHaveLength(2);
  });

  it("treats a key that is not software of the day as no spotlight", () => {
    const { container } = setup({ spotlightKey: "app:hidden" });
    expect(container.querySelectorAll(".tl-dock-item")).toHaveLength(3);
    expect(container.querySelectorAll(".tl-dock-item.is-dimmed")).toHaveLength(0);
  });

  it("lets Esc close the open ? first and cancel the spotlight only on the next Esc", () => {
    const onSpotlightChange = vi.fn();
    const day = timelineFixture();
    render(
      <>
        <TimelineDayPanel
          day={day}
          view={{ start: DAY_START, end: DAY_END }}
          onViewChange={vi.fn()}
          playhead={at(10, 15)}
          onPlayheadChange={vi.fn()}
          spotlightKey="app:browser"
          includeHidden={false}
          onIncludeHiddenChange={vi.fn()}
        />
        <TimelineLedger
          day={day}
          view={{ start: DAY_START, end: DAY_END }}
          spotlightKey="app:browser"
          onSpotlightChange={onSpotlightChange}
        />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "全天轨迹怎么看" }));
    expect(screen.getByRole("dialog", { name: "全天轨迹怎么看？" })).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "全天轨迹怎么看？" })).toBeNull();
    expect(onSpotlightChange).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onSpotlightChange).toHaveBeenLastCalledWith(null);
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
