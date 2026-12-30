import { afterEach, describe, expect, test, vi } from "vitest";

import { withTimeout } from "./promise-timeout.js";

describe("withTimeout", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("returns the value and cancels the timeout after the operation resolves", async () => {
    vi.useFakeTimers();

    await expect(withTimeout(Promise.resolve("ready"), 100, "unused timeout")).resolves.toBe(
      "ready",
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  test("rejects with the labeled timeout error and clears the timer after it fires", async () => {
    vi.useFakeTimers();
    const pending = withTimeout({
      promise: new Promise<string>(() => undefined),
      timeoutMs: 250,
      label: "fixture lookup",
    });

    await vi.advanceTimersByTimeAsync(249);
    expect(vi.getTimerCount()).toBe(1);
    const rejection = expect(pending).rejects.toThrow("Timed out after 250ms (fixture lookup)");
    await vi.advanceTimersByTimeAsync(1);
    await rejection;
    expect(vi.getTimerCount()).toBe(0);
  });

  test("rejects immediately when the timeout contract is incomplete", async () => {
    await expect(withTimeout(Promise.resolve(42), 100, "")).rejects.toThrow(
      "Timeout duration and message are required",
    );
  });
});
