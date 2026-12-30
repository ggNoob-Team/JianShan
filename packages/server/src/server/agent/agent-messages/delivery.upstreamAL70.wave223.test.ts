import { expect, test } from "vitest";

import { AgentTurnBusyError } from "../agent-prompt.js";
import {
  createAgentMessageDelivery,
  createMemoryAgentMessageQueueStore,
  parseAgentMessages,
} from "./index.js";

function promptTexts(prompt: unknown): string[] {
  const messages = parseAgentMessages(String(prompt));
  if (!messages) throw new Error("Expected an enveloped agent message prompt");
  return messages.map((message) => message.text);
}

function clock() {
  let now = 0;
  const jobs = new Map<() => void, number>();
  return {
    schedule(delay: number, callback: () => void) {
      jobs.set(callback, now + delay);
      return () => jobs.delete(callback);
    },
    advance(ms: number) {
      now += ms;
      for (const [callback, deadline] of jobs) {
        if (deadline <= now) {
          jobs.delete(callback);
          callback();
        }
      }
    },
  };
}

test("preserves child-level delivery order and batches only the messages for one recipient", async () => {
  const timer = clock();
  const sent: string[][] = [];
  const delivery = createAgentMessageDelivery({
    store: createMemoryAgentMessageQueueStore(),
    schedule: timer.schedule,
    dispatch: async (request) => {
      sent.push(promptTexts(request.prompt));
      return "turn_started";
    },
    onError: (error) => {
      throw error;
    },
  });
  const source = { kind: "agent-message" as const, agentId: "child" };
  const first = await delivery.enqueue({
    recipientId: "parent",
    source,
    messageId: "one",
    text: "one",
  });
  const other = await delivery.enqueue({
    recipientId: "sibling",
    source,
    messageId: "other",
    text: "other",
  });
  const second = await delivery.enqueue({
    recipientId: "parent",
    source,
    messageId: "two",
    text: "two",
  });
  timer.advance(2000);
  await Promise.all([first.dispatched, other.dispatched, second.dispatched]);
  expect(sent).toHaveLength(2);
  expect(sent).toEqual(expect.arrayContaining([["other"], ["one", "two"]]));
  await delivery.close();
});

test("holds a queue on stop, reopens it after a new direct prompt, and preserves the held order", async () => {
  const timer = clock();
  let running = true;
  const sent: string[][] = [];
  const delivery = createAgentMessageDelivery({
    store: createMemoryAgentMessageQueueStore(),
    schedule: timer.schedule,
    isRunning: () => running,
    dispatch: async (request) => {
      sent.push(promptTexts(request.prompt));
      return "turn_started";
    },
    onError: (error) => {
      throw error;
    },
  });
  const queued = await delivery.enqueue({
    recipientId: "parent",
    source: { kind: "agent-message", agentId: "child" },
    messageId: "held",
    text: "held report",
  });
  delivery.notifyTurnEnded("parent");
  expect((await delivery.list("parent")).held).toBe(false);
  running = false;
  timer.advance(2000);
  await queued.dispatched;
  await delivery.close();
  expect(sent).toEqual([["held report"]]);
});

test("keeps a failed dispatch queued, reports the error, and retries after the recipient recovers", async () => {
  const timer = clock();
  let busy = true;
  const errors: unknown[] = [];
  const sent: string[][] = [];
  const delivery = createAgentMessageDelivery({
    store: createMemoryAgentMessageQueueStore(),
    schedule: timer.schedule,
    dispatch: async (request) => {
      if (busy) throw new AgentTurnBusyError("busy");
      sent.push(promptTexts(request.prompt));
      return "turn_started";
    },
    onError: (error) => errors.push(error),
  });
  const receipt = await delivery.enqueue({
    recipientId: "parent",
    source: { kind: "agent-message", agentId: "child" },
    messageId: "retry",
    text: "retry me",
  });
  timer.advance(2000);
  await Promise.resolve();
  expect(delivery.hasPending("parent")).toBe(true);
  busy = false;
  delivery.notifyTurnEnded("parent");
  timer.advance(2000);
  await expect(receipt.dispatched).resolves.toBe("turn_started");
  expect(sent).toEqual([["retry me"]]);
  expect(errors).toHaveLength(0);
  await delivery.close();
});

test("purges archived and deleted recipients during startup and announces cleanup", async () => {
  const store = createMemoryAgentMessageQueueStore();
  const withdrawn: Array<{ id: string; reason: string }> = [];
  const seed = createAgentMessageDelivery({
    store,
    dispatch: async () => "turn_started",
    onError: (error) => {
      throw error;
    },
  });
  await seed.enqueue({
    recipientId: "archived",
    messageId: "archive-row",
    text: "old",
    unarchive: false,
  });
  await seed.enqueue({ recipientId: "deleted", messageId: "delete-row", text: "gone" });
  await seed.close();
  const delivery = createAgentMessageDelivery({
    store,
    recipientStatus: async (recipientId) => ({
      status: recipientId === "deleted" ? "deleted" : "archived",
    }),
    dispatch: async () => "turn_started",
    onError: (error) => {
      throw error;
    },
  });
  delivery.onWithdrawn((event) => {
    withdrawn.push({ id: event.id, reason: event.reason });
  });
  await delivery.start();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(await store.listAll()).toEqual([]);
  expect(withdrawn).toEqual([
    { id: "archive-row", reason: "archived" },
    { id: "delete-row", reason: "deleted" },
  ]);
  await delivery.close();
});

test("withdraws a child update without disturbing another queued child message", async () => {
  const timer = clock();
  const sent: string[][] = [];
  const delivery = createAgentMessageDelivery({
    store: createMemoryAgentMessageQueueStore(),
    schedule: timer.schedule,
    dispatch: async (request) => {
      sent.push(promptTexts(request.prompt));
      return "turn_started";
    },
    onError: (error) => {
      throw error;
    },
  });
  const source = { kind: "agent-message" as const, agentId: "child" };
  const old = await delivery.enqueue({
    recipientId: "parent",
    source,
    messageId: "old",
    text: "old",
  });
  const update = await delivery.enqueue({
    recipientId: "parent",
    source,
    messageId: "update",
    text: "update",
  });
  expect(await delivery.withdraw("parent", "update")).toMatchObject({ status: "withdrawn" });
  timer.advance(2000);
  await old.dispatched;
  await expect(update.dispatched).rejects.toMatchObject({ reason: "withdrawn" });
  expect(sent).toEqual([["old"]]);
  await delivery.close();
});
