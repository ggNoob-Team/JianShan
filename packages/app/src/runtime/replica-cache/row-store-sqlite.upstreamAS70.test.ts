import { describe, expect, test } from "vitest";

import type { ReplicaRow, ReplicaRowChanges, ReplicaRowKey } from "./row-store";
import {
  createSqliteReplicaRowStore,
  type ReplicaSqliteConnection,
  type ReplicaSqliteDriver,
  type SqliteValue,
} from "./row-store-sqlite";
import { createNodeSqliteDriver } from "./row-store-sqlite.test-driver";

function row(serverId: string, kind: ReplicaRow["kind"], id: string, payload: string): ReplicaRow {
  return { serverId, kind, id, payload };
}

function changes(upserts: ReplicaRow[], deletes: ReplicaRowKey[] = []): ReplicaRowChanges {
  return { upserts, deletes };
}

function createFaultInjectingDriver(): {
  driver: ReplicaSqliteDriver;
  failPayload: { value: string | null };
} {
  const base = createNodeSqliteDriver();
  const failPayload = { value: null as string | null };

  function wrap(connection: ReplicaSqliteConnection): ReplicaSqliteConnection {
    return {
      exec: (sql) => connection.exec(sql),
      run: async (sql, params = []) => {
        if (failPayload.value !== null && params.includes(failPayload.value)) {
          throw new Error(`synthetic SQLite write failure for ${failPayload.value}`);
        }
        await connection.run(sql, params);
      },
      all: <Row>(sql: string, params: readonly SqliteValue[] = []) =>
        connection.all<Row>(sql, params),
      transaction: (operation) =>
        connection.transaction((transaction) => operation(wrap(transaction))),
    };
  }

  return {
    failPayload,
    driver: {
      open: async () => wrap(await base.open()),
    },
  };
}

describe("SQLite replica row store persistence", () => {
  test("reopens the same SQLite backing store and preserves isolated indexed rows", async () => {
    const driver = createNodeSqliteDriver();
    const first = createSqliteReplicaRowStore(driver, 7);

    await expect(first.read("server-a", ["agent"])).rejects.toThrow(
      "Replica row store has not been opened",
    );
    await first.open();
    await first.apply(
      changes([
        row("server-a", "agent", "agent-1", '{"status":"running"}'),
        row("server-a", "timeline", "agent-1", "é😀中"),
        row("server-b", "project", "project-1", "other host"),
      ]),
    );

    expect(await first.read("server-a", ["timeline"], ["agent-1"])).toEqual([
      row("server-a", "timeline", "agent-1", "é😀中"),
    ]);
    expect(await first.read("server-a", [], ["agent-1"])).toEqual([]);
    expect(await first.readIndex()).toEqual([
      {
        serverId: "server-a",
        rows: [
          { serverId: "server-a", kind: "agent", id: "agent-1", bytes: 20 },
          { serverId: "server-a", kind: "timeline", id: "agent-1", bytes: 9 },
        ],
      },
      {
        serverId: "server-b",
        rows: [{ serverId: "server-b", kind: "project", id: "project-1", bytes: 10 }],
      },
    ]);

    const reopened = createSqliteReplicaRowStore(driver, 7);
    await reopened.open();
    expect(await reopened.read("server-a", ["agent", "timeline"])).toEqual([
      row("server-a", "agent", "agent-1", '{"status":"running"}'),
      row("server-a", "timeline", "agent-1", "é😀中"),
    ]);

    await reopened.apply(
      changes(
        [row("server-a", "agent", "agent-1", '{"status":"idle"}')],
        [{ serverId: "server-b", kind: "project", id: "project-1" }],
      ),
    );
    expect(await first.read("server-a", ["agent"])).toEqual([
      row("server-a", "agent", "agent-1", '{"status":"idle"}'),
    ]);
    expect(await first.read("server-b", ["project"])).toEqual([]);
  });

  test("rolls back a failed apply atomically and recovers for the next transaction", async () => {
    const { driver, failPayload } = createFaultInjectingDriver();
    const store = createSqliteReplicaRowStore(driver, 3);
    await store.open();
    await store.apply(changes([row("server-a", "agent", "kept", "before")]));

    failPayload.value = "must-roll-back";
    await expect(
      store.apply(
        changes([
          row("server-a", "agent", "written-first", "would-be-rolled-back"),
          row("server-a", "workspace", "failed", "must-roll-back"),
        ]),
      ),
    ).rejects.toThrow("synthetic SQLite write failure for must-roll-back");

    expect(await store.read("server-a", ["agent", "workspace"])).toEqual([
      row("server-a", "agent", "kept", "before"),
    ]);
    expect(await store.readIndex()).toEqual([
      {
        serverId: "server-a",
        rows: [{ serverId: "server-a", kind: "agent", id: "kept", bytes: 6 }],
      },
    ]);

    failPayload.value = null;
    await store.apply(
      changes([
        row("server-a", "agent", "written-first", "recovered"),
        row("server-a", "workspace", "recovered", "after failure"),
      ]),
    );
    expect(await store.read("server-a", ["agent", "workspace"])).toEqual([
      row("server-a", "agent", "kept", "before"),
      row("server-a", "agent", "written-first", "recovered"),
      row("server-a", "workspace", "recovered", "after failure"),
    ]);
  });
});
