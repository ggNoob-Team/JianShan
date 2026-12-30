import {
  DaemonClient,
  type DaemonEventHandler,
  type DaemonTransport,
  type FetchAgentsOptions,
  type FetchWorkspacesOptions,
} from "@getpaseo/client/internal/daemon-client";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeWorkspaceDescriptor, useSessionStore } from "@/stores/session-store";
import { DirectoryRefreshSupersededError, DirectorySync } from "./index";
import { subscriptionFixture } from "../subscription-fixture";

type AgentFetchResult = Extract<
  SessionOutboundMessage,
  { type: "fetch_agents_response" }
>["payload"];
type WorkspaceFetchResult = Extract<
  SessionOutboundMessage,
  { type: "fetch_workspaces_response" }
>["payload"];
type AgentSubscription = ReturnType<DaemonClient["observeAgents"]>;
type WorkspaceSubscription = ReturnType<DaemonClient["observeWorkspaces"]>;
type EventSubscription = ReturnType<DaemonClient["observeEvents"]>;
type WorkspaceLabelSubscription = ReturnType<DaemonClient["observeWorkspaceLabels"]>;
type EventSnapshot = Omit<Awaited<EventSubscription["ready"]>, "subscriptionId">;
type WorkspaceLabelSnapshot = Omit<Awaited<WorkspaceLabelSubscription["ready"]>, "subscriptionId">;

type MessageHandler = (message: SessionOutboundMessage) => void;

function workspace(id: string, name = id): WorkspaceFetchResult["entries"][number] {
  return {
    id,
    projectId: "project-1",
    projectDisplayName: "Project 1",
    projectRootPath: "/repo/project-1",
    workspaceDirectory: `/repo/project-1/${id}`,
    projectKind: "git",
    workspaceKind: "local_checkout",
    name,
    status: "done",
    statusEnteredAt: null,
    activityAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
  };
}

function emptyAgents(): AgentFetchResult {
  return {
    requestId: "agents",
    entries: [],
    pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
  };
}

function emptyWorkspaces(): WorkspaceFetchResult {
  return {
    requestId: "workspaces",
    entries: [],
    emptyProjects: [],
    pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
  };
}

function createOfflineTransport(): DaemonTransport {
  return {
    send: () => undefined,
    close: () => undefined,
    onMessage: () => () => undefined,
    onOpen: () => () => undefined,
    onClose: () => () => undefined,
    onError: () => () => undefined,
  };
}

class DirectoryClientFixture extends DaemonClient {
  constructor() {
    super({
      url: "ws://directory-sync-memory.test/ws",
      clientId: "directory-sync-memory-client",
      reconnect: { enabled: false },
      transportFactory: () => createOfflineTransport(),
    });
  }
  private readonly handlers = new Map<SessionOutboundMessage["type"], Set<MessageHandler>>();
  private readonly rawListeners = new Set<MessageHandler>();
  private pendingWorkspaceFetch: Promise<WorkspaceFetchResult> | null = null;
  private workspaceFetchStartedResolve: (() => void) | null = null;
  private workspaceResults: WorkspaceFetchResult[] = [];

  supportsBackgroundWorkspaces(): boolean {
    return false;
  }

  getLastServerInfoMessage(): null {
    return null;
  }

  queueWorkspaceResult(result: WorkspaceFetchResult): void {
    this.workspaceResults.push(result);
  }

  holdWorkspaceFetch(): (result: WorkspaceFetchResult) => void {
    let complete!: (result: WorkspaceFetchResult) => void;
    this.pendingWorkspaceFetch = new Promise((resolve) => {
      complete = resolve;
    });
    return complete;
  }

  waitForWorkspaceFetch(): Promise<void> {
    return new Promise((resolve) => {
      this.workspaceFetchStartedResolve = resolve;
    });
  }

  on<TType extends SessionOutboundMessage["type"]>(
    type: TType,
    handler: (message: Extract<SessionOutboundMessage, { type: TType }>) => void,
  ): () => void;
  on(handler: DaemonEventHandler): () => void;
  on(arg1: SessionOutboundMessage["type"] | DaemonEventHandler, arg2?: MessageHandler): () => void {
    if (typeof arg1 === "function") return this.subscribe(arg1);
    if (!arg2) return () => undefined;
    const handlers = this.handlers.get(arg1) ?? new Set<MessageHandler>();
    handlers.add(arg2);
    this.handlers.set(arg1, handlers);
    return () => handlers.delete(arg2);
  }

  subscribeRawMessages(handler: MessageHandler): () => void {
    this.rawListeners.add(handler);
    return () => this.rawListeners.delete(handler);
  }

  emit(message: SessionOutboundMessage): void {
    for (const listener of this.rawListeners) listener(message);
    for (const handler of this.handlers.get(message.type) ?? []) handler(message);
  }

  fetchAgents(
    _options: FetchAgentsOptions & { subscribe: {} },
  ): Promise<AgentFetchResult & { subscription: AgentSubscription }>;
  fetchAgents(_options?: FetchAgentsOptions): Promise<AgentFetchResult>;
  async fetchAgents(
    _options?: FetchAgentsOptions,
  ): Promise<AgentFetchResult & { subscription?: AgentSubscription }> {
    return emptyAgents();
  }

  fetchWorkspaces(
    _options: FetchWorkspacesOptions & { subscribe: {} },
  ): Promise<WorkspaceFetchResult & { subscription: WorkspaceSubscription }>;
  fetchWorkspaces(_options?: FetchWorkspacesOptions): Promise<WorkspaceFetchResult>;
  async fetchWorkspaces(
    _options?: FetchWorkspacesOptions,
  ): Promise<WorkspaceFetchResult & { subscription?: WorkspaceSubscription }> {
    this.workspaceFetchStartedResolve?.();
    this.workspaceFetchStartedResolve = null;
    if (this.pendingWorkspaceFetch) {
      const pending = this.pendingWorkspaceFetch;
      this.pendingWorkspaceFetch = null;
      return pending;
    }
    return this.workspaceResults.shift() ?? emptyWorkspaces();
  }

  async listProjects(): Promise<{
    requestId: string;
    projects: [];
  }> {
    return { requestId: "projects", projects: [] };
  }

  observeAgents(options: Omit<FetchAgentsOptions, "subscribe"> = {}): AgentSubscription {
    return subscriptionFixture(this.fetchAgents({ ...options, subscribe: {} }), (receive) =>
      this.on("agent_update", receive),
    );
  }

  observeWorkspaces(
    options: Omit<FetchWorkspacesOptions, "subscribe"> = {},
  ): WorkspaceSubscription {
    return subscriptionFixture(this.fetchWorkspaces({ ...options, subscribe: {} }), (receive) =>
      this.on("workspace_update", receive),
    );
  }

  observeEvents(
    events: Parameters<DaemonClient["observeEvents"]>[0],
    _options?: Parameters<DaemonClient["observeEvents"]>[1],
  ): EventSubscription {
    const snapshot: EventSnapshot = { requestId: "events" };
    return subscriptionFixture(Promise.resolve(snapshot), (receive) => {
      const stops = events
        .filter(
          (event): event is "project.update" | "script_status_update" =>
            event === "project.update" || event === "script_status_update",
        )
        .map((event) => this.on(event, receive));
      return () => stops.forEach((stop) => stop());
    });
  }

  observeWorkspaceLabels(
    _options?: Parameters<DaemonClient["observeWorkspaceLabels"]>[0],
  ): WorkspaceLabelSubscription {
    const snapshot: WorkspaceLabelSnapshot = {
      requestId: "workspace-labels",
      labels: [],
      sync: { mode: "snapshot", removals: [], generation: "generation-1", headSeq: 0 },
    };
    return subscriptionFixture(Promise.resolve(snapshot), () => () => {});
  }
}

const serverIds = new Set<string>();
const directories: DirectorySync[] = [];

function createDirectory(serverId: string, client: DirectoryClientFixture): DirectorySync {
  serverIds.add(serverId);
  useSessionStore.getState().initializeSession(serverId, client, 1);
  useSessionStore.getState().updateSessionServerInfo(serverId, {
    serverId,
    hostname: null,
    version: "test",
    features: { workspaceMultiplicity: true, directorySync: true },
  });
  const directory = new DirectorySync(serverId, {
    markAgentLoading: () => undefined,
    markAgentReady: () => undefined,
    markAgentError: () => undefined,
  });
  directory.connectionChanged({
    client,
    status: "online",
    source: { clientGeneration: 1, connectionEpoch: 1 },
  });
  directories.push(directory);
  return directory;
}

function flushWorkspaceUpdates(client: DirectoryClientFixture, requestId: string): void {
  client.emit({
    type: "workspace.recovery.restore.response",
    payload: { requestId, workspaceId: "flush", accepted: true, error: null },
  });
}

afterEach(() => {
  for (const directory of directories.splice(0)) directory.dispose();
  for (const serverId of serverIds) useSessionStore.getState().clearSession(serverId);
  serverIds.clear();
});

describe("DirectorySync upstream AM70", () => {
  it("applies live workspace increments to the real host directory", async () => {
    const serverId = "am70-live-increment";
    const client = new DirectoryClientFixture();
    client.queueWorkspaceResult({
      requestId: "workspaces",
      entries: [workspace("workspace-1", "Initial")],
      emptyProjects: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      sync: { mode: "snapshot", generation: "generation-1", headSeq: 1, removals: [] },
    });
    const directory = createDirectory(serverId, client);

    await directory.refreshWorkspaces({ subscribe: true });

    client.emit({
      type: "workspace_update",
      payload: {
        kind: "upsert",
        workspace: workspace("workspace-1", "Renamed"),
        generation: "generation-1",
        seq: 2,
      },
    });
    client.emit({
      type: "workspace_update",
      payload: {
        kind: "upsert",
        workspace: workspace("workspace-2", "Added"),
        generation: "generation-1",
        seq: 3,
      },
    });
    flushWorkspaceUpdates(client, "live-increment");

    const session = useSessionStore.getState().sessions[serverId];
    expect([...session.workspaces.entries()].map(([id, value]) => [id, value.name])).toEqual([
      ["workspace-1", "Renamed"],
      ["workspace-2", "Added"],
    ]);
  });

  it("rejects a stale response and keeps the accepted directory baseline", async () => {
    const serverId = "am70-stale-response";
    const client = new DirectoryClientFixture();
    const directory = createDirectory(serverId, client);
    directory.acceptWorkspaces([
      normalizeWorkspaceDescriptor({
        id: "retained",
        projectId: "project-1",
        projectDisplayName: "Project 1",
        projectRootPath: "/repo/project-1",
        workspaceDirectory: "/repo/project-1/retained",
        projectKind: "git",
        workspaceKind: "local_checkout",
        name: "Retained",
        status: "done",
        statusEnteredAt: null,
        activityAt: null,
        archivingAt: null,
        diffStat: null,
        scripts: [],
      }),
    ]);
    const releaseStaleFetch = client.holdWorkspaceFetch();
    const staleRefresh = directory.refreshWorkspaces();
    await client.waitForWorkspaceFetch();

    directory.connectionChanged({
      client,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 2 },
    });
    releaseStaleFetch(emptyWorkspaces());

    await expect(staleRefresh).rejects.toBeInstanceOf(DirectoryRefreshSupersededError);
    expect([...useSessionStore.getState().sessions[serverId].workspaces.keys()]).toEqual([
      "retained",
    ]);
  });

  it("keeps each host directory isolated while both hosts receive increments", async () => {
    const firstClient = new DirectoryClientFixture();
    const secondClient = new DirectoryClientFixture();
    firstClient.queueWorkspaceResult({
      ...emptyWorkspaces(),
      entries: [workspace("first-workspace", "First")],
    });
    secondClient.queueWorkspaceResult({
      ...emptyWorkspaces(),
      entries: [workspace("second-workspace", "Second")],
    });
    const first = createDirectory("am70-host-first", firstClient);
    const second = createDirectory("am70-host-second", secondClient);

    await Promise.all([
      first.refreshWorkspaces({ subscribe: true }),
      second.refreshWorkspaces({ subscribe: true }),
    ]);

    firstClient.emit({
      type: "workspace_update",
      payload: {
        kind: "upsert",
        workspace: workspace("first-live", "First live"),
        generation: "first-generation",
        seq: 1,
      },
    });
    flushWorkspaceUpdates(firstClient, "first-host");

    expect([...useSessionStore.getState().sessions["am70-host-first"].workspaces.keys()]).toEqual([
      "first-workspace",
      "first-live",
    ]);
    expect([...useSessionStore.getState().sessions["am70-host-second"].workspaces.keys()]).toEqual([
      "second-workspace",
    ]);
  });

  it("recovers after disconnect and applies only the refreshed online snapshot", async () => {
    const serverId = "am70-disconnect-recovery";
    const client = new DirectoryClientFixture();
    const directory = createDirectory(serverId, client);
    const releaseDisconnectedFetch = client.holdWorkspaceFetch();
    const disconnectedRefresh = directory.refreshWorkspaces();
    await client.waitForWorkspaceFetch();

    directory.connectionChanged({
      client: null,
      status: "offline",
      source: { clientGeneration: 1, connectionEpoch: 2 },
    });
    releaseDisconnectedFetch({
      ...emptyWorkspaces(),
      entries: [workspace("stale", "Stale")],
    });
    await expect(disconnectedRefresh).rejects.toBeInstanceOf(DirectoryRefreshSupersededError);

    directory.connectionChanged({
      client,
      status: "online",
      source: { clientGeneration: 1, connectionEpoch: 3 },
    });
    client.queueWorkspaceResult({
      ...emptyWorkspaces(),
      entries: [workspace("recovered", "Recovered")],
    });
    await directory.refreshWorkspaces();

    expect(
      [...useSessionStore.getState().sessions[serverId].workspaces.entries()].map(([id, value]) => [
        id,
        value.name,
      ]),
    ).toEqual([["recovered", "Recovered"]]);
  });

  it("stops applying directory increments after demand is released", async () => {
    const serverId = "am70-release";
    const client = new DirectoryClientFixture();
    const directory = createDirectory(serverId, client);
    const demand = {};

    directory.setDemand(demand, true);
    await directory.refreshDemand();
    directory.setDemand(demand, false);

    client.emit({
      type: "workspace_update",
      payload: {
        kind: "upsert",
        workspace: workspace("released-update", "Must not arrive"),
        generation: "released-generation",
        seq: 1,
      },
    });
    flushWorkspaceUpdates(client, "released-update");

    expect([...useSessionStore.getState().sessions[serverId].workspaces.keys()]).toEqual([]);
  });
});
