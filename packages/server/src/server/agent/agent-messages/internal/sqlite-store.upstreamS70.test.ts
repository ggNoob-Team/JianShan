import { createTempDir, removeTempDir } from "../../../../test-utils/temp-dir.js";
import { afterEach, describe, expect, test } from "vitest";
import { join } from "node:path";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { openDaemonDatabase, type DaemonDatabase } from "../../../database/index.js";
import {
  agentMessageQueueSchema,
  createSqliteAgentMessageQueueStore,
  type EnqueueStoreInput,
} from "../index.js";

const databases: DaemonDatabase[] = [];
const temporaryHomes: string[] = [];

function input(overrides: Partial<EnqueueStoreInput> = {}): EnqueueStoreInput {
  return {
    id: overrides.id ?? "message-1",
    recipientId: overrides.recipientId ?? "agent-sqlite",
    enqueuedAt: overrides.enqueuedAt ?? "2026-12-29T00:00:00.000Z",
    text: overrides.text ?? "payload",
    attachments: overrides.attachments ?? [],
    source: overrides.source === undefined ? null : overrides.source,
    unarchive: overrides.unarchive ?? true,
    clearPendingPermissions: overrides.clearPendingPermissions ?? false,
    urgency: overrides.urgency === undefined ? null : overrides.urgency,
    held: overrides.held ?? false,
    ...(overrides.sessionMode === undefined ? {} : { sessionMode: overrides.sessionMode }),
    ...(overrides.providerSwitch === undefined ? {} : { providerSwitch: overrides.providerSwitch }),
    ...(overrides.fingerprint === undefined ? {} : { fingerprint: overrides.fingerprint }),
    ...(overrides.insertBeforeId === undefined ? {} : { insertBeforeId: overrides.insertBeforeId }),
  };
}

async function openStore(home?: string): Promise<{
  home: string;
  database: DaemonDatabase;
  store: ReturnType<typeof createSqliteAgentMessageQueueStore>;
}> {
  const resolvedHome =
    home ?? (await createTempDir("paseo-agent-message-sqlite-upstream-", { cleanup: "manual" }));
  if (!home) temporaryHomes.push(resolvedHome);
  const database = openDaemonDatabase({
    path: join(resolvedHome, "paseo.db"),
    modules: [agentMessageQueueSchema],
    logger: createTestLogger(),
  });
  databases.push(database);
  return { home: resolvedHome, database, store: createSqliteAgentMessageQueueStore(database) };
}

afterEach(async () => {
  for (const database of databases.splice(0).toReversed()) database.close();
  for (const home of temporaryHomes.splice(0)) await removeTempDir(home);
});

describe("SQLite agent message queue upstream durability", () => {
  test("reopen preserves idempotent payloads and sequence ordering", async () => {
    const first = await openStore();
    await first.store.enqueue(input({ id: "message-1", text: "original", fingerprint: "fp-1" }));
    await first.store.enqueue(input({ id: "message-2", text: "second" }));
    first.database.close();
    databases.splice(databases.indexOf(first.database), 1);

    const reopened = await openStore(first.home);
    const duplicate = await reopened.store.enqueue(
      input({ id: "message-1", text: "mutated duplicate", fingerprint: "fp-1" }),
    );
    const third = await reopened.store.enqueue(input({ id: "message-3", text: "third" }));

    expect(duplicate).toEqual({
      status: "duplicate",
      record: expect.objectContaining({
        id: "message-1",
        seq: 1,
        text: "original",
        fingerprint: "fp-1",
      }),
    });
    expect(third).toMatchObject({ status: "inserted", record: { id: "message-3", seq: 3 } });
    expect(
      (await reopened.store.listByRecipient("agent-sqlite")).map((item) => [
        item.id,
        item.seq,
        item.text,
      ]),
    ).toEqual([
      ["message-1", 1, "original"],
      ["message-2", 2, "second"],
      ["message-3", 3, "third"],
    ]);
  });

  test("rejecting invalid input does not consume a recipient sequence or leave a row", async () => {
    const { store } = await openStore();
    await store.enqueue(input({ id: "message-1" }));

    await expect(store.enqueue(input({ id: "", text: "invalid" }))).rejects.toThrow(
      "Queued message id must be non-empty",
    );
    await expect(store.enqueue(input({ id: "message-2", enqueuedAt: "" }))).rejects.toThrow(
      "Queued message enqueuedAt must be non-empty",
    );

    const recovered = await store.enqueue(input({ id: "message-2", text: "after rollback" }));
    expect(recovered).toMatchObject({ status: "inserted", record: { id: "message-2", seq: 2 } });
    expect((await store.listAll()).map((item) => item.id)).toEqual(["message-1", "message-2"]);
  });
});
