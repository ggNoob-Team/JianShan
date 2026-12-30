import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CachedDirectory, DirectoryCheckpoint } from "@/runtime/replica-cache";
import type { Agent } from "@/stores/session-store";

import {
  DirectorySync,
  DirectoryRefreshSupersededError,
  type DirectoryCheckpointStorage,
} from "./index";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type {
  SessionOutboundMessage,
  WorkspaceDescriptorPayload,
  WorkspaceProjectDescriptorPayload,
} from "@getpaseo/protocol/messages";
import {
  normalizeProjectDescriptor,
  normalizeWorkspaceDescriptor,
  useSessionStore,
} from "@/stores/session-store";
import { subscriptionFixture } from "../subscription-fixture";

const browserStorage = await vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  return { indexedDB, IDBKeyRange };
});
afterAll(() => {
  vi.unstubAllGlobals();
});

function agent(id: string): Agent {
  return {
    serverId: "directory-lane-h",
    id,
    provider: "codex",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date(0),
    updatedAt: new Date(0),
    lastUserMessageAt: null,
    lastActivityAt: new Date(0),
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
    workspaceId: "workspace-1",
    model: null,
    parentAgentId: null,
    labels: {},
  };
}

class CacheFixture {
  readonly mutations: string[][] = [];
  readonly directory: CachedDirectory = {
    agents: new Map([["agent-1", agent("agent-1")]]),
    workspaces: new Map(),
    projects: new Map(),
    checkpoint: { agents: { generation: "g", afterSeq: 8 } },
  };
  async readAgent(_serverId: string, agentId: string): Promise<Agent | undefined> {
    return this.directory.agents.get(agentId);
  }
  async readWorkspace(): Promise<undefined> {
    return undefined;
  }
  async readDirectory(): Promise<CachedDirectory> {
    return this.directory;
  }
  commitDirectoryMutations(
    _serverId: string,
    mutations: readonly { type: string; id: string }[],
    _checkpoint?: DirectoryCheckpoint,
  ): void {
    this.mutations.push(mutations.map((mutation) => `${mutation.type}:${mutation.id}`));
  }
}

afterEach(() => {
  useSessionStore.getState().clearSession("directory-lane-h");
});

describe("directory sync lane D70h offline cache workflows", () => {
  it("restores a cached directory once, serves a route, and releases the cache on disposal", async () => {
    const store = useSessionStore.getState();
    store.initializeSession("directory-lane-h", null);
    const cache = new CacheFixture();
    const directory = new DirectorySync(
      "directory-lane-h",
      {
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      cache,
    );

    expect(
      directory.connectionChanged({
        client: null,
        status: "offline",
        source: { clientGeneration: 0, connectionEpoch: 0 },
      }),
    ).toBe(false);
    await directory.restoreCachedDirectory();
    expect(
      useSessionStore.getState().getSession("directory-lane-h")?.agents.get("agent-1")?.title,
    ).toBe("agent-1");

    await directory.prepareAgentRoute("agent-1");
    directory.setAgentRouteDemand(["agent-1"]);
    directory.dispose();
    expect(cache.mutations).toEqual([]);
  });

  it("keeps cached state when an offline demand is released and reacquired", async () => {
    const store = useSessionStore.getState();
    store.initializeSession("directory-lane-h", null);
    const cache = new CacheFixture();
    const directory = new DirectorySync(
      "directory-lane-h",
      {
        markAgentLoading: () => undefined,
        markAgentReady: () => undefined,
        markAgentError: () => undefined,
      },
      cache,
    );
    await directory.restoreCachedDirectory();
    const first = useSessionStore.getState().getSession("directory-lane-h")?.agents;
    const sidebarDemand = {};
    directory.setDemand(sidebarDemand, true);
    directory.setDemand(sidebarDemand, false);
    directory.setDemand(sidebarDemand, true);
    await directory.refreshDemand();
    expect(useSessionStore.getState().getSession("directory-lane-h")?.agents).toBe(first);
    expect(cache.mutations).toEqual([]);
    directory.dispose();
  });
});

const hostId = "directory-lane-h";
const pageInfo = { hasMore: false, nextCursor: null, prevCursor: null };
function project(projectId: string, projectDisplayName: string): WorkspaceProjectDescriptorPayload {
  return {
    projectId,
    projectDisplayName,
    projectKey: `key-${projectId}`,
    projectRootPath: `/repo/${projectId}`,
    projectKind: "git",
  };
}
function checkout(id: string, name: string): WorkspaceDescriptorPayload {
  return {
    ...project("repo", "Repository"),
    id,
    name,
    workspaceDirectory: `/repo/${id}`,
    workspaceKind: "local_checkout",
    status: "done",
    statusEnteredAt: null,
    activityAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
  };
}
type WorkspaceResult = Awaited<ReturnType<DaemonClient["fetchWorkspaces"]>>;
type AgentResult = Awaited<ReturnType<DaemonClient["fetchAgents"]>>;
type MessageHandler = (message: SessionOutboundMessage) => void;
class DirectoryPort extends DaemonClient {
  constructor() {
    super({
      url: "ws://fixture.invalid/ws",
      clientId: "directory-reader",
      reconnect: { enabled: false },
    });
  }
  readonly callbacks = new Map<string, MessageHandler>();
  readonly released: string[] = [];
  readonly queries: Parameters<DaemonClient["observeWorkspaces"]>[0][] = [];
  readonly agentQueries: Parameters<DaemonClient["observeAgents"]>[0][] = [];
  workspaces: Promise<WorkspaceResult> = Promise.resolve({
    requestId: "w",
    entries: [checkout("base", "base")],
    emptyProjects: [],
    pageInfo,
    sync: { generation: "w", headSeq: 8, mode: "snapshot", removals: [] },
  });
  agents: Promise<AgentResult> = Promise.resolve({
    requestId: "a",
    entries: [],
    pageInfo,
    sync: { generation: "a", headSeq: 7, mode: "snapshot", removals: [] },
  });
  private register(channel: string, listener: MessageHandler) {
    this.callbacks.set(channel, listener);
    return () => {
      this.released.push(channel);
      if (this.callbacks.get(channel) === listener) this.callbacks.delete(channel);
    };
  }
  subscribeRawMessages(listener: MessageHandler) {
    return this.register("raw", listener);
  }
  observeAgents(
    options: Parameters<DaemonClient["observeAgents"]>[0],
  ): ReturnType<DaemonClient["observeAgents"]> {
    this.agentQueries.push(options);
    return subscriptionFixture(this.agents, (receive) => this.register("agent_update", receive));
  }
  observeWorkspaces(
    options: Parameters<DaemonClient["observeWorkspaces"]>[0],
  ): ReturnType<DaemonClient["observeWorkspaces"]> {
    this.queries.push(options);
    return subscriptionFixture(this.workspaces, (receive) =>
      this.register("workspace_update", receive),
    );
  }
  observeEvents(
    events: Parameters<DaemonClient["observeEvents"]>[0],
  ): ReturnType<DaemonClient["observeEvents"]> {
    const channel = events.join(",");
    return subscriptionFixture(
      Promise.resolve({ requestId: channel, subscriptionId: channel }),
      (receive) => this.register(channel, receive),
    );
  }
  emitFrame(message: SessionOutboundMessage) {
    this.callbacks.get("raw")?.(message);
    this.callbacks.get(message.type)?.(message);
  }
  upsert(id: string, name: string, seq: number) {
    this.emitFrame({
      type: "workspace_update",
      payload: { kind: "upsert", workspace: checkout(id, name), generation: "w", seq },
    });
  }
}
function session() {
  return useSessionStore.getState().sessions[hostId];
}
function metadata(useProjects = true) {
  useSessionStore.getState().updateSessionServerInfo(hostId, {
    serverId: hostId,
    hostname: "offline",
    version: "test",
    features: { projectList: useProjects, directorySync: true, workspaceMultiplicity: true },
  });
}
const directories = new Set<DirectorySync>();
function fixture() {
  const client = new DirectoryPort();
  const commit = vi.fn<DirectoryCheckpointStorage["commitDirectoryMutations"]>();
  const loadWorkspace = vi
    .fn<DirectoryCheckpointStorage["readWorkspace"]>()
    .mockResolvedValue(undefined);
  const cached = new CacheFixture();
  const loading = vi.fn();
  const ready = vi.fn();
  const errors = vi.fn();
  const directory = new DirectorySync(
    hostId,
    { markAgentLoading: loading, markAgentReady: ready, markAgentError: errors },
    {
      readAgent: async (_host, id) => cached.directory.agents.get(id),
      readDirectory: async () => cached.directory,
      readWorkspace: loadWorkspace,
      commitDirectoryMutations: commit,
    },
  );
  directories.add(directory);
  const source = { clientGeneration: 1, connectionEpoch: 1 };
  useSessionStore.getState().initializeSession(hostId, client, 1);
  directory.connectionChanged({ client, status: "online", source });
  const projects = vi.spyOn(client, "listProjects").mockResolvedValue({
    requestId: "p",
    projects: [project("repo", "Repository")],
    sync: { generation: "p", mode: "snapshot", headSeq: 4, removals: [] },
  });
  return {
    client,
    directory,
    commit,
    loadWorkspace,
    cached,
    errors,
    loading,
    ready,
    source,
    projects,
  };
}

describe("directory delivery and recovery at the subscription boundary", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    for (const directory of directories) directory.dispose();
    directories.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.stubGlobal("indexedDB", browserStorage.indexedDB);
    vi.stubGlobal("IDBKeyRange", browserStorage.IDBKeyRange);
    vi.useRealTimers();
  });
  it("flushes queued changes before a project rename, carries monotonic per-channel cursors and drops queued rows on disposal", async () => {
    const { client, directory, commit, source } = fixture();
    metadata();
    const frames = new Map<number, FrameRequestCallback>();
    let next = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.set(++next, callback);
      return next;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      frames.delete(id);
    });
    directory.setAgentRouteDemand(["agent-1"]);
    await directory.waitForPendingDemandRefresh();
    expect(session().workspaces.get("base")?.name).toBe("base");
    commit.mockClear();
    client.upsert("one", "first", 9);
    client.upsert("one", "renamed", 10);
    expect(session().workspaces.has("one")).toBe(false);
    expect(frames.size).toBe(1);
    client.emitFrame({
      type: "project.update",
      payload: { kind: "upsert", project: project("repo", "New name"), generation: "p", seq: 5 },
    });
    expect(session().workspaces.get("one")).toMatchObject({
      name: "renamed",
      projectDisplayName: "New name",
    });
    expect(frames.size).toBe(0);
    expect(commit.mock.calls.at(-1)?.[2]).toEqual({
      agents: { generation: "a", afterSeq: 7 },
      workspaces: { generation: "w", afterSeq: 10 },
      projects: { generation: "p", afterSeq: 5 },
    });
    client.upsert("two", "before pause", 11);
    await vi.advanceTimersByTimeAsync(16);
    expect(frames.size).toBe(0);
    expect(session().workspaces.get("two")?.name).toBe("before pause");
    client.upsert("three", "out of order", 9);
    const frame = frames.values().next().value;
    if (!frame) throw new Error("Missing scheduled workspace commit");
    frame(32);
    expect(commit.mock.calls.at(-1)?.[2]?.workspaces).toEqual({ generation: "w", afterSeq: 11 });
    client.upsert("four", "pending disconnect", 12);
    directory.connectionChanged({ client, status: "offline", source });
    expect(session().workspaces.get("four")?.name).toBe("pending disconnect");
    expect(client.callbacks.size).toBe(0);
    expect(client.released.toSorted()).toEqual([
      "agent_update",
      "project.update",
      "raw",
      "script_status_update",
      "workspace_update",
    ]);
    directory.connectionChanged({
      client,
      status: "online",
      source: { ...source, connectionEpoch: 2 },
    });
    await directory.waitForPendingDemandRefresh();
    expect(client.queries[1]?.sync).toEqual({ generation: "w", afterSeq: 12 });
    client.upsert("late", "discard on dispose", 13);
    directory.dispose();
    directories.delete(directory);
    await vi.advanceTimersByTimeAsync(32);
    expect(session().workspaces.has("late")).toBe(false);
    expect(frames.size).toBe(0);
    expect(client.callbacks.size).toBe(0);
  });

  it("merges project removals, paged workspace changes and an empty-project overlay regardless of fetch order", async () => {
    const { client, directory, cached, projects, commit } = fixture();
    metadata();
    cached.directory.projects.set("old", normalizeProjectDescriptor(project("old", "Old")));
    cached.directory.projects.set("repo", normalizeProjectDescriptor(project("repo", "Cached")));
    cached.directory.workspaces.set(
      "gone",
      normalizeWorkspaceDescriptor(checkout("gone", "Removed")),
    );
    cached.directory.checkpoint = {
      projects: { generation: "p", afterSeq: 1 },
      workspaces: { generation: "w", afterSeq: 4 },
    };
    const pending = Promise.withResolvers<Awaited<ReturnType<DaemonClient["listProjects"]>>>();
    projects.mockReturnValueOnce(pending.promise);
    const follow = vi.spyOn(client, "fetchWorkspaces").mockResolvedValueOnce({
      requestId: "w2",
      emptyProjects: [],
      entries: [checkout("last", "Second page")],
      pageInfo,
      sync: { mode: "changes", generation: "w", headSeq: 7, removals: [] },
    });
    client.workspaces = Promise.resolve({
      requestId: "w1",
      entries: [checkout("added", "First page")],
      emptyProjects: [project("unoccupied", "Overlay")],
      pageInfo: { ...pageInfo, hasMore: true, nextCursor: "next-page" },
      sync: { generation: "w", mode: "changes", headSeq: 6, removals: [{ id: "gone", seq: 6 }] },
    });
    const refreshing = directory.refreshWorkspaces({ subscribe: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(client.queries[0]?.sync).toEqual({ generation: "w", afterSeq: 4 });
    expect(projects.mock.calls).toEqual([[{ sync: { generation: "p", afterSeq: 1 } }]]);
    expect(follow).toHaveBeenCalledTimes(0);
    expect([...session().workspaces.keys()]).toEqual(["gone"]);
    client.upsert("added", "During refresh", 8);
    pending.resolve({
      requestId: "projects",
      projects: [project("repo", "Updated"), project("unoccupied", "Initial")],
      sync: { mode: "changes", generation: "p", headSeq: 5, removals: [{ id: "old", seq: 5 }] },
    });
    await refreshing;
    expect(follow.mock.calls).toEqual([
      [
        {
          sort: [{ key: "activity_at", direction: "desc" }],
          page: { limit: 200, cursor: "next-page" },
          sync: { generation: "w", afterSeq: 4 },
        },
      ],
    ]);
    expect([...session().workspaces.keys()].sort()).toEqual(["added", "last"]);
    expect(session().workspaces.get("added")?.name).toBe("During refresh");
    expect(session().projects.get("unoccupied")?.projectDisplayName).toBe("Overlay");
    expect(session().projects.has("old")).toBe(false);
    expect(
      commit.mock.calls.flatMap(([, mutations]) => mutations).filter((m) => m.type === "delete"),
    ).toEqual([
      { kind: "workspace", type: "delete", id: "gone" },
      { kind: "project", type: "delete", id: "old" },
    ]);
    expect(commit.mock.calls.at(-1)?.[2]).toEqual({
      workspaces: { generation: "w", afterSeq: 8 },
      projects: { generation: "p", afterSeq: 5 },
    });
  });

  it("ignores a targeted disk read superseded by workspace hydration, then serves a different agent route offline", async () => {
    const { directory, loadWorkspace, client, source } = fixture();
    const held =
      Promise.withResolvers<Awaited<ReturnType<DirectoryCheckpointStorage["readWorkspace"]>>>();
    const old = { workspace: normalizeWorkspaceDescriptor(checkout("base", "disk")) };
    loadWorkspace.mockReturnValueOnce(held.promise);
    const disk = directory.prepareWorkspaceRoute("base");
    const waiting = directory.refreshWorkspaces({ subscribe: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(client.queries).toEqual([]);
    metadata(false);
    await waiting;
    held.resolve(old);
    await disk;
    expect(session().workspaces.get("base")?.name).toBe("base");
    expect(session().projects.get("repo")).toMatchObject({
      projectDisplayName: "Repository",
      projectRootPath: "/repo/repo",
    });
    await directory.prepareWorkspaceRoute("base");
    expect(loadWorkspace.mock.calls).toEqual([[hostId, "base"]]);
    directory.connectionChanged({ client, status: "offline", source });
    const fallback = await directory.refreshAgents();
    expect(fallback.subscriptionId).toBeNull();
    expect(fallback.agents.get("agent-1")?.title).toBe("agent-1");
    loadWorkspace.mockResolvedValueOnce({
      workspace: normalizeWorkspaceDescriptor(checkout("workspace-1", "offline")),
      project: normalizeProjectDescriptor(project("repo", "Repository")),
    });
    await directory.prepareAgentRoute("agent-1");
    expect(session().workspaces.get("workspace-1")?.name).toBe("offline");
    expect(loadWorkspace.mock.calls).toEqual([
      [hostId, "base"],
      [hostId, "workspace-1"],
    ]);
  });

  it("aborts a metadata wait on source change, preserves live rows through a failed refresh and rejects a late older completion", async () => {
    const { directory, client, source, errors, ready } = fixture();
    const blocked = expect(directory.refreshWorkspaces({ subscribe: true })).rejects.toBeInstanceOf(
      DirectoryRefreshSupersededError,
    );
    await vi.advanceTimersByTimeAsync(0);
    directory.connectionChanged({ client, status: "offline", source });
    await blocked;
    metadata();
    directory.connectionChanged({
      client,
      status: "online",
      source: { ...source, connectionEpoch: 2 },
    });
    client.agents = Promise.resolve({
      requestId: "initial",
      entries: [],
      pageInfo,
      sync: { mode: "changes", generation: "g", headSeq: 8, removals: [] },
    });
    await directory.refreshAgents({ subscribe: {} });
    directory.acceptAgent(agent("agent-2"));
    const late = Promise.withResolvers<AgentResult>();
    const failed = Promise.withResolvers<AgentResult>();
    vi.spyOn(client, "fetchAgents")
      .mockReturnValueOnce(late.promise)
      .mockReturnValueOnce(failed.promise);
    const first = expect(directory.refreshAgents()).rejects.toBeInstanceOf(
      DirectoryRefreshSupersededError,
    );
    await vi.advanceTimersByTimeAsync(0);
    client.emitFrame({
      type: "agent_update",
      payload: { kind: "remove", agentId: "agent-2", generation: "g", seq: 9 },
    });
    expect(session().agents.has("agent-2")).toBe(true);
    const second = expect(directory.refreshAgents()).rejects.toThrow("directory paused");
    await vi.advanceTimersByTimeAsync(0);
    failed.reject(new Error("directory paused"));
    await second;
    expect([...session().agents.keys()]).toEqual(["agent-1"]);
    expect(errors.mock.calls).toEqual([["directory paused"]]);
    client.agents = Promise.resolve({
      requestId: "recovered",
      entries: [],
      pageInfo,
      sync: {
        mode: "changes",
        generation: "g",
        headSeq: 10,
        removals: [{ id: "agent-1", seq: 10 }],
      },
    });
    const recovered = await directory.refreshAgents({ subscribe: {} });
    expect(recovered.agents.size).toBe(0);
    late.resolve({ requestId: "late", entries: [], pageInfo });
    await first;
    expect(errors.mock.calls).toEqual([["directory paused"]]);
    expect(ready).toHaveBeenCalledTimes(2);
    expect(session().agents.size).toBe(0);
  });
  it("keeps a newer agent lifecycle when the subscription returns old metadata, and advances only the confirmed live cursor", async () => {
    const { directory, client, commit } = fixture();
    metadata();
    const visible = {};
    directory.setDemand(visible, true);
    await directory.waitForPendingDemandRefresh();
    const retained = directory.captureSubscribedAgents(["gone", "kept"]);
    directory.removeAgent("gone");
    const old = agent("gone");
    const base = {
      provider: old.provider,
      cwd: old.cwd,
      model: null,
      createdAt: old.createdAt.toISOString(),
      updatedAt: old.updatedAt.toISOString(),
      lastUserMessageAt: null,
      status: old.status,
      capabilities: old.capabilities,
      currentModeId: null,
      availableModes: [],
      pendingPermissions: [],
      persistence: null,
      labels: {},
    };
    retained({
      gone: { ...base, id: "gone", title: "stale" },
      kept: { ...base, id: "kept", title: "fresh" },
      foreign: { ...base, id: "foreign", title: "wrong subscription" },
    });
    expect([...session().agents.keys()]).toEqual(["kept"]);
    expect(directory.getObservedAgent("kept")?.title).toBe("fresh");
    client.upsert("pending", "Must be visible on reply", 9);
    client.emitFrame({
      type: "agent_update",
      payload: { kind: "remove", agentId: "kept", generation: "a", seq: 8 },
    });
    expect(session().agents.has("kept")).toBe(false);
    expect(session().workspaces.has("pending")).toBe(false);
    client.emitFrame({
      type: "fetch_agent_response",
      payload: { requestId: "reply", agent: null, error: null },
    });
    expect(session().workspaces.get("pending")?.name).toBe("Must be visible on reply");
    expect(commit.mock.calls.at(-1)?.[2]).toEqual({
      agents: { generation: "a", afterSeq: 8 },
      workspaces: { generation: "w", afterSeq: 9 },
      projects: { generation: "p", afterSeq: 4 },
    });
    directory.setDemand(visible, false);
    expect([...client.callbacks.keys()]).toEqual(["raw"]);
  });
});
