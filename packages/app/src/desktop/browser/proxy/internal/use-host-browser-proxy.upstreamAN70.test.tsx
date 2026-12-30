// @vitest-environment jsdom

import type { DesktopBrowserProxyStatusSnapshot } from "@/desktop/host";
import type { HostBrowserRouting } from "./classify";
import { act, cleanup, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
}

interface EnsureInput {
  serverId: string;
  target: string;
  profileSlug?: string;
  forceReconnect?: boolean;
}

interface Harness {
  hosts: Array<{ serverId: string; label: string }>;
  routes: Map<string, HostBrowserRouting>;
  statuses: Map<string, DesktopBrowserProxyStatusSnapshot>;
  routingListeners: Map<string, Set<() => void>>;
  statusListeners: Map<string, Set<() => void>>;
  ensures: Array<{
    input: EnsureInput;
    deferred: Deferred<DesktopBrowserProxyStatusSnapshot | null>;
  }>;
  installCalls: number;
  getStatusUnsubscribeCalls: number;
  getRoutingUnsubscribeCalls: number;
  setRoute(serverId: string, route: HostBrowserRouting): void;
  enqueueEnsure(): Deferred<DesktopBrowserProxyStatusSnapshot | null>;
  notifyStatus(serverId: string, status: DesktopBrowserProxyStatusSnapshot): void;
}

const remoteServerA = "remote-a";
const remoteServerB = "remote-b";
const supportedRouteA: HostBrowserRouting = {
  kind: "remote",
  support: "supported",
  target: "tcp://10.0.0.5:6767",
};
const supportedRouteB: HostBrowserRouting = {
  kind: "remote",
  support: "supported",
  target: "tcp://10.0.0.6:6767",
};
const connectingRoute: HostBrowserRouting = { kind: "remote", support: "host_connecting" };

function createDeferred<T>(): Deferred<T> {
  let resolvePromise: ((value: T) => void) | undefined;
  let rejectPromise: ((error: Error) => void) | undefined;
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return {
    promise,
    resolve(value) {
      resolvePromise?.(value);
    },
    reject(error) {
      rejectPromise?.(error);
    },
  };
}

function readyStatus(serverId: string, partition: string): DesktopBrowserProxyStatusSnapshot {
  return {
    serverId,
    profilePartitions: { default: partition },
    status: "ready",
    error: null,
    socksPort: 41234,
  };
}

function errorStatus(serverId: string, message: string): DesktopBrowserProxyStatusSnapshot {
  return {
    serverId,
    profilePartitions: {},
    status: "error",
    error: message,
    socksPort: null,
  };
}

function createHarness(): Harness {
  const harness: Harness = {
    hosts: [
      { serverId: remoteServerA, label: "alpha" },
      { serverId: remoteServerB, label: "beta" },
    ],
    routes: new Map([
      [remoteServerA, supportedRouteA],
      [remoteServerB, supportedRouteB],
    ]),
    statuses: new Map<string, DesktopBrowserProxyStatusSnapshot>(),
    routingListeners: new Map<string, Set<() => void>>(),
    statusListeners: new Map<string, Set<() => void>>(),
    ensures: [],
    installCalls: 0,
    getStatusUnsubscribeCalls: 0,
    getRoutingUnsubscribeCalls: 0,
    setRoute(serverId, route) {
      harness.routes.set(serverId, route);
      for (const listener of harness.routingListeners.get(serverId) ?? []) listener();
    },
    enqueueEnsure() {
      const deferred = createDeferred<DesktopBrowserProxyStatusSnapshot | null>();
      return deferred;
    },
    notifyStatus(serverId, status) {
      harness.statuses.set(serverId, status);
      for (const listener of harness.statusListeners.get(serverId) ?? []) listener();
    },
  };
  return harness;
}

function installMocks(harness: Harness) {
  vi.doMock("@/constants/platform", () => ({ getIsElectron: () => true }));
  vi.doMock("@/desktop/host", () => ({}));
  vi.doMock("@/desktop/browser/profiles", () => ({
    getBrowserProfilePartition: (profileSlug: string) => `persist:local-${profileSlug}`,
  }));
  vi.doMock("@/desktop/browser/store", () => ({
    resolveBrowserRoutingMode: (input: { routingMode?: "host" | "local" }, isRemoteHost: boolean) =>
      input.routingMode ?? (isRemoteHost ? "host" : "local"),
  }));
  vi.doMock("@/runtime/host-runtime", () => ({
    useHosts: () => harness.hosts,
  }));
  vi.doMock("@/types/host-connection", () => ({
    normalizeHostLabel: (label: string | undefined, fallback: string) => label ?? fallback,
  }));
  vi.doMock("./bridge", () => ({
    installBrowserProxyRendererBridge: () => {
      harness.installCalls += 1;
    },
    getHostBrowserRoutingSnapshot: (serverId: string) =>
      harness.routes.get(serverId) ?? connectingRoute,
    subscribeHostBrowserRouting: (serverId: string, listener: () => void) => {
      const listeners = harness.routingListeners.get(serverId) ?? new Set<() => void>();
      listeners.add(listener);
      harness.routingListeners.set(serverId, listeners);
      return () => {
        harness.getRoutingUnsubscribeCalls += 1;
        listeners.delete(listener);
      };
    },
    getCachedBrowserProxyStatus: (serverId: string) => harness.statuses.get(serverId) ?? null,
    subscribeBrowserProxyStatus: (serverId: string, listener: () => void) => {
      const listeners = harness.statusListeners.get(serverId) ?? new Set<() => void>();
      listeners.add(listener);
      harness.statusListeners.set(serverId, listeners);
      return () => {
        harness.getStatusUnsubscribeCalls += 1;
        listeners.delete(listener);
      };
    },
    ensureHostBrowserProxy: (input: EnsureInput) => {
      const deferred = harness.enqueueEnsure();
      harness.ensures.push({ input, deferred });
      return deferred.promise.then((status) => {
        if (status) harness.notifyStatus(input.serverId, status);
        return status;
      });
    },
  }));
}

beforeEach(() => {
  cleanup();
  vi.resetModules();
  vi.clearAllMocks();
});

describe("useHostBrowserProxy lifecycle", () => {
  it("transitions from connecting to ready and cleans both external subscriptions on unmount", async () => {
    const harness = createHarness();
    harness.setRoute(remoteServerA, connectingRoute);
    installMocks(harness);
    const { useHostBrowserProxy } = await import("./use-host-browser-proxy");

    const rendered = renderHook(() =>
      useHostBrowserProxy({ serverId: remoteServerA, profileSlug: "default" }),
    );
    expect(rendered.result.current).toEqual({
      kind: "connecting",
      isRemoteHost: true,
      effectiveRoutingMode: "host",
      hostLabel: "alpha",
      isReconnecting: false,
    });
    expect(harness.ensures).toHaveLength(0);

    act(() => harness.setRoute(remoteServerA, supportedRouteA));
    expect(harness.ensures).toHaveLength(1);
    expect(rendered.result.current.kind).toBe("connecting");

    await act(async () => {
      harness.ensures[0]!.deferred.resolve(readyStatus(remoteServerA, "persist:host-alpha"));
      await harness.ensures[0]!.deferred.promise;
    });
    expect(rendered.result.current).toEqual({
      kind: "ready",
      partition: "persist:host-alpha",
      isRemoteHost: true,
      effectiveRoutingMode: "host",
      hostLabel: "alpha",
      proxyStatus: "ready",
    });
    expect(harness.installCalls).toBe(1);

    rendered.unmount();
    expect(harness.getRoutingUnsubscribeCalls).toBe(1);
    expect(harness.getStatusUnsubscribeCalls).toBe(1);
  });

  it("switches hosts, retries with forceReconnect, and ignores a stale generation", async () => {
    const harness = createHarness();
    installMocks(harness);
    const { useHostBrowserProxy } = await import("./use-host-browser-proxy");

    const rendered = renderHook(
      ({ serverId }: { serverId: string }) =>
        useHostBrowserProxy({ serverId, profileSlug: "default" }),
      { initialProps: { serverId: remoteServerA } },
    );
    expect(harness.ensures).toHaveLength(1);
    expect(harness.ensures[0]?.input).toEqual({
      serverId: remoteServerA,
      target: supportedRouteA.target,
      profileSlug: "default",
      forceReconnect: false,
    });

    act(() => rendered.rerender({ serverId: remoteServerB }));
    expect(harness.ensures).toHaveLength(2);
    expect(harness.ensures[1]?.input).toEqual({
      serverId: remoteServerB,
      target: supportedRouteB.target,
      profileSlug: "default",
      forceReconnect: false,
    });

    await act(async () => {
      harness.ensures[0]!.deferred.resolve(errorStatus(remoteServerA, "old generation failed"));
      await harness.ensures[0]!.deferred.promise;
    });
    expect(rendered.result.current.kind).toBe("connecting");

    await act(async () => {
      harness.ensures[1]!.deferred.resolve(errorStatus(remoteServerB, "proxy unavailable"));
      await harness.ensures[1]!.deferred.promise;
    });
    expect(rendered.result.current).toMatchObject({
      kind: "proxy_error",
      hostLabel: "beta",
      message: "proxy unavailable",
    });

    expect(rendered.result.current.kind).toBe("proxy_error");
    act(() => {
      if (rendered.result.current.kind !== "proxy_error") {
        throw new Error("Expected a retryable proxy error");
      }
      rendered.result.current.retry();
    });
    expect(harness.ensures).toHaveLength(3);
    expect(harness.ensures[2]?.input).toEqual({
      serverId: remoteServerB,
      target: supportedRouteB.target,
      profileSlug: "default",
      forceReconnect: true,
    });

    await act(async () => {
      harness.ensures[2]!.deferred.resolve(readyStatus(remoteServerB, "persist:host-beta"));
      await harness.ensures[2]!.deferred.promise;
    });
    expect(rendered.result.current).toEqual({
      kind: "ready",
      partition: "persist:host-beta",
      isRemoteHost: true,
      effectiveRoutingMode: "host",
      hostLabel: "beta",
      proxyStatus: "ready",
    });

    rendered.unmount();
    expect(harness.getRoutingUnsubscribeCalls).toBe(2);
    expect(harness.getStatusUnsubscribeCalls).toBe(2);
  });
});
