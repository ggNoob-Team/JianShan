import { describe, expect, it } from "vitest";
import type { Agent } from "@/stores/session-store";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import { ReplicaCache, type CachedTimeline } from ".";
import type { ReplicaHostIndex, ReplicaRow, ReplicaRowChanges, ReplicaRowStore } from "./row-store";

interface Deferred {
  promise: Promise<void>;
  resolve(): void;
}

function deferred(): Deferred {
  let resolvePromise: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: () => resolvePromise() };
}

class LaneRowStore implements ReplicaRowStore {
  readonly rows = new Map<string, ReplicaRow>();
  readonly changes: ReplicaRowChanges[] = [];
  readGate: Promise<void> | null = null;
  nextWriteFailure: Error | null = null;

  private key(row: Pick<ReplicaRow, "serverId" | "kind" | "id">): string {
    return `${row.serverId}:${row.kind}:${row.id}`;
  }

  async open(): Promise<void> {}

  async read(
    serverId: string,
    kinds: readonly ReplicaRow["kind"][],
    ids?: readonly string[],
  ): Promise<ReplicaRow[]> {
    await this.readGate;
    const acceptedKinds = new Set(kinds);
    const acceptedIds = ids ? new Set(ids) : null;
    return [...this.rows.values()].filter(
      (row) =>
        row.serverId === serverId &&
        acceptedKinds.has(row.kind) &&
        (!acceptedIds || acceptedIds.has(row.id)),
    );
  }

  async readIndex(): Promise<ReplicaHostIndex[]> {
    const grouped = new Map<string, ReplicaRow[]>();
    for (const row of this.rows.values()) {
      const rows = grouped.get(row.serverId) ?? [];
      rows.push(row);
      grouped.set(row.serverId, rows);
    }
    return [...grouped].map(([serverId, rows]) => ({
      serverId,
      rows: rows.map((row) => ({
        ...row,
        bytes: new TextEncoder().encode(row.payload).byteLength,
      })),
    }));
  }

  async apply(changes: ReplicaRowChanges): Promise<void> {
    if (this.nextWriteFailure) {
      const failure = this.nextWriteFailure;
      this.nextWriteFailure = null;
      throw failure;
    }
    this.changes.push(changes);
    for (const key of changes.deletes) this.rows.delete(this.key(key));
    for (const row of changes.upserts) this.rows.set(this.key(row), row);
  }

  async deleteHost(serverId: string): Promise<void> {
    for (const [key, row] of this.rows) {
      if (row.serverId === serverId) this.rows.delete(key);
    }
  }

  async renameHost(oldServerId: string, newServerId: string): Promise<void> {
    const moved = [...this.rows.values()].filter((row) => row.serverId === oldServerId);
    for (const row of moved) {
      this.rows.delete(this.key(row));
      const renamed = { ...row, serverId: newServerId };
      this.rows.set(this.key(renamed), renamed);
    }
  }

  async clear(): Promise<void> {
    this.rows.clear();
  }
}

function agent(id: string): Agent {
  return normalizeAgentSnapshot(
    {
      id,
      provider: "codex",
      cwd: "/repo",
      workspaceId: "workspace-1",
      model: null,
      createdAt: "2026-12-28T00:00:00.000Z",
      updatedAt: "2026-12-28T00:01:00.000Z",
      lastUserMessageAt: null,
      status: "idle",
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
      title: null,
      labels: {},
    },
    "lane-host",
  );
}

function timeline(text: string): CachedTimeline {
  return {
    agentId: "agent-1",
    items: [
      {
        kind: "assistant_message",
        id: `assistant-${text}`,
        text,
        timestamp: new Date("2026-12-28T00:00:00.000Z"),
      },
    ],
    range: { epoch: "epoch-1", startSeq: 1, endSeq: 1 },
    hasOlder: false,
  };
}

describe("replica cache lane D recovery workflows", () => {
  it("replays a failed directory commit, then persists the recovered baseline and checkpoint", async () => {
    const storage = new LaneRowStore();
    const cache = new ReplicaCache(storage, { clearLegacyCache: async () => undefined });
    cache.setHosts(["lane-host"]);
    storage.nextWriteFailure = new Error("offline storage");
    cache.commitDirectoryMutations(
      "lane-host",
      [{ kind: "agent", type: "upsert", id: "agent-1", value: agent("agent-1") }],
      { agents: { generation: "g-1", afterSeq: 4 } },
    );

    await cache.flush();
    expect(storage.rows.size).toBe(0);

    cache.setHosts(["lane-host"]);
    cache.commitDirectoryMutations(
      "lane-host",
      [{ kind: "agent", type: "upsert", id: "agent-1", value: agent("agent-1") }],
      { agents: { generation: "g-1", afterSeq: 4 } },
    );
    await cache.flush();
    const directory = await cache.readDirectory("lane-host");
    expect([...directory.agents.keys()]).toEqual(["agent-1"]);
    expect(directory.checkpoint).toEqual({ agents: { generation: "g-1", afterSeq: 4 } });
    expect(storage.changes).toHaveLength(1);
  });

  it("rejects an obsolete in-flight timeline read and returns the newer committed row", async () => {
    const storage = new LaneRowStore();
    const cache = new ReplicaCache(storage, { clearLegacyCache: async () => undefined });
    cache.setHosts(["lane-host"]);
    cache.commitTimeline("lane-host", "agent-1", timeline("old"));
    await cache.flush();

    const gate = deferred();
    storage.readGate = gate.promise;
    const pendingRead = cache.readTimeline("lane-host", "agent-1");
    cache.commitTimeline("lane-host", "agent-1", timeline("new"));
    await cache.flush();
    gate.resolve();

    await expect(pendingRead).resolves.toMatchObject({
      agentId: "agent-1",
      items: [{ kind: "assistant_message", text: "new" }],
    });
  });

  it("drops stale host rows after server reconciliation while preserving the moved timeline identity", async () => {
    const storage = new LaneRowStore();
    const cache = new ReplicaCache(storage, { clearLegacyCache: async () => undefined });
    cache.setHosts(["temporary"]);
    cache.commitDirectoryMutations("temporary", [
      { kind: "agent", type: "upsert", id: "agent-1", value: agent("agent-1") },
    ]);
    cache.commitTimeline("temporary", "agent-1", timeline("before rename"));
    await cache.flush();

    cache.reconcileServerId("temporary", "canonical");
    await cache.flush();
    const moved = await cache.readTimeline("canonical", "agent-1");
    const old = await cache.readTimeline("temporary", "agent-1");

    expect(moved).toMatchObject({
      agentId: "agent-1",
      items: [{ kind: "assistant_message", text: "before rename" }],
    });
    expect(old).toBeUndefined();
    expect((await cache.readDirectory("canonical")).agents.has("agent-1")).toBe(true);
  });
});
