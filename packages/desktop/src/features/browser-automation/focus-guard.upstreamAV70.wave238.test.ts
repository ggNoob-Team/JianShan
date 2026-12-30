import { describe, expect, test, vi } from "vitest";
import {
  BROWSER_FOCUS_GUARD_EVENT,
  BROWSER_FOCUS_GUARD_READY_CHANNEL,
  guardHostPointerFocus,
} from "./focus-guard.js";

class MemoryIpc {
  private readonly listeners = new Map<
    string,
    Set<(event: { sender: { id: number } }, payload: unknown) => void>
  >();

  on(
    channel: string,
    listener: (event: { sender: { id: number } }, payload: unknown) => void,
  ): void {
    const listeners = this.listeners.get(channel) ?? new Set();
    listeners.add(listener);
    this.listeners.set(channel, listeners);
  }

  removeListener(
    channel: string,
    listener: (event: { sender: { id: number } }, payload: unknown) => void,
  ): void {
    this.listeners.get(channel)?.delete(listener);
  }

  emit(channel: string, senderId: number, payload: unknown): void {
    for (const listener of Array.from(this.listeners.get(channel) ?? [])) {
      listener({ sender: { id: senderId } }, payload);
    }
  }

  listenerCount(channel: string): number {
    return this.listeners.get(channel)?.size ?? 0;
  }
}

class MemoryHost {
  readonly sent: Array<{ channel: string; payload: unknown }> = [];
  private readonly destroyedListeners = new Set<() => void>();

  constructor(
    readonly id: number,
    private destroyed = false,
  ) {}

  isDestroyed(): boolean {
    return this.destroyed;
  }

  send(channel: string, payload: unknown): void {
    this.sent.push({ channel, payload });
  }

  once(_event: "destroyed", listener: () => void): void {
    this.destroyedListeners.add(listener);
  }

  removeListener(_event: "destroyed", listener: () => void): void {
    this.destroyedListeners.delete(listener);
  }

  destroy(): void {
    this.destroyed = true;
    for (const listener of Array.from(this.destroyedListeners)) {
      this.destroyedListeners.delete(listener);
      listener();
    }
  }
}

function tokenFrom(host: MemoryHost): string {
  const payload = host.sent[0]?.payload;
  if (!payload || typeof payload !== "object" || !("token" in payload)) {
    throw new Error("Expected focus guard token");
  }
  const token = payload.token;
  if (typeof token !== "string" || token.length === 0) {
    throw new Error("Expected non-empty focus guard token");
  }
  return token;
}

describe("desktop focus guard upstream AV70", () => {
  test("fails closed before registering IPC when host contents are already destroyed", async () => {
    const ipc = new MemoryIpc();
    const host = new MemoryHost(42, true);

    await expect(
      guardHostPointerFocus({ hostContents: host, browserId: "browser-1", ipc }),
    ).resolves.toEqual({ status: "unavailable" });
    expect(host.sent).toEqual([]);
    expect(ipc.listenerCount(BROWSER_FOCUS_GUARD_READY_CHANNEL)).toBe(0);
  });

  test("accepts only the matching sender and token, then returns a single idempotent release", async () => {
    const ipc = new MemoryIpc();
    const host = new MemoryHost(42);
    const pending = guardHostPointerFocus({ hostContents: host, browserId: "browser-1", ipc });
    const token = tokenFrom(host);

    ipc.emit(BROWSER_FOCUS_GUARD_READY_CHANNEL, 7, { token, composing: false });
    ipc.emit(BROWSER_FOCUS_GUARD_READY_CHANNEL, 42, { token: "other", composing: false });
    expect(ipc.listenerCount(BROWSER_FOCUS_GUARD_READY_CHANNEL)).toBe(1);

    ipc.emit(BROWSER_FOCUS_GUARD_READY_CHANNEL, 42, { token, composing: false });
    const result = await pending;
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("Expected ready result");

    result.release();
    result.release();
    expect(host.sent).toEqual([
      {
        channel: BROWSER_FOCUS_GUARD_EVENT,
        payload: { browserId: "browser-1", token, active: true },
      },
      {
        channel: BROWSER_FOCUS_GUARD_EVENT,
        payload: { browserId: "browser-1", token, active: false },
      },
    ]);
    expect(ipc.listenerCount(BROWSER_FOCUS_GUARD_READY_CHANNEL)).toBe(0);
  });

  test("ignores malformed matching replies and treats a non-boolean composing flag as ready", async () => {
    const ipc = new MemoryIpc();
    const host = new MemoryHost(42);
    const pending = guardHostPointerFocus({ hostContents: host, browserId: "browser-2", ipc });
    const token = tokenFrom(host);

    ipc.emit(BROWSER_FOCUS_GUARD_READY_CHANNEL, 42, null);
    ipc.emit(BROWSER_FOCUS_GUARD_READY_CHANNEL, 42, { token: 42, composing: true });
    ipc.emit(BROWSER_FOCUS_GUARD_READY_CHANNEL, 42, { token, composing: "yes" });

    const result = await pending;
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("Expected ready result");
    result.release();
  });

  test("returns composing without creating a release when the renderer reports an active IME", async () => {
    const ipc = new MemoryIpc();
    const host = new MemoryHost(42);
    const pending = guardHostPointerFocus({ hostContents: host, browserId: "browser-ime", ipc });
    const token = tokenFrom(host);

    ipc.emit(BROWSER_FOCUS_GUARD_READY_CHANNEL, 42, { token, composing: true });

    await expect(pending).resolves.toEqual({ status: "composing" });
    expect(host.sent).toEqual([
      {
        channel: BROWSER_FOCUS_GUARD_EVENT,
        payload: { browserId: "browser-ime", token, active: true },
      },
    ]);
    expect(ipc.listenerCount(BROWSER_FOCUS_GUARD_READY_CHANNEL)).toBe(0);
  });

  test("resolves unavailable on timeout and cleans the IPC listener and active signal", async () => {
    vi.useFakeTimers();
    try {
      const ipc = new MemoryIpc();
      const host = new MemoryHost(42);
      const pending = guardHostPointerFocus({
        hostContents: host,
        browserId: "browser-timeout",
        ipc,
        timeoutMs: 75,
      });
      const token = tokenFrom(host);

      await vi.advanceTimersByTimeAsync(75);
      await expect(pending).resolves.toEqual({ status: "unavailable" });
      expect(ipc.listenerCount(BROWSER_FOCUS_GUARD_READY_CHANNEL)).toBe(0);
      expect(host.sent).toEqual([
        {
          channel: BROWSER_FOCUS_GUARD_EVENT,
          payload: { browserId: "browser-timeout", token, active: true },
        },
        {
          channel: BROWSER_FOCUS_GUARD_EVENT,
          payload: { browserId: "browser-timeout", token, active: false },
        },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("cleans up on host destruction and never sends release after the host is gone", async () => {
    const ipc = new MemoryIpc();
    const host = new MemoryHost(42);
    const pending = guardHostPointerFocus({ hostContents: host, browserId: "browser-gone", ipc });
    const token = tokenFrom(host);

    host.destroy();
    await expect(pending).resolves.toEqual({ status: "unavailable" });
    expect(host.sent).toEqual([
      {
        channel: BROWSER_FOCUS_GUARD_EVENT,
        payload: { browserId: "browser-gone", token, active: true },
      },
    ]);
    expect(ipc.listenerCount(BROWSER_FOCUS_GUARD_READY_CHANNEL)).toBe(0);
  });
});
