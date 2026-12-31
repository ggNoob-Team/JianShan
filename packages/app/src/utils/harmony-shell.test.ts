/**
 * @vitest-environment jsdom
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasHarmonyQrScanner, isHarmonyShell } from "./harmony-shell";

function setMediaDevices(value: unknown): void {
  Object.defineProperty(window.navigator, "mediaDevices", {
    configurable: true,
    value,
  });
}

function setSecureContext(value: boolean | undefined): void {
  Object.defineProperty(window, "isSecureContext", {
    configurable: true,
    value,
  });
}

afterEach(() => {
  delete (window as unknown as { paseoClipboard?: unknown }).paseoClipboard;
  delete (window as unknown as { paseoPhotoPicker?: unknown }).paseoPhotoPicker;
  setMediaDevices(undefined);
  setSecureContext(undefined);
});

describe("isHarmonyShell", () => {
  it("detects the HarmonyOS photo picker bridge", () => {
    (window as unknown as { paseoPhotoPicker?: unknown }).paseoPhotoPicker = {
      pickImages: () => undefined,
    };
    expect(isHarmonyShell()).toBe(true);
  });

  it("keeps detecting the clipboard bridge", () => {
    (window as unknown as { paseoClipboard?: unknown }).paseoClipboard = {
      writeText: () => undefined,
    };
    expect(isHarmonyShell()).toBe(true);
  });

  it("is false for a plain browser", () => {
    expect(isHarmonyShell()).toBe(false);
  });
});

describe("hasHarmonyQrScanner", () => {
  it("enables scanning when the shell exposes camera capture", () => {
    (window as unknown as { paseoPhotoPicker?: unknown }).paseoPhotoPicker = {
      pickImages: () => undefined,
    };
    setMediaDevices({ getUserMedia: async () => ({}) as MediaStream });
    expect(hasHarmonyQrScanner()).toBe(true);
  });

  it("requires the Harmony shell", () => {
    setMediaDevices({ getUserMedia: async () => ({}) as MediaStream });
    expect(hasHarmonyQrScanner()).toBe(false);
  });

  it("requires camera capture", () => {
    (window as unknown as { paseoPhotoPicker?: unknown }).paseoPhotoPicker = {
      pickImages: () => undefined,
    };
    expect(hasHarmonyQrScanner()).toBe(false);
  });

  it("rejects an insecure context", () => {
    (window as unknown as { paseoPhotoPicker?: unknown }).paseoPhotoPicker = {
      pickImages: () => undefined,
    };
    setMediaDevices({ getUserMedia: async () => ({}) as MediaStream });
    setSecureContext(false);
    expect(hasHarmonyQrScanner()).toBe(false);
  });
});

describe("Harmony Dev hot socket", () => {
  const hotUrls = ["ws://app/hot", "wss://app/hot"];
  it.each(hotUrls)("relays only %s, joins fragments and ignores stale frames", (endpoint) => {
    const opens: string[] = [];
    const sent: string[] = [];
    const bridge = {
      open: (id: string) => opens.push(id),
      send: (_id: string, data: string) => sent.push(data),
      close: vi.fn(),
    };
    class NativeSocket {
      readonly url: string;
      constructor(url: string) {
        this.url = url;
      }
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
    }
    const shell = {
      qdlHot: bridge,
      WebSocket: NativeSocket,
      addEventListener: vi.fn(),
    };
    const source = readFileSync(
      path.resolve(import.meta.dirname, "../../../harmony/dev/rawfile/dev-hot.js"),
      "utf8",
    );
    runInNewContext(source, {
      window: shell,
      location: { host: "app" },
      EventTarget,
      Event,
      MessageEvent,
      CloseEvent,
      crypto: window.crypto,
    });
    const runtime = shell as unknown as {
      WebSocket: typeof WebSocket;
      __qdlHotEvent: (id: string, type: string, data?: string) => void;
    };
    expect(new runtime.WebSocket("wss://example.test/ws")).toBeInstanceOf(NativeSocket);
    expect(new runtime.WebSocket("ws://app/hot-extra")).toBeInstanceOf(NativeSocket);
    expect(new runtime.WebSocket("wss://app/hot?other")).toBeInstanceOf(NativeSocket);
    expect(opens).toHaveLength(0);
    const first = new runtime.WebSocket(endpoint);
    runtime.__qdlHotEvent(opens[0], "open");
    first.send("register-entrypoints");
    expect(sent).toEqual(["register-entrypoints"]);
    runtime.__qdlHotEvent(opens[0], "part", "stale");
    const socket = new runtime.WebSocket(endpoint);
    const received: string[] = [];
    socket.addEventListener("message", (event) => received.push(event.data));
    runtime.__qdlHotEvent(opens[1], "open");
    runtime.__qdlHotEvent(opens[0], "message", "ignore");
    runtime.__qdlHotEvent(opens[1], "part", "hello ");
    runtime.__qdlHotEvent(opens[1], "message", "world");
    expect(received).toEqual(["hello world"]);
    expect(socket.url).toBe(endpoint);
    expect(bridge.close).toHaveBeenCalledWith(opens[0]);
    runtime.__qdlHotEvent(opens[1], "close");
    expect(socket.readyState).toEqual(NativeSocket.CLOSED);
  });
});
