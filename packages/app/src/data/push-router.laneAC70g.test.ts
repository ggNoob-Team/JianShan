import type { OwnedSubscription, SubscriptionObserver } from "@getpaseo/client";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { MutableDaemonConfig, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { buildTerminalsQueryKey } from "@/screens/workspace/terminals/state";
import { daemonConfigQueryKey } from "@/data/daemon-config";
import { daemonPairingOfferQueryKey } from "@/data/daemon-pairing";
import {
  applyProvidersSnapshotUpdate,
  mountServerDataPushRouter,
  workspaceTerminalsPushRoute,
} from "@/data/push-router";
import type { ProviderSnapshotCache } from "@/data/provider-snapshot-cache";

type ProvidersSnapshotUpdateMessage = Extract<
  SessionOutboundMessage,
  { type: "providers_snapshot_update" }
>;
type StatusMessage = Extract<SessionOutboundMessage, { type: "status" }>;
type TerminalsChangedMessage = Extract<SessionOutboundMessage, { type: "terminals_changed" }>;
type RouterMessage = ProvidersSnapshotUpdateMessage | StatusMessage | TerminalsChangedMessage;
type RouterMessageType = RouterMessage["type"];
type RouterHandler = (message: RouterMessage) => void;
type RouterClient = Parameters<typeof mountServerDataPushRouter>[0]["client"];

const daemonConfig: MutableDaemonConfig = {
  relay: { enabled: false },
  mcp: { injectIntoAgents: true },
  browserTools: { enabled: false },
  providers: {},
  metadataGeneration: { providers: [] },
  autoArchiveAfterMerge: false,
  enableTerminalAgentHooks: false,
  appendSystemPrompt: "",
};

function createSubscription<T extends { subscriptionId: string }>(
  snapshot: T,
  types: RouterMessageType[],
  onMessage: (message: RouterMessage) => void,
  onRelease: () => void,
  handlers: Record<RouterMessageType, RouterHandler[]>,
): OwnedSubscription<T> {
  const observers = new Set<SubscriptionObserver<T>>();
  let active = true;
  const cleanups = types.map((type) => {
    const handler: RouterHandler = (message) => {
      if (message.type !== type) return;
      onMessage(message);
      for (const observer of observers) {
        observer.update(message);
      }
    };
    handlers[type].push(handler);
    return () => {
      handlers[type] = handlers[type].filter((candidate) => candidate !== handler);
    };
  });
  return {
    subscriptionId: snapshot.subscriptionId,
    ready: Promise.resolve(snapshot),
    subscribe: (observer) => {
      observers.add(observer);
      observer.snapshot(snapshot);
      return () => observers.delete(observer);
    },
    release: async () => {
      if (!active) return;
      active = false;
      cleanups.forEach((cleanup) => cleanup());
      observers.clear();
      onRelease();
    },
  };
}

function createFakeClient(): {
  client: RouterClient;
  emit: (message: RouterMessage) => void;
  failTerminalSubscription: () => void;
  terminalSubscribeCalls: Array<{ cwd: string; workspaceId?: string }>;
  terminalReleaseCalls: Array<{ cwd: string; workspaceId?: string }>;
  eventReleaseCount: () => number;
} {
  const handlers: Record<RouterMessageType, RouterHandler[]> = {
    providers_snapshot_update: [],
    status: [],
    terminals_changed: [],
  };
  const terminalSubscribeCalls: Array<{ cwd: string; workspaceId?: string }> = [];
  const terminalReleaseCalls: Array<{ cwd: string; workspaceId?: string }> = [];
  let terminalError: ((error: unknown) => void) | undefined;
  let eventReleases = 0;

  const observeEvents = () =>
    createSubscription(
      { subscriptionId: "events", requestId: "events", events: [] },
      ["status", "providers_snapshot_update"],
      () => {},
      () => {
        eventReleases += 1;
      },
      handlers,
    );

  const client: RouterClient = {
    getProvidersSnapshot: async () => {
      throw new Error("Unexpected provider snapshot pull");
    },
    observeEvents,
    observeDiff: () => {
      const snapshot: import("@getpaseo/client").DiffState = {
        phase: "loading",
        revision: 0,
        entries: [],
      };
      return createSubscription(
        { subscriptionId: "unused-diff", ...snapshot },
        [],
        () => {},
        () => {},
        handlers,
      );
    },
    observeTerminals: (input) => {
      const { signal: _signal, ...inputRoute } = input;
      const route = {
        cwd: inputRoute.cwd ?? "/unknown",
        ...(inputRoute.workspaceId ? { workspaceId: inputRoute.workspaceId } : {}),
      };
      terminalSubscribeCalls.push(route);
      const snapshot = {
        ...route,
        subscriptionId: `terminal-${terminalSubscribeCalls.length}`,
        requestId: "seed",
        terminals: [],
      };
      return createSubscription(
        snapshot,
        ["terminals_changed"],
        () => {},
        () => terminalReleaseCalls.push(route),
        handlers,
      );
    },
  };

  const originalObserveTerminals = client.observeTerminals;
  client.observeTerminals = (input) => {
    const subscription = originalObserveTerminals(input);
    const originalSubscribe = subscription.subscribe;
    subscription.subscribe = (observer) => {
      terminalError = observer.error;
      return originalSubscribe(observer);
    };
    return subscription;
  };

  return {
    client,
    emit: (message) => {
      for (const handler of handlers[message.type]) handler(message);
    },
    failTerminalSubscription: () => {
      if (!terminalError) throw new Error("No terminal subscription observer");
      terminalError(new Error("offline terminal stream"));
    },
    terminalSubscribeCalls,
    terminalReleaseCalls,
    eventReleaseCount: () => eventReleases,
  };
}

function providerUpdate(generatedAt: string): ProvidersSnapshotUpdateMessage {
  return {
    type: "providers_snapshot_update",
    payload: {
      entries: [{ provider: "codex", status: "ready", enabled: true, models: [] }],
      generatedAt,
    },
  };
}

describe("push router offline recovery", () => {
  it("routes only the current workspace terminal stream and releases old and current subscriptions", () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "server-1";
    const cwd = "/repo";
    const queryKey = buildTerminalsQueryKey(serverId, cwd, "workspace-a");
    queryClient.setQueryData(queryKey, { cwd, terminals: [], requestId: "seed" });

    const options = (workspaceId: string) => ({
      queryKey: buildTerminalsQueryKey(serverId, cwd, workspaceId),
      queryFn: async () => ({}),
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
      meta: workspaceTerminalsPushRoute({ enabled: true, serverId, cwd, workspaceId }),
    });
    const observer = new QueryObserver(queryClient, options("workspace-a"));
    const unsubscribe = observer.subscribe(() => undefined);
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });

    expect(fake.terminalSubscribeCalls).toEqual([{ cwd, workspaceId: "workspace-a" }]);

    fake.emit({
      type: "terminals_changed",
      payload: {
        cwd,
        terminals: [
          { id: "a-main", name: "A", workspaceId: "workspace-a" },
          { id: "b-main", name: "B", workspaceId: "workspace-b" },
        ],
      },
    });
    expect(queryClient.getQueryData(queryKey)).toEqual({
      cwd,
      terminals: [{ id: "a-main", name: "A", workspaceId: "workspace-a" }],
      requestId: "seed",
    });

    const workspaceBKey = buildTerminalsQueryKey(serverId, cwd, "workspace-b");
    queryClient.setQueryData(workspaceBKey, { cwd, terminals: [], requestId: "seed-b" });
    observer.setOptions(options("workspace-b"));
    expect(fake.terminalSubscribeCalls).toEqual([
      { cwd, workspaceId: "workspace-a" },
      { cwd, workspaceId: "workspace-b" },
    ]);
    expect(fake.terminalReleaseCalls).toEqual([{ cwd, workspaceId: "workspace-a" }]);

    fake.emit({
      type: "terminals_changed",
      payload: {
        cwd,
        terminals: [{ id: "a-late", name: "late", workspaceId: "workspace-a" }],
      },
    });
    expect(queryClient.getQueryData(workspaceBKey)).toEqual({
      cwd,
      terminals: [],
      requestId: "seed-b",
    });

    fake.emit({
      type: "terminals_changed",
      payload: {
        cwd,
        terminals: [{ id: "b-current", name: "current", workspaceId: "workspace-b" }],
      },
    });
    expect(queryClient.getQueryData(workspaceBKey)).toEqual({
      cwd,
      terminals: [{ id: "b-current", name: "current", workspaceId: "workspace-b" }],
      requestId: "seed-b",
    });

    unsubscribe();
    expect(fake.terminalReleaseCalls).toEqual([
      { cwd, workspaceId: "workspace-a" },
      { cwd, workspaceId: "workspace-b" },
    ]);
    unmount();
    expect(fake.eventReleaseCount()).toBe(1);
  });

  it("ignores non-config status payloads, invalid route metadata, and events after detachment", () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "server-1";
    const configKey = daemonConfigQueryKey(serverId);
    const pairingKey = daemonPairingOfferQueryKey(serverId);
    const originalConfig = { ...daemonConfig, appendSystemPrompt: "before" };
    queryClient.setQueryData(configKey, originalConfig);
    queryClient.setQueryData(pairingKey, { relayEnabled: false, url: "before" });

    const invalidObserver = new QueryObserver(queryClient, {
      queryKey: ["checkoutDiff", serverId, "/repo", "invalid"],
      queryFn: async () => ({}),
      enabled: true,
      meta: {
        serverData: {
          domain: "checkoutDiff",
          enabled: true,
          serverId,
          subscriptionId: "invalid-route",
          cwd: "/repo",
          compare: { mode: "not-a-compare-mode" },
        },
      },
    });
    const unsubscribeInvalidObserver = invalidObserver.subscribe(() => undefined);
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });

    expect(fake.terminalSubscribeCalls).toEqual([]);
    fake.emit({
      type: "status",
      payload: { status: "plugin_catalog_changed", pluginId: "plugin-1" },
    });
    expect(queryClient.getQueryData(configKey)).toEqual(originalConfig);
    expect(queryClient.getQueryState(pairingKey)?.isInvalidated).toBe(false);

    unmount();
    fake.emit({
      type: "status",
      payload: {
        status: "daemon_config_changed",
        config: { ...daemonConfig, appendSystemPrompt: "after" },
      },
    });
    expect(queryClient.getQueryData(configKey)).toEqual(originalConfig);
    expect(queryClient.getQueryState(pairingKey)?.isInvalidated).toBe(false);

    unsubscribeInvalidObserver();
  });

  it("keeps the old provider snapshot after a cache failure and applies the recovered push", async () => {
    const queryClient = new QueryClient();
    const serverId = "server-1";
    const queryKey = ["providersSnapshot", serverId, "home"] as const;
    const oldSnapshot = {
      entries: [{ provider: "codex", status: "ready" as const, enabled: true, models: [] }],
      generatedAt: "2026-10-01T00:00:00.000Z",
      requestId: "old",
    };
    queryClient.setQueryData(queryKey, oldSnapshot);
    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn: async () => oldSnapshot,
      enabled: true,
      staleTime: Infinity,
      gcTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => undefined);

    let materializeCalls = 0;
    const cache: ProviderSnapshotCache = {
      read: async () => null,
      readHash: async () => null,
      knownHashes: async () => [],
      materialize: async (_cacheServerId, snapshot) => {
        materializeCalls += 1;
        if (materializeCalls === 1) throw new Error("offline cache unavailable");
        return snapshot;
      },
      write: async () => {},
    };
    const client = {
      getProvidersSnapshot: async () => {
        throw new Error("provider pull must not run for a pushed snapshot");
      },
    };
    const message = providerUpdate("2026-10-02T00:00:00.000Z");

    await expect(
      applyProvidersSnapshotUpdate({ client, queryClient, serverId, message, cache }),
    ).rejects.toThrow("offline cache unavailable");
    expect(queryClient.getQueryData(queryKey)).toEqual(oldSnapshot);

    await applyProvidersSnapshotUpdate({ client, queryClient, serverId, message, cache });
    expect(queryClient.getQueryData(queryKey)).toEqual({
      entries: [{ provider: "codex", status: "ready", enabled: true, models: [] }],
      generatedAt: "2026-10-02T00:00:00.000Z",
      requestId: "providers_snapshot_update",
    });
    expect(materializeCalls).toBe(2);
    unsubscribe();
  });

  it("recovers a failed terminal stream after a local subscription error", () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "server-1";
    const cwd = "/repo";
    const workspaceId = "workspace-a";
    const queryKey = buildTerminalsQueryKey(serverId, cwd, workspaceId);
    queryClient.setQueryData(queryKey, { cwd, terminals: [], requestId: "seed" });
    const options = () => ({
      queryKey,
      queryFn: async () => ({}),
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
      meta: workspaceTerminalsPushRoute({ enabled: true, serverId, cwd, workspaceId }),
    });
    const observer = new QueryObserver(queryClient, options());
    const unsubscribe = observer.subscribe(() => undefined);
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });

    fake.failTerminalSubscription();
    observer.setOptions(options());
    expect(fake.terminalSubscribeCalls).toEqual([
      { cwd, workspaceId },
      { cwd, workspaceId },
    ]);

    fake.emit({
      type: "terminals_changed",
      payload: {
        cwd,
        terminals: [{ id: "recovered", name: "Recovered", workspaceId }],
      },
    });
    expect(queryClient.getQueryData(queryKey)).toEqual({
      cwd,
      terminals: [{ id: "recovered", name: "Recovered", workspaceId }],
      requestId: "seed",
    });

    unsubscribe();
    unmount();
    expect(fake.terminalReleaseCalls).toEqual([{ cwd, workspaceId }]);
  });
});
