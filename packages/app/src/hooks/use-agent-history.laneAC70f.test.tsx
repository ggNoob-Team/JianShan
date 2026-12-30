/** @vitest-environment jsdom */

import type {
  DaemonClient,
  FetchAgentHistoryEntry,
  FetchAgentHistoryOptions,
} from "@getpaseo/client/internal/daemon-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "@/stores/session-store";
import { useAgentHistory } from "./use-agent-history";
import type { AgentHistoryClient } from "./use-agent-history";

const runtimeHarness = vi.hoisted(() => ({
  hosts: [] as Array<{ serverId: string; label: string }>,
  clients: new Map<string, AgentHistoryClient>(),
  snapshots: new Map<string, { connectionStatus: string }>(),
  connectionStatuses: new Map<string, "idle" | "connecting" | "online" | "offline" | "error">(),
  version: 0,
  listeners: new Set<() => void>(),
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getVersion: () => runtimeHarness.version,
    getSnapshot: (serverId: string) => runtimeHarness.snapshots.get(serverId) ?? null,
    getClient: (serverId: string) => runtimeHarness.clients.get(serverId) ?? null,
    subscribeAll: (listener: () => void) => {
      runtimeHarness.listeners.add(listener);
      return () => runtimeHarness.listeners.delete(listener);
    },
  }),
  isHostRuntimeConnected: (snapshot: { connectionStatus: string } | null) =>
    snapshot?.connectionStatus === "connected",
  useHosts: () => runtimeHarness.hosts,
  useHostRuntimeConnectionStatuses: (serverIds: readonly string[]) => {
    const statuses = new Map<string, "idle" | "connecting" | "online" | "offline" | "error">();
    for (const serverId of serverIds) {
      statuses.set(serverId, runtimeHarness.connectionStatuses.get(serverId) ?? "offline");
    }
    return statuses;
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

type FetchAgentHistory = DaemonClient["fetchAgentHistory"];
type FetchAgentHistoryResult = Awaited<ReturnType<FetchAgentHistory>>;
type OfflineResponse = FetchAgentHistoryResult | Promise<FetchAgentHistoryResult> | Error;

interface OfflineHistoryClient extends AgentHistoryClient {
  calls: FetchAgentHistoryOptions[];
}

function createOfflineClient(responses: OfflineResponse[]): OfflineHistoryClient {
  const calls: FetchAgentHistoryOptions[] = [];
  let index = 0;
  return {
    calls,
    fetchAgentHistory: async (options) => {
      calls.push(options ?? {});
      const response = responses[index];
      index += 1;
      if (response instanceof Error) {
        throw response;
      }
      if (!response) {
        throw new Error("No offline history response configured");
      }
      return response;
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function historyPayload(input: {
  entries: FetchAgentHistoryEntry[];
  hasMore?: boolean;
  nextCursor?: string | null;
}): FetchAgentHistoryResult {
  return {
    requestId: "offline-history-request",
    entries: input.entries,
    pageInfo: {
      nextCursor: input.nextCursor ?? null,
      prevCursor: null,
      hasMore: input.hasMore ?? false,
    },
  };
}

function historyEntry(input: {
  id: string;
  cwd: string;
  updatedAt: string;
  title: string;
}): FetchAgentHistoryEntry {
  return {
    agent: {
      id: input.id,
      provider: "codex",
      status: "closed",
      createdAt: input.updatedAt,
      updatedAt: input.updatedAt,
      lastUserMessageAt: null,
      lastError: undefined,
      runtimeInfo: {
        provider: "codex",
        sessionId: null,
      },
      capabilities: {
        supportsStreaming: true,
        supportsSessionPersistence: true,
        supportsDynamicModes: true,
        supportsMcpServers: true,
        supportsReasoningStream: true,
        supportsToolInvocations: true,
      },
      currentModeId: null,
      availableModes: [],
      pendingPermissions: [],
      persistence: null,
      title: input.title,
      cwd: input.cwd,
      model: null,
      thinkingOptionId: null,
      requiresAttention: false,
      attentionReason: null,
      attentionTimestamp: null,
      archivedAt: null,
      labels: {},
    },
    project: {
      projectKey: input.cwd,
      projectName: "offline workspace",
      checkout: {
        cwd: input.cwd,
        isGit: false,
        currentBranch: null,
        remoteUrl: null,
        worktreeRoot: null,
        isPaseoOwnedWorktree: false,
        mainRepoRoot: null,
      },
    },
  };
}

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 60_000 },
      mutations: { retry: false },
    },
  });
}

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client: queryClient }, children);
  };
}

function setHosts(
  hosts: Array<{ serverId: string; label: string }>,
  clients: Map<string, AgentHistoryClient>,
): void {
  runtimeHarness.hosts = hosts;
  runtimeHarness.clients = clients;
  runtimeHarness.snapshots = new Map(
    hosts.map((host) => [host.serverId, { connectionStatus: "online" }]),
  );
  runtimeHarness.connectionStatuses = new Map(hosts.map((host) => [host.serverId, "online"]));
  runtimeHarness.version += 1;
  for (const listener of runtimeHarness.listeners) listener();
}

describe("useAgentHistory AC70f behavioral flows", () => {
  beforeEach(() => {
    runtimeHarness.hosts = [];
    runtimeHarness.clients.clear();
    runtimeHarness.snapshots.clear();
    runtimeHarness.connectionStatuses.clear();
    runtimeHarness.version = 0;
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  });

  afterEach(() => {
    cleanup();
    runtimeHarness.hosts = [];
    runtimeHarness.clients.clear();
    runtimeHarness.snapshots.clear();
    runtimeHarness.connectionStatuses.clear();
    runtimeHarness.listeners.clear();
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  });

  it("loads pages from every connected host, keeps recency order, and restores the cached pages", async () => {
    const serverA = createOfflineClient([
      historyPayload({
        entries: [
          historyEntry({
            id: "a-newest",
            cwd: "/repo/a",
            updatedAt: "2026-04-03T10:00:00.000Z",
            title: "Newest on A",
          }),
        ],
        hasMore: true,
        nextCursor: "a-page-2",
      }),
      historyPayload({
        entries: [
          historyEntry({
            id: "a-oldest",
            cwd: "/repo/a",
            updatedAt: "2026-04-01T10:00:00.000Z",
            title: "Oldest on A",
          }),
        ],
      }),
    ]);
    const serverB = createOfflineClient([
      historyPayload({
        entries: [
          historyEntry({
            id: "b-middle",
            cwd: "/repo/b",
            updatedAt: "2026-04-02T10:00:00.000Z",
            title: "Middle on B",
          }),
        ],
      }),
    ]);
    setHosts(
      [
        { serverId: "server-a", label: "MacBook" },
        { serverId: "server-b", label: "Linux box" },
      ],
      new Map([
        ["server-a", serverA],
        ["server-b", serverB],
      ]),
    );
    const queryClient = createQueryClient();
    const wrapper = createWrapper(queryClient);

    const first = renderHook(() => useAgentHistoryForTest(), { wrapper });
    await waitFor(() => expect(first.result.current.isInitialLoad).toBe(false));
    expect(first.result.current.agents.map((agent) => `${agent.serverLabel}:${agent.id}`)).toEqual([
      "MacBook:a-newest",
      "Linux box:b-middle",
    ]);
    expect(first.result.current.hasMore).toBe(true);
    expect(serverA.calls).toHaveLength(1);
    expect(serverB.calls).toHaveLength(1);

    act(() => {
      first.result.current.loadMore();
    });
    await waitFor(() =>
      expect(agentIds(first.result.current.agents)).toEqual(["a-newest", "b-middle", "a-oldest"]),
    );
    expect(first.result.current.hasMore).toBe(false);
    expect(serverA.calls[1]?.page).toEqual({ limit: 200, cursor: "a-page-2" });
    expect(serverB.calls).toHaveLength(1);

    first.unmount();
    const restored = renderHook(() => useAgentHistoryForTest(), { wrapper });
    await waitFor(() =>
      expect(agentIds(restored.result.current.agents)).toEqual([
        "a-newest",
        "b-middle",
        "a-oldest",
      ]),
    );
    expect(serverA.calls).toHaveLength(2);
    expect(serverB.calls).toHaveLength(1);
    expect(restored.result.current.isError).toBe(false);
  });

  it("discards a slower result from the previous selected host", async () => {
    const oldHost = deferred<FetchAgentHistoryResult>();
    const serverA = createOfflineClient([oldHost.promise]);
    const serverB = createOfflineClient([
      historyPayload({
        entries: [
          historyEntry({
            id: "current-agent",
            cwd: "/repo/current",
            updatedAt: "2026-04-04T10:00:00.000Z",
            title: "Current host result",
          }),
        ],
      }),
    ]);
    setHosts(
      [
        { serverId: "server-a", label: "Old host" },
        { serverId: "server-b", label: "Current host" },
      ],
      new Map([
        ["server-a", serverA],
        ["server-b", serverB],
      ]),
    );
    const queryClient = createQueryClient();
    const { result, rerender } = renderHook(
      ({ serverId }: { serverId: string }) => useAgentHistoryForTest(serverId),
      { initialProps: { serverId: "server-a" }, wrapper: createWrapper(queryClient) },
    );

    await waitFor(() => expect(serverA.calls).toHaveLength(1));
    rerender({ serverId: "server-b" });
    await waitFor(() => expect(agentIds(result.current.agents)).toEqual(["current-agent"]));

    await act(async () => {
      oldHost.resolve(
        historyPayload({
          entries: [
            historyEntry({
              id: "stale-agent",
              cwd: "/repo/stale",
              updatedAt: "2026-04-05T10:00:00.000Z",
              title: "Stale host result",
            }),
          ],
        }),
      );
      await oldHost.promise;
    });

    expect(agentIds(result.current.agents)).toEqual(["current-agent"]);
    expect(result.current.agents[0]?.serverLabel).toBe("Current host");
  });

  it("surfaces a failed load and retries successfully through refreshAll", async () => {
    const client = createOfflineClient([
      new Error("offline history failure"),
      historyPayload({
        entries: [
          historyEntry({
            id: "recovered-agent",
            cwd: "/repo/recovered",
            updatedAt: "2026-04-06T10:00:00.000Z",
            title: "Recovered history",
          }),
        ],
      }),
    ]);
    setHosts([{ serverId: "server-a", label: "MacBook" }], new Map([["server-a", client]]));
    const queryClient = createQueryClient();
    const { result } = renderHook(() => useAgentHistoryForTest(), {
      wrapper: createWrapper(queryClient),
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.agents).toEqual([]);
    expect(result.current.isInitialLoad).toBe(false);
    expect(client.calls).toHaveLength(1);

    await act(async () => {
      await result.current.refreshAll();
    });
    await waitFor(() => expect(agentIds(result.current.agents)).toEqual(["recovered-agent"]));
    expect(result.current.isError).toBe(false);
    expect(result.current.isRevalidating).toBe(false);
    expect(client.calls).toHaveLength(2);
  });

  it("releases the query observer on unmount and safely settles a late offline response", async () => {
    const pending = deferred<FetchAgentHistoryResult>();
    const client = createOfflineClient([pending.promise]);
    setHosts([{ serverId: "server-a", label: "MacBook" }], new Map([["server-a", client]]));
    const queryClient = createQueryClient();
    const wrapper = createWrapper(queryClient);
    const rendered = renderHook(() => useAgentHistoryForTest(), { wrapper });

    await waitFor(() => expect(client.calls).toHaveLength(1));
    rendered.unmount();
    expect(queryClient.getQueryCache().getAll()[0]?.getObserversCount()).toBe(0);

    await act(async () => {
      pending.resolve(
        historyPayload({
          entries: [
            historyEntry({
              id: "late-agent",
              cwd: "/repo/late",
              updatedAt: "2026-04-07T10:00:00.000Z",
              title: "Late response",
            }),
          ],
        }),
      );
      await pending.promise;
    });

    const restored = renderHook(() => useAgentHistoryForTest(), { wrapper });
    await waitFor(() => expect(agentIds(restored.result.current.agents)).toEqual(["late-agent"]));
    expect(client.calls).toHaveLength(1);
  });
});

function agentIds(agents: readonly { id: string }[]): string[] {
  return agents.map((agent) => agent.id);
}

function useAgentHistoryForTest(serverId?: string) {
  return useAgentHistory(serverId ? { serverId } : {});
}
