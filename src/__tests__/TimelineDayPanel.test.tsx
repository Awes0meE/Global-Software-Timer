import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DurationFormat } from "../api";
import { TimelineDayPanel } from "../components/TimelineDayPanel";
import { TimelineLedger } from "../components/TimelineLedger";
import type { Viewport } from "../timeline/geometry";
import type { TimelineDay } from "../timeline/model";
import { at, BANNED_WORDS, DAY_END, DAY_START, timelineFixture } from "./support/timelineFixture";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setup({
  day = timelineFixture(),
  spotlightKey = null,
  hoverKey = null,
  view = { start: DAY_START, end: DAY_END },
  includeHidden = false,
  auto = false,
  durationFormat = "decimal_hours",
  follow = false,
}: {
  day?: TimelineDay;
  spotlightKey?: string | null;
  hoverKey?: string | null;
  view?: Viewport;
  includeHidden?: boolean;
  auto?: boolean;
  durationFormat?: DurationFormat;
  follow?: boolean;
} = {}) {
  const props = {
    day,
    view,
    onViewChange: vi.fn(),
    playhead: at(10, 15),
    onPlayheadChange: vi.fn(),
    spotlightKey,
    onSpotlight: vi.fn(),
    hoverKey,
    onHoverKey: vi.fn(),
    auto,
    onWholeDay: vi.fn(),
    includeHidden,
    onIncludeHiddenChange: vi.fn(),
    durationFormat,
    follow,
    onFollowChange: vi.fn(),
  };
  const result = render(<TimelineDayPanel {...props} />);
  return { ...result, props };
}

describe("TimelineDayPanel head", () => {
  it("is 全天轨迹 over more than 8 hours, 轨迹 with the 视窗's range closer in", async () => {
    const { rerender, props } = setup();
    expect(screen.getByRole("heading", { name: "全天轨迹" })).toBeInTheDocument();
    expect(document.querySelector(".tl-day-panel .panel-count")).toBeNull();
    rerender(<TimelineDayPanel {...props} view={{ start: at(9), end: at(15) }} />);
    // The head says what the ledger counts: on the next frame (useFrameView).
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(screen.getByRole("heading", { name: "轨迹" })).toBeInTheDocument();
    expect(document.querySelector(".tl-day-panel .panel-count")).toHaveTextContent("09:00 – 15:00");
  });

  it("carries no figures of its own: the hero has the day's, the ledger the 视窗's", () => {
    const { container } = setup();
    expect(container.querySelector(".panel-head")?.textContent).not.toMatch(/专注|挂机|切换/);
  });

  it("shows the lanes' legend, 挂机 and the 5-second sampling in a ? popover", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "轨迹怎么看" }));
    const popover = screen.getByRole("dialog", { name: "轨迹怎么看？" });
    expect(Array.from(popover.querySelectorAll(".tl-lanes-legend-row")).map((row) => row.textContent)).toEqual([
      "运行",
      "挂机",
      "活跃",
    ]);
    expect(popover).toHaveTextContent("挂机：窗口在最前面");
    expect(popover).toHaveTextContent("每 5 秒记一次，更短的切换记不下来。");
  });

  it("has the 这一刻 tick box right after the title and its ?, controlled by the page", () => {
    const { rerender, props, container } = setup();
    const toggle = screen.getByRole("checkbox", { name: "这一刻" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle).toHaveClass("tl-check");
    const help = screen.getByRole("button", { name: "轨迹怎么看" });
    const hidden = screen.getByRole("switch", { name: "包含隐藏软件" });
    expect(help.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(toggle.compareDocumentPosition(hidden) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Off: no line on the track.
    expect(container.querySelector(".tl-track-playhead")).toBeNull();
    fireEvent.click(toggle);
    expect(props.onFollowChange).toHaveBeenLastCalledWith(true);
    rerender(<TimelineDayPanel {...props} follow />);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(toggle).toHaveClass("is-on");
    expect(container.querySelector(".tl-track-playhead")).not.toBeNull();
    fireEvent.click(toggle);
    expect(props.onFollowChange).toHaveBeenLastCalledWith(false);
  });

  it("has the 包含隐藏软件 switch, controlled by the page", () => {
    const { rerender, props } = setup();
    const toggle = screen.getByRole("switch", { name: "包含隐藏软件" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle).toHaveClass("toggle");
    fireEvent.click(toggle);
    expect(props.onIncludeHiddenChange).toHaveBeenLastCalledWith(true);
    rerender(<TimelineDayPanel {...props} includeHidden />);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(toggle).toHaveClass("is-on");
    fireEvent.click(toggle);
    expect(props.onIncludeHiddenChange).toHaveBeenLastCalledWith(false);
  });
});

describe("TimelineDayPanel track", () => {
  it("puts the track with its 这一刻 card right under the head", () => {
    const { container } = setup({ follow: true });
    expect(container.querySelector(".tl-day-panel > .panel-head + .tl-track")).not.toBeNull();
    expect(container.querySelector(".tl-track-dock .tl-dock")).toHaveTextContent("浏览器");
  });

  it("hands a lane label's press to the page as a 聚光 toggle", () => {
    const { props } = setup();
    fireEvent.click(screen.getByRole("button", { name: /编辑器/, pressed: false }));
    expect(props.onSpotlight).toHaveBeenLastCalledWith("app:editor");
  });

  it("asks the page for the whole day on a double-click", () => {
    const { props, container } = setup({ view: { start: at(9), end: at(10) } });
    fireEvent.doubleClick(container.querySelector(".tl-track-hit")!);
    expect(props.onWholeDay).toHaveBeenCalledTimes(1);
    expect(props.onViewChange).not.toHaveBeenCalled();
  });

  it("dims the dock's other icons under a spotlight", () => {
    const { container } = setup({ spotlightKey: "app:editor", follow: true });
    expect(container.querySelectorAll(".tl-dock-item.is-dimmed")).toHaveLength(2);
  });

  it("treats a key that is not software of the day as no spotlight", () => {
    const { container } = setup({ spotlightKey: "app:hidden", follow: true });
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
    fireEvent.click(screen.getByRole("button", { name: "轨迹怎么看" }));
    expect(screen.getByRole("dialog", { name: "轨迹怎么看？" })).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "轨迹怎么看？" })).toBeNull();
    expect(onSpotlightChange).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onSpotlightChange).toHaveBeenLastCalledWith(null);
  });
});

describe("TimelineDayPanel states", () => {
  it("shows 这一天没有记录 instead of the track for a day without any record", () => {
    setup({ day: timelineFixture({ empty: true }) });
    expect(screen.getByRole("heading", { name: "全天轨迹" })).toBeInTheDocument();
    expect(screen.getByText("这一天没有记录")).toBeInTheDocument();
    expect(screen.queryByRole("slider")).toBeNull();
    // The switch stays: a day may have only hidden software. Without a track there is no line to show.
    expect(screen.getByRole("switch", { name: "包含隐藏软件" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "这一刻" })).toBeNull();
  });

  it("draws the track before per-segment collection too", () => {
    setup({ day: timelineFixture({ status: "before_collection" }) });
    expect(screen.getByRole("slider", { name: "全天轨迹" })).toBeInTheDocument();
  });

  it("uses none of the banned words, in any state", () => {
    const days = [
      timelineFixture(),
      timelineFixture({ status: "before_collection" }),
      timelineFixture({ status: "collection_started" }),
      timelineFixture({ empty: true }),
    ];
    for (const day of days) {
      const { container, unmount } = setup({ day });
      fireEvent.click(screen.getByRole("button", { name: "轨迹怎么看" }));
      const text = `${container.textContent} ${document.body.textContent}`;
      for (const word of BANNED_WORDS) expect(text, word).not.toContain(word);
      unmount();
    }
  });
});
