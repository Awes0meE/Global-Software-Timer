import { describe, expect, it } from "vitest";
import packageJson from "../../package.json?raw";
import packageLock from "../../package-lock.json?raw";
import cargoToml from "../../src-tauri/Cargo.toml?raw";
import cargoLock from "../../src-tauri/Cargo.lock?raw";
import tauriConf from "../../src-tauri/tauri.conf.json?raw";
import backlogQaConf from "../../src-tauri/.backlog-qa/tauri.conf.json?raw";

// The seven version fields a release changes (beta-channel design §6, §7): one version, either a stable X.Y.Z or
// a minor's beta X.Y.0-beta.N with N from 1.
const STABLE = /^\d+\.\d+\.\d+$/;
const BETA = /^\d+\.\d+\.0-beta\.[1-9]\d*$/;

function cargoPackageVersion(text: string, pattern: RegExp): string | undefined {
  return text.match(pattern)?.[1];
}

describe("release version", () => {
  it("is the same in all seven places", () => {
    const lock = JSON.parse(packageLock) as { version: string; packages: Record<string, { version: string }> };
    const versions = {
      "package.json": (JSON.parse(packageJson) as { version: string }).version,
      "package-lock.json": lock.version,
      "package-lock.json packages[\"\"]": lock.packages[""].version,
      "src-tauri/Cargo.toml": cargoPackageVersion(cargoToml, /^\[package\][^[]*?^version = "([^"]+)"/m),
      "src-tauri/Cargo.lock": cargoPackageVersion(cargoLock, /^name = "global-software-timer"\r?\nversion = "([^"]+)"/m),
      "src-tauri/tauri.conf.json": (JSON.parse(tauriConf) as { version: string }).version,
      "src-tauri/.backlog-qa/tauri.conf.json": (JSON.parse(backlogQaConf) as { version: string }).version,
    };
    const expected = versions["package.json"];
    for (const [file, version] of Object.entries(versions)) expect(version, file).toBe(expected);
  });

  it("is a stable version or a minor's beta", () => {
    const version = (JSON.parse(packageJson) as { version: string }).version;
    expect(STABLE.test(version) || BETA.test(version), version).toBe(true);
    for (const good of ["0.4.11", "0.5.0", "0.5.0-beta.1", "0.5.0-beta.10"]) {
      expect(STABLE.test(good) || BETA.test(good), good).toBe(true);
    }
    for (const bad of ["0.5.0-beta.0", "0.5.1-beta.1", "0.5.0-rc.1", "0.5.0-beta", "0.5"]) {
      expect(STABLE.test(bad) || BETA.test(bad), bad).toBe(false);
    }
  });
});
