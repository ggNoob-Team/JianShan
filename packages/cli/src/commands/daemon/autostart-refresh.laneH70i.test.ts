import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureDaemonAutostart } from "./autostart.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("daemon autostart refresh boundary", () => {
  it("reports a missing Windows startup item without installing it in refresh-only mode", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "paseo-autostart-refresh-laneH70i-"));
    temporaryDirectories.push(root);
    const home = path.join(root, "home");
    const appData = path.join(root, "appdata");

    const state = await ensureDaemonAutostart(
      home,
      "win32",
      { APPDATA: appData, PASEO_CLI: "paseo.cmd" },
      "refresh-only",
    );

    expect(state).toEqual({
      platform: "win32",
      state: "disabled",
      path: path.join(
        appData,
        "Microsoft",
        "Windows",
        "Start Menu",
        "Programs",
        "Startup",
        "Paseo Daemon.cmd",
      ),
    });
    await expect(access(state!.path)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
