import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import {
  APP_SETTINGS_KEY,
  APP_SETTINGS_QUERY_KEY,
  DEFAULT_CLIENT_SETTINGS,
  loadAppSettingsFromStorage,
  normalizeAppSettings,
  saveAppSettings,
  type SettingsDeps,
} from "./storage";
import { migrateAppSettings } from "./migrations";
import { APP_SETTINGS_KEY as SETTINGS_KEY, SETTINGS_MIGRATIONS_KEY } from "./keys";
import { createFakeDesktopBridge, createInMemoryKeyValueStorage } from "./fakes";

const LEGACY_SETTINGS_KEY = "@paseo:settings";

type MemoryStorage = ReturnType<typeof createInMemoryKeyValueStorage>;

function makeDeps(storage: MemoryStorage): SettingsDeps & { storage: MemoryStorage } {
  return {
    storage,
    desktop: createFakeDesktopBridge(),
  };
}

function createFailOnceStorage(initial: Record<string, string>): MemoryStorage {
  const storage = createInMemoryKeyValueStorage(initial);
  const setItem = storage.setItem.bind(storage);
  let failed = false;

  return Object.assign(storage, {
    async setItem(key: string, value: string) {
      if (key === APP_SETTINGS_KEY && !failed) {
        failed = true;
        throw new Error("settings write failed once");
      }
      await setItem(key, value);
    },
  });
}

describe("use-settings lane AC70", () => {
  it("normalizes an invalid persisted shape to safe defaults and removes legacy-only fields", () => {
    const settings = normalizeAppSettings({
      theme: "dark",
      sendBehavior: "future-behavior",
      terminalScrollbackLines: "not-a-number",
      contentFontSize: "not-a-number",
      manageBuiltInDaemon: false,
      releaseChannel: "beta",
      compactToolCalls: false,
      openInSidePane: null,
      filePanelAssociations: null,
    });

    expect(settings).toEqual({ ...DEFAULT_CLIENT_SETTINGS, theme: "dark", chatDisplay: "full" });
    expect(settings).not.toHaveProperty("manageBuiltInDaemon");
    expect(settings).not.toHaveProperty("releaseChannel");
    expect(settings).not.toHaveProperty("compactToolCalls");
    expect(settings).not.toHaveProperty("uiFontSize");
  });

  it("cleans malformed current storage and loads the legacy blob before persisting normalized settings", async () => {
    const storage = createInMemoryKeyValueStorage({
      [APP_SETTINGS_KEY]: "{malformed-json",
      [LEGACY_SETTINGS_KEY]: JSON.stringify({
        theme: "dark",
        uiBaseFontSize: 17,
        sidebarRowItems: { branch: false },
      }),
    });

    const result = await loadAppSettingsFromStorage(makeDeps(storage));
    const persisted = JSON.parse(storage.entries.get(SETTINGS_KEY) ?? "null") as Record<
      string,
      unknown
    >;

    expect(result).toMatchObject({
      theme: "dark",
      contentFontSize: 17,
      sidebarRowItems: { branch: false },
    });
    expect(persisted).toMatchObject({
      theme: "dark",
      contentFontSize: 17,
      sidebarRowItems: { branch: false },
    });
    expect(storage.entries.has(LEGACY_SETTINGS_KEY)).toBe(true);
    expect(storage.entries.get(SETTINGS_KEY)).not.toBe("{malformed-json");
  });

  it("keeps the cache update while surfacing a failed save, then retries the same state successfully", async () => {
    const stored = { ...DEFAULT_CLIENT_SETTINGS, theme: "dark" as const };
    const storage = createFailOnceStorage({
      [APP_SETTINGS_KEY]: JSON.stringify(stored),
    });
    const queryClient = new QueryClient();
    queryClient.setQueryData(APP_SETTINGS_QUERY_KEY, stored);

    await expect(
      saveAppSettings({
        queryClient,
        updates: { theme: "light" },
        deps: makeDeps(storage),
      }),
    ).rejects.toThrow("settings write failed once");

    expect(storage.entries.get(APP_SETTINGS_KEY)).toBe(JSON.stringify(stored));
    expect(queryClient.getQueryData(APP_SETTINGS_QUERY_KEY)).toEqual({
      ...stored,
      theme: "light",
    });

    await saveAppSettings({
      queryClient,
      updates: { language: "zh-CN" },
      deps: makeDeps(storage),
    });

    expect(JSON.parse(storage.entries.get(APP_SETTINGS_KEY) ?? "null")).toEqual({
      ...stored,
      theme: "light",
      language: "zh-CN",
    });
  });

  it("recovers a malformed migration marker and applies the native content-size migration", async () => {
    const storage = createInMemoryKeyValueStorage({
      [APP_SETTINGS_KEY]: JSON.stringify({ ...DEFAULT_CLIENT_SETTINGS, contentFontSize: 15 }),
      [SETTINGS_MIGRATIONS_KEY]: "not-json",
    });
    const settings = { ...DEFAULT_CLIENT_SETTINGS, contentFontSize: 15 };

    const result = await migrateAppSettings(settings, storage, settings, { native: true });
    const marker = JSON.parse(storage.entries.get(SETTINGS_MIGRATIONS_KEY) ?? "null") as {
      applied: string[];
    };
    const persisted = JSON.parse(storage.entries.get(APP_SETTINGS_KEY) ?? "null") as Record<
      string,
      unknown
    >;

    expect(result.contentFontSize).toBe(16);
    expect(persisted.contentFontSize).toBe(16);
    expect(marker.applied).toEqual(["steer-default", "mobile-content-16"]);
  });

  it("converges concurrent migration calls on one persisted result without duplicate markers", async () => {
    const storage = createInMemoryKeyValueStorage();
    const settings = { ...DEFAULT_CLIENT_SETTINGS, sendBehavior: "interrupt" as const };

    const results = await Promise.all([
      migrateAppSettings(settings, storage, settings, { native: false }),
      migrateAppSettings(settings, storage, settings, { native: false }),
    ]);
    const marker = JSON.parse(storage.entries.get(SETTINGS_MIGRATIONS_KEY) ?? "null") as {
      applied: string[];
    };
    const persisted = JSON.parse(storage.entries.get(APP_SETTINGS_KEY) ?? "null") as Record<
      string,
      unknown
    >;

    expect(results).toEqual([
      { ...DEFAULT_CLIENT_SETTINGS, sendBehavior: "steer" },
      { ...DEFAULT_CLIENT_SETTINGS, sendBehavior: "steer" },
    ]);
    expect(persisted.sendBehavior).toBe("steer");
    expect(marker.applied).toEqual(["steer-default"]);
  });
});
