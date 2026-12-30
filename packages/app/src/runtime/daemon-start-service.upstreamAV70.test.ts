import { describe, expect, it, vi } from "vitest";
import type { DesktopDaemonStatus } from "@/desktop/daemon/desktop-daemon";
import { DaemonStartService, type DaemonStartServiceDeps } from "./daemon-start-service";
import type { HostRuntimeStore } from "./host-runtime";
import { defaultHostAppearance } from "@/hosts/appearance";
import type { HostProfile } from "@/types/host-connection";

function makeStatus(overrides: Partial<DesktopDaemonStatus> = {}): DesktopDaemonStatus {
  return {
    serverId: "srv_desktop",
    status: "running",
    listen: "127.0.0.1:6767",
    hostname: "desktop",
    pid: 1234,
    home: "/home",
    version: "0.0.0",
    desktopManaged: true,
    ownedByDesktop: true,
    startedAt: "2026-01-01T00:00:00.000Z",
    adminUrl: null,
    error: null,
    ...overrides,
  };
}

function makeStoredHost(): HostProfile {
  return {
    serverId: "srv_desktop",
    label: "desktop",
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections: [],
    preferredConnectionId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeStore() {
  const upsertConnectionFromListen = vi.fn<
    DaemonStartServiceDeps["store"]["upsertConnectionFromListen"]
  >(async () => makeStoredHost());
  const store: Pick<HostRuntimeStore, "getHosts" | "upsertConnectionFromListen"> = {
    getHosts: () => [],
    upsertConnectionFromListen,
  };
  return { store, upsertConnectionFromListen };
}

describe("daemon-start-service upstream AV70", () => {
  it("starts the managed daemon once while polling readiness and registers it once", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeStore();
      const starting = makeStatus({ status: "starting", serverId: "", listen: null });
      const startDesktopDaemon = vi.fn(async () => starting);
      const getDesktopDaemonStatus = vi
        .fn()
        .mockResolvedValueOnce(starting)
        .mockResolvedValueOnce(makeStatus());
      const service = new DaemonStartService({
        store: fake.store,
        startDesktopDaemon,
        getDesktopDaemonStatus,
      });

      const resultPromise = service.start();
      await vi.advanceTimersByTimeAsync(1000);
      await vi.advanceTimersByTimeAsync(1000);
      const result = await resultPromise;

      expect(result).toEqual({ ok: true });
      expect(startDesktopDaemon).toHaveBeenCalledTimes(1);
      expect(getDesktopDaemonStatus).toHaveBeenCalledTimes(2);
      expect(fake.upsertConnectionFromListen).toHaveBeenCalledTimes(1);
      expect(fake.upsertConnectionFromListen).toHaveBeenCalledWith({
        listenAddress: "127.0.0.1:6767",
        serverId: "srv_desktop",
        hostname: "desktop",
      });
      expect(service.isRunning()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not launch or register a daemon when the startup condition is disabled", async () => {
    const fake = makeStore();
    const startDesktopDaemon = vi.fn(async () => makeStatus());
    const service = new DaemonStartService({
      store: fake.store,
      startDesktopDaemon,
    });

    const result = await service.startIfEnabled({ shouldStart: false });

    expect(result).toEqual({ ok: true });
    expect(startDesktopDaemon).not.toHaveBeenCalled();
    expect(fake.upsertConnectionFromListen).not.toHaveBeenCalled();
    expect(service.isRunning()).toBe(false);
    expect(service.getLastError()).toBeNull();
  });

  it("retries a failed real start and clears the failed attempt before registering success", async () => {
    const fake = makeStore();
    const startDesktopDaemon = vi
      .fn<() => Promise<DesktopDaemonStatus>>()
      .mockRejectedValueOnce(new Error("desktop IPC disconnected"))
      .mockResolvedValueOnce(makeStatus());
    const service = new DaemonStartService({
      store: fake.store,
      startDesktopDaemon,
    });

    const first = await service.start();
    expect(first).toEqual({ ok: false, error: "desktop IPC disconnected" });
    expect(service.getLastError()).toBe("desktop IPC disconnected");
    expect(service.isRunning()).toBe(false);

    const second = await service.start();
    expect(second).toEqual({ ok: true });
    expect(startDesktopDaemon).toHaveBeenCalledTimes(2);
    expect(fake.upsertConnectionFromListen).toHaveBeenCalledTimes(1);
    expect(service.getLastError()).toBeNull();
    expect(service.isRunning()).toBe(false);
  });

  it("cleans up a stale subscriber before a delayed start settles", async () => {
    const fake = makeStore();
    let resolveStart: ((status: DesktopDaemonStatus) => void) | undefined;
    let startCallCount = 0;
    const service = new DaemonStartService({
      store: fake.store,
      startDesktopDaemon: () => {
        startCallCount += 1;
        if (startCallCount === 1) {
          return new Promise<DesktopDaemonStatus>((resolve) => {
            resolveStart = resolve;
          });
        }
        return Promise.resolve(makeStatus());
      },
    });
    const staleEvents: Array<{ running: boolean; error: string | null }> = [];
    const liveEvents: Array<{ running: boolean; error: string | null }> = [];
    const removeStaleSubscriber = service.subscribe(() => {
      staleEvents.push({ running: service.isRunning(), error: service.getLastError() });
    });

    const startPromise = service.start();
    removeStaleSubscriber();
    const removeLiveSubscriber = service.subscribe(() => {
      liveEvents.push({ running: service.isRunning(), error: service.getLastError() });
    });

    await Promise.resolve();
    const resolvePendingStart = resolveStart;
    if (!resolvePendingStart) {
      throw new Error("The injected daemon start did not receive a resolver.");
    }
    resolvePendingStart(makeStatus());
    await startPromise;

    expect(staleEvents).toEqual([{ running: true, error: null }]);
    expect(liveEvents).toEqual([{ running: false, error: null }]);
    expect(fake.upsertConnectionFromListen).toHaveBeenCalledTimes(1);

    removeLiveSubscriber();
    await service.start();
    expect(staleEvents).toEqual([{ running: true, error: null }]);
    expect(liveEvents).toEqual([{ running: false, error: null }]);
  });

  it("keeps the running count until every overlapping startup request has cleaned up", async () => {
    const fake = makeStore();
    const pendingStarts: Array<(status: DesktopDaemonStatus) => void> = [];
    const startDesktopDaemon = vi.fn(
      () =>
        new Promise<DesktopDaemonStatus>((resolve) => {
          pendingStarts.push(resolve);
        }),
    );
    const service = new DaemonStartService({
      store: fake.store,
      startDesktopDaemon,
    });
    const runningStates: boolean[] = [];
    const unsubscribe = service.subscribe(() => {
      runningStates.push(service.isRunning());
    });

    const first = service.start();
    const second = service.start();
    expect(startDesktopDaemon).toHaveBeenCalledTimes(2);
    expect(service.isRunning()).toBe(true);
    expect(runningStates).toEqual([true]);

    pendingStarts[0]?.(makeStatus());
    await first;
    expect(service.isRunning()).toBe(true);
    expect(fake.upsertConnectionFromListen).toHaveBeenCalledTimes(1);
    expect(runningStates).toEqual([true]);

    pendingStarts[1]?.(makeStatus({ serverId: "srv_desktop_2", listen: "127.0.0.1:6768" }));
    await second;
    expect(service.isRunning()).toBe(false);
    expect(fake.upsertConnectionFromListen).toHaveBeenCalledTimes(2);
    expect(runningStates).toEqual([true, false]);

    unsubscribe();
  });

  it("cleans up and reports a retryable error when registration fails", async () => {
    const fake = makeStore();
    fake.upsertConnectionFromListen
      .mockRejectedValueOnce(new Error("host registry is read-only"))
      .mockResolvedValueOnce(makeStoredHost());
    const service = new DaemonStartService({
      store: fake.store,
      startDesktopDaemon: vi
        .fn<() => Promise<DesktopDaemonStatus>>()
        .mockResolvedValue(makeStatus()),
    });
    const states: Array<{ running: boolean; error: string | null }> = [];
    const unsubscribe = service.subscribe(() => {
      states.push({ running: service.isRunning(), error: service.getLastError() });
    });

    const first = await service.start();
    expect(first).toEqual({ ok: false, error: "host registry is read-only" });
    expect(service.isRunning()).toBe(false);
    expect(service.getLastError()).toBe("host registry is read-only");
    expect(states).toEqual([
      { running: true, error: null },
      { running: true, error: "host registry is read-only" },
      { running: false, error: "host registry is read-only" },
    ]);

    const second = await service.start();
    expect(second).toEqual({ ok: true });
    expect(service.isRunning()).toBe(false);
    expect(service.getLastError()).toBeNull();
    expect(states).toEqual([
      { running: true, error: null },
      { running: true, error: "host registry is read-only" },
      { running: false, error: "host registry is read-only" },
      { running: true, error: null },
      { running: false, error: null },
    ]);

    unsubscribe();
  });

  it("converts non-Error startup failures and leaves no pending notification state", async () => {
    const fake = makeStore();
    const startDesktopDaemon = vi.fn(async () => {
      throw "desktop bridge closed";
    });
    const service = new DaemonStartService({
      store: fake.store,
      startDesktopDaemon,
    });

    const result = await service.start();

    expect(result).toEqual({ ok: false, error: "desktop bridge closed" });
    expect(startDesktopDaemon).toHaveBeenCalledTimes(1);
    expect(service.getLastError()).toBe("desktop bridge closed");
    expect(service.isRunning()).toBe(false);
    expect(fake.upsertConnectionFromListen).not.toHaveBeenCalled();
  });
});
