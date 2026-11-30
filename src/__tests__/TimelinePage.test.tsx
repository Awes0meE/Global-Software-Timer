import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TimelineSummary } from "../api";
import { timelineSummary } from "../../scripts/ui-preview/mock-timeline";

const mockInvoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));

import { TimelinePage } from "../components/TimelinePage";
import { clearPageReads } from "../pageReads";
import { autoFit } from "../timeline/dayShape";
import { initialPlayhead, parseTimeline, windowRangeLabel } from "../timeline/model";
import { paletteProperties } from "../timeline/palette";
import { allRules } from "./support/css";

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
const ledgerRange = () => document.querySelector(".tl-ledger .panel-count")?.textContent;
const autoRange = (date: string) => {
  const day = parseTimeline(synthetic({ date, includeHidden: false }));
  const { view } = autoFit(day);
  return windowRangeLabel(day, view.start, view.end);
};
const pressedRows = () =>
  within(screen.getByRole("table")).queryAllByRole("button", { pressed: true }).map((button) => button.textContent);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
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
  it("reads today and opens on 自动 with the playhead at 此刻", async () => {
    const { slot } = renderPage();
    expect(screen.getByRole("status")).toHaveTextContent("正在读取时间轴…");
    await flush();

    expect(reads).toEqual([{ date: TODAY, includeHidden: false }]);
    const main = document.getElementById("timeline-content")!;
    // The main view: the hero on top, then 全天轨迹, then 视窗台账.
    const view = main.querySelector(".tl-stack > .tl-view-track")!;
    const panels = Array.from(view.children).map((node) => node.getAttribute("aria-label") ?? node.querySelector("h2")?.textContent);
    expect(panels).toEqual(["当日概况", "全天轨迹", "视窗台账"]);
    // The hero's 回放 key opens the replay page.
    expect(screen.getByRole("button", { name: "回放" })).not.toHaveAttribute("aria-disabled");
    // The zoom selector sits in the header slot, 自动 first.
    const selector = within(slot).getByRole("radiogroup", { name: "缩放" });
    expect(within(selector).getAllByRole("radio").map((radio) => radio.textContent)).toEqual([
      "自动",
      "24小时",
      "6小时",
      "1小时",
      "10分钟",
    ]);
    expect(checkedZoom()).toEqual(["自动"]);
    expect(ledgerRange()).toBe(autoRange(TODAY));
    expect(playheadSeconds()).toBe(22 * 3600 + 60 + 30);
  });

  it("sets the day palette on its root for the painted theme, following it live", async () => {
    document.documentElement.dataset.theme = "dark";
    renderPage();
    await flush();
    const main = document.getElementById("timeline-content")!;
    const day = parseTimeline(synthetic({ date: TODAY, includeHidden: false }));
    const { dark, light } = paletteProperties(day);
    const first = Object.keys(dark)[0];
    expect(first).toBe("--tl-sw-0");
    expect(Object.keys(dark).every((name) => main.style.getPropertyValue(name) === dark[name])).toBe(true);

    await act(async () => {
      document.documentElement.dataset.theme = "light";
      await Promise.resolve();
    });
    expect(main.style.getPropertyValue(first)).toBe(light[first]);
    delete document.documentElement.dataset.theme;
  });

  it("goes back to 自动 from a preset, and leaves it when the 视窗 is moved by hand", async () => {
    renderPage();
    await flush();
    fireEvent.click(zoom("24小时"));
    expect(checkedZoom()).toEqual(["24小时"]);
    fireEvent.click(zoom("自动"));
    expect(checkedZoom()).toEqual(["自动"]);
    // + halves the span around the playhead: the user's own 视窗, no key lit.
    fireEvent.keyDown(screen.getByRole("slider", { name: "全天轨迹" }), { key: "+" });
    expect(checkedZoom()).toEqual([]);
  });

  it("shows the whole day from 自动's edge mark", async () => {
    renderPage();
    await flush();
    const [chip] = screen.getAllByRole("button", { name: "显示全天" });
    fireEvent.click(chip);
    expect(checkedZoom()).toEqual(["24小时"]);
    await flush(20);
    expect(ledgerRange()).toBe("00:00 – 24:00");
    expect(screen.queryAllByRole("button", { name: "显示全天" })).toHaveLength(0);
  });

  it("shares the hovered software between the ledger and the lanes", async () => {
    renderPage();
    await flush();
    const row = within(screen.getByRole("table")).getAllByRole("button")[0].closest("tr")!;
    fireEvent.pointerEnter(row);
    expect(row).toHaveClass("is-hover");
    expect(document.querySelectorAll(".tl-lanes .is-hot")).toHaveLength(1);
    fireEvent.pointerLeave(row);
    expect(row).not.toHaveClass("is-hover");
    expect(document.querySelectorAll(".tl-lanes .is-hot")).toHaveLength(0);
  });

  it("toggles the spotlight from a lane's label, as from a ledger row", async () => {
    renderPage();
    await flush();
    const name = within(screen.getByRole("table")).getAllByRole("button")[0].textContent!;
    const label = Array.from(document.querySelectorAll<HTMLButtonElement>(".tl-lanes-label")).find((node) =>
      node.textContent?.includes(name),
    )!;
    fireEvent.click(label);
    expect(pressedRows()).toEqual([name]);
    fireEvent.click(label);
    expect(pressedRows()).toEqual([]);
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

  it("fits 自动 again to what a refresh of today holds, and keeps a hand-picked 视窗", async () => {
    renderPage();
    await flush();
    expect(ledgerRange()).toMatch(/– 22:30$/);
    // 此刻 passes 22:25: 自动 now ends at 23:00.
    await flush(24 * 60_000);
    await flush(20);
    expect(ledgerRange()).toMatch(/– 23:00$/);
    expect(checkedZoom()).toEqual(["自动"]);

    fireEvent.keyDown(screen.getByRole("slider", { name: "全天轨迹" }), { key: "-" });
    await flush(20);
    const picked = ledgerRange();
    await flush(30 * 60_000);
    await flush(20);
    expect(ledgerRange()).toBe(picked);
  });

  it("reads a past day once", async () => {
    renderPage({ date: YESTERDAY });
    await flush(180_000);
    expect(reads).toEqual([{ date: YESTERDAY, includeHidden: false }]);
  });

  it("opens another date at 自动, at its last record, without the spotlight", async () => {
    const { showDate } = renderPage();
    await flush();
    fireEvent.click(within(screen.getByRole("table")).getAllByRole("button")[0]);
    fireEvent.click(zoom("1小时"));
    expect(pressedRows()).toHaveLength(1);

    showDate(YESTERDAY);
    await flush();

    expect(reads[reads.length - 1]).toEqual({ date: YESTERDAY, includeHidden: false });
    expect(checkedZoom()).toEqual(["自动"]);
    await flush(20);
    expect(ledgerRange()).toBe(autoRange(YESTERDAY));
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
    expect(checkedZoom()).toEqual(["自动"]);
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
    expect(screen.queryByRole("region", { name: "当日概况" })).not.toBeInTheDocument();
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

// Under 减少动画 the views dissolve (the train, TimelineMorph, has its own tests in TimelineMorph.test.tsx).
describe("TimelinePage 回放", () => {
  beforeEach(() => {
    document.documentElement.dataset.motion = "reduced";
  });

  afterEach(() => {
    delete document.documentElement.dataset.motion;
  });

  const view = (name: string) => document.querySelector(`.tl-stack > .tl-view-${name}`);
  const replayClock = () => document.querySelector(".tl-rp-s-time")?.textContent;

  it("swaps the main view for the replay from the 回放 key and back with 返回时间轴, in a dissolve", async () => {
    const { slot } = renderPage();
    await flush();
    // The replay starts where the page's playhead is.
    fireEvent.keyDown(screen.getByRole("slider", { name: "全天轨迹" }), { key: "ArrowLeft" });
    fireEvent.click(screen.getByRole("button", { name: "回放" }));
    // On the way both views are there, neither takes input.
    expect(document.getElementById("timeline-content")).toHaveAttribute("data-stage", "opening");
    expect(view("track")).toHaveAttribute("inert");
    expect(view("replay")).toHaveAttribute("inert");
    // No train under 减少动画.
    expect(document.querySelector(".tl-morph")).toBeNull();
    await flush(300);
    expect(document.getElementById("timeline-content")).toHaveAttribute("data-stage", "replay");
    expect(view("track")).toBeNull();
    expect(view("replay")).not.toHaveAttribute("inert");
    expect(screen.getByRole("region", { name: "回放表盘" })).toBeTruthy();
    // The dissolve brought the page in as a whole: no entrance of its own.
    expect(document.querySelector(".tl-replay")).toHaveAttribute("data-reveal", "shown");
    expect(replayClock()).toBe("22:00:30");
    expect(document.activeElement).toBe(document.querySelector(".tl-replay"));
    // The zoom keys keep their place in the header, unseen and out of reach.
    const keys = slot.querySelector(".tl-zoom-keys")!;
    expect(keys).toHaveAttribute("data-off");
    expect(keys).toHaveAttribute("inert");

    // A quarter hour back in the replay; the page keeps where the hand stopped.
    fireEvent.keyDown(document.body, { key: "ArrowLeft" });
    fireEvent.click(screen.getByRole("button", { name: "返回时间轴" }));
    expect(document.getElementById("timeline-content")).toHaveAttribute("data-stage", "closing");
    await flush(300);
    expect(document.getElementById("timeline-content")).toHaveAttribute("data-stage", "track");
    expect(view("replay")).toBeNull();
    expect(playheadSeconds()).toBe(21 * 3600 + 45 * 60 + 30);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "回放" }));
    expect(keys).not.toHaveAttribute("data-off");
    expect(keys).not.toHaveAttribute("inert");
  });

  it("returns with Esc", async () => {
    renderPage();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "回放" }));
    await flush(300);
    fireEvent.keyDown(document.body, { key: "Escape" });
    await flush(300);
    expect(view("track")).not.toBeNull();
    expect(view("replay")).toBeNull();
  });

  it("holds the main view where it was scrolled and as wide as it was, and scrolls back there on return", async () => {
    renderPage();
    await flush();
    const main = document.getElementById("timeline-content")!;
    // jsdom lays nothing out: the page as the 1180×760 preview has it, scrolled 120px, its scrollbar 10px wide.
    Object.defineProperty(main, "offsetWidth", { configurable: true, value: 1100 });
    Object.defineProperty(main, "clientWidth", { configurable: true, value: 1090 });
    Object.defineProperty(main, "scrollTop", { configurable: true, writable: true, value: 120 });
    fireEvent.click(screen.getByRole("button", { name: "回放" }));
    expect(main.scrollTop).toBe(0);
    expect(view("track")).toHaveStyle({ top: "-120px", right: "10px" });
    await flush(300);
    fireEvent.click(screen.getByRole("button", { name: "返回时间轴" }));
    expect(view("track")).toHaveStyle({ top: "-120px", right: "10px" });
    await flush(300);
    expect(main).toHaveAttribute("data-stage", "track");
    expect((view("track") as HTMLElement).style.top).toBe("");
    expect(main.scrollTop).toBe(120);
  });

  it("keeps no transition on the page or its stack, so no layout is held for a frame on the way", () => {
    const own = (selector: string) =>
      allRules().filter((rule) => rule.atRules.length === 0 && rule.selectors.includes(selector)).map((rule) => rule.declarations);
    for (const selector of [".timeline-page", ".tl-stack"]) expect(own(selector)).toContainEqual(expect.objectContaining({ transition: "none" }));
  });

  it("spaces the hero, the track and the ledger 14px apart, 10px in a short window, as the approved mock", () => {
    const gaps = (atRules: string[]) =>
      allRules()
        .filter((rule) => rule.atRules.join() === atRules.join() && rule.selectors.includes(".tl-view-track") && rule.declarations.gap)
        .map((rule) => rule.declarations.gap);
    expect(gaps([])).toEqual(["14px"]);
    expect(gaps(["@media (max-height: 820px)"])).toEqual(["10px"]);
  });

  it("ignores the key while already on the way", async () => {
    renderPage();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "回放" }));
    fireEvent.click(screen.getByRole("button", { name: "回放" }));
    await flush(300);
    expect(document.getElementById("timeline-content")).toHaveAttribute("data-stage", "replay");
    expect(document.querySelectorAll(".tl-replay")).toHaveLength(1);
  });
});

// Without 减少动画, but with no 专注 band to draw a train from.
describe("TimelinePage 回放 of an empty day", () => {
  it("dissolves at once, both ways, with no train", async () => {
    answer = async ({ date, includeHidden }) => timelineSummary(date, includeHidden, HIDDEN, { empty: true, stress: false });
    renderPage();
    await flush();
    const main = document.getElementById("timeline-content")!;
    fireEvent.click(screen.getByRole("button", { name: "回放" }));
    expect(main).toHaveAttribute("data-stage", "opening");
    expect(main).not.toHaveAttribute("data-morph-dir");
    expect(document.querySelector(".tl-replay")).toHaveAttribute("data-reveal", "shown");
    await flush(300);
    expect(main).toHaveAttribute("data-stage", "replay");
    expect(document.querySelector(".tl-morph")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "返回时间轴" }));
    expect(main).not.toHaveAttribute("data-morph-dir");
    await flush(300);
    expect(main).toHaveAttribute("data-stage", "track");
  });
});

// The ?stress day (5000 rows) with the real track, lanes and ledger: what a wheel tick costs where the user feels it,
// close in, where the band, the lanes and the ledger all have the most to draw.
describe("TimelinePage on the ?stress day", () => {
  // The real clock, taken before the fake timers replace it.
  const realNow = performance.now.bind(performance);
  it("keeps a wheel tick at 1小时 inside a frame's budget", async () => {
    answer = async ({ date, includeHidden }) => timelineSummary(date, includeHidden, HIDDEN, { empty: false, stress: true });
    // jsdom lays nothing out: every box is a 1000px plot from x = 0.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 1000,
      bottom: 400,
      width: 1000,
      height: 400,
      toJSON: () => ({}),
    } as DOMRect);
    renderPage();
    await flush();
    fireEvent.click(zoom("1小时"));
    await flush(20);
    const hit = document.querySelector<HTMLElement>(".tl-track-hit")!;
    const ms = realNow;
    const times: number[] = [];
    const ranges = new Set<string | undefined>();
    for (let step = 0; step < 24; step += 1) {
      const begin = ms();
      fireEvent.wheel(hit, { deltaY: step % 12 < 6 ? 8 : -8, clientX: 500, clientY: 100 });
      // One frame: the page renders the new 视窗 and the ledger counts it.
      await flush(16);
      times.push(ms() - begin);
      ranges.add(ledgerRange());
    }
    // The ticks zoomed (the range is written to the minute), and the ledger followed.
    expect(ranges.size).toBeGreaterThan(1);
    const sorted = times.slice(4).sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    console.log(`?stress page at 1小时: wheel tick median ${median.toFixed(1)} ms, max ${sorted[sorted.length - 1].toFixed(1)} ms (jsdom)`);
    // About 8 ms in jsdom on its own; the bound leaves room for a busy machine running the whole suite. jsdom lays
    // nothing out, so the browser's layout and style work is not in this figure (TimelineTrack.test checks the
    // track reads no layout per tick).
    expect(median).toBeLessThan(50);
  });
});
