import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os, { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

import { ensureDaemonAutostart, runAutostart, updatedStartup } from "./autostart.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("daemon autostart", () => {
  test("refreshes both generated systemd commands without changing custom homes", () => {
    const legacy = path.join(os.homedir(), ".paseo");
    const current = path.join(os.homedir(), ".qiandaolake");
    const unit = [
      "[Service]",
      "Type=oneshot",
      "RemainAfterExit=yes",
      `Environment="PASEO_HOME=${legacy}"`,
      `ExecStart="node" "old" "daemon" "start" "--home" "${legacy}"`,
      `ExecStop="node" "old" "daemon" "stop" "--home" "${legacy}"`,
      "TimeoutStartSec=900",
    ].join("\n");
    const env = { PASEO_CLI: "/new/paseo" };
    const updated = updatedStartup(unit, "linux", env);
    expect(updated).toContain(`Environment="PASEO_HOME=${current}"`);
    expect(updated).toContain(`ExecStart="/new/paseo" "daemon" "start" "--home" "${current}"`);
    expect(updated).toContain(`ExecStop="/new/paseo" "daemon" "stop" "--home" "${current}"`);
    expect(updated).toContain("TimeoutStartSec=900");
    const refreshed = updatedStartup(unit, "linux", { npm_lifecycle_event: "postinstall" });
    const cliEntry = path.join(path.dirname(process.argv[1]!), "index.js");
    expect(refreshed).toContain(`ExecStart="${process.execPath}" "${cliEntry}" "daemon" "start"`);
    const custom = unit.replaceAll(legacy, "/tmp/custom");
    expect(updatedStartup(custom, "linux", env)).toBe(custom);
  });
  test("refreshes only the managed Windows command for the old default", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "qdl-autostart-"));
    temporaryDirectories.push(root);
    vi.spyOn(os, "homedir").mockReturnValue(root);
    const legacy = path.join(root, ".paseo");
    const current = path.join(root, ".qiandaolake");
    const env = { APPDATA: root, PASEO_CLI: "new-cli.cmd" };
    const state = await runAutostart("enable", legacy, "win32", { ...env, PASEO_CLI: "old.cmd" });
    await ensureDaemonAutostart(current, "win32", env);
    const updated = await readFile(state.path, "utf8");
    expect(updated).toContain(`"new-cli.cmd" "daemon" "start" "--home" "${current}"`);
    expect(updated).not.toContain(legacy);
    const manual = `@echo off\r\nrem ${legacy}\r\n`;
    await writeFile(state.path, manual);
    await ensureDaemonAutostart(current, "win32", env);
    expect(await readFile(state.path, "utf8")).toBe(manual);
  });
  test("installs the bundled CLI in the current-user Windows startup folder", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "paseo-autostart-"));
    temporaryDirectories.push(root);
    const appData = path.join(root, "appdata");
    const home = path.join(root, "home");
    const cliShim = "C:\\Program Files\\QianDaoLake\\resources\\bin\\paseo.cmd";

    const state = await runAutostart("enable", home, "win32", {
      APPDATA: appData,
      PASEO_CLI: cliShim,
    });

    expect(state.state).toBe("enabled");
    const startupFile = await readFile(state.path, "utf8");
    expect(startupFile).toContain(cliShim);
    expect(startupFile).toContain('"daemon" "start" "--home"');
  });

  test("keeps a user-disabled startup item disabled after the daemon starts again", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "paseo-autostart-"));
    temporaryDirectories.push(root);
    const appData = path.join(root, "appdata");
    const home = path.join(root, "home");
    const env = { APPDATA: appData, PASEO_CLI: "paseo.cmd" };

    await runAutostart("enable", home, "win32", env);
    const disabled = await runAutostart("disable", home, "win32", env);
    await expect(access(disabled.path)).rejects.toThrow();

    await expect(ensureDaemonAutostart(home, "win32", env)).resolves.toBeNull();
    await expect(access(disabled.path)).rejects.toThrow();

    await runAutostart("enable", home, "win32", env);
    await expect(ensureDaemonAutostart(home, "win32", env)).resolves.toMatchObject({
      state: "enabled",
    });
  });
});
