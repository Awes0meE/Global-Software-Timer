// Browser-only stand-in for @tauri-apps/api/core used by `npm run preview:ui`.
import type { HeatmapDays } from "../../src/api";
import packageJson from "../../package.json";
import { ACCENT_IDS, EINK_IDS, START_PAGE_IDS } from "../../src/appearancePresets";
import { defaultUpdateChannel } from "../../src/updateChannel";
import { morphHold } from "../../src/timeline/morph";
import {
  achievementsSummary,
  backgroundSummary,
  calendarSummary,
  dashboardSummary,
  emptyAchievementsSummary,
  emptyCalendarSummary,
  emptyStatisticsExport,
  emptyStatisticsSummary,
  milestoneSoftware,
  pastBackgroundSummary,
  pastDashboardSummary,
  softwareSummary,
  statisticsExport,
  statisticsSummary,
  viewedPastDay,
  withStressMilestones,
} from "./mock-data";
import { exportCommand, saveBinaryExport } from "./mock-exports";
import { timelineSummary } from "./mock-timeline";

const params = new URLSearchParams(window.location.search);
const empty = params.has("empty");
const focused = new Set<string>(empty ? [] : ["code", "excel", "typora", "matlab"]);
const hidden = new Set<string>(empty ? [] : ["onedrive", "snipaste"]);

// 接收测试版 unset follows this build, as default_update_channel in update.rs.
const defaultChannel = defaultUpdateChannel(packageJson.version);

// The values set_ui_preference accepts per key, default first, as the Rust enums in commands.rs.
const uiPreferenceValues: Record<string, readonly string[]> = {
  accent: ["blue", ...ACCENT_IDS.filter((id) => id !== "blue")],
  eink: EINK_IDS,
  week_start: ["monday", "sunday"],
  start_page: START_PAGE_IDS,
  reduce_motion: ["system", "reduce"],
  text_size: ["standard", "large"],
  motion_speed: ["normal", "fast", "slow"],
  update_channel: [defaultChannel, defaultChannel === "beta" ? "stable" : "beta"],
};

// ?accent=<id> ?eink=<id> ?weekstart=sun ?startpage=<id> ?motion=reduce ?textsize=large ?motionspeed=fast|slow
// ?channel=beta|stable (接收测试版) set the stored
// value only (the real app's zoom is applied in Rust, so the preview never zooms); an unknown value stays
// the unchosen default. §J: ?startpage never opens that page, so the probe still
// opens on 概览 unless ?page is given.
function uiPreference(key: string, value: string | null): Record<string, unknown> {
  const allowed = uiPreferenceValues[key];
  const chosen = value !== null && allowed.includes(value);
  return { [key]: chosen ? value : allowed[0], [`${key}_configured`]: chosen };
}

const settings: Record<string, unknown> = {
  close_behavior: "minimize_to_tray",
  close_behavior_configured: true,
  autostart_enabled: true,
  autostart_configured: true,
  duration_format: params.get("format") === "hm" ? "hours_minutes" : "decimal_hours",
  duration_format_configured: true,
  theme: params.get("theme") ?? "system",
  theme_configured: params.has("theme"),
  ...uiPreference("accent", params.get("accent")),
  ...uiPreference("eink", params.get("eink")),
  ...uiPreference("week_start", params.get("weekstart") === "sun" ? "sunday" : null),
  ...uiPreference("start_page", params.get("startpage")),
  ...uiPreference("reduce_motion", params.get("motion")),
  ...uiPreference("text_size", params.get("textsize")),
  ...uiPreference("motion_speed", params.get("motionspeed")),
  ...uiPreference("update_channel", params.get("channel")),
};
let holdStartPage = params.has("startpage");
// ?tick: each dashboard poll adds another 6 minutes to today's two readings (0, 6, 12, ... minutes), so the
// shown value changes on every poll and the readout ghost can be seen. Ignored with ?empty.
const tick = params.has("tick") && !empty;
let dashboardCalls = 0;
// ?stress: today's timeline is 5000 rows, for performance checks only. Ignored with ?empty.
const stressTimeline = params.has("stress") && !empty;
// ?milestones=30: pads the 成就海报 list to the approved 30-row stress frame (picker-30). Ignored with ?empty.
const stressMilestones = params.get("milestones") === "30" && !empty;

/** Stand-in for the IPC channel: the mock commands call `onmessage` directly. */
export class Channel<T = unknown> {
  onmessage: (response: T) => void = () => {};

  constructor(onmessage?: (response: T) => void) {
    if (onmessage) this.onmessage = onmessage;
  }
}

export async function invoke<T>(
  command: string,
  body: Record<string, unknown> | Uint8Array = {},
  options?: { headers?: HeadersInit },
): Promise<T> {
  await new Promise((resolve) => window.setTimeout(resolve, 60));
  if (command === "save_binary_export") return saveBinaryExport(body, options) as T;
  const args = body as Record<string, unknown>;
  const keys = (args.identityKeys as string[] | undefined) ?? [];
  const key = args.identityKey as string | undefined;

  switch (command) {
    case "get_dashboard_summary": {
      const pastDay = viewedPastDay(args.date);
      if (pastDay !== null) {
        return pastDashboardSummary(hidden, pastDay, empty) as T;
      }
      if (empty) {
        return { ...dashboardSummary(hidden), apps: [], most_used: null, recorded_today_seconds: 0, active_today_seconds: 0 } as T;
      }
      const summary = dashboardSummary(hidden);
      const extra = tick ? dashboardCalls++ * 360 : 0;
      return {
        ...summary,
        recorded_today_seconds: summary.recorded_today_seconds + extra,
        active_today_seconds: summary.active_today_seconds + extra,
      } as T;
    }
    case "get_background_page_summary": {
      const pastDay = viewedPastDay(args.date);
      if (pastDay !== null) {
        return pastBackgroundSummary(pastDay, empty) as T;
      }
      const summary = backgroundSummary();
      return (empty ? { ...summary, running_count: 0, rows: [] } : summary) as T;
    }
    case "get_calendar_summary":
      return (empty ? emptyCalendarSummary() : calendarSummary()) as T;
    case "get_software_page_summary":
      return (empty ? { focused: [], hidden: [], discovered: [] } : softwareSummary(focused, hidden)) as T;
    case "get_statistics_summary": {
      const start = args.start as string;
      const end = args.end as string;
      return (empty ? emptyStatisticsSummary(start, end) : statisticsSummary(start, end, args.includeHidden === true, hidden)) as T;
    }
    case "get_statistics_export": {
      const start = args.start as string;
      const end = args.end as string;
      return (empty ? emptyStatisticsExport(start, end) : statisticsExport(start, end, args.includeHidden === true, hidden)) as T;
    }
    case "get_milestone_software":
      if (empty) return [] as T;
      return (stressMilestones
        ? withStressMilestones(milestoneSoftware(args.includeHidden === true, hidden))
        : milestoneSoftware(args.includeHidden === true, hidden)) as T;
    case "get_achievements_summary": {
      const heatmapDays = args.heatmapDays as HeatmapDays;
      return (empty ? emptyAchievementsSummary(heatmapDays) : achievementsSummary(heatmapDays, args.includeHidden === true, hidden)) as T;
    }
    case "get_timeline_summary":
      return timelineSummary(args.date, args.includeHidden === true, hidden, { empty, stress: stressTimeline }) as T;
    case "add_focused_software_identities":
      keys.forEach((item) => focused.add(item));
      return undefined as T;
    case "remove_focused_software_identity":
      if (key) focused.delete(key);
      return undefined as T;
    case "add_hidden_software_identities":
      keys.forEach((item) => hidden.add(item));
      return undefined as T;
    case "remove_hidden_software_identity":
      if (key) hidden.delete(key);
      return undefined as T;
    case "get_app_settings":
      if (holdStartPage) {
        // §J: App asks for its settings after the first render, so the sidebar is there. Choosing 概览
        // like a user would, before the answer, keeps App's one-time switch to the stored start page (§E)
        // from firing in the preview.
        holdStartPage = false;
        if (!targetPage) buttonByText("概览")()?.click();
      }
      return { ...settings } as T;
    case "set_close_behavior_preference":
      settings.close_behavior = args.choice;
      return undefined as T;
    case "set_autostart_preference":
      settings.autostart_enabled = args.enabled;
      return undefined as T;
    case "set_duration_format_preference":
      settings.duration_format = args.durationFormat;
      return undefined as T;
    case "set_theme_preference":
      settings.theme = args.theme;
      settings.theme_configured = true;
      return undefined as T;
    case "set_ui_preference": {
      const uiKey = String(args.key);
      const allowed = Object.prototype.hasOwnProperty.call(uiPreferenceValues, uiKey)
        ? uiPreferenceValues[uiKey]
        : null;
      if (allowed === null) throw "ui_preference_unknown_key";
      if (!allowed.includes(String(args.value))) throw "ui_preference_invalid_value";
      settings[uiKey] = args.value;
      settings[`${uiKey}_configured`] = true;
      return undefined as T;
    }
    case "get_close_behavior_preference":
      return settings.close_behavior as T;
    case "get_transparency_effects_enabled":
      return (params.get("glass") !== "off") as T;
    case "get_windows_accent":
      // AccentDark1 / AccentLight2 of the Windows default blue: the browser cannot read the real one.
      return { light: "#0067c0", dark: "#4cc2ff" } as T;
    case "apply_window_close_choice":
      return undefined as T;
    default: {
      const exported = exportCommand(command, args, { settings, focused, hidden });
      if (exported) return exported.value as T;
      throw new Error(`preview mock: unknown command ${command}`);
    }
  }
}

// ?page=software|background|statistics|timeline|achievements|settings opens that page after the first render;
// ?dialog=add opens the add dialog, and ?dialog=restore (with ?page=settings) picks the 从备份恢复 backup.
const pageLabels: Record<string, string> = {
  software: "软件",
  background: "后台",
  statistics: "统计",
  timeline: "时间轴",
  achievements: "成就",
  settings: "设置",
};
const targetPage = pageLabels[params.get("page") ?? ""];
const targetDialog = params.get("dialog");

/**
 * Clicks what `find` finds as soon as it is there (polled every 100ms, for up to 15s: a cold dev server under a
 * full set of probes can take several seconds to show a page), then calls `then`.
 */
function clickWhenReady(find: () => HTMLElement | undefined, then?: () => void, attempts = 150) {
  const element = find();
  if (element) {
    element.click();
    then?.();
  } else if (attempts > 0) {
    window.setTimeout(() => clickWhenReady(find, then, attempts - 1), 100);
  }
}

const buttonByText = (text: string) => () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent?.trim() === text,
  );

if (targetPage) {
  clickWhenReady(buttonByText(targetPage));
}

// ?page=timeline&view=replay opens 回放 from the hero's key, as a click would (the app itself never reads the URL),
// and jumps over the train with Esc; with &t=HH:MM the dial is then clicked where that time is on its ring, and
// &playing=1 presses 播放 last.
// ?page=timeline&morphT=<0..1>[&morphDir=close] holds the train at that progress (the mock's morphT): an opening
// from the 回放 key, a closing from 返回时间轴 once 回放 is shown and its entrance is over.
const replayView = params.get("view") === "replay";
const morphT = (() => {
  const raw = params.get("morphT");
  const value = raw === null || raw === "" ? Number.NaN : Number(raw);
  return Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : null;
})();
const morphDir = params.get("morphDir") === "close" ? "close" : "open";
const replayAt = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(params.get("t") ?? "");

function seekDialTo(hours: number, minutes: number) {
  const dial = document.querySelector<HTMLElement>("[data-replay-dial]");
  if (!dial) return false;
  const box = dial.getBoundingClientRect();
  if (box.width <= 0) return false;
  // On the ring's centre line (276 of the dial's 720 units), clockwise from 00:00 at the top.
  const deg = ((hours * 60 + minutes) / 1440) * 2 * Math.PI;
  const radius = (box.width / 2) * (276 / 360);
  const init = {
    bubbles: true,
    button: 0,
    pointerId: 1,
    clientX: box.left + box.width / 2 + radius * Math.sin(deg),
    clientY: box.top + box.height / 2 - radius * Math.cos(deg),
  };
  dial.dispatchEvent(new PointerEvent("pointerdown", init));
  dial.dispatchEvent(new PointerEvent("pointerup", init));
  return true;
}

function whenReplayShown(then: () => void, attempts = 60) {
  if (document.querySelector("[data-replay-dial]") && document.querySelector('.timeline-page[data-stage="replay"]')) then();
  else if (attempts > 0) window.setTimeout(() => whenReplayShown(then, attempts - 1), 100);
}

function whenOpening(then: () => void, attempts = 60) {
  if (document.querySelector('.timeline-page[data-stage="opening"]')) window.requestAnimationFrame(() => then());
  else if (attempts > 0) window.setTimeout(() => whenOpening(then, attempts - 1), 50);
}

const pressEscape = () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
/** 回放's entrance (REPLAY_REVEAL_MS) and a little more: a held closing starts from the page as it stays. */
const ENTRANCE_OVER_MS = 1700;

if (targetPage === "时间轴" && morphT !== null && morphDir === "open") {
  morphHold.current = { direction: "open", p: morphT };
  clickWhenReady(() => document.querySelector<HTMLElement>(".tl-key:not([aria-disabled])") ?? undefined);
} else if (targetPage === "时间轴" && (replayView || morphT !== null)) {
  const shown = () => {
    if (morphT !== null) {
      window.setTimeout(() => {
        morphHold.current = { direction: "close", p: morphT };
        document.querySelector<HTMLElement>(".tl-rp-back")?.click();
      }, ENTRANCE_OVER_MS);
      return;
    }
    if (replayAt) seekDialTo(Number(replayAt[1]), Number(replayAt[2]));
    if (params.get("playing") === "1") document.querySelector<HTMLElement>(".tl-rp-play")?.click();
  };
  // Esc and the wait for 回放 start with the click itself: watched for on their own clocks they could give up before
  // a slow page showed the key (the train then played in full, and 回放 came seconds late).
  clickWhenReady(
    () => document.querySelector<HTMLElement>(".tl-key:not([aria-disabled])") ?? undefined,
    () => {
      whenOpening(pressEscape);
      whenReplayShown(shown);
    },
  );
}

if (targetDialog === "add") {
  window.setTimeout(() => clickWhenReady(() => document.querySelector<HTMLElement>(".panel-add-button") ?? undefined), 400);
}

if (targetDialog === "restore") {
  window.setTimeout(() => clickWhenReady(buttonByText("选择备份…")), 400);
}
