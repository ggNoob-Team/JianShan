import { IDBKeyRange as FakeIDBKeyRange, indexedDB as fakeIndexedDb } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import type { ReplicaRow, ReplicaRowChanges } from "./row-store";
import { createIndexedDbReplicaRowStore } from "./row-store.web";

const DIRECTORY_KINDS = ["agent", "checkpoint", "project", "workspace"] as const;
let databaseSequence = 0;

globalThis.indexedDB = fakeIndexedDb;
globalThis.IDBKeyRange = FakeIDBKeyRange;

function databaseName(prefix: string): string {
  databaseSequence += 1;
  return `replica-row-store-upstream-ag-${prefix}-${databaseSequence}`;
}

function row(serverId: string, kind: ReplicaRow["kind"], id: string, payload: string): ReplicaRow {
  return { serverId, kind, id, payload };
}

function changes(upserts: ReplicaRow[], deletes: ReplicaRow[] = []): ReplicaRowChanges {
  return { upserts, deletes };
}

function openBlockingDatabase(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = fakeIndexedDb.open(name, 1);
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });
}

describe("IndexedDB replica row store upstream behavior", () => {
  it("commits concurrent transactions from separate store instances without mixing host keys", async () => {
    const name = databaseName("concurrent");
    const first = createIndexedDbReplicaRowStore({ databaseName: name, schemaVersion: 1 });
    const second = createIndexedDbReplicaRowStore({ databaseName: name, schemaVersion: 1 });
    await first.open();
    await second.open();

    await Promise.all([
      first.apply(
        changes([
          row("scope-a", "agent", "same-id", "from-a"),
          row("scope-a", "workspace", "workspace-a", "workspace-a"),
        ]),
      ),
      second.apply(
        changes([
          row("scope-b", "agent", "same-id", "from-b"),
          row("scope-b", "project", "project-b", "project-b"),
        ]),
      ),
    ]);

    const [scopeA, scopeB, index] = await Promise.all([
      first.read("scope-a", ["agent", "workspace"]),
      second.read("scope-b", ["agent", "project"]),
      first.readIndex(),
    ]);

    expect(scopeA).toEqual([
      row("scope-a", "agent", "same-id", "from-a"),
      row("scope-a", "workspace", "workspace-a", "workspace-a"),
    ]);
    expect(scopeB).toEqual([
      row("scope-b", "agent", "same-id", "from-b"),
      row("scope-b", "project", "project-b", "project-b"),
    ]);
    expect(index).toEqual([
      {
        serverId: "scope-a",
        rows: [
          { serverId: "scope-a", kind: "agent", id: "same-id", bytes: 6 },
          { serverId: "scope-a", kind: "workspace", id: "workspace-a", bytes: 11 },
        ],
      },
      {
        serverId: "scope-b",
        rows: [
          { serverId: "scope-b", kind: "agent", id: "same-id", bytes: 6 },
          { serverId: "scope-b", kind: "project", id: "project-b", bytes: 9 },
        ],
      },
    ]);
  });

  it("retries opening after a blocked transaction and then serves the isolated database", async () => {
    const name = databaseName("retry");
    const blocker = await openBlockingDatabase(name);
    const store = createIndexedDbReplicaRowStore({ databaseName: name, schemaVersion: 1 });

    await expect(store.open()).rejects.toThrow("blocked");
    blocker.close();

    await store.open();
    await store.apply(changes([row("retry-host", "agent", "agent-1", "recovered")]));

    expect(await store.read("retry-host", ["agent"])).toEqual([
      row("retry-host", "agent", "agent-1", "recovered"),
    ]);
  });

  it("rejects a stale directory epoch without deleting newer rows from another scope", async () => {
    const name = databaseName("epoch");
    const writer = createIndexedDbReplicaRowStore({ databaseName: name, schemaVersion: 1 });
    const concurrentWriter = createIndexedDbReplicaRowStore({
      databaseName: name,
      schemaVersion: 1,
    });
    await writer.open();
    await concurrentWriter.open();

    const checkpoint = row("epoch-host", "checkpoint", "singleton", '{"epoch":"first"}');
    const workspace = row("epoch-host", "workspace", "workspace-1", "first workspace");
    await writer.apply(changes([checkpoint, workspace]), {
      directoryBaselines: new Set(["epoch-host"]),
    });
    expect(await writer.read("epoch-host", DIRECTORY_KINDS)).toEqual([checkpoint, workspace]);
    expect(await concurrentWriter.read("epoch-host", DIRECTORY_KINDS)).toEqual([
      checkpoint,
      workspace,
    ]);

    const newerWorkspace = row("epoch-host", "workspace", "workspace-1", "newer workspace");
    await concurrentWriter.apply(changes([newerWorkspace]), { directoryBaselines: new Set() });

    const staleChanges = changes([
      row("epoch-host", "checkpoint", "singleton", '{"epoch":"stale"}'),
      row("epoch-host", "workspace", "workspace-1", "stale workspace"),
    ]);
    const accepted = await writer.apply(staleChanges, { directoryBaselines: new Set() });

    expect(accepted).toEqual({ upserts: [], deletes: [] });
    expect(await writer.read("epoch-host", DIRECTORY_KINDS)).toEqual([checkpoint, newerWorkspace]);
  });

  it("keeps a failed pre-open read isolated, then succeeds after the same store is opened", async () => {
    const name = databaseName("lifecycle");
    const store = createIndexedDbReplicaRowStore({ databaseName: name, schemaVersion: 1 });

    await expect(store.read("not-open", ["agent"])).rejects.toThrow(
      "Replica row store has not been opened",
    );

    await store.open();
    await store.apply(changes([row("lifecycle-host", "timeline", "agent-1", "epoch-1")]));

    expect(await store.read("lifecycle-host", ["timeline"])).toEqual([
      row("lifecycle-host", "timeline", "agent-1", "epoch-1"),
    ]);
  });
});
