import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockInvoke, FakeChannel } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  FakeChannel: class<T> {
    onmessage: (message: T) => void = () => {};
  },
}));

// The running version, pinned so these tests never follow package.json: a prerelease there turns 接收测试版 on
// by default. Each test starts on a stable build; the prerelease cases set build.version themselves.
const build = vi.hoisted(() => ({ version: "0.4.11" }));
const STABLE_BUILD = "0.4.11";
const PRERELEASE_BUILD = "0.5.0-beta.1";

vi.mock("../../package.json", () => ({ default: build }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke, Channel: FakeChannel }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: () => Promise.resolve(() => {}) }),
}));
vi.mock("@tauri-apps/plugin-autostart", () => ({
  disable: vi.fn(async () => {}),
  enable: vi.fn(async () => {}),
  isEnabled: vi.fn(async () => true),
}));

import App from "../App";
import type { UpdateProgress } from "../api";
import { consentCopy, downloadFinished, formatDownloadProgress, foundCopy, newVersionLabel } from "../components/UpdateDialog";
import { defaultUpdateChannel, getAppSettings, isPrereleaseVersion } from "../api";
import { paintInitialAppearance } from "../appearance";

const TODAY = "2026-11-24";
const MB = 1024 * 1024;
type Handler = (args: Record<string, unknown> | undefined) => unknown;

let overrides: Record<string, Handler>;

const found = { version: "0.4.7", current_version: "0.4.6", size_bytes: Math.round(6.3 * MB) };

const defaults: Record<string, Handler> = {
  get_app_settings: () => ({
    close_behavior: "minimize_to_tray",
    close_behavior_configured: true,
    autostart_enabled: true,
    autostart_configured: true,
    duration_format: "decimal_hours",
    duration_format_configured: true,
    theme: "light",
    theme_configured: true,
  }),
  get_calendar_summary: () => ({ today: TODAY, data_start_date: "2026-09-03" }),
  get_transparency_effects_enabled: () => true,
  get_windows_accent: () => ({ light: "#0067c0", dark: "#4cc2ff" }),
  get_restore_status: () => "none",
  get_dashboard_summary: () => ({
    last_scan_succeeded: true,
    product_title: "全局软件计时器",
    locale: "zh-CN",
    usage_date: TODAY,
    is_today: true,
    most_used: null,
    recorded_today_seconds: 0,
    active_today_seconds: 0,
    apps: [],
  }),
  get_background_page_summary: () => ({ logical_cores: 8, running_count: 0, rows: [], usage_date: TODAY, is_today: true }),
  get_software_page_summary: () => ({ focused: [], hidden: [], discovered: [] }),
  check_for_update: () => null,
  cancel_update: () => undefined,
  open_feedback_link: () => undefined,
};

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 10, 24, 22, 1), toFake: ["Date"] });
  build.version = STABLE_BUILD;
  overrides = {};
  mockInvoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    const handler = overrides[command] ?? defaults[command];
    return handler ? handler(args) : undefined;
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  mockInvoke.mockReset();
  window.localStorage.clear();
  paintInitialAppearance();
});

const calls = (command: string) => mockInvoke.mock.calls.filter(([name]) => name === command);
const buttonTexts = (dialog: HTMLElement) => within(dialog).getAllByRole("button").map((button) => button.textContent);

async function openSettings() {
  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: "设置" }));
  await waitFor(() => expect(screen.getByRole("radio", { name: "蓝" })).toBeEnabled());
}

async function openConsent() {
  await openSettings();
  await userEvent.click(screen.getByRole("button", { name: "检查更新…" }));
  return screen.getByRole("dialog", { name: "检查更新" });
}

async function openFound() {
  overrides.check_for_update = () => found;
  const consent = await openConsent();
  await userEvent.click(within(consent).getByRole("button", { name: "联网检查" }));
  return screen.findByRole("dialog", { name: "发现新版本" });
}

/** Presses 更新并重启 with an install that waits; returns its progress channel and how to end it. */
async function startInstall() {
  let channel!: InstanceType<typeof FakeChannel<UpdateProgress>>;
  let finish!: { resolve: () => void; reject: (code: string) => void };
  overrides.install_update = (args) => {
    channel = args?.onProgress as typeof channel;
    return new Promise<void>((resolve, reject) => (finish = { resolve, reject }));
  };
  const dialog = await openFound();
  await userEvent.click(within(dialog).getByRole("button", { name: "更新并重启" }));
  const send = (progress: UpdateProgress) => act(() => channel.onmessage(progress));
  return { dialog: screen.getByRole("dialog", { name: "正在更新到 V0.4.7" }), send, finish };
}

// The product rule (2026-11-26): GST never goes online on its own; only 联网检查 in the consent dialog does.
describe("检查更新 consent", () => {
  it("never checks at startup, on the settings page or when 检查更新… opens the consent dialog", async () => {
    await openSettings();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(calls("check_for_update")).toHaveLength(0);

    const key = screen.getByRole("button", { name: "检查更新…" });
    expect(key.previousElementSibling).toHaveTextContent("更新日志");
    await userEvent.click(key);

    const dialog = screen.getByRole("dialog", { name: "检查更新" });
    expect(dialog).toHaveAccessibleDescription("检查更新需要联网。GST 只会向 GitHub 查询最新的版本号，不会发送任何使用记录。");
    expect(buttonTexts(dialog)).toEqual(["取消", "联网检查"]);
    expect(within(dialog).getByRole("button", { name: "联网检查" })).toHaveClass("button-primary");
    expect(within(dialog).getByRole("button", { name: "取消" })).toHaveFocus();
    expect(calls("check_for_update")).toHaveLength(0);
  });

  it("names betas in the consent of a prerelease build the backend sent no channel for, and still waits", async () => {
    build.version = PRERELEASE_BUILD;
    const dialog = await openConsent();
    expect(dialog).toHaveAccessibleDescription(
      "检查更新需要联网。GST 只会向 GitHub 查询最新的版本号（包括测试版），不会发送任何使用记录。",
    );
    expect(calls("check_for_update")).toHaveLength(0);
  });

  it("sends nothing when cancelled, with 取消 or Esc, and asks again next time", async () => {
    const dialog = await openConsent();
    await userEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "检查更新…" })).toHaveFocus());

    await userEvent.click(screen.getByRole("button", { name: "检查更新…" }));
    expect(screen.getByRole("dialog", { name: "检查更新" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();

    expect(calls("check_for_update")).toHaveLength(0);
    expect(mockInvoke.mock.calls.map(([name]) => name)).not.toContain("install_update");
  });

  it("marks 联网检查 busy while GitHub answers, then says it is the latest version in a 确定 dialog", async () => {
    let answer!: (value: unknown) => void;
    overrides.check_for_update = () => new Promise((resolve) => (answer = resolve));
    const dialog = await openConsent();
    const check = within(dialog).getByRole("button", { name: "联网检查" });

    await userEvent.click(check);
    expect(check).toHaveAttribute("aria-busy", "true");
    expect(check).toHaveAttribute("aria-disabled", "true");
    expect(check).toBeEnabled();
    await userEvent.click(check);
    expect(calls("check_for_update")).toHaveLength(1);

    await act(async () => answer(null));
    const latest = await screen.findByRole("dialog", { name: "已是最新版本" });
    expect(latest).toHaveTextContent(`V${STABLE_BUILD} 是目前的最新版本。`);
    const ok = within(latest).getByRole("button", { name: "确定" });
    expect(ok).toHaveFocus();
    expect(within(latest).getAllByRole("button")).toHaveLength(1);

    await userEvent.click(ok);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls("check_for_update")).toHaveLength(1);
  });

  it("closes the 已是最新版本 dialog with Esc too", async () => {
    overrides.check_for_update = () => Promise.resolve(null);
    const dialog = await openConsent();
    await userEvent.click(within(dialog).getByRole("button", { name: "联网检查" }));
    await screen.findByRole("dialog", { name: "已是最新版本" });
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says GitHub cannot be reached when the check fails", async () => {
    overrides.check_for_update = () => Promise.reject("update_check_failed");
    const dialog = await openConsent();
    await userEvent.click(within(dialog).getByRole("button", { name: "联网检查" }));

    const offline = await screen.findByRole("alertdialog", { name: "无法连接到 GitHub" });
    expect(within(offline).getByRole("button", { name: "确定" })).toHaveFocus();
    await userEvent.click(within(offline).getByRole("button", { name: "确定" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("ignores a check answered after the dialog was cancelled", async () => {
    let answer!: (value: unknown) => void;
    overrides.check_for_update = () => new Promise((resolve) => (answer = resolve));
    const dialog = await openConsent();
    await userEvent.click(within(dialog).getByRole("button", { name: "联网检查" }));
    await userEvent.keyboard("{Escape}");

    await act(async () => answer(found));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("已是最新版本")).toBeNull();
  });
});

describe("发现新版本", () => {
  it("shows the versions and the installer size, with the release notes on the left", async () => {
    const dialog = await openFound();
    const facts = Array.from(dialog.querySelectorAll(".import-fact")).map((fact) => [
      fact.querySelector("dt")?.textContent,
      fact.querySelector("dd")?.textContent,
    ]);
    expect(facts).toEqual([
      ["当前版本", "V0.4.6"],
      ["新版本", "V0.4.7"],
      ["安装包", "6.3 MB"],
    ]);
    expect(dialog).toHaveAccessibleDescription("更新会从 GitHub 下载安装包，装好后 GST 自动重启。更新前会先备份当前数据。");
    expect(buttonTexts(dialog)).toEqual(["更新日志", "稍后", "更新并重启"]);
    expect(within(dialog).getByRole("button", { name: "更新并重启" })).toHaveClass("button-primary");
    expect(within(dialog).getByRole("button", { name: "稍后" })).toHaveFocus();

    await userEvent.click(within(dialog).getByRole("button", { name: "更新日志（在浏览器中打开）" }));
    expect(calls("open_feedback_link").map(([, args]) => args)).toEqual([{ link: "releases" }]);

    await userEvent.click(within(dialog).getByRole("button", { name: "稍后" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls("install_update")).toHaveLength(0);
  });

  it("leaves the size row out when the manifest lists no size", async () => {
    overrides.check_for_update = () => ({ ...found, size_bytes: null });
    const consent = await openConsent();
    await userEvent.click(within(consent).getByRole("button", { name: "联网检查" }));
    const dialog = await screen.findByRole("dialog", { name: "发现新版本" });
    expect(Array.from(dialog.querySelectorAll(".import-fact dt")).map((dt) => dt.textContent)).toEqual([
      "当前版本",
      "新版本",
    ]);
  });
});

describe("正在更新", () => {
  it("draws the download progress from the channel's messages", async () => {
    const { dialog, send } = await startInstall();
    expect(calls("install_update")).toHaveLength(1);
    expect(buttonTexts(dialog)).toEqual(["取消", "更新并重启"]);
    expect(within(dialog).getByRole("button", { name: "更新并重启" })).toBeDisabled();
    const cancel = within(dialog).getByRole("button", { name: "取消" });
    expect(cancel).toBeEnabled();
    expect(cancel).toHaveFocus();
    const bar = within(dialog).getByRole("progressbar");
    expect(dialog).toHaveTextContent("正在下载");
    expect(dialog).toHaveTextContent("0.0 / 6.3 MB");
    expect(bar).toHaveAttribute("aria-valuenow", "0");

    send({ downloaded: Math.round(2.6 * MB), total: Math.round(6.3 * MB) });
    expect(dialog).toHaveTextContent("2.6 / 6.3 MB");
    expect(bar).toHaveAttribute("aria-valuenow", "41");
    expect((bar.firstElementChild as HTMLElement).style.width).toBe("41%");
  });

  it("cancels the download with 取消: nothing is installed and nothing is said", async () => {
    const { dialog, send, finish } = await startInstall();
    send({ downloaded: MB, total: 6 * MB });
    await userEvent.click(within(dialog).getByRole("button", { name: "取消" }));

    expect(calls("cancel_update")).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => finish.reject("update_cancelled"));
    expect(screen.queryByText("更新没有完成")).toBeNull();
  });

  it("cancels with Esc while downloading", async () => {
    await startInstall();
    await userEvent.keyboard("{Escape}");
    expect(calls("cancel_update")).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the dialog once the installer is in: 取消 is off and Esc does nothing", async () => {
    const { dialog, send } = await startInstall();
    send({ downloaded: 6 * MB, total: 6 * MB });
    expect(within(dialog).getByRole("button", { name: "取消" })).toBeDisabled();
    expect(dialog).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "正在更新到 V0.4.7" })).toBeInTheDocument();
    expect(calls("cancel_update")).toHaveLength(0);
  });

  it.each(["update_backup_failed", "update_download_failed", "update_install_failed"])(
    "says the update did not finish on %s in a 确定 dialog",
    async (code) => {
      const { finish } = await startInstall();
      await act(async () => finish.reject(code));

      const failed = await screen.findByRole("alertdialog", { name: "更新没有完成" });
      expect(screen.queryByRole("dialog", { name: /正在更新到/ })).toBeNull();
      expect(within(failed).getByRole("button", { name: "确定" })).toHaveFocus();
      await userEvent.click(within(failed).getByRole("button", { name: "确定" }));
      expect(screen.queryByRole("alertdialog")).toBeNull();
    },
  );
});

// v0.5.0 接收测试版: the consent names betas while the switch is on; a beta found is marked as one.
describe("检查更新 with 接收测试版", () => {
  const withChannel = (channel: "stable" | "beta", configured = true) => {
    const base = defaults.get_app_settings(undefined) as Record<string, unknown>;
    overrides.get_app_settings = () => ({ ...base, update_channel: channel, update_channel_configured: configured });
  };
  const beta = { version: "0.5.0-beta.2", current_version: "0.5.0-beta.1", size_bytes: Math.round(6.4 * MB) };

  it("says the check includes betas while the switch is on, and still checks only on 联网检查", async () => {
    withChannel("beta");
    const dialog = await openConsent();
    expect(dialog).toHaveAccessibleDescription(
      "检查更新需要联网。GST 只会向 GitHub 查询最新的版本号（包括测试版），不会发送任何使用记录。",
    );
    expect(calls("check_for_update")).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(calls("check_for_update")).toHaveLength(0);

    // Consent is never remembered: the next 检查更新… asks again.
    await userEvent.click(screen.getByRole("button", { name: "检查更新…" }));
    const again = screen.getByRole("dialog", { name: "检查更新" });
    await userEvent.click(within(again).getByRole("button", { name: "联网检查" }));
    await screen.findByRole("dialog", { name: "已是最新版本" });
    // The frontend names no address and no channel: Rust reads the stored one.
    expect(calls("check_for_update")).toEqual([["check_for_update"]]);
  });

  it("keeps the v0.4.6 consent while the switch is off, and follows the switch at once", async () => {
    withChannel("stable");
    const dialog = await openConsent();
    expect(dialog).toHaveAccessibleDescription("检查更新需要联网。GST 只会向 GitHub 查询最新的版本号，不会发送任何使用记录。");
    await userEvent.click(within(dialog).getByRole("button", { name: "取消" }));

    await userEvent.click(screen.getByRole("switch", { name: "接收测试版" }));
    await userEvent.click(screen.getByRole("button", { name: "检查更新…" }));
    expect(screen.getByRole("dialog", { name: "检查更新" })).toHaveAccessibleDescription(
      "检查更新需要联网。GST 只会向 GitHub 查询最新的版本号（包括测试版），不会发送任何使用记录。",
    );
    expect(calls("check_for_update")).toHaveLength(0);
  });

  it("checks only once a 接收测试版 save still being written has finished", async () => {
    withChannel("stable");
    let saved!: () => void;
    overrides.set_ui_preference = () => new Promise<void>((resolve) => (saved = resolve));
    await openSettings();
    await userEvent.click(screen.getByRole("switch", { name: "接收测试版" }));
    await userEvent.click(screen.getByRole("button", { name: "检查更新…" }));
    const dialog = screen.getByRole("dialog", { name: "检查更新" });
    expect(dialog).toHaveAccessibleDescription(
      "检查更新需要联网。GST 只会向 GitHub 查询最新的版本号（包括测试版），不会发送任何使用记录。",
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "联网检查" }));
    expect(within(dialog).getByRole("button", { name: "联网检查" })).toHaveAttribute("aria-busy", "true");
    expect(calls("check_for_update")).toHaveLength(0);

    await act(async () => saved());
    await screen.findByRole("dialog", { name: "已是最新版本" });
    expect(calls("check_for_update")).toHaveLength(1);
    // The save was asked for before the check.
    const order = mockInvoke.mock.calls.map(([name]) => name).filter((name) => name === "set_ui_preference" || name === "check_for_update");
    expect(order).toEqual(["set_ui_preference", "check_for_update"]);
  });

  it("sends nothing when the consent is cancelled while a save is still being written", async () => {
    withChannel("stable");
    let saved!: () => void;
    overrides.set_ui_preference = () => new Promise<void>((resolve) => (saved = resolve));
    await openSettings();
    await userEvent.click(screen.getByRole("switch", { name: "接收测试版" }));
    await userEvent.click(screen.getByRole("button", { name: "检查更新…" }));
    const dialog = screen.getByRole("dialog", { name: "检查更新" });
    await userEvent.click(within(dialog).getByRole("button", { name: "联网检查" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await act(async () => saved());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(calls("check_for_update")).toHaveLength(0);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("marks a beta in 发现新版本 and warns that it may still have problems", async () => {
    withChannel("beta");
    overrides.check_for_update = () => beta;
    const consent = await openConsent();
    await userEvent.click(within(consent).getByRole("button", { name: "联网检查" }));
    const dialog = await screen.findByRole("dialog", { name: "发现新版本" });
    const facts = Array.from(dialog.querySelectorAll(".import-fact")).map((fact) => [
      fact.querySelector("dt")?.textContent,
      fact.querySelector("dd")?.textContent,
    ]);
    expect(facts).toEqual([
      ["当前版本", "V0.5.0-beta.1"],
      ["新版本", "V0.5.0-beta.2 测试版"],
      ["安装包", "6.4 MB"],
    ]);
    expect(dialog).toHaveAccessibleDescription(
      "测试版可能还有问题。更新会从 GitHub 下载安装包，装好后 GST 自动重启。更新前会先备份当前数据。",
    );
  });

  it("does not mark a stable release found on the beta channel", async () => {
    withChannel("beta");
    overrides.check_for_update = () => ({ version: "0.5.0", current_version: "0.5.0-beta.2", size_bytes: null });
    const consent = await openConsent();
    await userEvent.click(within(consent).getByRole("button", { name: "联网检查" }));
    const dialog = await screen.findByRole("dialog", { name: "发现新版本" });
    expect(within(dialog).getByText("V0.5.0")).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent("测试版");
  });

  it("words the consent, the version cell and the paragraph per channel and version", () => {
    expect(consentCopy(false)).toBe("检查更新需要联网。GST 只会向 GitHub 查询最新的版本号，不会发送任何使用记录。");
    expect(consentCopy(true)).toBe("检查更新需要联网。GST 只会向 GitHub 查询最新的版本号（包括测试版），不会发送任何使用记录。");
    expect(newVersionLabel("0.5.0-beta.10")).toBe("V0.5.0-beta.10 测试版");
    expect(newVersionLabel("0.5.0")).toBe("V0.5.0");
    expect(foundCopy("0.5.0").startsWith("测试版")).toBe(false);
    expect(foundCopy("0.5.1-beta.1").startsWith("测试版可能还有问题。")).toBe(true);
  });
});

// An unset 接收测试版 follows the running build: on for a beta installed by hand, off for a stable build.
describe("接收测试版 default", () => {
  it("is on for a prerelease build and off for a stable one", () => {
    expect(defaultUpdateChannel("0.5.0-beta.1")).toBe("beta");
    expect(defaultUpdateChannel("0.5.0-beta.10")).toBe("beta");
    expect(defaultUpdateChannel("0.4.11")).toBe("stable");
    expect(defaultUpdateChannel("0.5.0")).toBe("stable");
    expect(defaultUpdateChannel("0.5.0+build.7")).toBe("stable");
    expect(isPrereleaseVersion("0.5.0-beta.1+build.7")).toBe(true);
  });

  it("falls back to this build's default when the backend sends no channel or an unknown one", async () => {
    for (const [version, expected] of [
      [STABLE_BUILD, "stable"],
      [PRERELEASE_BUILD, "beta"],
    ] as const) {
      build.version = version;
      for (const value of [undefined, "nightly", 1]) {
        mockInvoke.mockImplementationOnce(async () => ({ update_channel: value, update_channel_configured: true }));
        const settings = await getAppSettings();
        expect(settings.update_channel).toBe(expected);
        expect(settings.update_channel_configured).toBe(false);
      }
      for (const value of ["stable", "beta"] as const) {
        mockInvoke.mockImplementationOnce(async () => ({ update_channel: value, update_channel_configured: false }));
        await expect(getAppSettings()).resolves.toMatchObject({ update_channel: value, update_channel_configured: false });
      }
    }
  });
});

describe("update progress formatting", () => {
  it("shows MB with one decimal and falls back to the manifest size", () => {
    expect(formatDownloadProgress({ downloaded: 2.6 * MB, total: 6.3 * MB }, null)).toBe("2.6 / 6.3 MB");
    expect(formatDownloadProgress(null, 6.3 * MB)).toBe("0.0 / 6.3 MB");
    expect(formatDownloadProgress({ downloaded: 2.6 * MB, total: null }, 6.3 * MB)).toBe("2.6 / 6.3 MB");
    expect(formatDownloadProgress({ downloaded: 2.6 * MB, total: null }, null)).toBe("2.6 MB");
    expect(formatDownloadProgress({ downloaded: 7 * MB, total: 6.3 * MB }, null)).toBe("6.3 / 6.3 MB");
  });

  it("treats the download as finished only when the whole known size is in", () => {
    expect(downloadFinished(null)).toBe(false);
    expect(downloadFinished({ downloaded: 5, total: 6 })).toBe(false);
    expect(downloadFinished({ downloaded: 6, total: 6 })).toBe(true);
    expect(downloadFinished({ downloaded: 6, total: null })).toBe(false);
  });
});
