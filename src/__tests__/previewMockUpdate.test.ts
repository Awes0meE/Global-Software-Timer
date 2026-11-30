import { afterEach, describe, expect, it, vi } from "vitest";
import type { UpdateInfo, UpdateProgress } from "../api";
import { Channel, invoke } from "../../scripts/ui-preview/tauri-core";

// The running version, pinned so these tests never follow package.json: a prerelease there turns 接收测试版 on
// by default. The mock imported above is a stable build; the prerelease case loads a fresh copy.
const build = vi.hoisted(() => ({ version: "0.4.11" }));
const STABLE_BUILD = "0.4.11";

vi.mock("../../package.json", () => ({ default: build }));

function withQuery(query: string) {
  window.history.replaceState(null, "", `/${query}`);
}

// The browser preview's answers to the v0.4.6 检查更新 commands; nothing goes online.
describe("preview mock update", () => {
  afterEach(() => {
    withQuery("");
    build.version = STABLE_BUILD;
  });

  it("finds nothing by default, V0.4.7 with ?update=found and fails with ?update=offline", async () => {
    await expect(invoke("check_for_update")).resolves.toBeNull();
    withQuery("?update=found");
    await expect(invoke<UpdateInfo>("check_for_update")).resolves.toEqual({
      version: "0.4.7",
      current_version: "0.4.6",
      size_bytes: Math.round(6.3 * 1024 * 1024),
    });
    withQuery("?update=offline");
    await expect(invoke("check_for_update")).rejects.toBe("update_check_failed");
  });

  it("finds V0.5.0-beta.2 with ?update=beta only while 接收测试版 is on", async () => {
    withQuery("?update=beta");
    await expect(invoke("check_for_update")).resolves.toBeNull();
    await invoke("set_ui_preference", { key: "update_channel", value: "beta" });
    await expect(invoke<UpdateInfo>("check_for_update")).resolves.toMatchObject({
      version: "0.5.0-beta.2",
      current_version: "0.5.0-beta.1",
    });
    await invoke("set_ui_preference", { key: "update_channel", value: "stable" });
    await expect(invoke("check_for_update")).resolves.toBeNull();
  });

  it("finds V0.5.0-beta.2 with ?update=beta at once on a prerelease build, until 接收测试版 is turned off", async () => {
    build.version = "0.5.0-beta.1";
    vi.resetModules();
    const prerelease = (await import("../../scripts/ui-preview/tauri-core")).invoke;
    withQuery("?update=beta");
    await expect(prerelease<UpdateInfo>("check_for_update")).resolves.toMatchObject({ version: "0.5.0-beta.2" });
    await prerelease("set_ui_preference", { key: "update_channel", value: "stable" });
    await expect(prerelease("check_for_update")).resolves.toBeNull();
  });

  it("streams progress to the whole installer, then resolves", async () => {
    const progress: UpdateProgress[] = [];
    const channel = new Channel<UpdateProgress>((message) => progress.push(message));
    await expect(invoke("install_update", { onProgress: channel })).resolves.toBeUndefined();
    const total = Math.round(6.3 * 1024 * 1024);
    expect(progress.length).toBeGreaterThan(2);
    expect(progress.every((step) => step.total === total)).toBe(true);
    expect(progress[progress.length - 1].downloaded).toBe(total);
  });

  it("stops with update_cancelled when cancelled", async () => {
    const channel = new Channel<UpdateProgress>();
    const install = invoke("install_update", { onProgress: channel });
    await invoke("cancel_update");
    await expect(install).rejects.toBe("update_cancelled");
  });
});
