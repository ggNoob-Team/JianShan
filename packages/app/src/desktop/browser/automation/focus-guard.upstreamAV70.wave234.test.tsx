/** @vitest-environment jsdom */

import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface FocusGuardPayload {
  browserId: string;
  token: string;
  active: boolean;
}

const mocks = vi.hoisted(() => {
  let electron = true;
  let eventHandler: ((payload: unknown) => void) | undefined;
  const acknowledgements: Array<{ token: string; composing: boolean }> = [];
  const webviews = new Map<string, HTMLElement>();
  const eventsOn = vi.fn(async (_name: string, listener: (payload: unknown) => void) => {
    eventHandler = listener;
    return () => {
      eventHandler = undefined;
    };
  });
  const desktop = {
    events: { on: eventsOn },
    browser: {
      acknowledgeFocusGuard: vi.fn(async (input: { token: string; composing: boolean }) => {
        acknowledgements.push(input);
      }),
    },
  };
  return {
    desktop,
    eventsOn,
    acknowledgements,
    webviews,
    setElectron(value: boolean) {
      electron = value;
    },
    getElectron() {
      return electron;
    },
    emit(payload: unknown) {
      eventHandler?.(payload);
    },
    reset() {
      electron = true;
      eventHandler = undefined;
      acknowledgements.length = 0;
      webviews.clear();
      eventsOn.mockClear();
      desktop.browser.acknowledgeFocusGuard.mockClear();
    },
  };
});

vi.mock("@/constants/platform", () => ({
  getIsElectron: () => mocks.getElectron(),
}));

vi.mock("@/desktop/host", () => ({
  getDesktopHost: () => mocks.desktop,
}));

vi.mock("@/desktop/browser/resident-webviews", () => ({
  getResidentBrowserWebview: (browserId: string) => mocks.webviews.get(browserId) ?? null,
}));

let focusGuard: typeof import("./focus-guard");

beforeEach(async () => {
  vi.resetModules();
  mocks.reset();
  focusGuard = await import("./focus-guard");
  focusGuard.clearAgentInputFocusGuards();
});

afterEach(() => {
  focusGuard.clearAgentInputFocusGuards();
  document.body.replaceChildren();
  vi.useRealTimers();
});

function createWebview(browserId: string): HTMLElement {
  const webview = document.createElement("webview");
  webview.setAttribute("data-paseo-browser-id", browserId);
  webview.tabIndex = 0;
  document.body.append(webview);
  mocks.webviews.set(browserId, webview);
  return webview;
}

function createComposer(): HTMLTextAreaElement {
  const composer = document.createElement("textarea");
  document.body.append(composer);
  composer.focus();
  return composer;
}

describe("focus guard public bridge upstream AV70", () => {
  it("does not install the bridge outside Electron and installs it once in the app runtime", async () => {
    mocks.setElectron(false);
    focusGuard.installBrowserFocusGuardBridge();
    expect(mocks.eventsOn).not.toHaveBeenCalled();

    mocks.setElectron(true);
    focusGuard.installBrowserFocusGuardBridge();
    focusGuard.installBrowserFocusGuardBridge();
    expect(mocks.eventsOn).toHaveBeenCalledTimes(1);
    expect(mocks.eventsOn).toHaveBeenCalledWith("browser-focus-guard", expect.any(Function));
  });

  it("ignores malformed bridge payloads without acknowledging or changing focus state", async () => {
    focusGuard.installBrowserFocusGuardBridge();
    const composer = createComposer();
    const webview = createWebview("browser-1");
    const malformed: unknown[] = [
      null,
      { browserId: "browser-1", token: "missing-active" },
      { browserId: 42, token: "tok-1", active: true },
      { browserId: "browser-1", token: "tok-1", active: "true" },
    ];

    for (const payload of malformed) {
      mocks.emit(payload);
    }

    expect(mocks.acknowledgements).toEqual([]);
    expect(focusGuard.isAgentInputMovingFocus()).toBe(false);
    expect(document.activeElement).toBe(composer);
    expect(webview).not.toBe(document.activeElement);
  });

  it("acknowledges active and release events while restoring the host focus", async () => {
    vi.useFakeTimers();
    focusGuard.installBrowserFocusGuardBridge();
    const composer = createComposer();
    const webview = createWebview("browser-1");

    const active: FocusGuardPayload = { browserId: "browser-1", token: "tok-1", active: true };
    mocks.emit(active);
    expect(mocks.acknowledgements).toEqual([{ token: "tok-1", composing: false }]);
    expect(focusGuard.isAgentInputMovingFocus("browser-1")).toBe(true);

    webview.focus();
    mocks.emit({ ...active, active: false });
    expect(document.activeElement).toBe(composer);
    expect(focusGuard.isAgentInputMovingFocus("browser-1")).toBe(true);

    webview.focus();
    vi.advanceTimersByTime(50);
    expect(document.activeElement).toBe(composer);
    expect(focusGuard.isAgentInputMovingFocus()).toBe(false);
  });

  it("acknowledges composition refusal without starting a focus guard", () => {
    focusGuard.installBrowserFocusGuardBridge();
    const composer = createComposer();
    const webview = createWebview("browser-ime");
    const unwatch = focusGuard.watchUserComposition();
    try {
      composer.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      mocks.emit({ browserId: "browser-ime", token: "ime-1", active: true });

      expect(mocks.acknowledgements).toEqual([{ token: "ime-1", composing: true }]);
      expect(focusGuard.isAgentInputMovingFocus("browser-ime")).toBe(false);
      expect(document.activeElement).toBe(composer);
      expect(webview).not.toBe(document.activeElement);
    } finally {
      unwatch();
    }
  });

  it("keeps overlapping browser guards counted per browser and restores the original host element", () => {
    vi.useFakeTimers();
    const composer = createComposer();
    const firstWebview = createWebview("browser-a");
    const secondWebview = createWebview("browser-b");
    focusGuard.installBrowserFocusGuardBridge();

    mocks.emit({ browserId: "browser-a", token: "tok-a", active: true });
    firstWebview.focus();
    mocks.emit({ browserId: "browser-b", token: "tok-b", active: true });
    secondWebview.focus();

    expect(focusGuard.isAgentInputMovingFocus()).toBe(true);
    expect(focusGuard.isAgentInputMovingFocus("browser-a")).toBe(true);
    expect(focusGuard.isAgentInputMovingFocus("browser-b")).toBe(true);

    mocks.emit({ browserId: "browser-b", token: "tok-b", active: false });
    expect(document.activeElement).toBe(composer);
    expect(focusGuard.isAgentInputMovingFocus("browser-a")).toBe(true);

    mocks.emit({ browserId: "browser-a", token: "tok-a", active: false });
    vi.advanceTimersByTime(50);
    expect(document.activeElement).toBe(composer);
    expect(focusGuard.isAgentInputMovingFocus()).toBe(false);
  });

  it("clearAgentInputFocusGuards releases every token and removes pending rechecks", () => {
    vi.useFakeTimers();
    const composer = createComposer();
    const webview = createWebview("browser-cleanup");
    focusGuard.installBrowserFocusGuardBridge();

    mocks.emit({ browserId: "browser-cleanup", token: "cleanup-1", active: true });
    webview.focus();
    mocks.emit({ browserId: "browser-cleanup", token: "cleanup-2", active: true });
    expect(focusGuard.isAgentInputMovingFocus()).toBe(true);

    focusGuard.clearAgentInputFocusGuards();
    expect(focusGuard.isAgentInputMovingFocus()).toBe(false);
    expect(focusGuard.isAgentInputMovingFocus("browser-cleanup")).toBe(false);
    expect(document.activeElement).toBe(composer);

    webview.focus();
    vi.advanceTimersByTime(50);
    expect(document.activeElement).toBe(webview);
    focusGuard.endAgentInputFocusGuard("cleanup-1");
    focusGuard.endAgentInputFocusGuard("cleanup-2");
    expect(focusGuard.isAgentInputMovingFocus()).toBe(false);
  });

  it("removes composition listeners and clears composition state on unwatch", () => {
    const composer = createComposer();
    const webview = createWebview("browser-unwatch");
    const unwatch = focusGuard.watchUserComposition();
    composer.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(focusGuard.beginAgentInputFocusGuard("browser-unwatch", "tok-1", () => webview)).toBe(
      "composing",
    );

    unwatch();
    expect(focusGuard.beginAgentInputFocusGuard("browser-unwatch", "tok-2", () => webview)).toBe(
      "ready",
    );
    focusGuard.endAgentInputFocusGuard("tok-2");
  });
});
