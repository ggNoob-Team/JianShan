import { describe, expect, it } from "vitest";
import type { ReplicaHostIndex, ReplicaRow, ReplicaRowChanges, ReplicaRowStore } from "./row-store";
import { ReplicaCache, type CachedTimeline } from "./index";
import { createUserMessage, type StreamItem } from "@/types/stream";

class MemoryRowStore implements ReplicaRowStore {
  readonly rows = new Map<string, ReplicaRow>();
  failNextApply = false;

  private key(row: Pick<ReplicaRow, "serverId" | "kind" | "id">): string {
    return `${row.serverId}:${row.kind}:${row.id}`;
  }

  async open(): Promise<void> {}

  async read(
    serverId: string,
    kinds: readonly ReplicaRow["kind"][],
    ids?: readonly string[],
  ): Promise<ReplicaRow[]> {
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
    const hosts = new Map<string, ReplicaRow[]>();
    for (const row of this.rows.values()) {
      const rows = hosts.get(row.serverId) ?? [];
      rows.push(row);
      hosts.set(row.serverId, rows);
    }
    return [...hosts].map(([serverId, rows]) => ({
      serverId,
      rows: rows.map((row) => ({
        ...row,
        bytes: new TextEncoder().encode(row.payload).byteLength,
      })),
    }));
  }

  async apply(changes: ReplicaRowChanges): Promise<void> {
    if (this.failNextApply) {
      this.failNextApply = false;
      throw new Error("storage unavailable");
    }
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

const serverId = "server-1";
const agentId = "agent-1";

function timeline(items: StreamItem[], range: CachedTimeline["range"] = null): CachedTimeline {
  return { agentId, items, range, hasOlder: range !== null };
}

function assistant(text: string, seq: number): StreamItem {
  return {
    kind: "assistant_message",
    id: `assistant-${seq}`,
    text,
    timestamp: new Date(1000 + seq),
    timelineCursor: { epoch: "epoch-1", seq, anchorSeq: seq },
  };
}

describe("replica cache state flows", () => {
  it("restores a failed timeline write and persists it on the next explicit retry", async () => {
    const store = new MemoryRowStore();
    const cache = new ReplicaCache(store, { clearLegacyCache: async () => undefined });
    cache.setHosts([serverId]);
    cache.commitTimeline(
      serverId,
      agentId,
      timeline([assistant("first", 1)], {
        epoch: "epoch-1",
        startSeq: 1,
        endSeq: 1,
      }),
    );
    store.failNextApply = true;

    await cache.flush();
    expect(store.rows.size).toBe(0);

    cache.setHosts([serverId]);
    cache.commitTimeline(
      serverId,
      agentId,
      timeline([assistant("first", 1)], { epoch: "epoch-1", startSeq: 1, endSeq: 1 }),
    );
    await cache.flush();
    expect(await cache.readTimeline(serverId, agentId)).toEqual(
      timeline([assistant("first", 1)], { epoch: "epoch-1", startSeq: 1, endSeq: 1 }),
    );
  });

  it("drops optimistic user messages while retaining canonical timeline rows during serialization", async () => {
    const store = new MemoryRowStore();
    const cache = new ReplicaCache(store, { clearLegacyCache: async () => undefined });
    cache.setHosts([serverId]);
    const optimistic = createUserMessage({
      id: "local-1",
      clientMessageId: "local-1",
      text: "sending",
      timestamp: new Date(1000),
    });
    cache.commitTimeline(serverId, agentId, timeline([optimistic, assistant("canonical", 2)]));

    await cache.flush();

    expect(await cache.readTimeline(serverId, agentId)).toEqual(
      timeline([assistant("canonical", 2)], null),
    );
  });

  it("moves a cached host and its pending timeline identity together during server reconciliation", async () => {
    const store = new MemoryRowStore();
    const cache = new ReplicaCache(store, { clearLegacyCache: async () => undefined });
    cache.setHosts([serverId]);
    cache.commitTimeline(serverId, agentId, timeline([assistant("migrated", 3)]));
    await cache.flush();

    cache.reconcileServerId(serverId, "server-2");
    await cache.flush();

    expect(await cache.readTimeline(serverId, agentId)).toBeUndefined();
    expect(await cache.readTimeline("server-2", agentId)).toEqual(
      timeline([assistant("migrated", 3)], null),
    );
  });

  it("removes durable rows when a host leaves the active registry and ignores later commits for it", async () => {
    const store = new MemoryRowStore();
    const cache = new ReplicaCache(store, { clearLegacyCache: async () => undefined });
    cache.setHosts([serverId]);
    cache.commitTimeline(serverId, agentId, timeline([assistant("before removal", 4)]));
    await cache.flush();

    cache.setHosts([]);
    cache.commitTimeline(serverId, agentId, timeline([assistant("after removal", 5)]));
    await cache.flush();

    expect(store.rows.size).toBe(0);
    const reopened = new ReplicaCache(store, { clearLegacyCache: async () => undefined });
    reopened.setHosts([serverId]);
    expect(await reopened.readTimeline(serverId, agentId)).toBeUndefined();
  });
});
