import { describe, expect, it } from "vitest";

import { createDesktopSettingsCommandHandlers } from "./desktop-settings-commands.js";
import type { DesktopSettings, DesktopSettingsStore } from "./desktop-settings.js";

const SETTINGS: DesktopSettings = {
  releaseChannel: "stable",
  updates: { mode: "automatic" },
  notifications: { playSound: false },
  daemon: { manageBuiltInDaemon: false, keepRunningAfterQuit: true, startAtLogin: false },
};

describe("desktop settings command handlers", () => {
  it("routes each IPC command to the settings store with its arguments", async () => {
    const calls: Array<{ method: string; value?: unknown }> = [];
    const store: DesktopSettingsStore = {
      async get() {
        calls.push({ method: "get" });
        return SETTINGS;
      },
      async patch(value) {
        calls.push({ method: "patch", value });
        return SETTINGS;
      },
      async migrateLegacyRendererSettings(value) {
        calls.push({ method: "migrate", value });
        return SETTINGS;
      },
    };
    const handlers = createDesktopSettingsCommandHandlers({ settingsStore: store });
    const patch = { daemon: { startAtLogin: true } };
    const legacy = { releaseChannel: "stable" };

    expect(await handlers.get_desktop_settings()).toEqual(SETTINGS);
    expect(await handlers.patch_desktop_settings(patch)).toEqual(SETTINGS);
    expect(await handlers.migrate_legacy_desktop_settings(legacy)).toEqual(SETTINGS);
    expect(calls).toEqual([
      { method: "get" },
      { method: "patch", value: patch },
      { method: "migrate", value: legacy },
    ]);
  });
});
