// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyInactiveBrowserWebviewViewport,
  clearResidentBrowserWebviewsForTests,
  ensureResidentBrowserWebview,
  getResidentBrowserWebview,
  presentBrowserWebview,
  releaseResidentBrowserWebview,
  removeResidentBrowserWebview,
  resizeResidentBrowserWebview,
  takeResidentBrowserWebview,
  type BrowserWebviewProfileHost,
} from "./resident-webviews";

function createProfileHost(
  attached: Array<{ browserId: string; workspaceId: string; webContentsId: number }>,
): BrowserWebviewProfileHost {
  return {
    profilePartition: "persist:paseo-browser",
    registerAttachedBrowser: async (input) => {
      attached.push(input);
    },
  };
}

function setBounds(
  element: HTMLElement,
  bounds: { left: number; top: number; width: number; height: number },
): void {
  Object.defineProperty(element, "getBoundingClientRect", {
    configurable: true,
    value: () => bounds,
  });
}

describe("resident browser webviews with a DOM", () => {
  beforeEach(() => {
    clearResidentBrowserWebviewsForTests();
  });

  afterEach(() => {
    clearResidentBrowserWebviewsForTests();
  });

  it("mounts a browser instance in the resident host and registers guest contents", async () => {
    const attached: Parameters<BrowserWebviewProfileHost["registerAttachedBrowser"]>[0][] = [];
    const profile = createProfileHost(attached);
    const webview = ensureResidentBrowserWebview({
      browserId: "browser-1",
      serverId: "server-1",
      workspaceId: "workspace-1",
      url: "https://example.test/start",
      profileHost: profile,
    });
    if (!webview) throw new Error("Expected resident browser webview");
    Object.defineProperty(webview, "getWebContentsId", { value: () => 73 });

    webview.dispatchEvent(new Event("did-attach"));
    await Promise.resolve();

    expect(webview.isConnected).toBe(true);
    expect(webview.getAttribute("data-paseo-browser-id")).toBe("browser-1");
    expect(webview.getAttribute("partition")).toBe("persist:paseo-browser");
    expect(webview.getAttribute("allowpopups")).toBe("true");
    expect(webview.parentElement?.getAttribute("data-paseo-browser-surface")).toBe("browser-1");
    expect(attached).toEqual([
      {
        browserId: "browser-1",
        partition: "persist:paseo-browser",
        serverId: "server-1",
        workspaceId: "workspace-1",
        webContentsId: 73,
      },
    ]);
  });

  it("presents the resident webview inside the clipped pane bounds", () => {
    const webview = ensureResidentBrowserWebview({
      browserId: "browser-2",
      serverId: "server-1",
      workspaceId: "workspace-2",
      url: "https://example.test",
      profileHost: createProfileHost([]),
    });
    if (!webview) throw new Error("Expected resident browser webview");
    const anchor = document.createElement("div");
    const clip = document.createElement("div");
    setBounds(anchor, { left: 40, top: 60, width: 640, height: 480 });
    setBounds(clip, { left: 100, top: 20, width: 400, height: 450 });

    presentBrowserWebview("browser-2", webview, anchor, clip, { mode: "responsive" });

    expect(webview.parentElement?.getAttribute("data-paseo-browser-surface")).toBe("browser-2");
    expect(webview.parentElement?.style.left).toBe("100px");
    expect(webview.parentElement?.style.top).toBe("60px");
    expect(webview.parentElement?.style.width).toBe("400px");
    expect(webview.parentElement?.style.height).toBe("410px");
    expect(webview.parentElement?.style.pointerEvents).toBe("auto");
    expect(webview.style.width).toBe("640px");
    expect(webview.style.height).toBe("480px");
    expect(webview.style.left).toBe("-60px");
    expect(webview.style.top).toBe("0px");
  });

  it("applies fixed inactive dimensions and resizes the mounted webview", () => {
    const webview = ensureResidentBrowserWebview({
      browserId: "browser-3",
      serverId: "server-1",
      workspaceId: "workspace-3",
      url: "https://example.test",
      profileHost: createProfileHost([]),
    });
    if (!webview) throw new Error("Expected resident browser webview");

    applyInactiveBrowserWebviewViewport("browser-3", webview, {
      mode: "fixed",
      width: 700,
      height: 500,
    });
    expect(webview.style.width).toBe("700px");
    expect(webview.style.height).toBe("500px");

    expect(
      resizeResidentBrowserWebview({ browserId: "browser-3", width: 811.4, height: 612.6 }),
    ).toEqual({
      width: 811,
      height: 613,
    });
    expect(webview.style.width).toBe("811px");
    expect(webview.style.height).toBe("613px");
  });

  it("retrieves a resident instance and releases all DOM resources", () => {
    const webview = ensureResidentBrowserWebview({
      browserId: "browser-4",
      serverId: "server-1",
      workspaceId: "workspace-4",
      url: "https://example.test",
      profileHost: createProfileHost([]),
    });
    if (!webview) throw new Error("Expected resident browser webview");

    expect(getResidentBrowserWebview(" browser-4 ")).toBe(webview);
    expect(takeResidentBrowserWebview("browser-4")).toBe(webview);
    releaseResidentBrowserWebview("browser-4", webview);
    expect(webview.parentElement?.getAttribute("data-paseo-browser-surface")).toBe("browser-4");

    removeResidentBrowserWebview(" browser-4 ");

    expect(webview.isConnected).toBe(false);
    expect(getResidentBrowserWebview("browser-4")).toBeNull();
    expect(takeResidentBrowserWebview("browser-4")).toBeNull();
  });
});
