import { describe, expect, it } from "vitest";
import type { ReplicaHostIndex, ReplicaRow, ReplicaRowChanges, ReplicaRowStore } from "./row-store";
import { ReplicaCache, type CachedTimeline } from ".";

class MemoryRowStore implements ReplicaRowStore {
  readonly rows = new Map<string, ReplicaRow>();
  failNext = false;
  failAll = false;
  writes = 0;

  private key(row: Pick<ReplicaRow, "serverId" | "kind" | "id">): string {
    return `${row.serverId}:${row.kind}:${row.id}`;
  }

  async open(): Promise<void> {}

  async read(serverId: string, kinds: readonly ReplicaRow["kind"][], ids?: readonly string[]) {
    const allowedKinds = new Set(kinds);
    const allowedIds = ids ? new Set(ids) : null;
    return [...this.rows.values()].filter(
      (row) =>
        row.serverId === serverId &&
        allowedKinds.has(row.kind) &&
        (allowedIds === null || allowedIds.has(row.id)),
    );
  }

  async readIndex(): Promise<ReplicaHostIndex[]> {
    const grouped = new Map<string, ReplicaHostIndex["rows"]>();
    for (const row of this.rows.values()) {
      const rows = grouped.get(row.serverId) ?? [];
      rows.push({
        serverId: row.serverId,
        kind: row.kind,
        id: row.id,
        bytes: new TextEncoder().encode(row.payload).byteLength,
      });
      grouped.set(row.serverId, rows);
    }
    return [...grouped].map(([serverId, rows]) => ({ serverId, rows }));
  }

  async apply(changes: ReplicaRowChanges): Promise<void> {
    this.writes += 1;
    if (this.failAll || this.failNext) {
      this.failNext = false;
      throw new Error("memory storage unavailable");
    }
    for (const row of changes.deletes) this.rows.delete(this.key(row));
    for (const row of changes.upserts) this.rows.set(this.key(row), row);
  }

  async deleteHost(serverId: string): Promise<void> {
    for (const [key, row] of this.rows) {
      if (row.serverId === serverId) this.rows.delete(key);
    }
  }

  async renameHost(oldServerId: string, newServerId: string): Promise<void> {
    const moved = [...this.rows.values()].filter((row) => row.serverId === oldServerId);
    await this.deleteHost(oldServerId);
    for (const row of moved)
      this.rows.set(this.key({ ...row, serverId: newServerId }), { ...row, serverId: newServerId });
  }

  async clear(): Promise<void> {
    this.rows.clear();
  }
}

function timeline(agentId: string, text: string): CachedTimeline {
  return {
    agentId,
    items: [
      {
        kind: "assistant_message",
        id: `${agentId}-message`,
        text,
        timestamp: new Date("2026-12-30T00:00:00.000Z"),
      },
    ],
    range: null,
    hasOlder: false,
  };
}

function cache(store: MemoryRowStore): ReplicaCache {
  return new ReplicaCache(store, { clearLegacyCache: async () => {} });
}

function expectAssistantMessageText(cached: CachedTimeline | undefined, expected: string): void {
  expect(cached).not.toBeUndefined();
  if (!cached) throw new Error("Expected a cached timeline");
  const item = cached.items[0];
  expect(item?.kind).toBe("assistant_message");
  if (!item || item.kind !== "assistant_message") {
    throw new Error("Expected an assistant message item");
  }
  expect(item.text).toBe(expected);
}

describe("ReplicaCache upstream AG223 lifecycle", () => {
  it("keeps same timeline ids isolated across hosts and moves an active cache scope", async () => {
    const store = new MemoryRowStore();
    const replica = cache(store);
    replica.setHosts(["host-a", "host-b"]);
    replica.commitTimeline("host-a", "agent-1", timeline("agent-1", "A"));
    replica.commitTimeline("host-b", "agent-1", timeline("agent-1", "B"));
    await replica.flush();

    expectAssistantMessageText(await replica.readTimeline("host-a", "agent-1"), "A");
    expectAssistantMessageText(await replica.readTimeline("host-b", "agent-1"), "B");

    replica.reconcileServerId("host-a", "host-c");
    await replica.flush();

    expect(await replica.readTimeline("host-a", "agent-1")).toBeUndefined();
    expectAssistantMessageText(await replica.readTimeline("host-c", "agent-1"), "A");
    expectAssistantMessageText(await replica.readTimeline("host-b", "agent-1"), "B");
  });

  it("retains pending writes across a transient failure and persists them on the next flush", async () => {
    const store = new MemoryRowStore();
    const replica = cache(store);
    replica.setHosts(["host-a"]);
    store.failNext = true;
    replica.commitTimeline("host-a", "agent-1", timeline("agent-1", "retry"));

    await replica.flush();
    expect(store.rows.size).toBe(0);
    const writesAfterFailure = store.writes;

    await replica.flush();

    expect(store.writes).toBe(writesAfterFailure + 1);
    expectAssistantMessageText(await replica.readTimeline("host-a", "agent-1"), "retry");
  });

  it("drops all storage and pending scope state when a host is removed", async () => {
    const store = new MemoryRowStore();
    const replica = cache(store);
    replica.setHosts(["host-a", "host-b"]);
    replica.commitTimeline("host-a", "agent-1", timeline("agent-1", "remove me"));
    replica.commitTimeline("host-b", "agent-1", timeline("agent-1", "keep me"));
    await replica.flush();

    replica.setHosts(["host-b"]);
    await replica.flush();

    expect(await replica.readTimeline("host-a", "agent-1")).toBeUndefined();
    expectAssistantMessageText(await replica.readTimeline("host-b", "agent-1"), "keep me");
    expect([...store.rows.keys()]).toEqual(["host-b:timeline:agent-1"]);
  });
});
