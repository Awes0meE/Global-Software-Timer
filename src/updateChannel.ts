/**
 * 接收测试版 as stored (`ui.update_channel`, v0.5.0): which manifest 检查更新… asks for. Saving it never goes
 * online. Unset, it follows the running build: on for a prerelease (installed by hand to try the beta), off for
 * a stable build, so updating to a stable release turns it back off. Rust derives the same default
 * (`default_update_channel` in update.rs) and picks the address; the frontend never names one.
 */
export type UpdateChannel = "stable" | "beta";

/** A semver prerelease such as `0.5.0-beta.2`; build metadata after `+` does not count. */
export function isPrereleaseVersion(version: string): boolean {
  return version.split("+", 1)[0].includes("-");
}

/** 接收测试版 when it was never set. */
export function defaultUpdateChannel(runningVersion: string): UpdateChannel {
  return isPrereleaseVersion(runningVersion) ? "beta" : "stable";
}
