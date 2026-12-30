/** @vitest-environment jsdom */

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";

interface HostFixture {
  serverId: string;
  label: string;
}

interface RefreshRecord {
  serverId: string;
  requestId: number;
  apply: (agents: Map<string, Agent>) => void;
  fail: () => void;
  finish: () => void;
}

const runtime = vi.hoisted(() => {
  const hosts: HostFixture[] = [];
  const snapshots = new Map<
    string,
    { agentDirectoryStatus: string; hasEverLoadedAgentDirectory: boolean }
  >();
  const listeners = new Set<() => void>();
  const refreshRecords: RefreshRecord[] = [];
  const latestRequestByServer = new Map<string, number>();
  let version = 0;
  let nextRequestId = 0;

  const emit = () => {
    version += 1;
    for (const listener of listeners) listener();
  };

  const setStatus = (
    serverId: string,
    agentDirectoryStatus: string,
    hasEverLoadedAgentDirectory = agentDirectoryStatus === "ready" ||
      agentDirectoryStatus === "revalidating" ||
      agentDirectoryStatus === "error_after_ready",
  ) => {
    snapshots.set(serverId, { agentDirectoryStatus, hasEverLoadedAgentDirectory });
    emit();
  };

  return {
    hosts,
    refreshRecords,
    acquireCalls: [] as string[],
    releaseCalls: [] as string[],
    refreshCalls: [] as string[],
    setHosts(nextHosts: HostFixture[]) {
      hosts.splice(0, hosts.length, ...nextHosts);
      snapshots.clear();
      for (const host of nextHosts) {
        setStatus(host.serverId, "ready");
      }
    },
    setStatus,
    getSnapshot(serverId: string) {
      return snapshots.get(serverId) ?? null;
    },
    getVersion() {
      return version;
    },
    subscribeAll(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    acquireDirectoryDemand(serverId: string) {
      this.acquireCalls.push(serverId);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        this.releaseCalls.push(serverId);
      };
    },
    refreshDirectories(serverId: string) {
      this.refreshCalls.push(serverId);
      const requestId = ++nextRequestId;
      latestRequestByServer.set(serverId, requestId);
      setStatus(serverId, "revalidating");
      let resolve!: () => void;
      const promise = new Promise<void>((resolvePromise) => {
        resolve = resolvePromise;
      });
      const isCurrent = () => latestRequestByServer.get(serverId) === requestId;
      const record: RefreshRecord = {
        serverId,
        requestId,
        apply: (agents) => {
          if (!isCurrent()) return;
          useSessionStore.getState().setAgents(serverId, agents);
          setStatus(serverId, "ready");
        },
        fail: () => {
          if (isCurrent()) setStatus(serverId, "error_after_ready");
          resolve();
        },
        finish: () => {
          if (isCurrent()) setStatus(serverId, "ready");
          resolve();
        },
      };
      refreshRecords.push(record);
      return promise;
    },
    reset() {
      hosts.splice(0);
      snapshots.clear();
      listeners.clear();
      refreshRecords.splice(0);
      this.acquireCalls.splice(0);
      this.releaseCalls.splice(0);
      this.refreshCalls.splice(0);
      latestRequestByServer.clear();
      version = 0;
      nextRequestId = 0;
    },
  };
});

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => runtime,
  useHosts: () => runtime.hosts,
}));

import { useAggregatedAgents } from "./use-aggregated-agents";

const HOST_A = "host-a";
const HOST_B = "host-b";
const BASE_TIME = "2026-12-28T00:00:00.000Z";

function makeAgent(serverId: string, id: string, overrides: Partial<Agent> = {}): Agent {
  return {
    serverId,
    id,
    provider: "codex",
    status: "running",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date(BASE_TIME),
    updatedAt: new Date(BASE_TIME),
    lastUserMessageAt: null,
    lastActivityAt: new Date(BASE_TIME),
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
    title: id,
    cwd: "/repo",
    model: null,
    parentAgentId: null,
    labels: {},
    archivedAt: null,
    ...overrides,
  };
}

function seedSessions(): void {
  useSessionStore.setState({ sessions: {}, agentLastActivity: new Map() });
  useSessionStore.getState().initializeSession(HOST_A, null);
  useSessionStore.getState().initializeSession(HOST_B, null);
}

function setAgents(serverId: string, agents: Agent[]): void {
  useSessionStore.getState().setAgents(serverId, new Map(agents.map((agent) => [agent.id, agent])));
}

beforeEach(() => {
  runtime.reset();
  runtime.setHosts([
    { serverId: HOST_A, label: "Alpha" },
    { serverId: HOST_B, label: "Beta" },
  ]);
  seedSessions();
});

afterEach(() => {
  runtime.reset();
  useSessionStore.setState({ sessions: {}, agentLastActivity: new Map() });
});

function agentIds(agents: readonly { id: string }[]): string[] {
  return agents.map((agent) => agent.id);
}

describe("useAggregatedAgents", () => {
  it("aggregates directory pages from multiple hosts, labels each result, and hides archived agents by default", () => {
    setAgents(HOST_A, [
      makeAgent(HOST_A, "alpha-running", {
        turn: { phase: "open", turnId: null, startedAt: null, cancellationRequestId: null },
        lastActivityAt: new Date("2026-12-28T01:00:00.000Z"),
      }),
      makeAgent(HOST_A, "alpha-archived", {
        archivedAt: new Date("2026-12-28T02:00:00.000Z"),
      }),
    ]);
    setAgents(HOST_B, [
      makeAgent(HOST_B, "beta-idle", {
        lastActivityAt: new Date("2026-12-28T03:00:00.000Z"),
        pendingPermissions: [
          { id: "permission-1", provider: "codex", name: "shell", kind: "tool" },
        ],
        requiresAttention: true,
        attentionReason: "permission",
      }),
    ]);

    const { result } = renderHook(() => useAggregatedAgents());

    expect(
      result.current.agents.map((agent) => [agent.id, agent.serverId, agent.serverLabel]),
    ).toEqual([
      ["alpha-running", HOST_A, "Alpha"],
      ["beta-idle", HOST_B, "Beta"],
    ]);
    expect(result.current.agents[1]).toEqual(
      expect.objectContaining({ pendingPermissionCount: 1, requiresAttention: true }),
    );
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isInitialLoad).toBe(false);
    expect(result.current.isRevalidating).toBe(false);

    const { result: archivedResult } = renderHook(() =>
      useAggregatedAgents({ includeArchived: true }),
    );
    expect(agentIds(archivedResult.current.agents)).toEqual([
      "alpha-running",
      "beta-idle",
      "alpha-archived",
    ]);
  });

  it("orders running agents before idle agents, then orders each group by newest activity across pages", () => {
    setAgents(HOST_A, [
      makeAgent(HOST_A, "idle-newest", {
        status: "idle",
        lastActivityAt: new Date("2026-12-28T10:00:00.000Z"),
      }),
      makeAgent(HOST_A, "running-old", {
        turn: { phase: "open", turnId: null, startedAt: null, cancellationRequestId: null },
        lastActivityAt: new Date("2026-12-28T01:00:00.000Z"),
      }),
    ]);
    setAgents(HOST_B, [
      makeAgent(HOST_B, "running-new", {
        turn: { phase: "open", turnId: null, startedAt: null, cancellationRequestId: null },
        lastActivityAt: new Date("2026-12-28T02:00:00.000Z"),
      }),
      makeAgent(HOST_B, "idle-old", {
        status: "idle",
        lastActivityAt: new Date("2026-12-28T00:30:00.000Z"),
      }),
    ]);

    const { result } = renderHook(() => useAggregatedAgents());

    expect(agentIds(result.current.agents)).toEqual([
      "running-new",
      "running-old",
      "idle-newest",
      "idle-old",
    ]);
  });

  it("reports initial loading, preserves cached agents during revalidation, and keeps an error retryable", async () => {
    runtime.setStatus(HOST_A, "initial_loading", false);
    runtime.setStatus(HOST_B, "initial_loading", false);
    const { result } = renderHook(() => useAggregatedAgents());

    expect(result.current).toEqual(
      expect.objectContaining({
        agents: [],
        isLoading: true,
        isInitialLoad: true,
        isRevalidating: false,
      }),
    );

    act(() => {
      setAgents(HOST_A, [makeAgent(HOST_A, "cached-agent")]);
      runtime.setStatus(HOST_A, "ready");
    });
    await waitFor(() => expect(agentIds(result.current.agents)).toEqual(["cached-agent"]));
    expect(result.current.isLoading).toBe(true);
    expect(result.current.isInitialLoad).toBe(false);
    expect(result.current.isRevalidating).toBe(true);

    act(() => {
      runtime.setStatus(HOST_B, "error_before_first_success", false);
      runtime.setStatus(HOST_A, "ready");
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(agentIds(result.current.agents)).toEqual(["cached-agent"]);

    act(() => {
      result.current.refreshAll();
    });
    expect(runtime.refreshCalls).toEqual([HOST_A, HOST_B]);
    expect(result.current.isLoading).toBe(true);
    expect(result.current.isRevalidating).toBe(true);

    await act(async () => {
      for (const record of runtime.refreshRecords) record.fail();
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(agentIds(result.current.agents)).toEqual(["cached-agent"]);

    act(() => {
      result.current.refreshAll();
    });
    expect(runtime.refreshCalls).toEqual([HOST_A, HOST_B, HOST_A, HOST_B]);
    expect(result.current.isLoading).toBe(true);
    expect(result.current.isRevalidating).toBe(true);

    await act(async () => {
      for (const record of runtime.refreshRecords.slice(2)) record.finish();
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(agentIds(result.current.agents)).toEqual(["cached-agent"]);
  });

  it("discards a stale page completion and keeps the newest host page in the aggregated result", async () => {
    runtime.setStatus(HOST_A, "ready");
    runtime.setStatus(HOST_B, "ready");
    const { result } = renderHook(() => useAggregatedAgents());

    act(() => {
      result.current.refreshAll();
      result.current.refreshAll();
    });
    expect(runtime.refreshRecords.map((record) => record.requestId)).toEqual([1, 2, 3, 4]);

    const firstHostRequests = runtime.refreshRecords.filter((record) => record.serverId === HOST_A);
    const secondHostRequest = firstHostRequests[1];
    const firstHostRequest = firstHostRequests[0];
    if (!firstHostRequest || !secondHostRequest) throw new Error("Expected two host refreshes");

    act(() => {
      secondHostRequest.apply(new Map([["newest", makeAgent(HOST_A, "newest")]]));
      firstHostRequest.apply(new Map([["stale", makeAgent(HOST_A, "stale")]]));
    });

    await waitFor(() => expect(agentIds(result.current.agents)).toEqual(["newest"]));
    expect(agentIds(result.current.agents)).not.toContain("stale");
  });

  it("releases every host directory demand when the hook is unmounted", () => {
    const { unmount } = renderHook(() => useAggregatedAgents());

    expect(runtime.acquireCalls).toEqual([HOST_A, HOST_B]);
    unmount();
    expect(runtime.releaseCalls).toEqual([HOST_A, HOST_B]);
  });

  it("does not acquire or refresh directory demand when demand is disabled", () => {
    const { result, unmount } = renderHook(() => useAggregatedAgents({ demand: false }));

    expect(runtime.acquireCalls).toEqual([]);
    act(() => {
      result.current.refreshAll();
    });
    expect(runtime.refreshCalls).toEqual([]);
    unmount();
    expect(runtime.releaseCalls).toEqual([]);
  });
});
