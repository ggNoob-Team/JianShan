import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createDesktopSettingsStore } from "./desktop-settings.js";

const SETTINGS_FILE = "desktop-settings.json";

async function makeUserDataPath(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "paseo-desktop-settings-behavior-"));
}

describe("desktop settings state transitions", () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(
      directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
    );
  });

  it("imports legacy renderer values once and preserves later desktop changes", async () => {
    const userDataPath = await makeUserDataPath();
    directories.push(userDataPath);
    const store = createDesktopSettingsStore({ userDataPath });

    await store.patch({
      notifications: { playSound: false },
      daemon: { keepRunningAfterQuit: true },
    });
    const imported = await store.migrateLegacyRendererSettings({
      releaseChannel: "beta",
      manageBuiltInDaemon: false,
      notifications: { playSound: true },
    });
    const secondImport = await store.migrateLegacyRendererSettings({
      releaseChannel: "stable",
      manageBuiltInDaemon: true,
    });

    expect(imported).toEqual({
      releaseChannel: "stable",
      updates: { mode: "automatic" },
      notifications: { playSound: false },
      daemon: { manageBuiltInDaemon: false, keepRunningAfterQuit: true, startAtLogin: true },
    });
    expect(secondImport).toEqual(imported);
    expect(
      JSON.parse(await readFile(path.join(userDataPath, SETTINGS_FILE), "utf8")),
    ).toMatchObject({
      migrations: { legacyRendererSettingsImported: true },
    });
  });

  it("ignores invalid patch fields while merging valid nested fields", async () => {
    const userDataPath = await makeUserDataPath();
    directories.push(userDataPath);
    const store = createDesktopSettingsStore({ userDataPath });

    const settings = await store.patch({
      releaseChannel: "preview",
      notifications: { playSound: false, futureFlag: "ignored" },
      daemon: { startAtLogin: false, keepRunningAfterQuit: "ignored" },
    });

    expect(settings).toEqual({
      releaseChannel: "stable",
      updates: { mode: "automatic" },
      notifications: { playSound: false },
      daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: false, startAtLogin: false },
    });
  });
});
