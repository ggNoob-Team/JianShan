import { afterEach, expect, test } from "vitest";

import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import type { SubscriptionObservationEvent } from "./internal/observation-buffer.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import {
  createAgentSubscriptions,
  createMemoryAgentSubscriptionStore,
  type AgentSubscription,
  type SubscriptionMessages,
  type SubscriptionObservationSession,
} from "./index.js";

class FakeObservationSession implements SubscriptionObservationSession {
  private readonly events: SubscriptionObservationEvent[] = [];
  private waiter: ((event: SubscriptionObservationEvent) => void) | null = null;
  closed = false;

  push(event: SubscriptionObservationEvent): void {
    if (this.waiter) {
      const resolve = this.waiter;
      this.waiter = null;
      resolve(event);
      return;
    }
    this.events.push(event);
  }

  async next(): Promise<SubscriptionObservationEvent> {
    const event = this.events.shift();
    if (event) return event;
    return new Promise((resolve) => {
      this.waiter = resolve;
    });
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

function snapshot(id: string, status: AgentSnapshotPayload["status"]): AgentSnapshotPayload {
  return {
    id,
    provider: "codex",
    cwd: "/tmp/upstream-subscriptions",
    model: null,
    lastUserMessageAt: null,
    persistence: null,
    status,
    createdAt: "2026-12-29T00:00:00.000Z",
    updatedAt: "2026-12-29T00:00:00.000Z",
    title: id,
    labels: {},
    metadata: {},
    availableModes: [],
    currentModeId: null,
    pendingPermissions: [],
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
    },
  };
}

function harness(
  options: {
    open?: (record: AgentSubscription, attempt: number) => SubscriptionObservationSession | Error;
  } = {},
) {
  const store = createMemoryAgentSubscriptionStore();
  const sessions = new Map<string, FakeObservationSession>();
  const messages: Array<{ recipientId: string; text: string; messageId?: string }> = [];
  const active = new Set(["parent"]);
  const openAttempts = new Map<string, number>();
  const delivery: SubscriptionMessages = {
    async enqueue(input) {
      messages.push({
        recipientId: input.recipientId,
        text: input.text,
        messageId: input.messageId,
      });
      return {
        status: "queued",
        messageId: input.messageId ?? `message-${messages.length}`,
        activeTurnBehavior: input.activeTurnBehavior ?? "steer",
        guidance: "queued",
        dispatched: Promise.resolve("turn_started" as const),
      };
    },
    hasPending: () => false,
    onEnqueued: () => () => {},
    onChange: () => () => {},
  };
  const subscriptions = createAgentSubscriptions({
    store,
    serverId: "local",
    logger: createTestLogger(),
    retryDelayMs: 1,
    maxRetryDelayMs: 2,
    messages: () => delivery,
    callerIsActive: async (agentId) => active.has(agentId),
    open: async (record) => {
      const key = `${record.subscriberAgentId}:${record.targetAgentId}`;
      const attempt = (openAttempts.get(key) ?? 0) + 1;
      openAttempts.set(key, attempt);
      const custom = options.open?.(record, attempt);
      if (custom instanceof Error) throw custom;
      const session = custom ?? new FakeObservationSession();
      sessions.set(key, session as FakeObservationSession);
      return session;
    },
    hasLocalRootWork: () => false,
    wasTurnTriggeredOnlyByNotificationFrom: () => false,
    getLocalTargetInfo: async (agentId) => ({
      title: agentId,
      status: "idle",
      waitingOn: 0,
      archived: false,
      lastSettledTurnId: null,
    }),
  });
  return { store, subscriptions, sessions, messages, openAttempts };
}

const activeInstances: Array<ReturnType<typeof harness>["subscriptions"]> = [];
afterEach(async () => {
  await Promise.all(activeInstances.splice(0).map((subscription) => subscription.close()));
});

test("deduplicates re-entry, persists one subscription, and closes its observation session", async () => {
  const h = harness();
  activeInstances.push(h.subscriptions);
  await h.subscriptions.start();
  const first = await h.subscriptions.subscribe({
    subscriberAgentId: "parent",
    targetAgentId: "child",
    boundToParent: true,
    initiallyActive: false,
  });
  const second = await h.subscriptions.subscribe({
    subscriberAgentId: "parent",
    targetAgentId: "child",
    boundToParent: true,
    initiallyActive: false,
  });

  expect(second.id).toBe(first.id);
  await expect(h.store.listBySubscriber("parent")).resolves.toHaveLength(1);
  expect(
    h.subscriptions.isSubscribed({ subscriberAgentId: "parent", targetAgentId: "child" }),
  ).toBe(true);

  await h.subscriptions.close();
  expect([...h.sessions.values()].every((session) => session.closed)).toBe(true);
  await expect(h.store.listBySubscriber("parent")).resolves.toHaveLength(1);
});

test("retries an offline observation and delivers the eventual settled notification", async () => {
  const h = harness({
    open: (_record, attempt) =>
      attempt === 1 ? new Error("host offline") : new FakeObservationSession(),
  });
  activeInstances.push(h.subscriptions);
  await h.subscriptions.start();
  await h.subscriptions.subscribe({
    subscriberAgentId: "parent",
    targetAgentId: "child",
    initiallyActive: true,
  });

  await new Promise((resolve) => setTimeout(resolve, 10));
  const stream = h.sessions.get("parent:child");
  if (!stream) throw new Error("expected the retried observation session");
  stream.push({
    kind: "outcome",
    status: "idle",
    final: snapshot("child", "idle"),
    lastMessage: "Recovered after reconnect",
    error: null,
    turnId: "turn-recovered",
  });

  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(h.openAttempts.get("parent:child")).toBe(2);
  expect(h.messages).toHaveLength(1);
  expect(h.messages[0]?.text).toContain("Recovered after reconnect");
});

test("drops a queued message with one actionable receipt and keeps the subscription lifecycle independent", async () => {
  const h = harness();
  activeInstances.push(h.subscriptions);
  await h.subscriptions.start();
  await h.subscriptions.subscribe({
    subscriberAgentId: "parent",
    targetAgentId: "child",
    initiallyActive: false,
  });

  await h.subscriptions.onQueuedMessageDropped({
    recipientId: "parent",
    title: "Child",
    messageId: "queued-message",
    reason: "archived",
    source: { kind: "agent-message", agentId: "parent" },
  });

  expect(h.messages).toHaveLength(1);
  expect(h.messages[0]).toMatchObject({
    recipientId: "parent",
    messageId: "undelivered:parent:queued-message",
  });
  expect(h.messages[0]?.text).toContain("Child");
  expect(
    h.subscriptions.isSubscribed({ subscriberAgentId: "parent", targetAgentId: "child" }),
  ).toBe(true);
});

test("reports the durable subscription view with its bound flag and stable creation timestamp", async () => {
  const h = harness();
  activeInstances.push(h.subscriptions);
  await h.subscriptions.start();
  const record = await h.subscriptions.subscribe({
    subscriberAgentId: "parent",
    targetAgentId: "child",
    targetServerId: "srv_remote",
    boundToParent: true,
    initiallyActive: false,
  });

  const views = await h.subscriptions.listBySubscriber("parent");
  expect(views).toEqual([
    {
      agentId: "child",
      serverId: "srv_remote",
      title: undefined,
      targetStatus: undefined,
      targetWaitingOn: undefined,
      boundToParent: true,
      createdAt: record.createdAt,
    },
  ]);
});

test("archive handoff suppresses an intermediate cancellation and removes the watch at closure", async () => {
  const h = harness();
  activeInstances.push(h.subscriptions);
  await h.subscriptions.start();
  await h.subscriptions.subscribe({
    subscriberAgentId: "parent",
    targetAgentId: "child",
    initiallyActive: true,
  });
  const stream = h.sessions.get("parent:child");
  if (!stream) throw new Error("expected observation stream");

  const releaseArchive = h.subscriptions.beginAgentArchive("child");
  stream.push({
    kind: "outcome",
    status: "idle",
    final: snapshot("child", "idle"),
    lastMessage: null,
    error: null,
    reason: "was canceled",
    turnId: "archive-cancel",
  });
  await Promise.resolve();
  expect(h.messages).toEqual([]);

  releaseArchive();
  await h.subscriptions.onAgentClosed({
    agentId: "child",
    reason: "archived",
    actorAgentId: "parent",
    title: "Child",
    wasActive: true,
  });
  expect(
    h.subscriptions.isSubscribed({ subscriberAgentId: "parent", targetAgentId: "child" }),
  ).toBe(false);
});

test("close aborts a pending observation and remains idempotent", async () => {
  const h = harness();
  await h.subscriptions.start();
  await h.subscriptions.subscribe({
    subscriberAgentId: "parent",
    targetAgentId: "child",
    initiallyActive: true,
  });
  const stream = h.sessions.get("parent:child");
  if (!stream) throw new Error("expected observation stream");

  await h.subscriptions.close();
  await h.subscriptions.close();

  expect(stream.closed).toBe(true);
  expect(
    h.subscriptions.isSubscribed({ subscriberAgentId: "parent", targetAgentId: "child" }),
  ).toBe(false);
});

test("withdrawal clears the persisted subscription and permits a fresh re-subscription", async () => {
  const h = harness();
  activeInstances.push(h.subscriptions);
  await h.subscriptions.start();
  await h.subscriptions.subscribe({
    subscriberAgentId: "parent",
    targetAgentId: "child",
    initiallyActive: false,
  });
  await h.subscriptions.unsubscribe({ subscriberAgentId: "parent", targetAgentId: "child" });
  await expect(h.store.listBySubscriber("parent")).resolves.toEqual([]);

  await h.subscriptions.subscribe({
    subscriberAgentId: "parent",
    targetAgentId: "child",
    initiallyActive: false,
  });
  const records = await h.store.listBySubscriber("parent");
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ subscriberAgentId: "parent", targetAgentId: "child" });
});
