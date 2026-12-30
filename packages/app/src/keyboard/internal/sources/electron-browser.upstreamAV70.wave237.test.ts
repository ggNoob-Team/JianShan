import { describe, expect, it, vi } from "vitest";
import type { KeyboardSourceHandlers } from "./contract";
import {
  attachElectronBrowserSource,
  parseBrowserShortcutInput,
  shouldPublishBrowserShortcutPolicy,
} from "./electron-browser";

function handlers(overrides: Partial<KeyboardSourceHandlers> = {}): KeyboardSourceHandlers {
  return {
    keyDown: () => {},
    keyUp: () => {},
    blur: () => {},
    commandCenterOpen: () => false,
    subscribeCommandCenter: () => () => {},
    activeScopes: () => [],
    subscribeScopes: () => () => {},
    ...overrides,
  };
}

function browserPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    browserId: "browser-1",
    key: "k",
    code: "KeyK",
    alt: false,
    control: true,
    meta: false,
    shift: false,
    ...overrides,
  };
}

describe("electron browser keyboard source upstream AV70", () => {
  it("normalizes valid down and up payloads while rejecting malformed boundaries", () => {
    expect(parseBrowserShortcutInput(browserPayload())).toEqual({
      browserId: "browser-1",
      key: "k",
      code: "KeyK",
      altKey: false,
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      repeat: false,
    });
    expect(parseBrowserShortcutInput(browserPayload({ repeat: true, phase: "up" }))).toEqual({
      browserId: "browser-1",
      key: "k",
      code: "KeyK",
      altKey: false,
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      repeat: true,
      phase: "up",
    });
    expect(parseBrowserShortcutInput(null)).toBeNull();
    expect(parseBrowserShortcutInput(browserPayload({ browserId: "" }))).toBeNull();
    expect(parseBrowserShortcutInput(browserPayload({ control: "yes" }))).toBeNull();
    expect(parseBrowserShortcutInput(browserPayload({ phase: "sideways" }))).toBeNull();
  });

  it("forwards a valid keydown through the browser focus scope and exposes focus restoration", () => {
    let receive: ((payload: unknown) => void) | undefined;
    const captureFocusRestore = vi.fn();
    const keyDown = vi.fn<KeyboardSourceHandlers["keyDown"]>();
    const subscribe = vi.fn((listener: (payload: unknown) => void) => {
      receive = listener;
      return () => {};
    });
    const detach = attachElectronBrowserSource(
      { subscribe, captureFocusRestore },
      handlers({ keyDown }),
    );
    receive?.(browserPayload());

    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(subscribe.mock.calls[0]?.[0]).toEqual(expect.any(Function));
    expect(keyDown).toHaveBeenCalledTimes(1);
    const input = keyDown.mock.calls[0]?.[0];
    if (!input) throw new Error("Expected keydown input");
    expect(input.focusScope).toBe("browser");
    expect(input.event).toEqual({
      browserId: "browser-1",
      key: "k",
      code: "KeyK",
      altKey: false,
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      repeat: false,
      preventDefault: expect.any(Function),
      stopPropagation: expect.any(Function),
    });
    input.captureFocusRestore();
    expect(captureFocusRestore).toHaveBeenCalledWith("browser-1");
    detach();
  });

  it("forwards keyup events without invoking keydown or focus restoration", () => {
    let receive: ((payload: unknown) => void) | undefined;
    const keyDown = vi.fn<KeyboardSourceHandlers["keyDown"]>();
    const keyUp = vi.fn<KeyboardSourceHandlers["keyUp"]>();
    const captureFocusRestore = vi.fn();
    const detach = attachElectronBrowserSource(
      {
        subscribe: (listener) => {
          receive = listener;
          return () => {};
        },
        captureFocusRestore,
      },
      handlers({ keyDown, keyUp }),
    );

    receive?.(browserPayload({ phase: "up", key: "Control", code: "ControlLeft" }));

    expect(keyDown).not.toHaveBeenCalled();
    expect(keyUp).toHaveBeenCalledTimes(1);
    expect(keyUp).toHaveBeenCalledWith({
      browserId: "browser-1",
      key: "Control",
      code: "ControlLeft",
      altKey: false,
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      repeat: false,
      phase: "up",
      preventDefault: expect.any(Function),
      stopPropagation: expect.any(Function),
    });
    expect(captureFocusRestore).not.toHaveBeenCalled();
    detach();
  });

  it("rejects malformed bridge events without touching handlers", () => {
    let receive: ((payload: unknown) => void) | undefined;
    const keyDown = vi.fn<KeyboardSourceHandlers["keyDown"]>();
    const keyUp = vi.fn<KeyboardSourceHandlers["keyUp"]>();
    const detach = attachElectronBrowserSource(
      {
        subscribe: (listener) => {
          receive = listener;
          return () => {};
        },
        captureFocusRestore: () => {},
      },
      handlers({ keyDown, keyUp }),
    );

    receive?.(browserPayload({ browserId: null }));
    receive?.(browserPayload({ alt: 1 }));
    receive?.({ browserId: "browser-1", key: "k", code: "KeyK" });

    expect(keyDown).not.toHaveBeenCalled();
    expect(keyUp).not.toHaveBeenCalled();
    detach();
  });

  it("runs a synchronous bridge disposer exactly once when detached", () => {
    const dispose = vi.fn();
    const detach = attachElectronBrowserSource(
      { subscribe: () => dispose, captureFocusRestore: () => {} },
      handlers(),
    );

    detach();
    detach();
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it("waits for an asynchronous bridge subscription before disposing it", async () => {
    const dispose = vi.fn();
    const detach = attachElectronBrowserSource(
      {
        subscribe: () => Promise.resolve(dispose),
        captureFocusRestore: () => {},
      },
      handlers(),
    );

    detach();
    expect(dispose).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("publishes browser policy for browser events and for a chord that returns to idle", () => {
    const idle = { candidateIds: [], step: 0 };
    const pending = { candidateIds: ["shortcut"], step: 1 };

    expect(
      shouldPublishBrowserShortcutPolicy({
        isBrowserInput: true,
        nextChordState: idle,
        previousChordState: idle,
      }),
    ).toBe(true);
    expect(
      shouldPublishBrowserShortcutPolicy({
        isBrowserInput: false,
        nextChordState: idle,
        previousChordState: pending,
      }),
    ).toBe(true);
    expect(
      shouldPublishBrowserShortcutPolicy({
        isBrowserInput: false,
        nextChordState: pending,
        previousChordState: idle,
      }),
    ).toBe(false);
  });
});
