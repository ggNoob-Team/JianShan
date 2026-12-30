import { describe, expect, it, vi } from "vitest";
import { createNotificationOpenRouter } from "./model";
import type { NotificationOpenSource, NotificationTap } from "./source";

class Source implements NotificationOpenSource {
  readonly listeners = new Set<(tap: NotificationTap) => void>();
  readonly acknowledgements: string[] = [];
  constructor(private readonly launch: NotificationTap | null) {}
  subscribe(listener: (tap: NotificationTap) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  takeLaunchTap() {
    return Promise.resolve(this.launch);
  }
  acknowledge(tap: NotificationTap) {
    this.acknowledgements.push(tap.id);
  }
  emit(tap: NotificationTap) {
    for (const listener of this.listeners) listener(tap);
  }
}

async function flushPromises() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("notification open ownership", () => {
  it("does nothing when there is no launch tap", async () => {
    const source = new Source(null);
    const openRoute = vi.fn();
    const router = createNotificationOpenRouter({
      source,
      openAgent: vi.fn(),
      openTerminal: vi.fn(),
      openRoute,
      whenReadyToNavigate: () => Promise.resolve(),
    });

    router.start();
    await flushPromises();

    expect(openRoute).not.toHaveBeenCalled();
    expect(source.acknowledgements).toEqual([]);
  });

  it("handles a tap id once even when live delivery and readiness overlap", async () => {
    const source = new Source(null);
    const openAgent = vi.fn();
    let releaseReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      releaseReady = resolve;
    });
    const router = createNotificationOpenRouter({
      source,
      openAgent,
      openTerminal: vi.fn(),
      openRoute: vi.fn(),
      whenReadyToNavigate: () => ready,
    });
    router.start();
    const tap = { id: "same", data: { serverId: "host", agentId: "agent" } };
    source.emit(tap);
    source.emit(tap);
    releaseReady();
    await flushPromises();

    expect(openAgent).toHaveBeenCalledExactlyOnceWith({ serverId: "host", agentId: "agent" });
    expect(source.acknowledgements).toEqual(["same"]);
  });

  it("removes the live listener without replaying later taps", async () => {
    const source = new Source(null);
    const openRoute = vi.fn();
    const router = createNotificationOpenRouter({
      source,
      openAgent: vi.fn(),
      openTerminal: vi.fn(),
      openRoute,
      whenReadyToNavigate: () => Promise.resolve(),
    });
    const unsubscribe = router.start();
    unsubscribe();
    source.emit({ id: "after-stop", data: { serverId: "host" } });
    await flushPromises();

    expect(openRoute).not.toHaveBeenCalled();
    expect(source.acknowledgements).toEqual([]);
  });
});
