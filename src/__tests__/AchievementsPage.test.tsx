import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AchievementsSummary, HeatmapDay } from "../api";
import { AchievementsPage } from "../components/AchievementsPage";
import { heatPercent } from "../components/ActivityHeatmap";
import { WeekStartContext, type WeekStart } from "../weekStart";
import { allCss, parseRules } from "./support/css";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

afterEach(() => {
  cleanup();
  invoke.mockReset();
});

const H = 3600;
const TODAY = "2026-11-21";

/** `count` days ending today, all zero except the given dates. */
function heatmapDays(count: number, values: Record<string, number> = {}): HeatmapDay[] {
  const end = Date.UTC(2026, 10, 21);
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(end - (count - 1 - index) * 86_400_000).toISOString().slice(0, 10);
    return { date, active_seconds: values[date] ?? 0 };
  });
}

function summary(overrides: Partial<AchievementsSummary> = {}): AchievementsSummary {
  return {
    today: TODAY,
    heatmap_days: 90,
    // November: three used days (299 s on 11-18 is below the 5-minute filter), 3.9 hours in all.
    heatmap: heatmapDays(90, {
      "2026-10-01": 3 * H,
      "2026-11-18": 299,
      "2026-11-19": 300,
      "2026-11-20": H,
      "2026-11-21": 9720,
    }),
    streak_threshold_seconds: 300,
    current_streak_days: 3,
    current_streak_start: "2026-11-19",
    longest_streak_days: 27,
    longest_streak_start: "2026-08-23",
    longest_streak_end: "2026-09-18",
    best_active_day: { date: "2026-08-30", seconds: 12 * H },
    best_software_day: {
      identity_key: "chatgpt",
      display_name: "ChatGPT",
      icon_url: null,
      date: "2026-08-12",
      seconds: 20.4 * H,
    },
    milestone_hours: [10, 50, 100, 500, 1000, 6666],
    milestones: [
      {
        identity_key: "chatgpt",
        display_name: "ChatGPT",
        icon_url: null,
        focused_seconds: 225 * H,
        reached_hours: 100,
        reached_on: "2026-08-31",
        next_hours: 500,
      },
      {
        identity_key: "code",
        display_name: "Visual Studio Code",
        icon_url: null,
        focused_seconds: 12 * H,
        reached_hours: 10,
        reached_on: "2026-11-11",
        next_hours: 50,
      },
    ],
    new_software: [
      { identity_key: "faceit", display_name: "FACEIT", icon_url: null, date: "2026-11-19" },
    ],
    dormant_software: [
      { identity_key: "excel", display_name: "Microsoft Excel", icon_url: null, date: "2026-10-13" },
    ],
    ...overrides,
  };
}

function achievementCalls() {
  return invoke.mock.calls.filter(([command]) => command === "get_achievements_summary");
}

function monthCaption(label: string): HTMLElement {
  const month = screen.getByText(label, { selector: ".ach-month-head b" }).closest(".ach-month") as HTMLElement;
  return month.querySelector(".ach-month-caption") as HTMLElement;
}

/** Renders the page as the app does, with the heatmap's days opening the timeline. */
async function renderPage(props: Parameters<typeof AchievementsPage>[0] = {}) {
  await act(async () => {
    render(<AchievementsPage onOpenDate={() => {}} {...props} />);
  });
}

const OPENS = "，打开这一天的时间轴";

describe("AchievementsPage", () => {
  it("reads the last 90 days by default and rereads when the range changes", async () => {
    invoke.mockImplementation((_command, args: { heatmapDays: number }) =>
      Promise.resolve(
        summary({ heatmap_days: args.heatmapDays, heatmap: heatmapDays(args.heatmapDays) }),
      ),
    );
    await renderPage();

    expect(invoke).toHaveBeenCalledWith("get_achievements_summary", { heatmapDays: 90, includeHidden: false });
    expect(screen.getByRole("radio", { name: "近 90 天" })).toHaveAttribute("aria-checked", "true");

    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "近半年" }));
    });
    expect(invoke).toHaveBeenLastCalledWith("get_achievements_summary", { heatmapDays: 180, includeHidden: false });

    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "近一年" }));
    });
    expect(invoke).toHaveBeenLastCalledWith("get_achievements_summary", { heatmapDays: 365, includeHidden: false });
    expect(screen.getByRole("radio", { name: "近一年" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getAllByLabelText(/^\d{4}-\d{2}-\d{2} (活跃|无记录)/)).toHaveLength(365);
    expect(screen.getByText("近一年里用过")).toBeInTheDocument();
  });

  it("ignores a slower response for the previous range", async () => {
    let resolveOld!: (value: AchievementsSummary) => void;
    invoke.mockImplementation((_command, args: { heatmapDays: number }) =>
      args.heatmapDays === 180
        ? new Promise<AchievementsSummary>((resolve) => { resolveOld = resolve; })
        : Promise.resolve(summary({ heatmap_days: args.heatmapDays, heatmap: heatmapDays(args.heatmapDays) })),
    );
    await renderPage();
    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "近半年" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "近一年" }));
    });
    await act(async () => {
      resolveOld(summary({ heatmap_days: 180, heatmap: heatmapDays(180) }));
    });

    expect(screen.getAllByLabelText(/^\d{4}-\d{2}-\d{2} (活跃|无记录)/)).toHaveLength(365);
  });

  it("shows loading and error states", async () => {
    invoke.mockReturnValue(new Promise(() => {}));
    const view = render(<AchievementsPage />);
    expect(screen.getByRole("status")).toHaveTextContent("正在读取成就…");
    view.unmount();

    invoke.mockRejectedValue(new Error("locked"));
    await renderPage();
    expect(screen.getByRole("alert")).toHaveTextContent("无法读取成就");
  });

  it("draws one labelled cell per heatmap day inside a group with a data table", async () => {
    invoke.mockResolvedValue(summary());
    await renderPage();

    const cells = screen.getAllByLabelText(/^\d{4}-\d{2}-\d{2} 活跃/);
    expect(cells).toHaveLength(90);
    // 3 h: 20 + 80 × 3/12.
    expect(screen.getByLabelText(`2026-10-01 活跃 3.0小时${OPENS}`)).toHaveAttribute("data-heat", "51");
    expect(screen.getByLabelText(`2026-10-01 活跃 3.0小时${OPENS}`)).toHaveStyle({ "--heat": "51%" });
    expect(screen.getByLabelText(`2026-11-21 活跃 2.7小时${OPENS}`)).toHaveClass("is-used", "is-today");
    expect(screen.getByLabelText(`2026-11-19 活跃 0.1小时${OPENS}`)).toHaveClass("is-used");
    expect(screen.getByLabelText(`2026-11-18 活跃 0.1小时${OPENS}`)).toHaveAttribute("data-heat", "0");
    expect(screen.getByLabelText(`2026-11-18 活跃 0.1小时${OPENS}`)).toHaveClass("l0");

    const chart = screen.getByRole("group", { name: /活跃热力图/ });
    expect(chart).toHaveAccessibleName(/2026-08-24 至 2026-11-21/);
    expect(chart).toHaveAccessibleName(/用过 4 天/);
    const table = screen.getByRole("table", { name: /逐日活跃/ });
    expect(within(table).getAllByRole("row")).toHaveLength(91);
  });

  it("draws days before local records began as 无记录, not as unused days", async () => {
    // Records start on 05-29: the longest streak and best day are the earliest known dates.
    invoke.mockResolvedValue(
      summary({
        heatmap_days: 365,
        heatmap: heatmapDays(365, { "2026-05-29": 600, "2026-06-02": 2 * H }),
        longest_streak_start: "2026-05-29",
        longest_streak_end: "2026-05-29",
        best_active_day: { date: "2026-06-02", seconds: 2 * H },
      }),
    );
    await renderPage();

    expect(screen.getByLabelText("2026-05-28 无记录")).toHaveClass("is-norecord");
    expect(screen.getByLabelText("2025-11-22 无记录")).toHaveClass("is-norecord");
    expect(screen.getByLabelText(`2026-05-29 活跃 0.2小时${OPENS}`)).toHaveClass("is-used");
    expect(screen.getByLabelText(`2026-05-30 活跃 0.0小时${OPENS}`)).toHaveClass("l0");

    const heatmap = screen.getByRole("region", { name: "活跃热力图" });
    expect(heatmap.querySelector(".ach-legend")).toHaveTextContent("未到无记录");
    // Months with no records carry no 用过 caption; May counts only its recorded days.
    const april = within(heatmap).getByText("4月").closest(".ach-month") as HTMLElement;
    expect(april).not.toHaveTextContent("用过");
    const may = within(heatmap).getByText("5月").closest(".ach-month") as HTMLElement;
    expect(may).toHaveTextContent("用过 1 天");
    expect(screen.getByRole("group", { name: /活跃热力图/ })).toHaveAccessibleName(/2026-05-29 之前无记录/);
    const table = screen.getByRole("table", { name: /逐日活跃/ });
    expect(within(table).getByRole("row", { name: /2026-05-28/ })).toHaveTextContent("无记录");
  });

  it("draws every day as 无记录 when nothing has been recorded", async () => {
    invoke.mockResolvedValue(
      summary({
        heatmap: heatmapDays(90),
        current_streak_days: 0,
        current_streak_start: null,
        longest_streak_days: 0,
        longest_streak_start: null,
        longest_streak_end: null,
        best_active_day: null,
        best_software_day: null,
        milestones: [],
        new_software: [],
        dormant_software: [],
      }),
    );
    await renderPage();

    expect(screen.getAllByLabelText(/^\d{4}-\d{2}-\d{2} 无记录$/)).toHaveLength(90);
    expect(screen.queryByText(/^用过 \d+ 天/)).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: /活跃热力图/ })).toHaveAccessibleName(/还没有记录/);
  });

  it("keeps normal-size cells for 近半年 and wraps its months into two rows", async () => {
    invoke.mockResolvedValue(summary({ heatmap_days: 180, heatmap: heatmapDays(180) }));
    await renderPage();

    const dial = document.querySelector(".lcd.ach-dial") as HTMLElement;
    expect(dial).not.toHaveClass("is-compact");
    const months = dial.querySelectorAll(".ach-month");
    expect(months).toHaveLength(7);
    expect(dial.querySelectorAll(".ach-month.is-wrapped")).toHaveLength(3);
  });

  // A last row with fewer months than the first (7 = 4 + 3, 13 = 7 + 6) is filled up with empty slots, which carry
  // the dotted rules, so the rule between the rows runs the full width and the last month is closed off.
  it.each([
    [90, 0],
    [180, 1],
    [365, 1],
  ])("fills the last row of 近 %i 天 with %i empty slot(s)", async (days, expected) => {
    invoke.mockResolvedValue(summary({ heatmap_days: days, heatmap: heatmapDays(days) }));
    await renderPage();

    const slots = [...(document.querySelector(".ach-months") as HTMLElement).children];
    const fillers = slots.filter((slot) => slot.classList.contains("ach-month-filler"));
    expect(fillers).toHaveLength(expected);
    expect(slots.slice(slots.length - expected)).toEqual(fillers);
    for (const filler of fillers) {
      expect(filler).toHaveAttribute("aria-hidden", "true");
      expect(filler).toBeEmptyDOMElement();
    }
  });

  // The legend's 12px keys sit on the readings' unit line (天, 小时), not 11px below it on the strip's bottom edge.
  it("sets the legend on the readings' last baseline", () => {
    const topLevel = (selector: string) =>
      Object.assign(
        {},
        ...parseRules(allCss()["AchievementsPage.css"]).rules
          .filter((rule) => rule.atRules.length === 0 && rule.selectors.includes(selector))
          .map((rule) => rule.declarations),
      );
    expect(topLevel(".ach-readings")["align-items"]).toBe("last baseline");
    expect(topLevel(".ach-legend")["padding-bottom"]).toBeUndefined();
    expect(topLevel(".ach-legend")["align-self"]).toBeUndefined();
  });

  it("draws the empty slots with the months' dotted rules", () => {
    const rules = parseRules(allCss()["AchievementsPage.css"]).rules.filter(
      (rule) => rule.atRules.length === 0 && rule.selectors.includes(".ach-month-filler"),
    );
    const declarations = Object.assign({}, ...rules.map((rule) => rule.declarations));
    expect(declarations["grid-row"]).toBe("span 2");
    expect(declarations["border-top"]).toBe("var(--ach-rule)");
    expect(declarations["border-left"]).toBe("var(--ach-rule)");
  });

  // v0.4.1: every month keeps its full Monday-first calendar shape, whatever the range; days before the range
  // are faint placeholders and days after today are 未到, so the month blocks line up as equal calendars.
  it.each([90, 180, 365])("draws each month of 近 %i 天 as a whole calendar month", async (days) => {
    const heatmap = heatmapDays(days);
    invoke.mockResolvedValue(summary({ heatmap_days: days, heatmap }));
    await renderPage();

    const dial = document.querySelector(".lcd.ach-dial") as HTMLElement;
    const months = [...dial.querySelectorAll<HTMLElement>(".ach-month")];
    const keys = [...new Set(heatmap.map((day) => day.date.slice(0, 7)))];
    expect(months).toHaveLength(keys.length);
    const rangeStart = heatmap[0].date;

    months.forEach((month, index) => {
      const [year, monthNumber] = keys[index].split("-").map(Number);
      const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
      const offset = (new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay() + 6) % 7;
      const cells = [...month.querySelectorAll<HTMLElement>(".ach-month-grid > .ach-cell")];
      const leading = cells.findIndex((cell) => !cell.classList.contains("is-blank"));
      expect(leading, keys[index]).toBe(offset);
      expect(cells.slice(leading), keys[index]).toHaveLength(daysInMonth);

      const outside = month.querySelectorAll(".ach-cell.is-outside");
      const future = month.querySelectorAll(".ach-cell.is-future");
      const isFirst = index === 0;
      const isLast = index === months.length - 1;
      expect(outside, keys[index]).toHaveLength(isFirst ? Number(rangeStart.slice(8)) - 1 : 0);
      expect(future, keys[index]).toHaveLength(isLast ? daysInMonth - Number(TODAY.slice(8)) : 0);
      // A placeholder before the range is not a day of the chart: no accessible name, no 无记录.
      for (const cell of outside) {
        expect(cell).not.toHaveAttribute("aria-label");
        expect(cell).not.toHaveClass("is-norecord");
      }
    });
    expect(screen.getAllByLabelText(/^\d{4}-\d{2}-\d{2} (活跃|无记录)/)).toHaveLength(days);
  });

  // v0.4.4: the header row and the leading blanks follow 每周起始日.
  it.each<[WeekStart, string[], Record<string, number>]>([
    [1, ["一", "二", "三", "四", "五", "六", "日"], { "2026-08": 5, "2026-09": 1, "2026-10": 3, "2026-11": 6 }],
    [0, ["日", "一", "二", "三", "四", "五", "六"], { "2026-08": 6, "2026-09": 2, "2026-10": 4, "2026-11": 0 }],
  ])("starts each month's week on getDay() %i", async (weekStart, header, offsets) => {
    invoke.mockResolvedValue(summary());
    await act(async () => {
      render(
        <WeekStartContext.Provider value={weekStart}>
          <AchievementsPage />
        </WeekStartContext.Provider>,
      );
    });

    const months = [...document.querySelectorAll<HTMLElement>(".lcd.ach-dial .ach-month")];
    expect(months).toHaveLength(4);
    months.forEach((month, index) => {
      const key = Object.keys(offsets)[index];
      const weekdays = [...month.querySelectorAll(".ach-weekday")].map((cell) => cell.textContent);
      expect(weekdays, key).toEqual(header);
      const cells = [...month.querySelectorAll<HTMLElement>(".ach-month-grid > .ach-cell")];
      expect(cells.findIndex((cell) => !cell.classList.contains("is-blank")), key).toBe(offsets[key]);
    });
  });

  it("lines the four readings and the legend up in one strip under the months", async () => {
    invoke.mockResolvedValue(summary());
    await renderPage();

    const dial = document.querySelector(".lcd.ach-dial") as HTMLElement;
    expect([...dial.children].map((child) => child.className)).toEqual(["ach-months", "ach-readings"]);
    const strip = dial.querySelector(".ach-readings") as HTMLElement;
    const parts = [...strip.children] as HTMLElement[];
    expect(parts.map((part) => part.className)).toEqual(["lcd-cell", "lcd-cell", "lcd-cell", "lcd-cell", "ach-legend"]);
    expect(parts.slice(0, 4).map((part) => part.querySelector(".lcd-label")?.textContent)).toEqual([
      "当前连续",
      "最长连续",
      "近 90 天里用过",
      "近 90 天活跃",
    ]);
    // Readings only: label, value and a streak's dates; no sentence explains them on the screen.
    expect(strip.textContent).toBe(
      "当前连续3天11-19 至今天最长连续27天08-23 至 09-18近 90 天里用过4天近 90 天活跃6.9小时没用10小时未到",
    );
  });

  it("inks a used day in a straight line with its active time, full from 10 hours", () => {
    expect(heatPercent(0, 300)).toBeNull();
    expect(heatPercent(299, 300)).toBeNull();
    expect(heatPercent(300, 300)).toBe(31);
    expect(heatPercent(3 * H, 300)).toBe(51);
    expect(heatPercent(5 * H, 300)).toBe(65);
    expect(heatPercent(8 * H, 300)).toBe(86);
    expect(heatPercent(10 * H, 300)).toBe(100);
    expect(heatPercent(12 * H, 300)).toBe(100);
  });

  it("writes streaks and totals as a record, never as a target", async () => {
    invoke.mockResolvedValue(summary({ streak_threshold_seconds: 600 }));
    await renderPage();

    const heatmap = screen.getByRole("region", { name: "活跃热力图" });
    expect(within(heatmap).getByText("当前连续")).toBeInTheDocument();
    expect(within(heatmap).getByText("最长连续")).toBeInTheDocument();
    expect(within(heatmap).getByText("27")).toBeInTheDocument();
    expect(within(heatmap).getByText("08-23 至 09-18")).toBeInTheDocument();
    expect(within(heatmap).getByText("11-19 至今天")).toBeInTheDocument();
    // v0.4.1: the threshold rule lives in README's 指标说明, not on the screen.
    expect(heatmap).not.toHaveTextContent("不算在内");
    expect(heatmap).not.toHaveTextContent("免得开机看一眼");
    const legend = heatmap.querySelector(".ach-legend") as HTMLElement;
    expect(legend).toHaveTextContent("没用10小时未到");
    expect(within(heatmap).getByText("近 90 天里用过")).toBeInTheDocument();
    expect(within(heatmap).getByText("11月")).toBeInTheDocument();

    const text = document.body.textContent ?? "";
    expect(text).not.toContain("达标");
    expect(text).not.toContain("还差");
    expect(text).not.toContain("保持连续");
    expect(text).not.toContain("倒计时");
  });

  it("captions each month with its used days and active time", async () => {
    invoke.mockResolvedValue(summary());
    await renderPage();

    // 11-18 has 299 s, below the 5-minute filter, so November has three used days. The caption is
    // two unbreakable parts so a narrow month wraps between them; the "·" is drawn by CSS.
    const november = monthCaption("11月");
    expect([...november.children].map((part) => part.textContent)).toEqual(["用过 3 天", "3.9小时"]);
    expect(monthCaption("10月")).toHaveTextContent(/^用过 1 天3\.0小时$/);
    expect(screen.getByTitle("2026-11 用过 3 天 · 3.9小时")).toBeInTheDocument();
    expect(screen.getByText("近 90 天里用过").nextElementSibling).toHaveTextContent("4天");
  });

  it("shows reached milestones with their unlock date and progress to the next tier", async () => {
    invoke.mockResolvedValue(summary());
    await renderPage();

    const shelf = screen.getByRole("region", { name: "里程碑" });
    const plate100 = within(shelf).getByRole("group", { name: "100 小时" });
    expect(within(plate100).getByText("ChatGPT")).toBeInTheDocument();
    expect(within(plate100).getByText("08-31")).toBeInTheDocument();
    const plate10 = within(shelf).getByRole("group", { name: "10 小时" });
    expect(within(plate10).getByText("Visual Studio Code")).toBeInTheDocument();
    expect(within(plate10).getByText("11-11")).toBeInTheDocument();

    const plate500 = within(shelf).getByRole("group", { name: "500 小时" });
    expect(plate500).toHaveClass("is-slot");
    expect(within(plate500).getByText("未点亮")).toBeInTheDocument();
    expect(within(plate500).getByText("45%")).toBeInTheDocument();
    expect(within(plate500).getByText("225.0小时 / 500小时")).toBeInTheDocument();

    const ultimate = within(shelf).getByRole("group", { name: "6666 小时" });
    expect(within(ultimate).getByText("终极成就")).toBeInTheDocument();
    expect(ultimate).toHaveClass("is-slot");
    expect(ultimate).not.toHaveClass("is-ultimate");
    expect(within(shelf).getByText(/已点亮 3 \/ 6 档/)).toBeInTheDocument();
  });

  // v0.4.1: the panel heads keep readings only; how they are counted lives in README's 指标说明.
  it("prints no counting rule on the milestone and comings heads", async () => {
    invoke.mockResolvedValue(summary());
    await renderPage();

    const shelfHead = screen.getByRole("region", { name: "里程碑" }).querySelector(".panel-head") as HTMLElement;
    expect(shelfHead).toHaveTextContent(/^里程碑已点亮 3 \/ 6 档$/);
    const comings = screen.getByRole("region", { name: "软件来去" });
    expect(comings.querySelector(".panel-head")).toHaveTextContent(/^软件来去$/);
    expect(comings.querySelector(".panel-count")).toBeNull();
  });

  it("opens a lit plate's whole software list, and leaves unlit plates without a key", async () => {
    invoke.mockResolvedValue(summary());
    await renderPage();
    const shelf = screen.getByRole("region", { name: "里程碑" });
    expect(within(within(shelf).getByRole("group", { name: "500 小时" })).queryByRole("button")).toBeNull();

    const open = within(shelf).getByRole("button", { name: "查看达到 10 小时的 2 个软件" });
    expect(open).toHaveAttribute("aria-haspopup", "dialog");
    open.focus();
    fireEvent.click(open);

    const dialog = screen.getByRole("dialog", { name: "10 小时" });
    expect(dialog).toHaveTextContent("2 个软件");
    const rows = within(dialog).getAllByRole("listitem");
    // Most focus first (each after its icon initial); one past this tier says how far it got, one on it gives its
    // unlock date.
    expect(rows.map((row) => row.textContent)).toEqual([
      "CChatGPT225.0小时已到 100 小时",
      "VVisual Studio Code12.0小时2026-11-11",
    ]);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(open).toHaveFocus();
  });

  it("closes the plate list with × or a press outside it, but not a press inside", async () => {
    invoke.mockResolvedValue(summary());
    await renderPage();
    fireEvent.click(screen.getByRole("button", { name: "查看达到 100 小时的 1 个软件" }));
    const dialog = screen.getByRole("dialog", { name: "100 小时" });

    fireEvent.mouseDown(dialog);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.mouseDown(dialog.parentElement as HTMLElement);
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "查看达到 100 小时的 1 个软件" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "关闭" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  // v0.4.8: the hovered plate rises (brighter fill, a changed edge, a shadow below), never in the accent.
  it("raises a lit plate under the pointer, from the lit plates only", () => {
    const rules = parseRules(allCss()["AchievementsPage.css"]).rules.filter((rule) => rule.atRules.length === 0);
    const rule = (selector: string) => rules.find((r) => r.selectors.includes(selector))?.declarations ?? {};
    const hover = rule(".ach-plate.is-reached:has(.ach-plate-open:hover)")["box-shadow"];
    expect(hover).toContain("var(--plate-hover-ring)");
    expect(hover).toContain("var(--plate-hover-glow)");
    expect(hover).not.toContain("--accent");
    expect(rule(".ach-plate.is-reached:has(.ach-plate-open:hover)")["background-color"]).toBe("var(--plate-hover-fill)");
    const tokens = parseRules(allCss()["styles.css"]).rules;
    const token = (selector: string) =>
      tokens.find((r) => r.atRules.length === 0 && r.selectors.includes(selector) && "--plate-hover-ring" in r.declarations)
        ?.declarations["--plate-hover-ring"];
    expect(token(':root[data-theme="light"]')).toBe("#ffffff");
    // Light: a white plate with a grey halo and shadow; dark: a quiet grey edge and a deep shadow.
    const lightGlow = tokens.find(
      (r) => r.atRules.length === 0 && r.selectors.includes(':root[data-theme="light"]') && "--plate-hover-glow" in r.declarations,
    )?.declarations["--plate-hover-glow"];
    expect(lightGlow).toContain("rgba(20, 30, 60");
    expect(token(':root[data-theme="dark"]')).toBe("rgba(255, 255, 255, 0.24)");
    expect(rules.find((rule) => rule.selectors.includes(".ach-plate-open"))?.declarations.cursor).toBe("pointer");
  });

  it("outlines the 6666-hour plate only once it is reached", async () => {
    invoke.mockResolvedValue(
      summary({
        milestones: [
          {
            identity_key: "x",
            display_name: "Long Runner",
            icon_url: null,
            focused_seconds: 6700 * H,
            reached_hours: 6666,
            reached_on: "2026-11-01",
            next_hours: null,
          },
        ],
      }),
    );
    await renderPage();

    const ultimate = screen.getByRole("group", { name: "6666 小时" });
    expect(ultimate).toHaveClass("is-reached", "is-ultimate");
    expect(within(ultimate).getByText("Long Runner")).toBeInTheDocument();
    expect(within(ultimate).getByText("终极成就")).toBeInTheDocument();
  });

  // Spec 迁移表「里程碑铭牌」: glass sub-plates without screws.
  it("draws reached milestone plates without screws", async () => {
    invoke.mockResolvedValue(summary());
    await renderPage();

    expect(document.querySelectorAll(".ach-plate.is-reached").length).toBeGreaterThan(0);
    expect(document.querySelectorAll(".ach-screw")).toHaveLength(0);
  });

  it("shows personal records and comings and goings", async () => {
    invoke.mockResolvedValue(summary());
    await renderPage();

    const records = screen.getByRole("region", { name: "个人纪录" });
    // The labels stand alone, with no faint definitions after them.
    expect(within(records).getByText("活跃最长的一天")).toBeInTheDocument();
    expect(within(records).getByText("单个软件单日专注最长")).toBeInTheDocument();
    expect(records.querySelector(".ach-record-def")).toBeNull();
    expect(records).not.toHaveTextContent("无操作");
    expect(within(records).getByText("2026-08-30")).toBeInTheDocument();
    expect(within(records).getByText("12.0")).toBeInTheDocument();
    expect(within(records).getByText("20.4")).toBeInTheDocument();

    const comings = screen.getByRole("region", { name: "软件来去" });
    expect(within(comings).getByText("FACEIT")).toBeInTheDocument();
    expect(within(comings).getByText("Microsoft Excel")).toBeInTheDocument();
  });

  it("labels the software scope with its title and switch alone", async () => {
    invoke.mockResolvedValue(summary());
    await renderPage();

    const scope = document.querySelector(".ach-scope") as HTMLElement;
    expect(scope).toHaveTextContent(/^以下按软件统计包含隐藏软件/);
    expect(document.body).not.toHaveTextContent("不受此开关影响");
  });

  it("shows empty copy for comings and goings and rereads with hidden software", async () => {
    invoke.mockResolvedValue(summary({ new_software: [], dormant_software: [] }));
    await renderPage();

    const comings = screen.getByRole("region", { name: "软件来去" });
    expect(within(comings).getByText("近 30 天没有新出现的软件")).toBeInTheDocument();
    expect(within(comings).getByText("没有 30 天未打开的软件")).toBeInTheDocument();

    const toggle = screen.getByRole("switch", { name: "包含隐藏软件" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(invoke).toHaveBeenLastCalledWith("get_achievements_summary", { heatmapDays: 90, includeHidden: true });
    expect(screen.getByRole("switch", { name: "包含隐藏软件" })).toHaveAttribute("aria-checked", "true");
    expect(achievementCalls()).toHaveLength(2);
  });

  it("follows the duration format setting", async () => {
    invoke.mockResolvedValue(summary());
    await renderPage({ durationFormat: "hours_minutes" });

    expect(screen.getByLabelText(`2026-11-21 活跃 2小时42分钟${OPENS}`)).toBeInTheDocument();
    expect(monthCaption("11月")).toHaveTextContent(/^用过 3 天3小时51分钟$/);
    expect(screen.getByText("225小时 / 500小时")).toBeInTheDocument();
  });
});

// v0.5.0: a heatmap day opens that day's timeline (spec 「导航与成就页跳转」).
describe("ActivityHeatmap jump to the timeline", () => {
  /** Records begin on 05-29 in a year-long range: 177 days from 05-29 to today. */
  const yearSummary = () =>
    summary({
      heatmap_days: 365,
      heatmap: heatmapDays(365, { "2026-05-29": 600, "2026-06-02": 2 * H }),
      longest_streak_start: "2026-05-29",
      longest_streak_end: "2026-05-29",
      best_active_day: { date: "2026-06-02", seconds: 2 * H },
    });

  const dayButton = (date: string) =>
    within(screen.getByRole("group", { name: /活跃热力图/ })).getByRole("button", { name: new RegExp(`^${date} 活跃`) });

  const tabbable = () =>
    [...document.querySelectorAll<HTMLElement>(".ach-months button")].filter((cell) => cell.tabIndex === 0);

  function press(key: string) {
    fireEvent.keyDown(document.activeElement as HTMLElement, { key });
  }

  it("makes past days with records and today buttons, and leaves every other cell a mark", async () => {
    invoke.mockResolvedValue(yearSummary());
    const onOpenDate = vi.fn();
    await renderPage({ onOpenDate });

    const chart = screen.getByRole("group", { name: /活跃热力图/ });
    const buttons = within(chart).getAllByRole("button");
    expect(buttons).toHaveLength(177);
    for (const button of buttons) {
      expect(button.tagName).toBe("BUTTON");
      expect(button).toHaveAttribute("type", "button");
      expect(button).toHaveClass("ach-cell");
      expect(button).toHaveAccessibleName(/^\d{4}-\d{2}-\d{2} 活跃 \S+，打开这一天的时间轴$/);
      expect(button.className).not.toMatch(/is-(future|blank|norecord|outside)/);
    }
    expect(dayButton("2026-05-29")).toHaveClass("ach-cell", "is-used");
    // A recorded day under the streak filter (没用) still has a timeline.
    expect(dayButton("2026-05-30")).toHaveClass("ach-cell", "l0");
    expect(dayButton("2026-11-21")).toHaveClass("is-today");

    for (const kind of ["is-future", "is-blank", "is-norecord", "is-outside"]) {
      const cells = chart.querySelectorAll(`.ach-cell.${kind}`);
      expect(cells.length, kind).toBeGreaterThan(0);
      for (const cell of cells) expect(cell.tagName, kind).toBe("I");
    }
    expect(screen.getByLabelText("2026-05-28 无记录").tagName).toBe("I");

    fireEvent.click(dayButton("2026-06-02"));
    expect(onOpenDate).toHaveBeenCalledTimes(1);
    expect(onOpenDate).toHaveBeenCalledWith("2026-06-02");
  });

  it("puts only today in the tab order and moves a day with ← / → and a week with ↑ / ↓", async () => {
    invoke.mockResolvedValue(summary());
    await renderPage();

    expect(tabbable()).toEqual([dayButton("2026-11-21")]);
    dayButton("2026-11-21").focus();

    press("ArrowLeft");
    expect(dayButton("2026-11-20")).toHaveFocus();
    expect(tabbable()).toEqual([dayButton("2026-11-20")]);
    press("ArrowUp");
    expect(dayButton("2026-11-13")).toHaveFocus();
    press("ArrowDown");
    expect(dayButton("2026-11-20")).toHaveFocus();
    // 11-27 is still to come: nothing to open there, so the focus stays.
    press("ArrowDown");
    expect(dayButton("2026-11-20")).toHaveFocus();
    press("ArrowRight");
    expect(dayButton("2026-11-21")).toHaveFocus();
    press("ArrowRight");
    expect(dayButton("2026-11-21")).toHaveFocus();
    expect(tabbable()).toEqual([dayButton("2026-11-21")]);
  });

  it("crosses month blocks over their blank cells and stops at the first day of the range", async () => {
    invoke.mockResolvedValue(summary());
    await renderPage();

    dayButton("2026-11-21").focus();
    press("Home");
    expect(dayButton("2026-08-24")).toHaveFocus();
    // 08-17 is before the range.
    press("ArrowUp");
    expect(dayButton("2026-08-24")).toHaveFocus();
    press("ArrowLeft");
    expect(dayButton("2026-08-24")).toHaveFocus();

    dayButton("2026-10-31").focus();
    press("ArrowRight");
    expect(dayButton("2026-11-01")).toHaveFocus();
    press("ArrowUp");
    expect(dayButton("2026-10-25")).toHaveFocus();
    press("ArrowDown");
    expect(dayButton("2026-11-01")).toHaveFocus();
    press("End");
    expect(dayButton("2026-11-21")).toHaveFocus();
  });

  it("never moves onto days before records began", async () => {
    invoke.mockResolvedValue(yearSummary());
    await renderPage();

    dayButton("2026-06-02").focus();
    press("ArrowUp");
    expect(dayButton("2026-06-02")).toHaveFocus();
    press("Home");
    expect(dayButton("2026-05-29")).toHaveFocus();
    press("ArrowLeft");
    expect(dayButton("2026-05-29")).toHaveFocus();
    press("ArrowDown");
    expect(dayButton("2026-06-05")).toHaveFocus();
  });

  // ↑ / ↓ land on the cell straight above or below, whichever day starts the week.
  it.each<WeekStart>([0, 1])("moves a week within the same column when weeks start on getDay() %i", async (weekStart) => {
    invoke.mockResolvedValue(summary());
    await act(async () => {
      render(
        <WeekStartContext.Provider value={weekStart}>
          <AchievementsPage onOpenDate={() => {}} />
        </WeekStartContext.Provider>,
      );
    });
    const column = (cell: HTMLElement) => [...(cell.parentElement as HTMLElement).children].indexOf(cell) % 7;

    // 11-08 is a Sunday: the end of a Monday-first week, the start of a Sunday-first one.
    dayButton("2026-11-08").focus();
    press("ArrowDown");
    expect(dayButton("2026-11-15")).toHaveFocus();
    expect(column(dayButton("2026-11-15"))).toBe(column(dayButton("2026-11-08")));
    press("ArrowUp");
    press("ArrowUp");
    expect(dayButton("2026-11-01")).toHaveFocus();
    // Across the month blocks: 10-25 sits in the same weekday column of October.
    press("ArrowUp");
    expect(dayButton("2026-10-25")).toHaveFocus();
    expect(column(dayButton("2026-10-25"))).toBe(column(dayButton("2026-11-01")));
    expect(column(dayButton("2026-10-25"))).toBe(weekStart === 0 ? 0 : 6);
  });

  it("opens the focused day with Enter or Space", async () => {
    invoke.mockResolvedValue(summary());
    const onOpenDate = vi.fn();
    await renderPage({ onOpenDate });
    const user = userEvent.setup();

    dayButton("2026-11-21").focus();
    await user.keyboard("{ArrowLeft}{Enter}");
    expect(onOpenDate).toHaveBeenLastCalledWith("2026-11-20");
    await user.keyboard("{ArrowUp} ");
    expect(onOpenDate).toHaveBeenLastCalledWith("2026-11-13");
    expect(onOpenDate).toHaveBeenCalledTimes(2);
  });

  it("keeps every cell a mark inside an image when nothing opens a day", async () => {
    invoke.mockResolvedValue(summary());
    await act(async () => {
      render(<AchievementsPage />);
    });

    expect(document.querySelectorAll(".ach-months button")).toHaveLength(0);
    expect(screen.queryByRole("group", { name: /活跃热力图/ })).toBeNull();
    expect(screen.getByRole("img", { name: /活跃热力图/ })).toBeInTheDocument();
    expect(screen.getByLabelText("2026-11-21 活跃 2.7小时")).toHaveClass("is-used", "is-today");
    expect(screen.getByLabelText("2026-11-21 活跃 2.7小时").tagName).toBe("I");
  });

  // The buttons keep the cells' look: no browser padding, border or fill, and a hand over them.
  it("resets the day buttons to the cells' boxes and rings the focused one in --focus", () => {
    const rules = parseRules(allCss()["AchievementsPage.css"]).rules.filter((rule) => rule.atRules.length === 0);
    const rule = (selector: string) =>
      Object.assign({}, ...rules.filter((r) => r.selectors.includes(selector)).map((r) => r.declarations));
    const reset = rule("button.ach-cell");
    expect(reset).toMatchObject({ appearance: "none", padding: "0", margin: "0", border: "0", cursor: "pointer" });
    expect(rule("button.ach-cell:focus-visible")["box-shadow"]).toBe("var(--focus)");
    expect(rule("button.ach-cell.l0:focus-visible")["box-shadow"]).toContain("var(--focus)");
    expect(rule("button.ach-cell.l0:focus-visible")["box-shadow"]).toContain("inset 0 0 0 1px");
  });
});
