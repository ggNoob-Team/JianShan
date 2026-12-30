import { describe, expect, it } from "vitest";
import {
  buildBrowserPopupWebPreferences,
  decideBrowserWindowOpenRequest,
  isAllowedBrowserWebviewUrl,
  PendingBrowserWindowOpenRequests,
} from "./window-open.js";

describe("browser window-open public boundaries upstream AV70", () => {
  it.each([undefined, "", "about:blank", "http://localhost:43123/ws", "https://example.test/"])(
    "allows safe webview URL %j",
    (url) => {
      expect(isAllowedBrowserWebviewUrl(url)).toBe(true);
    },
  );

  it.each(["file:///tmp/a", "javascript:alert(1)", "not a URL"])(
    "rejects non-webview URL %s",
    (url) => {
      expect(isAllowedBrowserWebviewUrl(url)).toBe(false);
    },
  );

  it("keeps named and POST-backed opens as real popups while default opens become workspace tabs", () => {
    expect(
      decideBrowserWindowOpenRequest({
        url: "https://login.example.test",
        disposition: "new-window",
        frameName: "oauth-window",
        features: "",
        hasPostBody: false,
      }),
    ).toEqual({ kind: "popup" });
    expect(
      decideBrowserWindowOpenRequest({
        url: "https://pay.example.test/submit",
        disposition: "foreground-tab",
        frameName: "_blank",
        features: "",
        hasPostBody: true,
      }),
    ).toEqual({ kind: "popup" });
    expect(
      decideBrowserWindowOpenRequest({
        url: "https://docs.example.test",
        disposition: "foreground-tab",
        frameName: "_blank",
        features: "",
        hasPostBody: false,
      }),
    ).toEqual({ kind: "workspace-tab", url: "https://docs.example.test" });
  });

  it("treats case-insensitive popup features and disabled flags according to their explicit values", () => {
    expect(
      decideBrowserWindowOpenRequest({
        url: "https://example.test/popup",
        disposition: "new-window",
        frameName: "_blank",
        features: " POPUP = YES,noopener=FALSE ",
        hasPostBody: false,
      }),
    ).toEqual({ kind: "popup" });
    expect(
      decideBrowserWindowOpenRequest({
        url: "https://example.test/tab",
        disposition: "new-window",
        frameName: "_blank",
        features: "toolbar=yes,location=yes,menubar=yes,status=yes,scrollbars=yes,resizable=yes",
        hasPostBody: false,
      }),
    ).toEqual({ kind: "workspace-tab", url: "https://example.test/tab" });
  });

  it("caps pending URLs per guest and preserves insertion order for accepted requests", () => {
    const pending = new PendingBrowserWindowOpenRequests();
    for (let index = 0; index < 25; index += 1) {
      pending.add(7, `https://example.test/${index}`);
    }

    expect(pending.take(7)).toEqual(
      Array.from({ length: 20 }, (_, index) => `https://example.test/${index}`),
    );
    expect(pending.take(7)).toEqual([]);
  });

  it("isolates pending URLs by guest and deletes only the requested guest", () => {
    const pending = new PendingBrowserWindowOpenRequests();
    pending.add(1, "https://example.test/one");
    pending.add(2, "https://example.test/two");
    pending.delete(1);

    expect(pending.take(1)).toEqual([]);
    expect(pending.take(2)).toEqual(["https://example.test/two"]);
  });

  it("returns a hardened popup preference set while preserving the opener session identity", () => {
    const openerSession = { id: "memory-opener-session" };
    const preferences = buildBrowserPopupWebPreferences(openerSession);

    expect(preferences).toEqual({
      session: openerSession,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
    });
  });
});
