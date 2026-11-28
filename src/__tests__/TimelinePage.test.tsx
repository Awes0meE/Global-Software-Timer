import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TimelineSummary } from "../api";
import { timelineSummary } from "../../scripts/ui-preview/mock-timeline";

const mockInvoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));

import { TimelinePage } from "../components/TimelinePage";
import { clearPageReads } from "../pageReads";
import { initialPlayhead, parseTimeline } from "../timeline/model";

// The preview's synthetic days (not real usage records), read at a fixed instant.
const NOW = new Date(2026, 10, 28, 22, 1, 30);
const TODAY = "2026-11-28";
const YESTERDAY = "2026-11-27";
const HIDDEN = new Set(["onedrive", "snipaste"]);

type Read = { date: string; includeHidden: boolean };
let reads: Read[] = [];
let answer: (read: Read) => Promise<TimelineSummary> = async (read) => synthetic(read);

const synthetic = ({ date, includeHidden }: Read) =>
  timelineSummary(date, includeHidden, HIDDEN, { empty: false, stress: false });

async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function renderPage(props: { date?: string | null; onInvalidDate?: () => void } = {}) {
  const slot = document.createElement("div");
  document.body.append(slot);
  const page = (next: { date?: string | null }) => (
    <TimelinePage date={null} today={TODAY} headerSlot={slot} onInvalidDate={props.onInvalidDate} {...next} />
  );
  const result = render(page(props));
  return { ...result, slot, showDate: (date: string | null) => result.rerender(page({ date })) };
}

const zoom = (label: string) => screen.getByRole("radio", { name: label });
const checkedZoom = () =>
  screen
    .getAllByRole("radio")
    .filter((radio) => radio.getAttribute("aria-checked") === "true")
    .map((radio) => radio.textContent);
const playheadSeconds = () => Number(screen.getByRole("slider", { name: "全天轨迹" }).getAttribute("aria-valuenow"));
const pressedRows = () =>
  within(screen.getByRole("table")).queryAllByRole("button", { pressed: true }).map((button) => button.textContent);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  // jsdom has no canvas: getContext answers null, as it does without the canvas package.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  clearPageReads();
  reads = [];
  answer = async (read) => synthetic(read);
  mockInvoke.mockReset();
  mockInvoke.mockImplementation((command: string, args: Read) => {
    if (command !== "get_timeline_summary") return Promise.reject(new Error(`unexpected ${command}`));
    reads.push({ date: args.date, includeHidden: args.includeHidden });
    return answer(args);
  });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("TimelinePage", () => {
  it("reads today and opens on 24小时 with the playhead at 此刻", async () => {
    const { slot } = renderPage();
    expect(screen.getByRole("status")).toHaveTextContent("正在读取时间轴…");
    await flush();

    expect(reads).toEqual([{ date: TODAY, includeHidden: false }]);
    expect(document.getElementById("timeline-content")).toContainElement(screen.getByRole("heading", { name: "全天轨迹" }));
    expect(screen.getByRole("heading", { name: "视窗台账" })).toBeInTheDocument();
    // The zoom selector sits in the header slot, 24小时 / 6小时 / 1小时 / 10分钟.
    const selector = within(slot).getByRole("radiogroup", { name: "缩放" });
    expect(within(selector).getAllByRole("radio").map((radio) => radio.textContent)).toEqual([
      "24小时",
      "6小时",
      "1小时",
      "10分钟",
    ]);
    expect(checkedZoom()).toEqual(["24小时"]);
    expect(playheadSeconds()).toBe(22 * 3600 + 60 + 30);
  });

  it("zooms from the header and highlights no preset for another span", async () => {
    renderPage();
    await flush();

    fireEvent.click(zoom("1小时"));
    expect(checkedZoom()).toEqual(["1小时"]);

    // + halves the span around the playhead: 30 minutes is no preset.
    fireEvent.keyDown(screen.getByRole("slider", { name: "全天轨迹" }), { key: "+" });
    expect(checkedZoom()).toEqual([]);

    fireEvent.click(zoom("24小时"));
    expect(checkedZoom()).toEqual(["24小时"]);
  });

  it("refreshes today every 60 s without moving the view, the playhead or the spotlight", async () => {
    renderPage();
    await flush();
    fireEvent.click(within(screen.getByRole("table")).getAllByRole("button")[0]);
    const spotlit = pressedRows();
    expect(spotlit).toHaveLength(1);
    fireEvent.keyDown(screen.getByRole("slider", { name: "全天轨迹" }), { key: "ArrowLeft", shiftKey: true });
    const playhead = playheadSeconds();
    expect(playhead).toBe(22 * 3600 + 60 + 30 - 600);
    fireEvent.click(zoom("6小时"));
    // The ledger follows the view a frame later.
    await flush(20);
    const range = document.querySelector(".tl-ledger .panel-count")?.textContent;
    expect(range).toMatch(/^\d{2}:\d{2} – 24:00/);

    await flush(58_980);
    expect(reads).toHaveLength(1);
    await flush(1_000);
    expect(reads).toEqual([
      { date: TODAY, includeHidden: false },
      { date: TODAY, includeHidden: false },
    ]);
    expect(checkedZoom()).toEqual(["6小时"]);
    expect(document.querySelector(".tl-ledger .panel-count")?.textContent).toBe(range);
    expect(playheadSeconds()).toBe(playhead);
    expect(pressedRows()).toEqual(spotlit);
  });

  it("reads a past day once", async () => {
    renderPage({ date: YESTERDAY });
    await flush(180_000);
    expect(reads).toEqual([{ date: YESTERDAY, includeHidden: false }]);
  });

  it("opens another date at 24小时, at its last record, without the spotlight", async () => {
    const { showDate } = renderPage();
    await flush();
    fireEvent.click(within(screen.getByRole("table")).getAllByRole("button")[0]);
    fireEvent.click(zoom("1小时"));
    expect(pressedRows()).toHaveLength(1);

    showDate(YESTERDAY);
    await flush();

    expect(reads[reads.length - 1]).toEqual({ date: YESTERDAY, includeHidden: false });
    expect(checkedZoom()).toEqual(["24小时"]);
    expect(pressedRows()).toEqual([]);
    const yesterday = parseTimeline(synthetic({ date: YESTERDAY, includeHidden: false }));
    expect(playheadSeconds()).toBe(Math.round((initialPlayhead(yesterday) - yesterday.dayStart) / 1000));
  });

  it("reads the day again for 包含隐藏软件, keeping the view and the playhead", async () => {
    renderPage();
    await flush();
    fireEvent.click(zoom("6小时"));
    const playhead = playheadSeconds();

    fireEvent.click(screen.getByRole("switch", { name: "包含隐藏软件" }));
    await flush();

    expect(reads[reads.length - 1]).toEqual({ date: TODAY, includeHidden: true });
    expect(screen.getByRole("switch", { name: "包含隐藏软件" })).toHaveAttribute("aria-checked", "true");
    expect(checkedZoom()).toEqual(["6小时"]);
    expect(playheadSeconds()).toBe(playhead);
  });

  it("shows the last read at once when the page opens again", async () => {
    const first = renderPage();
    await flush();
    first.unmount();

    answer = () => new Promise(() => {});
    renderPage();
    expect(screen.queryByText("正在读取时间轴…")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "全天轨迹" })).toBeInTheDocument();
    expect(checkedZoom()).toEqual(["24小时"]);
  });

  it("dims the other day's figures until the picked day's read lands", async () => {
    const { showDate } = renderPage();
    await flush();
    let land!: () => void;
    answer = (read) => new Promise((resolve) => (land = () => resolve(synthetic(read))));

    showDate(YESTERDAY);
    await flush();
    const main = document.getElementById("timeline-content")!;
    expect(main).toHaveClass("is-stale");
    expect(main).toHaveAttribute("aria-busy", "true");

    land();
    await flush();
    expect(main).not.toHaveClass("is-stale");
    expect(main).not.toHaveAttribute("aria-busy");
  });

  it("drops the other day's figures when the picked day cannot be read", async () => {
    const { showDate } = renderPage();
    await flush();
    answer = () => Promise.reject(new Error("database busy"));

    showDate(YESTERDAY);
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("无法读取时间轴");
    expect(screen.queryByRole("heading", { name: "全天轨迹" })).not.toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("keeps the day and its switch under the warning when the 包含隐藏软件 read fails", async () => {
    renderPage({ date: YESTERDAY });
    await flush();
    answer = () => Promise.reject(new Error("database busy"));

    fireEvent.click(screen.getByRole("switch", { name: "包含隐藏软件" }));
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("无法读取时间轴");
    expect(screen.getByRole("heading", { name: "全天轨迹" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "包含隐藏软件" })).toBeInTheDocument();
  });

  it("keeps today's figures under the warning when a refresh fails", async () => {
    renderPage();
    await flush();
    answer = () => Promise.reject(new Error("database busy"));

    await flush(60_000);
    expect(screen.getByRole("alert")).toHaveTextContent("无法读取时间轴");
    expect(screen.getByRole("heading", { name: "全天轨迹" })).toBeInTheDocument();
  });

  it("asks for today when the backend refuses the date", async () => {
    const onInvalidDate = vi.fn();
    answer = () => Promise.reject("timeline_invalid_date");
    renderPage({ date: YESTERDAY, onInvalidDate });
    await flush();
    expect(onInvalidDate).toHaveBeenCalledTimes(1);
  });
});
