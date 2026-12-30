import type { PluginTerminalSnapshot } from "@getpaseo/plugin";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { agent, workspace } from "./fixtures";
import { entityRefs } from "./refs";

vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});

afterAll(() => {
  vi.unstubAllGlobals();
});
import {
  createPluginClientStateSource,
  type PluginConnectedHostsSource,
  type PluginTerminalsSource,
} from "./source";

const seededHosts = new Set<string>();

function seedHost(hostId: string, suffix: string): void {
  seededHosts.add(hostId);
  const store = useSessionStore.getState();
  store.initializeSession(hostId, null);
  store.setWorkspaces(
    hostId,
    new Map([
      [
        "workspace-1",
        {
          ...workspace,
          id: "workspace-1",
          name: `Workspace ${suffix}`,
          workspaceDirectory: `/repo/${suffix}`,
        },
      ],
    ]),
  );
  store.setProjects(hostId, [
    {
      projectId: `project-${suffix}`,
      projectDisplayName: `Project ${suffix}`,
      projectCustomName: null,
      projectRootPath: `/repo/${suffix}`,
      projectKind: "git",
    },
  ]);
  const hostAgent: Agent = {
    ...agent,
    serverId: hostId,
    id: `agent-${suffix}`,
    workspaceId: "workspace-1",
    title: `Agent ${suffix}`,
  };
  store.setAgents(hostId, new Map([[hostAgent.id, hostAgent]]));
}

class MemoryHosts implements PluginConnectedHostsSource {
  ids: readonly string[] = [];
  subscribeCount = 0;
  releaseCount = 0;
  private readonly listeners = new Set<() => void>();

  getSnapshot = (): readonly string[] => this.ids;

  subscribe = (listener: () => void): (() => void) => {
    this.subscribeCount += 1;
    this.listeners.add(listener);
    return () => {
      if (this.listeners.delete(listener)) this.releaseCount += 1;
    };
  };

  publish(ids: readonly string[]): void {
    this.ids = ids;
    for (const listener of this.listeners) listener();
  }
}

class MemoryTerminals implements PluginTerminalsSource {
  readonly snapshot: readonly PluginTerminalSnapshot[] = [];
  subscribeCount = 0;
  releaseCount = 0;
  private readonly listeners = new Set<() => void>();

  getSnapshot(): readonly PluginTerminalSnapshot[] {
    return this.snapshot;
  }

  subscribe(listener: () => void): () => void {
    this.subscribeCount += 1;
    this.listeners.add(listener);
    return () => {
      if (this.listeners.delete(listener)) this.releaseCount += 1;
    };
  }
}

afterEach(() => {
  for (const hostId of seededHosts) useSessionStore.getState().clearSession(hostId);
  seededHosts.clear();
});

describe("plugin client state source upstream AG210", () => {
  it("projects multiple hosts, scopes legacy ids, and reflects host updates without crossing references", () => {
    seedHost("host-a", "a");
    seedHost("host-b", "b");
    const hosts = new MemoryHosts();
    hosts.ids = ["host-a", "host-b"];
    const source = createPluginClientStateSource(undefined, { hosts });
    const snapshot = source.getSnapshot();

    expect(snapshot.workspaces.map((item) => item.ref.hostId)).toEqual(["host-a", "host-b"]);
    expect(snapshot.agents.map((item) => item.ref.hostId)).toEqual(["host-a", "host-b"]);
    expect(source.getWorkspace("workspace-1")).toBeNull();
    expect(source.getWorkspace(entityRefs.workspace("host-a", "workspace-1"))?.ref.hostId).toBe(
      "host-a",
    );
    expect(source.getWorkspace(entityRefs.workspace("host-b", "workspace-1"))?.name).toBe(
      "Workspace b",
    );

    const scoped = createPluginClientStateSource("host-a", { hosts });
    expect(scoped.getWorkspace("workspace-1")?.name).toBe("Workspace a");
    expect(scoped.getAgent("agent-b")).toBeNull();

    const agentRef = entityRefs.agent("host-a", "agent-a");
    useSessionStore.getState().setAgents(
      "host-a",
      new Map([
        [
          "agent-a",
          {
            ...agent,
            serverId: "host-a",
            id: "agent-a",
            workspaceId: "workspace-1",
            archivedAt: new Date(),
          },
        ],
      ]),
    );
    expect(source.getSnapshot().agents.map((item) => item.ref.id)).toEqual(["agent-b"]);
    expect(source.getAgent(agentRef)?.ref).toEqual(agentRef);
  });

  it("acquires and releases shared host and terminal observations with the last subscriber", () => {
    seedHost("host-a", "a");
    const hosts = new MemoryHosts();
    hosts.ids = ["host-a"];
    const terminals = new MemoryTerminals();
    const source = createPluginClientStateSource("host-a", { hosts, terminals });
    const releaseFirst = source.subscribe(() => {}, { terminals: true });
    const releaseSecond = source.subscribe(() => {}, { terminals: true });

    expect(hosts.subscribeCount).toBe(1);
    expect(terminals.subscribeCount).toBe(1);
    releaseFirst();
    expect(hosts.releaseCount).toBe(0);
    expect(terminals.releaseCount).toBe(0);
    releaseSecond();

    expect(hosts.releaseCount).toBe(1);
    expect(terminals.releaseCount).toBe(1);
    hosts.publish([]);
    expect(source.getSnapshot()).toEqual({
      workspaces: [],
      agents: [],
      projects: [],
      terminals: [],
    });
  });
});
