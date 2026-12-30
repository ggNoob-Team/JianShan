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

function message(overrides: Partial<EnqueueStoreInput> = {}): EnqueueStoreInput {
  return {
    id: overrides.id ?? "message-1",
    recipientId: overrides.recipientId ?? "agent-a",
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
    home ?? (await createTempDir("paseo-agent-message-sqlite-upstream-as-", { cleanup: "manual" }));
  if (!home) temporaryHomes.push(resolvedHome);
  const database = openDaemonDatabase({
    path: join(resolvedHome, "paseo.db"),
    modules: [agentMessageQueueSchema],
    logger: createTestLogger(),
  });
  databases.push(database);
  return { home: resolvedHome, database, store: createSqliteAgentMessageQueueStore(database) };
}

function closeDatabase(database: DaemonDatabase): void {
  const index = databases.indexOf(database);
  if (index !== -1) databases.splice(index, 1);
  database.close();
}

afterEach(async () => {
  for (const database of databases.splice(0).toReversed()) database.close();
  for (const home of temporaryHomes.splice(0)) await removeTempDir(home);
});

describe("SQLite agent message queue persistence", () => {
  test("restarts against the same isolated file and preserves complete payloads and queries", async () => {
    const first = await openStore();
    const specialId = "message-\0-\ud800-日本語";
    const specialText = "text-\0-\ud800-日本語";
    const providerSwitch = {
      provider: "codex",
      model: "gpt-5.4",
      modeId: "auto",
      thinkingOptionId: null,
      providerOptions: { fast_mode: true },
    };

    await first.store.enqueue(
      message({
        id: specialId,
        text: specialText,
        attachments: [
          {
            type: "uploaded_file",
            id: "attachment-1",
            fileName: "prompt\0-\ud800.txt",
            mimeType: "text/plain",
            size: 7,
            path: "/tmp/prompt.txt",
            role: "image",
          },
        ],
        source: { kind: "agent-message", agentId: "sender-1", title: "Worker\0-\ud800" },
        sessionMode: "code\0-\ud800",
        providerSwitch,
        unarchive: false,
        clearPendingPermissions: true,
        urgency: "steer",
        held: true,
        fingerprint: "fingerprint\0-\ud800",
      }),
    );
    await first.store.enqueue(message({ id: "message-3", text: "third" }));
    await first.store.enqueue(
      message({ id: "message-2", text: "inserted before third", insertBeforeId: "message-3" }),
    );
    await first.store.enqueue(message({ id: "other-recipient", recipientId: "agent-b" }));

    expect((await first.store.listByRecipient("agent-a")).map(({ id, seq }) => [id, seq])).toEqual([
      [specialId, 1],
      ["message-2", 2],
      ["message-3", 3],
    ]);
    expect((await first.store.listAll()).map(({ recipientId, id }) => [recipientId, id])).toEqual([
      ["agent-a", specialId],
      ["agent-a", "message-2"],
      ["agent-a", "message-3"],
      ["agent-b", "other-recipient"],
    ]);

    closeDatabase(first.database);
    const reopened = await openStore(first.home);
    const persisted = await reopened.store.listByRecipient("agent-a");
    expect(persisted[0]).toEqual({
      id: specialId,
      recipientId: "agent-a",
      seq: 1,
      enqueuedAt: "2026-12-29T00:00:00.000Z",
      text: specialText,
      attachments: [
        {
          type: "uploaded_file",
          id: "attachment-1",
          fileName: "prompt\0-\ud800.txt",
          mimeType: "text/plain",
          size: 7,
          path: "/tmp/prompt.txt",
          role: "image",
        },
      ],
      source: { kind: "agent-message", agentId: "sender-1", title: "Worker\0-\ud800" },
      sessionMode: "code\0-\ud800",
      providerSwitch,
      unarchive: false,
      clearPendingPermissions: true,
      urgency: "steer",
      held: true,
      state: "queued",
      fingerprint: "fingerprint\0-\ud800",
    });

    const afterRestart = await reopened.store.enqueue(message({ id: "message-4", text: "fourth" }));
    expect(afterRestart).toMatchObject({ status: "inserted", record: { id: "message-4", seq: 4 } });
    expect((await reopened.store.listByRecipient("agent-b")).map((item) => item.id)).toEqual([
      "other-recipient",
    ]);
  });

  test("keeps retries idempotent, reports fingerprint conflicts, and survives a failed dispatch transition", async () => {
    const first = await openStore();
    await first.store.enqueue(message({ id: "retry", text: "original", fingerprint: "fp-1" }));
    await first.store.enqueue(message({ id: "next", text: "next" }));

    await expect(
      first.store.enqueue(message({ id: "retry", text: "mutated retry", fingerprint: "fp-1" })),
    ).resolves.toEqual({
      status: "duplicate",
      record: expect.objectContaining({ id: "retry", text: "original", seq: 1 }),
    });
    await expect(
      first.store.enqueue(message({ id: "retry", text: "conflicting retry", fingerprint: "fp-2" })),
    ).resolves.toEqual({ status: "conflict" });

    await expect(first.store.markDispatching("agent-a", ["retry"], "")).rejects.toThrow(
      "attemptedAt must be non-empty",
    );
    expect(await first.store.listByRecipient("agent-a")).toEqual([
      expect.objectContaining({ id: "retry", seq: 1, state: "queued" }),
      expect.objectContaining({ id: "next", seq: 2, state: "queued" }),
    ]);

    closeDatabase(first.database);
    const reopened = await openStore(first.home);
    await expect(
      reopened.store.enqueue(
        message({ id: "retry", text: "same retry after restart", fingerprint: "fp-1" }),
      ),
    ).resolves.toEqual({
      status: "duplicate",
      record: expect.objectContaining({ id: "retry", text: "original", seq: 1 }),
    });

    const dispatched = await reopened.store.markDispatching(
      "agent-a",
      ["retry", "retry", "missing"],
      "2026-12-29T00:00:01.000Z",
    );
    expect(dispatched).toEqual([
      expect.objectContaining({
        id: "retry",
        seq: 1,
        state: "dispatching",
        dispatchAttemptedAt: "2026-12-29T00:00:01.000Z",
      }),
    ]);

    await reopened.store.revertDispatching("agent-a", ["retry"]);
    expect(await reopened.store.listByRecipient("agent-a")).toEqual([
      expect.objectContaining({ id: "retry", seq: 1, state: "queued" }),
      expect.objectContaining({ id: "next", seq: 2, state: "queued" }),
    ]);
    expect(await reopened.store.withdraw("agent-a", "missing")).toEqual({ status: "not_found" });
  });
});
