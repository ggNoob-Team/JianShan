import { expect, test } from "vitest";
import type { HostDirectory, HostSummary } from "@getpaseo/protocol/hosts";

import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AgentSnapshotPayload, AgentStreamMessage } from "@getpaseo/protocol/messages";
import { buildStoredAgentPayload } from "../agent-projections.js";
import { openSubscriptionObservation } from "../agent-subscriptions/internal/observation-stream.js";
import {
  createHostObservationResolver,
  createHostResolver,
  resolveHostDestination,
} from "./index.js";
import type { HostOperations, ToolHosts } from "./index.js";

function host(input: {
  registrationId: string;
  serverId: string | null;
  label: string;
  sourceKey?: string;
  remark?: string | null;
}): HostSummary {
  const sourceKey = input.sourceKey ?? input.registrationId;
  return {
    registrationId: input.registrationId,
    serverId: input.serverId,
    label: input.label,
    source: { id: `client:${sourceKey}`, key: sourceKey },
    metadata: { autoRegistered: "local" },
    enabled: true,
    status: input.serverId ? "online" : "offline",
    targetDescription: `relay://${sourceKey}`,
    lastOnlineAt: null,
    nextRetryAt: null,
    error: null,
    remark: input.remark ?? null,
  };
}

function directory(hosts: HostSummary[]): HostDirectory {
  return { self: { serverId: "srv-local", label: "Local" }, hosts };
}

function createOperations(): HostOperations {
  return {
    createAgent: async () => ({ content: [] }),
    createWorkspace: async () => ({ content: [] }),
    listWorkspaces: async () => ({ content: [] }),
    inspectWorkspace: async () => ({ content: [] }),
    updateWorkspace: async () => ({ content: [] }),
    sendPrompt: async () => ({ content: [] }),
    getStatus: async () => ({ content: [] }),
    getActivity: async () => ({ content: [] }),
    listAgents: async () => ({ content: [] }),
    inspectLocalRuntime: async () => ({ content: [] }),
    startLocalJob: async () => ({ content: [] }),
    getLocalJob: async () => ({ content: [] }),
    cancelLocalJob: async () => ({ content: [] }),
    waitLocalJob: async () => ({ content: [] }),
  };
}

test("host destination resolution prefers exact server IDs, deduplicates registrations, and reports offline ambiguity", () => {
  const office = host({
    registrationId: "office-primary",
    serverId: "srv-office",
    label: "Office",
    remark: "Design machine",
    sourceKey: "srv-office",
  });
  const duplicateOffline = host({
    registrationId: "office-secondary",
    serverId: null,
    label: "Office",
    remark: "Design machine",
    sourceKey: "srv-office",
  });
  const lab = host({ registrationId: "lab", serverId: "srv-lab", label: "Lab" });

  expect(
    resolveHostDestination({
      directory: directory([office, duplicateOffline, lab]),
      requested: " Design Machine ",
      localServerId: "srv-local",
    }),
  ).toBe("srv-office");
  expect(
    resolveHostDestination({
      directory: directory([office, lab]),
      requested: "srv-office",
      localServerId: "srv-local",
    }),
  ).toBe("srv-office");

  expect(() =>
    resolveHostDestination({
      directory: directory([
        host({ registrationId: "offline", serverId: null, label: "Offline box" }),
      ]),
      requested: "Offline box",
      localServerId: "srv-local",
    }),
  ).toThrow(/offline or has not finished connecting/);
});

test("host resolver rejects shared-device routing to the calling daemon and honors locked cwd", async () => {
  const localOperations = createOperations();
  const hosts: ToolHosts = {
    directory: async () => directory([]),
    use: async () => {
      throw new Error("unexpected remote route");
    },
  };
  const resolver = createHostResolver({
    serverId: "srv-local",
    local: localOperations,
    hosts: () => hosts,
    caller: () => null,
    callerPolicy: { assertMutableLabels() {} },
    lockedCwd: "/workspace/project",
  });

  await expect(
    resolver.use("srv-remote", async () => "unreachable", {
      registrationId: "shared-registration",
      clientName: "Alice",
    }),
  ).rejects.toThrow("restricted to its local working directory");

  const unrestricted = createHostResolver({
    serverId: "srv-local",
    local: localOperations,
    hosts: () => hosts,
    caller: () => null,
    callerPolicy: { assertMutableLabels() {} },
  });
  await expect(
    unrestricted.use("srv-local", async () => "local-result", {
      registrationId: "shared-registration",
      clientName: "Alice",
    }),
  ).rejects.toThrow("Shared device cannot target the calling daemon");
});

test("remote permission resolution survives a stale refresh and closing the watch releases both subscriptions", async ({
  onTestFinished,
}) => {
  const timestamp = "2026-01-01T00:00:00.000Z";
  const running = buildStoredAgentPayload(
    {
      id: "child",
      provider: "codex",
      cwd: "/project",
      labels: {},
      metadata: {},
      lastStatus: "running",
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    ["codex"],
    (_provider, own) => own ?? {},
  );
  const request: AgentSnapshotPayload["pendingPermissions"][number] = {
    id: "write",
    provider: "codex",
    kind: "tool",
    name: "Write",
    input: { path: "first.txt" },
  };
  const retry = { ...request, input: { path: "second.txt" } };
  const client = new DaemonClient({
    url: "ws://offline.invalid/ws",
    clientId: "watch-fixture",
    transportFactory: () => {
      throw new Error("unexpected connection");
    },
  });
  onTestFinished(async () => {
    await client.close();
  });
  const released: string[] = [];
  const listeners = new Set<(message: AgentStreamMessage) => void>();
  function emit(event: AgentStreamMessage["payload"]["event"]) {
    for (const listener of listeners)
      listener({ type: "agent_stream", payload: { agentId: "child", timestamp, event } });
  }
  client.observeTimeline = (agentIds) => {
    expect(agentIds).toEqual(["child"]);
    return {
      subscriptionId: "timeline",
      ready: Promise.resolve({ subscriptionId: "timeline", requestId: "t", agentIds }),
      subscribe(observer) {
        listeners.add(observer.update);
        return () => {
          listeners.delete(observer.update);
        };
      },
      async release() {
        released.push("timeline");
      },
    };
  };
  client.observeAgents = () => ({
    subscriptionId: "agents",
    ready: Promise.resolve({
      subscriptionId: "agents",
      requestId: "a",
      entries: [],
      pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
    }),
    subscribe() {
      throw new Error("agent updates should use the routed client");
    },
    async release() {
      released.push("agents");
    },
  });
  let current = running;
  client.fetchAgent = async () => ({ agent: current, project: null });
  const waits: Array<[string, number | undefined]> = [];
  let stale = false;
  client.waitForFinish = async (agentId, timeout) => {
    waits.push([agentId, timeout]);
    if (stale) return { status: "timeout", final: null, error: null, lastMessage: null };
    if (current.pendingPermissions.length)
      return { status: "permission", final: current, error: null, lastMessage: "Confirm write" };
    return { status: "idle", final: current, error: null, lastMessage: "Saved" };
  };
  const unexpectedLocal = async () => {
    throw new Error("unexpected local route");
  };
  const resolver = createHostObservationResolver({
    serverId: "srv-local",
    local: { wait: unexpectedLocal, observe: unexpectedLocal },
    hosts: () => ({
      directory: async () =>
        directory([host({ registrationId: "remote", serverId: "srv-remote", label: "Remote" })]),
      use: async (serverId, action) => {
        expect(serverId).toBe("srv-remote");
        return action(client);
      },
    }),
  });
  const watch = await openSubscriptionObservation({
    resolver,
    signal: new AbortController().signal,
    record: {
      id: "watch",
      subscriberAgentId: "parent",
      targetAgentId: "child",
      targetServerId: "srv-remote",
      boundToParent: true,
      lastNotifiedTurnId: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  });
  try {
    // Both the live snapshot and the initial remote wait report ongoing activity.
    await expect(watch.next()).resolves.toEqual({ kind: "activity", snapshot: running });
    await expect(watch.next()).resolves.toEqual({ kind: "activity", snapshot: running });
    current = { ...running, pendingPermissions: [request] };
    emit({ type: "permission_requested", provider: "codex", request });
    await expect(watch.next()).resolves.toEqual({
      kind: "permission",
      snapshot: current,
      lastMessage: "Confirm write",
    });

    // The next turn started before the remote snapshot caught up with the approval.
    stale = true;
    emit({
      type: "permission_resolved",
      provider: "codex",
      requestId: request.id,
      resolution: { behavior: "allow" },
    });
    emit({ type: "turn_started", provider: "codex", turnId: "second" });
    await expect(watch.next()).resolves.toEqual({
      kind: "activity",
      snapshot: null,
      turnId: "second",
    });
    stale = false;
    current = { ...running, pendingPermissions: [retry] };
    emit({ type: "permission_requested", provider: "codex", request: retry });
    await expect(watch.next()).resolves.toEqual({
      kind: "permission",
      snapshot: current,
      lastMessage: "Confirm write",
    });
    current = { ...running, status: "idle" };
    emit({
      type: "permission_resolved",
      provider: "codex",
      requestId: retry.id,
      resolution: { behavior: "allow" },
    });
    emit({ type: "turn_completed", provider: "codex", turnId: "second" });
    await expect(watch.next()).resolves.toEqual({
      kind: "outcome",
      status: "idle",
      final: current,
      lastMessage: "Saved",
      error: null,
      turnId: "second",
    });
    expect(waits).toEqual([
      ["child", 0],
      ["child", 100],
      ["child", 100],
      ["child", 100],
      ["child", 100],
      ["child", 100],
    ]);
    expect(released).toEqual([]);
  } finally {
    await watch.close();
  }
  expect(listeners.size).toBe(0);
  expect(released.sort()).toEqual(["agents", "timeline"]);
  await expect(watch.next()).rejects.toMatchObject({ name: "AbortError" });
});
