import { beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({
  values: new Map<string, string>(),
  getItem: vi.fn(async (key: string) => storage.values.get(key) ?? null),
  setItem: vi.fn(async (key: string, value: string) => {
    storage.values.set(key, value);
  }),
  removeItem: vi.fn(async (key: string) => {
    storage.values.delete(key);
  }),
}));
const notifications = vi.hoisted(() => ({
  PermissionStatus: { GRANTED: "granted" as const, DENIED: "denied" as const },
  getPermissionsAsync: vi.fn(),
  requestPermissionsAsync: vi.fn(),
  setNotificationChannelAsync: vi.fn(),
  getExpoPushTokenAsync: vi.fn(),
  AndroidImportance: { DEFAULT: 3 },
}));
const constants = vi.hoisted(() => ({
  easConfig: { projectId: "project-eas" },
  expoConfig: { extra: { eas: { projectId: "project-extra" } } },
}));
const platform = vi.hoisted(() => ({ OS: "android" }));

vi.mock("@react-native-async-storage/async-storage", () => ({ default: storage }));
vi.mock("expo-notifications", () => ({ default: notifications, ...notifications }));
vi.mock("expo-constants", () => ({ default: constants }));
vi.mock("react-native", () => ({ Platform: platform }));

import {
  readCachedExpoPushToken,
  removeCachedExpoPushToken,
  resolveExpoPushToken,
} from "./expo-token";

const tokenKey = "@paseo:expo-push-token:server-1";

describe("expo token upstream Wave247 behavior", () => {
  beforeEach(() => {
    storage.values.clear();
    storage.getItem.mockClear();
    storage.setItem.mockClear();
    storage.removeItem.mockClear();
    notifications.getPermissionsAsync.mockReset();
    notifications.requestPermissionsAsync.mockReset();
    notifications.setNotificationChannelAsync.mockReset();
    notifications.getExpoPushTokenAsync.mockReset();
    constants.easConfig.projectId = "project-eas";
    constants.expoConfig.extra.eas.projectId = "project-extra";
    platform.OS = "android";
  });

  it("returns a trimmed fresh token, caches it, and configures Android notification channel", async () => {
    notifications.getPermissionsAsync.mockResolvedValue({ status: "granted", canAskAgain: true });
    notifications.getExpoPushTokenAsync.mockResolvedValue({ data: "  ExponentPushToken[fresh]  " });

    await expect(resolveExpoPushToken("server-1")).resolves.toBe("ExponentPushToken[fresh]");
    expect(notifications.getExpoPushTokenAsync).toHaveBeenCalledWith({ projectId: "project-eas" });
    expect(notifications.setNotificationChannelAsync).toHaveBeenCalledWith("default", {
      name: "default",
      importance: 3,
    });
    expect(storage.values.get(tokenKey)).toBe("ExponentPushToken[fresh]");
  });

  it("requests permission when possible and removes an invalidated cached token when denied", async () => {
    storage.values.set(tokenKey, "ExponentPushToken[cached]");
    notifications.getPermissionsAsync.mockResolvedValue({ status: "denied", canAskAgain: true });
    notifications.requestPermissionsAsync.mockResolvedValue({ status: "denied" });

    await expect(resolveExpoPushToken("server-1")).resolves.toBeNull();
    expect(notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(storage.removeItem).toHaveBeenCalledWith(tokenKey);
    expect(notifications.getExpoPushTokenAsync).not.toHaveBeenCalled();
  });

  it("returns the cached token when project metadata is unavailable and clears it explicitly", async () => {
    storage.values.set(tokenKey, "ExponentPushToken[cached]");
    constants.easConfig.projectId = "";
    constants.expoConfig.extra.eas.projectId = "";
    notifications.getPermissionsAsync.mockResolvedValue({ status: "granted", canAskAgain: true });
    const originalWarn = console.warn;
    const warn = vi.spyOn(console, "warn").mockImplementation((...args) => originalWarn(...args));
    try {
      await expect(resolveExpoPushToken("server-1")).resolves.toBe("ExponentPushToken[cached]");
      expect(notifications.getExpoPushTokenAsync).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        "[PushNotifications] Missing EAS projectId; cannot fetch Expo push token",
      );

      await removeCachedExpoPushToken("server-1");
      expect(storage.removeItem).toHaveBeenCalledWith(tokenKey);
      await expect(readCachedExpoPushToken("server-1")).resolves.toBeNull();
    } finally {
      warn.mockRestore();
    }
  });

  it("falls back to the cached token when Expo returns an empty token and uses extra project metadata", async () => {
    storage.values.set(tokenKey, "ExponentPushToken[cached]");
    constants.easConfig.projectId = "";
    notifications.getPermissionsAsync.mockResolvedValue({ status: "granted", canAskAgain: true });
    notifications.getExpoPushTokenAsync.mockResolvedValue({ data: "   " });

    await expect(resolveExpoPushToken("server-1")).resolves.toBe("ExponentPushToken[cached]");
    expect(notifications.getExpoPushTokenAsync).toHaveBeenCalledWith({
      projectId: "project-extra",
    });
    expect(storage.setItem).not.toHaveBeenCalled();
  });
});
