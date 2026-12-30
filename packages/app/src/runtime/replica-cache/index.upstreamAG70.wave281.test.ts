import { describe, expect, it } from "vitest";
import type { ReplicaHostIndex, ReplicaRow, ReplicaRowChanges, ReplicaRowStore } from "./row-store";
import { ReplicaCache, type CachedDirectory, type CachedTimeline } from ".";

class MemoryRows implements ReplicaRowStore {
  readonly rows = new Map<string, ReplicaRow>();
  readonly applies: ReplicaRowChanges[] = [];
  private key(row: Pick<ReplicaRow, "serverId" | "kind" | "id">): string {
    return `${row.serverId}:${row.kind}:${row.id}`;
  }
  async open(): Promise<void> {}
  async read(serverId: string, kinds: readonly ReplicaRow["kind"][], ids?: readonly string[]) {
    return [...this.rows.values()].filter(
      (row) =>
        row.serverId === serverId && kinds.includes(row.kind) && (!ids || ids.includes(row.id)),
    );
  }
  async readIndex(): Promise<ReplicaHostIndex[]> {
    const grouped = new Map<string, ReplicaHostIndex["rows"]>();
    for (const row of this.rows.values()) {
      const list = grouped.get(row.serverId) ?? [];
      list.push({ serverId: row.serverId, kind: row.kind, id: row.id, bytes: row.payload.length });
      grouped.set(row.serverId, list);
    }
    return [...grouped].map(([serverId, rows]) => ({ serverId, rows }));
  }
  async apply(changes: ReplicaRowChanges): Promise<void> {
    this.applies.push(changes);
    for (const row of changes.deletes) this.rows.delete(this.key(row));
    for (const row of changes.upserts) this.rows.set(this.key(row), row);
  }
  async deleteHost(serverId: string): Promise<void> {
    for (const [key, row] of this.rows) if (row.serverId === serverId) this.rows.delete(key);
  }
  async renameHost(oldServerId: string, newServerId: string): Promise<void> {
    const rows = [...this.rows.values()].filter((row) => row.serverId === oldServerId);
    await this.deleteHost(oldServerId);
    for (const row of rows)
      this.rows.set(this.key({ ...row, serverId: newServerId }), { ...row, serverId: newServerId });
  }
  async clear(): Promise<void> {
    this.rows.clear();
  }
}

function timeline(text: string): CachedTimeline {
  return {
    agentId: "agent-1",
    items: [
      {
        kind: "assistant_message",
        id: "message-1",
        text,
        timestamp: new Date("2026-12-30T00:00:00.000Z"),
      },
    ],
    range: null,
    hasOlder: false,
  };
}

describe("ReplicaCache upstream AG281 recovery branches", () => {
  it("repairs a malformed directory entity and removes only its invalid persisted row", async () => {
    const store = new MemoryRows();
    store.rows.set("host-a:agent:agent-1", {
      serverId: "host-a",
      kind: "agent",
      id: "agent-1",
      payload: "{invalid",
    });
    const cache = new ReplicaCache(store, { clearLegacyCache: async () => {} });
    cache.setHosts(["host-a"]);

    const directory = await cache.readDirectory("host-a");
    await cache.flush();

    expect(directory.agents.size).toBe(0);
    expect(store.rows.has("host-a:agent:agent-1")).toBe(false);
    expect(store.applies.length).toBeGreaterThan(0);
  });

  it("ignores inactive commits, preserves timelines during a baseline replacement, and retries the baseline persist", async () => {
    const store = new MemoryRows();
    const cache = new ReplicaCache(store, { clearLegacyCache: async () => {} });
    cache.setHosts(["host-a", "host-b"]);
    cache.commitTimeline("host-b", "agent-1", timeline("independent"));
    await cache.flush();
    cache.setHosts(["host-a"]);

    cache.commitTimeline("host-b", "agent-1", timeline("ignored"));
    cache.replaceDirectoryBaseline("host-a", {
      agents: new Map(),
      workspaces: new Map(),
      projects: new Map(),
    } satisfies CachedDirectory);
    await cache.flush();

    expect(await cache.readTimeline("host-b", "agent-1")).toBeUndefined();
    expect(store.rows.has("host-a:timeline:agent-1")).toBe(false);
    const wroteTimeline = store.applies
      .flatMap((change) => change.upserts)
      .some((row) => row.kind === "timeline");
    expect(wroteTimeline).toBe(true);
  });
});
