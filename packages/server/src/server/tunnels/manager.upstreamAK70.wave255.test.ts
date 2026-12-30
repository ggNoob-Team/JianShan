import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TunnelEvent, TunnelTarget } from "@getpaseo/plugin/server";
import { TunnelManager, type RegisteredTunnelProvider, type TunnelHandle } from "./manager.js";

interface MemoryProvider {
  provider: RegisteredTunnelProvider;
  emit(event: TunnelEvent): void;
  closeCalls: number;
  handle: TunnelHandle;
}

function createProvider(): MemoryProvider {
  let callbacks: { onEvent(event: TunnelEvent): void; onClosed(error?: string): void } | null =
    null;
  const handle: TunnelHandle = { close: vi.fn(async () => undefined) };
  const state = { closeCalls: 0 };
  const provider: RegisteredTunnelProvider = {
    id: "memory-provider",
    pluginId: "memory-plugin",
    label: "Memory provider",
    status: async () => ({ status: "available", detail: "memory" }),
    open: (_id: string, _target: TunnelTarget, nextCallbacks) => {
      callbacks = nextCallbacks;
      return handle;
    },
  };
  return {
    provider,
    handle,
    emit(event) {
      callbacks?.onEvent(event);
    },
    get closeCalls() {
      return state.closeCalls;
    },
  };
}

afterEach(() => vi.useRealTimers());

describe("TunnelManager Wave255 lifecycle recovery", () => {
  it("releases an exposure when its provider is unregistered during an open", async () => {
    const manager = new TunnelManager({ logger: pino({ level: "silent" }) });
    const memory = createProvider();
    manager.registerProvider(memory.provider);
    const opening = manager.expose({
      id: "opening",
      providerId: memory.provider.id,
      host: "127.0.0.1",
      port: 8080,
    });
    expect(manager.listExposures()).toHaveLength(1);

    await manager.unregisterProvider(memory.provider.id);
    await expect(opening).rejects.toMatchObject({ code: "open_failed" });
    expect(manager.listExposures()).toEqual([]);
    expect(memory.handle.close).toHaveBeenCalledTimes(1);
  });

  it("rejects a non-http ready response and removes the failed exposure", async () => {
    const manager = new TunnelManager();
    const memory = createProvider();
    manager.registerProvider(memory.provider);
    const opening = manager.expose({
      id: "bad-ready",
      providerId: memory.provider.id,
      host: "example.test",
      port: 443,
    });
    memory.emit({ type: "ready", url: "ssh://not-http", stability: "ephemeral" });

    await expect(opening).rejects.toMatchObject({ code: "open_failed" });
    expect(manager.getExposure("bad-ready")).toBeNull();
    expect(memory.handle.close).toHaveBeenCalledTimes(1);
  });

  it("recovers a ready exposure after a recoverable provider error and reports unexpected close", async () => {
    const manager = new TunnelManager();
    const memory = createProvider();
    manager.registerProvider(memory.provider);
    const events: string[] = [];
    manager.subscribe((event) => {
      if (event.type === "exposure.changed") events.push(event.exposure.state);
    });
    const ready = manager.expose({
      id: "recover",
      providerId: memory.provider.id,
      host: "example.test",
      port: 443,
    });
    memory.emit({ type: "ready", url: "https://memory.example.test", stability: "stable" });
    await expect(ready).resolves.toMatchObject({
      state: "ready",
      url: "https://memory.example.test",
    });

    memory.emit({ type: "error", message: "transient provider failure", recoverable: true });
    expect(manager.getExposure("recover")).toMatchObject({
      state: "error",
      error: "transient provider failure",
    });
    memory.emit({
      type: "ready",
      url: "https://memory-recovered.example.test",
      stability: "ephemeral",
    });
    expect(manager.getExposure("recover")).toMatchObject({
      state: "ready",
      url: "https://memory-recovered.example.test",
    });

    memory.emit({ type: "closed", reason: "provider exited" });
    expect(manager.getExposure("recover")).toBeNull();
    expect(events).toEqual(["connecting", "ready", "error", "ready", "error"]);
  });

  it("times out an opening exposure, closes its handle, and allows a later exposure to recover", async () => {
    vi.useFakeTimers();
    const manager = new TunnelManager();
    const memory = createProvider();
    manager.registerProvider(memory.provider);
    const timedOut = manager.expose({
      id: "timeout",
      providerId: memory.provider.id,
      host: "example.test",
      port: 443,
      readyTimeoutMs: 10,
    });
    const timeoutExpectation = expect(timedOut).rejects.toMatchObject({ code: "open_timeout" });
    await vi.advanceTimersByTimeAsync(10);
    await timeoutExpectation;
    expect(manager.getExposure("timeout")).toBeNull();

    const recovered = manager.expose({
      id: "recovered",
      providerId: memory.provider.id,
      host: "example.test",
      port: 443,
    });
    memory.emit({ type: "ready", url: "https://recovered.example.test", stability: "stable" });
    await expect(recovered).resolves.toMatchObject({ id: "recovered", state: "ready" });
    await manager.closeAll();
    expect(manager.listExposures()).toEqual([]);
  });

  it("aborts an opening request and does not retain a late provider response", async () => {
    const manager = new TunnelManager();
    const memory = createProvider();
    manager.registerProvider(memory.provider);
    const controller = new AbortController();
    const opening = manager.expose({
      id: "aborted",
      providerId: memory.provider.id,
      host: "example.test",
      port: 443,
      signal: controller.signal,
    });
    controller.abort();

    await expect(opening).rejects.toMatchObject({ code: "aborted" });
    memory.emit({ type: "ready", url: "https://late.example.test", stability: "ephemeral" });
    expect(manager.getExposure("aborted")).toBeNull();
  });
});
