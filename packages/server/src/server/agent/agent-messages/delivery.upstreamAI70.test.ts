import { expect, test } from "vitest";

import { createAgentMessageDelivery } from "./delivery.js";
import { createMemoryAgentMessageQueueStore } from "./internal/memory-store.js";

function createClock() {
  let now = 0;
  const jobs = new Map<() => void, number>();
  return {
    schedule(delayMs: number, callback: () => void) {
      jobs.set(callback, now + delayMs);
      return () => jobs.delete(callback);
    },
    advance(ms: number) {
      now += ms;
      for (const [callback, deadline] of jobs) {
        if (deadline > now) continue;
        jobs.delete(callback);
        callback();
      }
    },
  };
}

test("deduplicates a retry per recipient while routing the same id to valid recipients", async () => {
  const clock = createClock();
  const store = createMemoryAgentMessageQueueStore();
  const sent: Array<{ recipientId: string; messageIds: readonly string[] }> = [];
  const delivery = createAgentMessageDelivery({
    store,
    schedule: clock.schedule,
    dispatch: async (request) => {
      sent.push({ recipientId: request.recipientId, messageIds: request.messageIds });
      return "steered";
    },
    onError: (error) => {
      throw error;
    },
  });

  const first = await delivery.enqueue({
    recipientId: "agent-one",
    messageId: "shared-request",
    fingerprint: "request-v1",
    source: { kind: "agent-message", agentId: "worker" },
    text: "Review the first workspace",
  });
  const retry = await delivery.enqueue({
    recipientId: "agent-one",
    messageId: "shared-request",
    fingerprint: "request-v1",
    source: { kind: "agent-message", agentId: "worker" },
    text: "Review the first workspace",
  });
  const secondRecipient = await delivery.enqueue({
    recipientId: "agent_two",
    messageId: "shared-request",
    fingerprint: "request-v1",
    source: { kind: "agent-message", agentId: "worker" },
    text: "Review the second workspace",
  });

  expect(retry).toBe(first);
  expect((await store.listByRecipient("agent-one")).map(({ id }) => id)).toEqual([
    "shared-request",
  ]);
  expect((await store.listByRecipient("agent_two")).map(({ id }) => id)).toEqual([
    "shared-request",
  ]);

  clock.advance(2_000);
  await Promise.all([first.dispatched, secondRecipient.dispatched]);
  expect(sent).toEqual([
    { recipientId: "agent-one", messageIds: ["shared-request"] },
    { recipientId: "agent_two", messageIds: ["shared-request"] },
  ]);
  expect(await store.listAll()).toEqual([]);
  await delivery.close();
});

test("withdraw cancels a queued receipt before provider admission", async () => {
  const clock = createClock();
  const store = createMemoryAgentMessageQueueStore();
  const sent: string[][] = [];
  const delivery = createAgentMessageDelivery({
    store,
    schedule: clock.schedule,
    dispatch: async (request) => {
      sent.push([...request.messageIds]);
      return "steered";
    },
    onError: (error) => {
      throw error;
    },
  });

  const receipt = await delivery.enqueue({
    recipientId: "agent-cancel",
    messageId: "cancel-me",
    source: { kind: "agent-message", agentId: "worker" },
    text: "This should not run",
  });
  await expect(delivery.withdraw("agent-cancel", "cancel-me")).resolves.toMatchObject({
    status: "withdrawn",
  });
  await expect(receipt.dispatched).rejects.toMatchObject({
    name: "AbortError",
    reason: "withdrawn",
  });

  clock.advance(2_000);
  expect(sent).toEqual([]);
  expect(await store.listByRecipient("agent-cancel")).toEqual([]);
  expect(delivery.pendingMessageIds("agent-cancel")).toEqual([]);
  await delivery.close();
});

test("a failure after provider admission keeps the batch queued for an ordered retry", async () => {
  const clock = createClock();
  const store = createMemoryAgentMessageQueueStore();
  const failure = new Error("provider disconnected after admission");
  const errors: unknown[] = [];
  const attempts: string[][] = [];
  let failFirstAttempt = true;
  const delivery = createAgentMessageDelivery({
    store,
    schedule: clock.schedule,
    dispatch: async (request) => {
      attempts.push([...request.messageIds]);
      expect(request.admit()).toBe(true);
      if (failFirstAttempt) throw failure;
      return "turn_started";
    },
    onError: (error) => {
      errors.push(error);
    },
  });

  const first = await delivery.enqueue({
    recipientId: "retry-agent",
    messageId: "first",
    source: { kind: "agent-message", agentId: "worker" },
    text: "First report",
  });
  clock.advance(2_000);
  await delivery.waitForDispatch("retry-agent", new AbortController().signal);
  expect(await delivery.list("retry-agent")).toMatchObject({
    held: true,
    items: [{ id: "first", state: "queued", held: true }],
  });
  expect(errors).toEqual([failure]);

  failFirstAttempt = false;
  const second = await delivery.enqueue({
    recipientId: "retry-agent",
    messageId: "second",
    source: { kind: "agent-message", agentId: "worker" },
    text: "Second report",
  });
  clock.advance(2_000);

  await Promise.all([
    expect(first.dispatched).resolves.toBe("turn_started"),
    expect(second.dispatched).resolves.toBe("turn_started"),
  ]);
  expect(attempts).toEqual([["first"], ["first", "second"]]);
  expect(await store.listByRecipient("retry-agent")).toEqual([]);
  await delivery.close();
});
