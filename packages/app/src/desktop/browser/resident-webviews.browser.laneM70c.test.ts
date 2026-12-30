import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearResidentBrowserWebviewsForTests,
  ensureResidentBrowserWebview,
  getResidentBrowserWebview,
  rememberBrowserWebviewSize,
  resizeResidentBrowserWebview,
  takeResidentBrowserWebview,
} from "./resident-webviews";

describe("resident browser webview lifecycle recovery", () => {
  beforeEach(() => {
    clearResidentBrowserWebviewsForTests();
  });

  afterEach(() => {
    clearResidentBrowserWebviewsForTests();
  });

  it("rejects invalid remembered sizes without changing resident state", () => {
    expect(rememberBrowserWebviewSize({ browserId: " ", width: 640, height: 480 })).toBeNull();
    expect(
      rememberBrowserWebviewSize({ browserId: "browser-1", width: 0, height: 480 }),
    ).toBeNull();
    expect(
      rememberBrowserWebviewSize({ browserId: "browser-1", width: 640, height: -1 }),
    ).toBeNull();
    expect(
      rememberBrowserWebviewSize({ browserId: "browser-1", width: 639.6, height: 479.6 }),
    ).toEqual({ width: 640, height: 480 });
  });

  it("returns null when resident DOM is unavailable instead of touching the profile bridge", () => {
    expect(
      ensureResidentBrowserWebview({
        browserId: "browser-1",
        serverId: "server-1",
        workspaceId: "workspace-1",
        url: "https://example.test",
        profileHost: {
          profilePartition: "persist:paseo-browser",
          registerAttachedBrowser: async () => {},
        },
      }),
    ).toBeNull();
    expect(getResidentBrowserWebview("browser-1")).toBeNull();
    expect(takeResidentBrowserWebview("browser-1")).toBeNull();
  });

  it("keeps size normalization available without a DOM and handles blank identities", () => {
    expect(
      resizeResidentBrowserWebview({ browserId: "browser-2", width: 811.4, height: 612.6 }),
    ).toEqual({ width: 811, height: 613 });
    expect(resizeResidentBrowserWebview({ browserId: " ", width: 500, height: 400 })).toBeNull();
    expect(getResidentBrowserWebview(" ")).toBeNull();
    expect(takeResidentBrowserWebview(" ")).toBeNull();
  });
});
