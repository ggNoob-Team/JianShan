import { expect, test } from "vitest";
import { createMemoryAgentMessageQueueStore } from "./memory-store.js";
import type { EnqueueStoreInput } from "../store.js";

function input(id: string, overrides: Partial<EnqueueStoreInput> = {}): EnqueueStoreInput {
  return {
    id,
    recipientId: "agent-a",
    enqueuedAt: "2026-12-29T00:00:00.000Z",
    text: id,
    attachments: [],
    source: null,
    unarchive: true,
    clearPendingPermissions: false,
    urgency: null,
    held: false,
    ...overrides,
  };
}

test("queue state preserves retry idempotency and restores dispatching items for a later attempt", async () => {
  const store = createMemoryAgentMessageQueueStore();
  await store.enqueue(input("first", { fingerprint: "fp-1" }));

  await expect(
    store.enqueue(input("first", { fingerprint: "fp-1", text: "same retry" })),
  ).resolves.toEqual(expect.objectContaining({ status: "duplicate" }));
  await expect(store.enqueue(input("first", { fingerprint: "fp-2" }))).resolves.toEqual({
    status: "conflict",
  });

  await expect(
    store.markDispatching("agent-a", ["first"], "2026-12-29T00:00:01.000Z"),
  ).resolves.toEqual([
    expect.objectContaining({
      id: "first",
      state: "dispatching",
      dispatchAttemptedAt: "2026-12-29T00:00:01.000Z",
    }),
  ]);
  await store.revertDispatching("agent-a", ["first"]);
  await expect(store.listByRecipient("agent-a")).resolves.toEqual([
    expect.objectContaining({ id: "first", state: "queued" }),
  ]);
});

test("queue state inserts before a target, promotes only the FIFO prefix, and rejects dispatching withdrawal", async () => {
  const store = createMemoryAgentMessageQueueStore();
  await store.enqueue(input("m1"));
  await store.enqueue(input("m2", { held: true }));
  await store.enqueue(input("m3"));
  await store.enqueue(input("urgent", { insertBeforeId: "m2", urgency: "interrupt" }));

  expect((await store.listByRecipient("agent-a")).map((item) => [item.id, item.seq])).toEqual([
    ["m1", 1],
    ["urgent", 2],
    ["m2", 3],
    ["m3", 4],
  ]);

  await store.markDispatching("agent-a", ["m1"], "2026-12-29T00:00:02.000Z");
  await expect(store.withdraw("agent-a", "m1")).resolves.toEqual({ status: "already_dispatching" });
  const promoted = await store.promote("agent-a", "m2", "steer");
  expect(promoted).toMatchObject({ status: "promoted" });
  if (promoted.status !== "promoted") throw new Error("promotion did not succeed");
  expect(promoted.promoted.map((item) => item.id)).toEqual(["urgent", "m2"]);
  expect(
    promoted.items.map((item) => ({
      id: item.id,
      held: item.held,
      urgency: item.urgency,
      state: item.state,
    })),
  ).toEqual([
    { id: "m1", held: false, urgency: null, state: "dispatching" },
    { id: "urgent", held: false, urgency: "steer", state: "queued" },
    { id: "m2", held: false, urgency: "steer", state: "queued" },
    { id: "m3", held: false, urgency: null, state: "queued" },
  ]);
});

test("queue serializer keeps concurrent admissions ordered and isolates recipients", async () => {
  const store = createMemoryAgentMessageQueueStore();
  await Promise.all([
    store.enqueue(input("a-1")),
    store.enqueue(input("a-2")),
    store.enqueue(input("a-3")),
    store.enqueue(input("b-1", { recipientId: "agent-b" })),
  ]);

  expect((await store.listByRecipient("agent-a")).map((item) => item.id)).toEqual([
    "a-1",
    "a-2",
    "a-3",
  ]);
  expect((await store.listByRecipient("agent-b")).map((item) => item.id)).toEqual(["b-1"]);
  await store.clearRecipient("agent-a");
  expect(await store.listByRecipient("agent-a")).toEqual([]);
  expect((await store.listAll()).map((item) => item.id)).toEqual(["b-1"]);
});
