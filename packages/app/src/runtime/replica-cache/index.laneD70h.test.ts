import { describe, expect, it } from "vitest";
import { ReplicaCache, type CachedDirectory } from ".";
import type { ReplicaHostIndex, ReplicaRow, ReplicaRowChanges, ReplicaRowStore } from "./row-store";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import type { Agent } from "@/stores/session-store";

class RowStore implements ReplicaRowStore {
  readonly rows = new Map<string, ReplicaRow>();
  readonly applied: ReplicaRowChanges[] = [];

  private key(row: Pick<ReplicaRow, "serverId" | "kind" | "id">): string {
    return `${row.serverId}:${row.kind}:${row.id}`;
  }
  async open(): Promise<void> {}
  async read(
    serverId: string,
    kinds: readonly ReplicaRow["kind"][],
    ids?: readonly string[],
  ): Promise<ReplicaRow[]> {
    const allowedKinds = new Set(kinds);
    const allowedIds = ids ? new Set(ids) : null;
    return [...this.rows.values()].filter(
      (row) =>
        row.serverId === serverId &&
        allowedKinds.has(row.kind) &&
        (!allowedIds || allowedIds.has(row.id)),
    );
  }
  async readIndex(): Promise<ReplicaHostIndex[]> {
    return [
      {
        serverId: "lane-h",
        rows: [...this.rows.values()].map((row) => ({
          serverId: row.serverId,
          kind: row.kind,
          id: row.id,
          bytes: new TextEncoder().encode(row.payload).byteLength,
        })),
      },
    ];
  }
  async apply(changes: ReplicaRowChanges): Promise<void> {
    this.applied.push(changes);
    for (const key of changes.deletes) this.rows.delete(this.key(key));
    for (const row of changes.upserts) this.rows.set(this.key(row), row);
  }
  async deleteHost(serverId: string): Promise<void> {
    for (const [key, row] of this.rows) if (row.serverId === serverId) this.rows.delete(key);
  }
  async renameHost(oldServerId: string, newServerId: string): Promise<void> {
    const rows = [...this.rows.values()].filter((row) => row.serverId === oldServerId);
    for (const row of rows) {
      this.rows.delete(this.key(row));
      const moved = { ...row, serverId: newServerId };
      this.rows.set(this.key(moved), moved);
    }
  }
  async clear(): Promise<void> {
    this.rows.clear();
  }
}

function makeAgent(id: string): Agent {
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
      title: id,
      labels: {},
    },
    "lane-h",
  );
}

function directory(agentId: string): CachedDirectory {
  return {
    agents: new Map([[agentId, makeAgent(agentId)]]),
    workspaces: new Map(),
    projects: new Map(),
    checkpoint: { agents: { generation: "g", afterSeq: 3 } },
  };
}

describe("replica cache lane D70h", () => {
  it("replaces a directory baseline without deleting an independently committed timeline", async () => {
    const storage = new RowStore();
    const cache = new ReplicaCache(storage, { clearLegacyCache: async () => undefined });
    cache.setHosts(["lane-h"]);
    cache.commitDirectoryMutations("lane-h", [
      { kind: "agent", type: "upsert", id: "old", value: makeAgent("old") },
    ]);
    cache.commitTimeline("lane-h", "old", {
      agentId: "old",
      items: [{ kind: "assistant_message", id: "reply", text: "keep", timestamp: new Date(0) }],
      range: null,
      hasOlder: false,
    });
    await cache.flush();

    cache.replaceDirectoryBaseline("lane-h", directory("new"));
    await cache.flush();

    const result = await cache.readDirectory("lane-h");
    expect([...result.agents.keys()]).toEqual(["new"]);
    expect(result.checkpoint).toEqual({ agents: { generation: "g", afterSeq: 3 } });
    expect(await cache.readTimeline("lane-h", "old")).toMatchObject({
      agentId: "old",
      items: [{ kind: "assistant_message", text: "keep" }],
    });
  });

  it("repairs corrupt directory and checkpoint rows while retaining valid rows", async () => {
    const storage = new RowStore();
    storage.rows.set("lane-h:agent:valid", {
      serverId: "lane-h",
      kind: "agent",
      id: "valid",
      payload: JSON.stringify({ snapshot: { id: "wrong" } }),
    });
    storage.rows.set("lane-h:checkpoint:singleton", {
      serverId: "lane-h",
      kind: "checkpoint",
      id: "singleton",
      payload: "not-json",
    });
    const cache = new ReplicaCache(storage, { clearLegacyCache: async () => undefined });
    cache.setHosts(["lane-h"]);

    const directoryResult = await cache.readDirectory("lane-h");
    expect(directoryResult.agents).toEqual(new Map());
    expect(directoryResult.checkpoint).toBeUndefined();
    expect(storage.applied.at(-1)?.deletes.map((row) => `${row.kind}:${row.id}`)).toEqual([
      "agent:valid",
      "checkpoint:singleton",
    ]);
  });
});
