import { describe, expect, test } from "vitest";
import {
  createMemoryAgentMessageQueueStore,
  MAX_AGENT_QUEUE_DEPTH,
  type EnqueueStoreInput,
  type PersistedQueuedMessage,
} from "./index.js";

const timestamp = "2026-12-29T00:00:00.000Z";

function message(
  id: string,
  recipientId: string,
  overrides: Partial<EnqueueStoreInput> = {},
): EnqueueStoreInput {
  return {
    id,
    recipientId,
    enqueuedAt: timestamp,
    text: id,
    attachments: [],
    source: null,
    unarchive: false,
    clearPendingPermissions: false,
    urgency: null,
    held: false,
    ...overrides,
  };
}

function queued(input: EnqueueStoreInput, seq: number): PersistedQueuedMessage {
  return { ...input, seq, state: "queued" };
}

describe("agent message queue upstream B70", () => {
  test("isolates a failed recipient operation and reopens the same queue after withdrawal", async () => {
    const store = createMemoryAgentMessageQueueStore();

    await expect(store.listByRecipient("agent/invalid")).rejects.toThrow(
      "Invalid agent queue recipient id: agent/invalid",
    );
    await expect(store.clearRecipient("agent/invalid")).rejects.toThrow(
      "Invalid agent queue recipient id: agent/invalid",
    );

    const original = message("first", "agent-a");
    await expect(store.enqueue(original)).resolves.toEqual({
      status: "inserted",
      record: queued(original, 1),
    });
    const invalid = store.markDispatching("agent-a", ["first"], "");
    const retry = store.markDispatching("agent-a", ["first"], timestamp);
    const cancel = store.withdraw("agent-a", "first");
    await expect(invalid).rejects.toThrow("attemptedAt must be non-empty");
    await expect(retry).resolves.toEqual([
      { ...queued(original, 1), state: "dispatching", dispatchAttemptedAt: timestamp },
    ]);
    await expect(cancel).resolves.toEqual({ status: "already_dispatching" });
    await expect(store.promote("agent-a", "first", "interrupt")).resolves.toEqual({
      status: "already_dispatching",
    });
    await store.revertDispatching("agent-a", ["first"]);
    await expect(store.withdraw("agent-a", "first")).resolves.toStrictEqual({
      status: "withdrawn",
      item: queued(original, 1),
    });
    await expect(store.withdraw("agent-a", "first")).resolves.toEqual({ status: "not_found" });
    const reopened = message("reopened", "agent-a");
    await store.enqueue(reopened);
    expect(await store.listByRecipient("agent-a")).toEqual([queued(reopened, 2)]);
  });

  test("serializes concurrent retries into one insert and keeps conflicting retries isolated", async () => {
    const store = createMemoryAgentMessageQueueStore();
    const original = message("same", "agent-a", { fingerprint: "fp-1", text: "canonical" });
    const other = message("same", "agent-b", { fingerprint: "fp-other", text: "other queue" });
    const results = Promise.all([
      store.enqueue(other),
      store.enqueue(original),
      store.enqueue({ ...original, text: "retry payload" }),
      store.enqueue({ ...original, fingerprint: "different" }),
      store.enqueue({ ...original, held: true, urgency: "interrupt" }),
      store.enqueue({ ...other, text: "another retry" }),
    ]);
    // Read with both recipients still pending: the snapshot must include both serialized tails.
    const snapshot = store.listAll();
    expect(await results).toEqual([
      { status: "inserted", record: queued(other, 1) },
      { status: "inserted", record: queued(original, 1) },
      { status: "duplicate", record: queued(original, 1) },
      { status: "conflict" },
      { status: "duplicate", record: queued(original, 1) },
      { status: "duplicate", record: queued(other, 1) },
    ]);
    expect(await snapshot).toEqual([queued(original, 1), queued(other, 1)]);
  });

  test("a repeated stop clears urgency once; reopening and clearing do not release another recipient", async () => {
    const store = createMemoryAgentMessageQueueStore();
    const first = message("a-1", "agent-a");
    const second = message("a-2", "agent-a");
    const other = message("b-1", "agent-b", { held: true, urgency: "interrupt" });
    await store.enqueue({ ...first, urgency: "interrupt" });
    await store.enqueue({ ...second, held: true, urgency: "steer" });
    await store.enqueue(other);
    const released = [queued(first, 1), queued(second, 2)];
    const stopped = released.map((item) => ({ ...item, held: true }));
    expect(await store.markHeld("agent-a")).toEqual(stopped);
    expect(await store.markHeld("agent-a")).toEqual(stopped);
    await store.clearHeld("agent-a");
    await store.clearHeld("agent-a");
    expect(await store.listByRecipient("agent-a")).toEqual(released);
    const promoted = { ...queued(first, 1), urgency: "steer" };
    expect(await store.promote("agent-a", first.id, "steer")).toEqual({
      status: "promoted",
      promoted: [promoted],
      items: [promoted, queued(second, 2)],
    });
    await store.clearUrgency("agent-a", [first.id]);
    await store.clearUrgency("agent-a", [first.id]);
    expect(await store.clearRecipient("agent-a")).toEqual(released);
    expect(await store.clearRecipient("agent-a")).toEqual([]);
    expect(await store.listAll()).toEqual([queued(other, 1)]);
  });

  test("failed admissions do not consume positions or poison the next retry or snapshot", async () => {
    const store = createMemoryAgentMessageQueueStore();
    const valid = message("accepted", "agent-z");
    const other = message("independent", "agent-b");
    const first = message("before", "agent-a");
    const invalidId = expect(store.enqueue({ ...valid, id: "" })).rejects.toThrow(
      "Queued message id must be non-empty",
    );
    const invalidDate = expect(store.enqueue({ ...valid, enqueuedAt: "" })).rejects.toThrow(
      "Queued message enqueuedAt must be non-empty",
    );
    const writes = Promise.all([store.enqueue(valid), store.enqueue(first), store.enqueue(other)]);
    const all = store.listAll();
    await Promise.all([invalidId, invalidDate, writes]);
    expect(await all).toEqual([queued(first, 1), queued(other, 1), queued(valid, 1)]);
    expect(await store.withdraw("agent-z", valid.id)).toEqual({
      status: "withdrawn",
      item: queued(valid, 1),
    });
    expect(await store.listAll()).toEqual([queued(first, 1), queued(other, 1)]);
  });

  test("a positional retry cannot move its first admission when the anchor is withdrawn", async () => {
    const store = createMemoryAgentMessageQueueStore();
    const anchor = message("anchor", "agent-a");
    const tail = message("tail", "agent-a");
    const urgent = message("urgent", "agent-a", { fingerprint: "initial", urgency: "interrupt" });
    const next = message("next", "agent-a");
    await store.enqueue(anchor);
    await store.enqueue(tail);
    const pending = Promise.all([
      store.enqueue({ ...urgent, insertBeforeId: anchor.id }),
      store.withdraw("agent-a", anchor.id),
      store.enqueue({ ...urgent, insertBeforeId: tail.id }),
      store.enqueue({ ...next, insertBeforeId: anchor.id }),
    ]);
    const snapshot = store.listAll();
    expect(await pending).toEqual([
      { status: "inserted", record: queued(urgent, 1) },
      { status: "withdrawn", item: queued(anchor, 2) },
      { status: "duplicate", record: queued(urgent, 1) },
      { status: "inserted", record: queued(next, 4) },
    ]);
    expect(await snapshot).toEqual([queued(urgent, 1), queued(tail, 3), queued(next, 4)]);
    await store.remove("agent-a", [urgent.id, anchor.id, urgent.id]);
    expect(await store.listAll()).toEqual([queued(tail, 3), queued(next, 4)]);
  });

  test("a single withdrawal at capacity admits only the first waiting replacement without renumbering retries", async () => {
    const store = createMemoryAgentMessageQueueStore();
    const entries = Array.from({ length: MAX_AGENT_QUEUE_DEPTH }, (_, index) =>
      message(`item-${index}`, "agent-a", { fingerprint: `fp-${index}` }),
    );
    await Promise.all(entries.map((entry) => store.enqueue(entry)));
    const duplicate = message("item-0", "agent-a", { fingerprint: "fp-0" });
    const replacement = message("replacement", "agent-a");
    const attempts = await Promise.all([
      store.enqueue(replacement),
      store.enqueue(duplicate),
      store.enqueue({ ...duplicate, fingerprint: "conflict" }),
      store.withdraw("agent-a", duplicate.id),
      store.enqueue(replacement),
      store.enqueue(duplicate),
    ]);
    expect(attempts).toEqual([
      { status: "full", limit: MAX_AGENT_QUEUE_DEPTH },
      { status: "duplicate", record: queued(duplicate, 1) },
      { status: "conflict" },
      { status: "withdrawn", item: queued(duplicate, 1) },
      { status: "inserted", record: queued(replacement, MAX_AGENT_QUEUE_DEPTH + 1) },
      { status: "full", limit: MAX_AGENT_QUEUE_DEPTH },
    ]);
    expect(await store.listByRecipient("agent-a")).toEqual([
      ...entries.slice(1).map((entry, index) => queued(entry, index + 2)),
      queued(replacement, MAX_AGENT_QUEUE_DEPTH + 1),
    ]);
  });

  test("late dispatch acknowledgements cannot alter a reopened queue or its provider settings", async () => {
    const store = createMemoryAgentMessageQueueStore();
    const old = message("old", "agent-a");
    await store.enqueue(old);
    await store.markDispatching("agent-a", [old.id], timestamp);
    expect(await store.markDispatching("agent-a", [old.id], "2026-12-29T00:01:00.000Z")).toEqual(
      [],
    );
    expect(await store.clearRecipient("agent-a")).toEqual([
      { ...queued(old, 1), state: "dispatching", dispatchAttemptedAt: timestamp },
    ]);
    expect(await store.markHeld("agent-a")).toEqual([]);
    await store.clearHeld("agent-a");
    await store.clearUrgency("agent-a", [old.id]);
    await store.revertDispatching("agent-a", [old.id]);
    await store.remove("agent-a", [old.id]);
    expect(await store.markDispatching("agent-a", [old.id], timestamp)).toEqual([]);
    const fresh = message("fresh", "agent-a", {
      providerSwitch: {
        provider: "codex",
        model: "local-model",
        providerOptions: { effort: "medium" },
      },
      held: true,
      sessionMode: "review",
    });
    await store.enqueue(fresh);
    await store.remove("agent-a", [old.id]);
    await store.revertDispatching("agent-a", [old.id]);
    expect(await store.promote("agent-a", old.id, "interrupt")).toEqual({ status: "not_found" });
    expect(await store.listByRecipient("agent-a")).toStrictEqual([queued(fresh, 2)]);
    const promoted = await store.promote("agent-a", fresh.id, "steer");
    if (promoted.status !== "promoted") throw new Error("Expected the new queue to resume");
    const options = promoted.promoted[0]?.providerSwitch?.providerOptions;
    if (!options) throw new Error("Missing provider options after promotion");
    options.effort = "high";
    const expected = { ...queued(fresh, 2), held: false, urgency: "steer" };
    expect(promoted.items).toEqual([expected]);
    expect(await store.withdraw("agent-a", fresh.id)).toEqual({
      status: "withdrawn",
      item: expected,
    });
    expect(await store.listAll()).toEqual([]);
  });
});
