import type { DesktopHostBridge } from "@/desktop/host";
import { describe, expect, it, vi } from "vitest";
import {
  createDesktopPermissions,
  type DesktopPermissionEnvironment,
  type NavigatorLike,
  type NotificationConstructorLike,
} from "./desktop-permissions";

interface FakeEnvironmentInput {
  isWeb?: boolean;
  desktopHost?: DesktopHostBridge | null;
  notification?: NotificationConstructorLike | null;
  navigator?: NavigatorLike | null;
}

function fakeEnvironment(input: FakeEnvironmentInput = {}): DesktopPermissionEnvironment {
  return {
    isWeb: input.isWeb ?? true,
    getDesktopHost: () => input.desktopHost ?? null,
    getNotification: () => input.notification ?? null,
    getNavigator: () => input.navigator ?? null,
  };
}

describe("desktop-permissions upstream AV70", () => {
  it("uses the desktop notification capability as the authoritative status", async () => {
    const isSupported = vi.fn(async () => true);
    const notification = { permission: "denied" } satisfies NotificationConstructorLike;
    const permissions = createDesktopPermissions(
      fakeEnvironment({
        desktopHost: { notification: { isSupported } },
        notification,
      }),
    );

    const snapshot = await permissions.getDesktopPermissionSnapshot();

    expect(snapshot.notifications).toEqual({
      state: "granted",
      detail: "Desktop notifications are supported.",
    });
    expect(isSupported).toHaveBeenCalledTimes(1);
  });

  it("maps an unsupported desktop notification capability to unavailable", async () => {
    const isSupported = vi.fn(async () => false);
    const permissions = createDesktopPermissions(
      fakeEnvironment({
        desktopHost: { notification: { isSupported } },
        notification: { permission: "granted" },
      }),
    );

    const snapshot = await permissions.getDesktopPermissionSnapshot();

    expect(snapshot.notifications).toEqual({
      state: "unavailable",
      detail: "Desktop notifications are not supported on this platform.",
    });
    expect(isSupported).toHaveBeenCalledTimes(1);
  });

  it("falls back to the browser notification state when desktop capability probing fails", async () => {
    const isSupported = vi.fn(async () => {
      throw new Error("bridge unavailable");
    });
    const permissions = createDesktopPermissions(
      fakeEnvironment({
        desktopHost: { notification: { isSupported } },
        notification: { permission: "denied" },
      }),
    );

    const snapshot = await permissions.getDesktopPermissionSnapshot();

    expect(snapshot.notifications).toEqual({
      state: "denied",
      detail: "Notifications are denied in system settings.",
    });
    expect(isSupported).toHaveBeenCalledTimes(1);
  });

  it("preserves an unexpected browser notification state as unknown", async () => {
    const permissions = createDesktopPermissions(
      fakeEnvironment({ notification: { permission: "blocked-by-policy" } }),
    );

    const result = await permissions.requestDesktopPermission({ kind: "notifications" });

    expect(result).toEqual({
      state: "unavailable",
      detail: "Web Notification API requestPermission() is unavailable.",
    });

    const snapshot = await permissions.getDesktopPermissionSnapshot();
    expect(snapshot.notifications).toEqual({
      state: "unknown",
      detail: "Unexpected notification permission state: blocked-by-policy",
    });
  });

  it.each([
    ["granted", "granted", "Microphone access is granted."],
    ["denied", "denied", "Microphone access is denied in system settings."],
    ["prompt", "prompt", "Microphone permission has not been granted yet."],
    ["limited", "unknown", "Unexpected microphone permission state: limited"],
  ] as const)("maps microphone query state %s to %s", async (queryState, expectedState, detail) => {
    const query = vi.fn(async () => ({ state: queryState }));
    const permissions = createDesktopPermissions(
      fakeEnvironment({ navigator: { permissions: { query } } }),
    );

    const snapshot = await permissions.getDesktopPermissionSnapshot();

    expect(snapshot.microphone).toEqual({ state: expectedState, detail });
    expect(query).toHaveBeenCalledWith({ name: "microphone" });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("distinguishes a failed microphone status query from an unsupported runtime", async () => {
    const query = vi.fn(async () => {
      throw new Error("permission store disconnected");
    });
    const permissions = createDesktopPermissions(
      fakeEnvironment({ navigator: { permissions: { query } } }),
    );

    const snapshot = await permissions.getDesktopPermissionSnapshot();

    expect(snapshot.microphone).toEqual({
      state: "unknown",
      detail: "Failed to query microphone status: permission store disconnected",
    });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("reports unavailable microphone APIs without attempting a capture", async () => {
    const permissions = createDesktopPermissions(fakeEnvironment({ navigator: {} }));

    const snapshot = await permissions.getDesktopPermissionSnapshot();

    expect(snapshot.microphone).toEqual({
      state: "unavailable",
      detail: "Microphone capture is unavailable in this environment.",
    });
  });

  it("reports notification request failures with the original error message", async () => {
    const requestPermission = vi.fn(async () => {
      throw new Error("user gesture required");
    });
    const permissions = createDesktopPermissions(
      fakeEnvironment({ notification: { requestPermission } }),
    );

    const result = await permissions.requestDesktopPermission({ kind: "notifications" });

    expect(result).toEqual({
      state: "unknown",
      detail: "Failed to request notification permission: user gesture required",
    });
    expect(requestPermission).toHaveBeenCalledTimes(1);
  });

  it("maps microphone denial, missing device, and other failures separately", async () => {
    const errors = [
      Object.assign(new Error("blocked"), { name: "NotAllowedError" }),
      Object.assign(new Error("missing"), { name: "NotFoundError" }),
      Object.assign(new Error("capture interrupted"), { name: "AbortError" }),
    ];
    const getUserMedia = vi.fn(async () => {
      const error = errors.shift();
      if (error === undefined) {
        throw new Error("unexpected extra attempt");
      }
      throw error;
    });
    const permissions = createDesktopPermissions(
      fakeEnvironment({ navigator: { mediaDevices: { getUserMedia } } }),
    );

    await expect(permissions.requestDesktopPermission({ kind: "microphone" })).resolves.toEqual({
      state: "denied",
      detail: "Microphone permission was denied by the user or system.",
    });
    await expect(permissions.requestDesktopPermission({ kind: "microphone" })).resolves.toEqual({
      state: "unavailable",
      detail: "No microphone device was found.",
    });
    await expect(permissions.requestDesktopPermission({ kind: "microphone" })).resolves.toEqual({
      state: "unknown",
      detail: "Failed to request microphone permission: capture interrupted",
    });
    expect(getUserMedia).toHaveBeenCalledTimes(3);
  });

  it("retries microphone capture after a transient failure and releases the successful stream", async () => {
    const stop = vi.fn();
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(new Error("temporary device error"))
      .mockResolvedValueOnce({ getTracks: () => [{ stop }] });
    const query = vi.fn(async () => ({ state: "granted" }));
    const permissions = createDesktopPermissions(
      fakeEnvironment({ navigator: { mediaDevices: { getUserMedia }, permissions: { query } } }),
    );

    await expect(permissions.requestDesktopPermission({ kind: "microphone" })).resolves.toEqual({
      state: "unknown",
      detail: "Failed to request microphone permission: temporary device error",
    });
    await expect(permissions.requestDesktopPermission({ kind: "microphone" })).resolves.toEqual({
      state: "granted",
      detail: "Microphone access is granted.",
    });

    expect(getUserMedia).toHaveBeenNthCalledWith(1, { audio: true });
    expect(getUserMedia).toHaveBeenNthCalledWith(2, { audio: true });
    expect(query).toHaveBeenCalledWith({ name: "microphone" });
    expect(query).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("does not call web permission APIs on a native platform", async () => {
    const isSupported = vi.fn(async () => true);
    const requestPermission = vi.fn(async () => "granted");
    const query = vi.fn(async () => ({ state: "granted" }));
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [] }));
    const permissions = createDesktopPermissions(
      fakeEnvironment({
        isWeb: false,
        desktopHost: { notification: { isSupported } },
        notification: { permission: "granted", requestPermission },
        navigator: { permissions: { query }, mediaDevices: { getUserMedia } },
      }),
    );

    expect(permissions.shouldShowDesktopPermissionSection()).toBe(false);
    const snapshot = await permissions.getDesktopPermissionSnapshot();

    expect(snapshot.notifications).toEqual({
      state: "unavailable",
      detail: "Desktop notification status is only available on web runtime.",
    });
    expect(snapshot.microphone).toEqual({
      state: "unavailable",
      detail: "Desktop microphone status is only available on web runtime.",
    });
    await expect(permissions.requestDesktopPermission({ kind: "notifications" })).resolves.toEqual({
      state: "unavailable",
      detail: "Desktop notification requests are only available on web runtime.",
    });
    await expect(permissions.requestDesktopPermission({ kind: "microphone" })).resolves.toEqual({
      state: "unavailable",
      detail: "Desktop microphone requests are only available on web runtime.",
    });

    expect(isSupported).not.toHaveBeenCalled();
    expect(requestPermission).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
    expect(getUserMedia).not.toHaveBeenCalled();
  });
});
