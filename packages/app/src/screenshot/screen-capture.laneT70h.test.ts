/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureCurrentScreen, isScreenCaptureSupported } from "./screen-capture.web";

function installBridge(implementation: (callback: (resultJson: string) => void) => void) {
  Object.defineProperty(window, "paseoScreenCapture", {
    configurable: true,
    value: { capturePage: implementation },
  });
}

afterEach(() => {
  Reflect.deleteProperty(window, "paseoScreenCapture");
  vi.useRealTimers();
});

describe("web screen capture lane T behavior", () => {
  it("reports support and returns a successful Harmony bridge data URL", async () => {
    const capturePage = vi.fn((callback: (resultJson: string) => void) => {
      callback(JSON.stringify({ ok: true, dataUrl: "data:image/png;base64,AA==" }));
    });
    installBridge(capturePage);
    expect(isScreenCaptureSupported()).toBe(true);
    await expect(captureCurrentScreen()).resolves.toEqual({
      uri: "data:image/png;base64,AA==",
    });
    expect(capturePage).toHaveBeenCalledOnce();
  });

  it("normalizes bridge failures, malformed responses, and thrown bridge errors", async () => {
    installBridge((callback) => callback(JSON.stringify({ ok: false, error: "capture denied" })));
    await expect(captureCurrentScreen()).rejects.toThrow("capture denied");

    installBridge((callback) => callback("not-json"));
    await expect(captureCurrentScreen()).rejects.toThrow(
      "Screen capture returned an invalid response.",
    );

    installBridge(() => {
      throw new Error("bridge disconnected");
    });
    await expect(captureCurrentScreen()).rejects.toThrow("bridge disconnected");
  });

  it("rejects when the bridge never answers and remains unsupported without a bridge", async () => {
    vi.useFakeTimers();
    installBridge(() => undefined);
    const pending = captureCurrentScreen();
    const timedOut = expect(pending).rejects.toThrow("Screen capture timed out.");
    await vi.advanceTimersByTimeAsync(20_000);
    await timedOut;

    Reflect.deleteProperty(window, "paseoScreenCapture");
    expect(isScreenCaptureSupported()).toBe(false);
    await expect(captureCurrentScreen()).rejects.toThrow(
      "Screen capture is not supported in this browser.",
    );
  });
});
