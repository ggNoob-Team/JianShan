import { describe, expect, it, vi } from "vitest";
import {
  installAppSessionPermissions,
  installBrowserWebviewSessionPermissions,
  type PermissionSessionLike,
} from "./session-permissions.js";

function createPermissionSession() {
  let checkHandler: Parameters<PermissionSessionLike["setPermissionCheckHandler"]>[0] | null = null;
  let requestHandler: Parameters<PermissionSessionLike["setPermissionRequestHandler"]>[0] | null =
    null;
  let deviceHandler: Parameters<PermissionSessionLike["setDevicePermissionHandler"]>[0] | null =
    null;
  let usbHandler:
    | Parameters<NonNullable<PermissionSessionLike["setUSBProtectedClassesHandler"]>>[0]
    | null = null;
  let bluetoothHandler:
    | Parameters<NonNullable<PermissionSessionLike["setBluetoothPairingHandler"]>>[0]
    | null = null;
  const session: PermissionSessionLike = {
    setPermissionCheckHandler: vi.fn((handler) => {
      checkHandler = handler;
    }),
    setPermissionRequestHandler: vi.fn((handler) => {
      requestHandler = handler;
    }),
    setDevicePermissionHandler: vi.fn((handler) => {
      deviceHandler = handler;
    }),
    setUSBProtectedClassesHandler: vi.fn((handler) => {
      usbHandler = handler;
    }),
    setBluetoothPairingHandler: vi.fn((handler) => {
      bluetoothHandler = handler;
    }),
  };
  return {
    session,
    check: (...args: unknown[]) => {
      if (!checkHandler) throw new Error("check handler missing");
      return Reflect.apply(checkHandler, undefined, args);
    },
    request: (...args: unknown[]) => {
      if (!requestHandler) throw new Error("request handler missing");
      let result: boolean | undefined;
      Reflect.apply(requestHandler, undefined, [
        ...args.slice(0, 2),
        (value: boolean) => {
          result = value;
        },
        args[2],
      ]);
      if (result === undefined) throw new Error("request callback was not called");
      return result;
    },
    requestAsync: (...args: unknown[]) =>
      new Promise<boolean>((resolve) => {
        if (!requestHandler) throw new Error("request handler missing");
        Reflect.apply(requestHandler, undefined, [
          ...args.slice(0, 2),
          (value: boolean) => resolve(value),
          args[2],
        ]);
      }),
    checkDevice: (details: Record<string, unknown>) => {
      if (!deviceHandler) throw new Error("device handler missing");
      return Reflect.apply(deviceHandler, undefined, [details]);
    },
    protectedClasses: (protectedClasses: string[]) => {
      if (!usbHandler) throw new Error("USB handler missing");
      return Reflect.apply(usbHandler, undefined, [{ protectedClasses }]);
    },
    bluetooth: () => {
      if (!bluetoothHandler) throw new Error("Bluetooth handler missing");
      let response: unknown;
      Reflect.apply(bluetoothHandler, undefined, [
        { deviceId: "device-1", pairingKind: "confirm", frame: null },
        (value: unknown) => {
          response = value;
        },
      ]);
      return response;
    },
  };
}

function webContents(type: string) {
  return { getType: () => type };
}

describe("session permissions upstream isolation", () => {
  it("replaces a browser policy with an app policy and back without stale permissions", () => {
    const fake = createPermissionSession();
    installBrowserWebviewSessionPermissions(fake.session);
    expect(
      fake.check(webContents("window"), "notifications", "https://example.test", {
        isMainFrame: true,
      }),
    ).toBe(false);

    installAppSessionPermissions(fake.session, { trustedOrigin: "paseo://app" });
    expect(
      fake.check(webContents("window"), "notifications", "paseo://app/", { isMainFrame: true }),
    ).toBe(true);
    expect(
      fake.request(webContents("window"), "notifications", {
        isMainFrame: true,
        requestingUrl: "paseo://app/",
      }),
    ).toBe(true);

    installBrowserWebviewSessionPermissions(fake.session);
    expect(
      fake.check(webContents("window"), "notifications", "paseo://app/", { isMainFrame: true }),
    ).toBe(false);
    expect(
      fake.check(webContents("window"), "fullscreen", "https://example.test", {
        isMainFrame: true,
      }),
    ).toBe(true);
    expect(fake.session.setPermissionCheckHandler).toHaveBeenCalledTimes(3);
  });

  it("keeps permission checks and requests aligned across trust, frame, media, and external failures", async () => {
    const fake = createPermissionSession();
    const authorize = vi.fn(async () => {
      throw new Error("prompt unavailable");
    });
    installAppSessionPermissions(fake.session, {
      trustedOrigin: "https://app.example",
      externalProtocolPolicy: { authorize },
    });
    const trusted = webContents("window");
    const embedded = webContents("webview");

    expect(
      fake.check(trusted, "notifications", "https://app.example/", { isMainFrame: true }),
    ).toBe(true);
    expect(
      fake.request(trusted, "notifications", {
        isMainFrame: true,
        requestingUrl: "https://app.example/",
      }),
    ).toBe(true);
    expect(
      fake.check(trusted, "media", "https://app.example/", {
        isMainFrame: true,
        mediaType: "audio",
      }),
    ).toBe(true);
    expect(
      fake.check(trusted, "media", "https://app.example/", {
        isMainFrame: true,
        mediaType: "video",
      }),
    ).toBe(false);
    expect(
      fake.request(trusted, "media", {
        isMainFrame: true,
        requestingUrl: "https://app.example/",
        securityOrigin: "https://app.example",
        mediaTypes: ["audio"],
      }),
    ).toBe(true);
    expect(
      fake.request(trusted, "media", {
        isMainFrame: true,
        requestingUrl: "https://app.example/",
        securityOrigin: "https://app.example",
        mediaTypes: ["audio", "video"],
      }),
    ).toBe(false);
    expect(
      fake.check(embedded, "notifications", "https://app.example/", { isMainFrame: true }),
    ).toBe(false);
    expect(
      fake.request(embedded, "notifications", {
        isMainFrame: true,
        requestingUrl: "https://app.example/",
      }),
    ).toBe(false);
    expect(
      await fake.requestAsync(trusted, "openExternal", {
        isMainFrame: true,
        requestingUrl: "https://app.example/",
        externalURL: "vscode://file/a.ts",
      }),
    ).toBe(false);
    expect(authorize).toHaveBeenCalledExactlyOnceWith("vscode://file/a.ts", { parentWindow: null });
  });

  it("denies device access while returning USB protected classes and rejecting Bluetooth pairing", () => {
    const fake = createPermissionSession();
    installAppSessionPermissions(fake.session, { trustedOrigin: "paseo://app" });

    expect(fake.checkDevice({ deviceType: "usb", origin: "paseo://app" })).toBe(false);
    expect(fake.protectedClasses(["hid", "mass-storage"])).toEqual(["hid", "mass-storage"]);
    expect(fake.bluetooth()).toEqual({ confirmed: false });
  });
});
