import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os, { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

import { resolvePaseoHome } from "./paseo-home.js";
import { initializeDefaultPaseoHome, LegacyDaemonRunningError } from "./default-home.js";
import { acquirePidLock } from "./pid-lock.js";
import { readPersistedConfig } from "./persisted-config.js";
describe("resolvePaseoHome", () => {
  test("resolves PASEO_HOME without creating it", () => {
    const parent = mkdtempSync(path.join(tmpdir(), "paseo-home-parent-"));
    const paseoHome = path.join(parent, "home");
    try {
      expect(resolvePaseoHome({ PASEO_HOME: paseoHome })).toBe(paseoHome);
      expect(existsSync(paseoHome)).toBe(false);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  test("uses the QianDaoLake home by default", () => {
    expect(resolvePaseoHome({})).toBe(path.join(os.homedir(), ".qiandaolake"));
  });

  test("redirects only the exact old per-user default, including expanded startup arguments", () => {
    const expected = path.join(os.homedir(), ".qiandaolake");
    expect(resolvePaseoHome({ PASEO_HOME: "~/.paseo" })).toBe(expected);
    expect(resolvePaseoHome({ PASEO_HOME: path.join(os.homedir(), ".paseo") })).toBe(expected);
    for (const custom of [".paseo-blue", "project/.paseo", ".paseo/nested"]) {
      const selected = path.join(os.homedir(), custom);
      expect(resolvePaseoHome({ PASEO_HOME: selected })).toBe(selected);
    }
  });
});

describe("default home initialization", () => {
  afterEach(() => vi.restoreAllMocks());
  function fixture() {
    const userHome = mkdtempSync(path.join(tmpdir(), "qiandaolake-migration-"));
    vi.spyOn(os, "homedir").mockReturnValue(userHome);
    const legacyHome = path.join(userHome, ".paseo");
    const newHome = path.join(userHome, ".qiandaolake");
    return { userHome, legacyHome, newHome };
  }
  test("publishes one complete default config on concurrent first use", async () => {
    const { userHome, newHome } = fixture();
    try {
      await Promise.all([initializeDefaultPaseoHome(newHome), initializeDefaultPaseoHome(newHome)]);
      expect(readPersistedConfig(newHome).daemon?.relay?.enabled).toBe(true);
      expect(readdirSync(userHome)).toEqual([".qiandaolake"]);
    } finally {
      rmSync(userHome, { recursive: true, force: true });
    }
  });
  test("refuses a live source and leaves the destination absent for retry", async () => {
    const { userHome, legacyHome, newHome } = fixture();
    try {
      await acquirePidLock(legacyHome, null);
      await expect(initializeDefaultPaseoHome(newHome)).rejects.toBeInstanceOf(
        LegacyDaemonRunningError,
      );
      expect(existsSync(newHome)).toBe(false);
    } finally {
      rmSync(userHome, { recursive: true, force: true });
    }
  });
  test("copies the complete legacy home only when the new home is absent", async () => {
    const { userHome, legacyHome, newHome } = fixture();
    try {
      mkdirSync(path.join(legacyHome, "agents", "nested"), { recursive: true });
      writeFileSync(path.join(legacyHome, "config.json"), '{"version":1}\n');
      writeFileSync(path.join(legacyHome, "agents", "nested", "agent.json"), "agent\n");

      mkdirSync(path.join(legacyHome, "admin"));
      writeFileSync(path.join(legacyHome, "admin/server.json"), "stale");
      writeFileSync(path.join(legacyHome, "local-credential"), "expired");
      writeFileSync(path.join(legacyHome, "agents/local-credential"), "persistent");
      writeFileSync(path.join(legacyHome, "server-id"), "srv_stable");
      writeFileSync(
        path.join(legacyHome, "paseo.pid"),
        JSON.stringify({
          pid: 1,
          startedAt: "2000-01-01T00:00:00Z",
          uid: 0,
          hostname: "old",
          listen: null,
        }),
      );
      await expect(
        initializeDefaultPaseoHome(newHome, () => {
          throw new Error("interrupted");
        }),
      ).rejects.toThrow("interrupted");
      expect(readdirSync(userHome)).toEqual([".paseo"]);
      const progress = vi.fn();
      await initializeDefaultPaseoHome(newHome, progress);
      expect(progress).toHaveBeenCalledWith(expect.stringContaining("complete"));
      for (const file of ["local-credential", "admin/server.json", "paseo.pid"]) {
        expect(existsSync(path.join(newHome, file))).toBe(false);
        expect(existsSync(path.join(legacyHome, file))).toBe(true);
      }
      expect(readFileSync(path.join(newHome, "server-id"), "utf8")).toBe("srv_stable");
      expect(readFileSync(path.join(newHome, "agents/local-credential"), "utf8")).toBe(
        "persistent",
      );

      expect(readFileSync(path.join(newHome, "config.json"), "utf8")).toBe('{"version":1}\n');
      expect(readFileSync(path.join(newHome, "agents", "nested", "agent.json"), "utf8")).toBe(
        "agent\n",
      );

      writeFileSync(path.join(legacyHome, "new-file"), "legacy\n");
      await initializeDefaultPaseoHome(newHome);
      expect(existsSync(path.join(newHome, "new-file"))).toBe(false);
    } finally {
      rmSync(userHome, { recursive: true, force: true });
    }
  });
});
