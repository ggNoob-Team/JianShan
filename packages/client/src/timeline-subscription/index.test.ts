import { expect, test } from "vitest";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { OwnedSubscription, SubscriptionObserver } from "../connection/index.js";
import type { TimelineMessage } from "./index.js";
import { subscribeTimeline } from "./index.js";

type TimelineUpdate = Extract<
  SessionOutboundMessage,
  { type: "agent_stream" | "agent.timeline.replacement" }
>;

const streamUpdate = (agentId: string): Extract<TimelineUpdate, { type: "agent_stream" }> => ({
  type: "agent_stream",
  payload: {
    agentId,
    event: { type: "turn_started", provider: "codex" },
    timestamp: "2026-12-28T00:00:00.000Z",
  },
});

const replacementUpdate: Extract<TimelineUpdate, { type: "agent.timeline.replacement" }> = {
  type: "agent.timeline.replacement",
  payload: { agentId: "agent-1", epoch: "epoch-1" },
};

function observation() {
  let observer: SubscriptionObserver<{ agentIds: string[]; subscriptionId: string }> | undefined;
  let rejectReady!: (error: unknown) => void;
  const released: string[] = [];
  const ready = new Promise<{ agentIds: string[]; subscriptionId: string }>((resolve, reject) => {
    rejectReady = reject;
    queueMicrotask(() => resolve({ agentIds: ["agent-1"], subscriptionId: "sub-1" }));
  });
  const value: OwnedSubscription<{ agentIds: string[] }> = {
    subscriptionId: "sub-1",
    ready,
    subscribe(next) {
      observer = next;
      return () => {
        observer = undefined;
      };
    },
    release: async () => {
      released.push("released");
    },
  };
  return {
    value,
    released,
    emitSnapshot: (subscriptionId: string) =>
      observer?.snapshot({ agentIds: ["agent-1"], subscriptionId }),
    emitUpdate: (message: TimelineUpdate) => observer?.update(message),
    emitError: (error: unknown) => observer?.error?.(error),
    rejectReady,
  };
}

test("forwards timeline updates, emits restore only after the first snapshot, and releases the observation", async () => {
  const source = observation();
  const messages: TimelineMessage[] = [];
  const errors: unknown[] = [];
  const subscription = subscribeTimeline(
    "agent-1",
    source.value,
    (message) => messages.push(message),
    (error) => errors.push(error),
  );

  source.emitUpdate(streamUpdate("agent-1"));
  source.emitSnapshot("sub-1");
  source.emitSnapshot("sub-2");
  source.emitUpdate(replacementUpdate);
  source.emitUpdate(streamUpdate("agent-2"));
  await subscription.ready;

  expect(messages).toEqual([
    streamUpdate("agent-1"),
    {
      type: "agent.timeline.subscription_restored",
      payload: { agentId: "agent-1", subscriptionId: "sub-2" },
    },
    replacementUpdate,
    streamUpdate("agent-2"),
  ]);
  expect(subscription.subscriptionId).toBe("sub-1");
  await subscription.release();
  expect(source.released).toEqual(["released"]);
});

test("turns observation failures and handler failures into reported errors and stops delivery", async () => {
  const source = observation();
  const messages: TimelineMessage[] = [];
  const errors: unknown[] = [];
  const subscription = subscribeTimeline(
    "agent-1",
    source.value,
    (message) => {
      messages.push(message);
      if (message.type === "agent_stream") throw new Error("handler failed");
    },
    (error) => errors.push(error),
  );

  source.emitUpdate(streamUpdate("agent-1"));
  expect(errors).toEqual([new Error("handler failed")]);
  source.emitError(new Error("socket closed"));
  await new Promise<void>((resolve) => queueMicrotask(resolve));

  expect(messages).toEqual([
    streamUpdate("agent-1"),
    { type: "agent.timeline.error", payload: { agentId: "agent-1", error: "socket closed" } },
  ]);
  expect(source.released).toEqual(["released"]);
  source.emitSnapshot("sub-after-release");
  expect(messages).toHaveLength(2);
  await subscription.ready;
});

test("reports a rejected ready promise and releases the observation", async () => {
  const source = observation();
  const messages: TimelineMessage[] = [];
  const errors: unknown[] = [];
  subscribeTimeline(
    "agent-1",
    source.value,
    (message) => messages.push(message),
    (error) => errors.push(error),
  );

  source.rejectReady(new Error("subscription refused"));
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  await new Promise<void>((resolve) => queueMicrotask(resolve));

  expect(messages).toEqual([
    {
      type: "agent.timeline.error",
      payload: { agentId: "agent-1", error: "subscription refused" },
    },
  ]);
  expect(errors).toEqual([]);
  expect(source.released).toEqual(["released"]);
});
