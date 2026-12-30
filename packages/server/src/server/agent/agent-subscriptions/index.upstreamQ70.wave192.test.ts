import { afterEach, expect, test, vi } from "vitest";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import {
  createAgentSubscriptions,
  createMemoryAgentSubscriptionStore,
  type AgentSubscription,
  type SubscriptionMessages,
  type SubscriptionObservationSession,
} from "./index.js";
import type { SubscriptionObservationEvent } from "./internal/observation-buffer.js";

class ObservationSession implements SubscriptionObservationSession {
  private readonly queue: SubscriptionObservationEvent[] = [];
  private waiter: ((event: SubscriptionObservationEvent) => void) | null = null;
  closed = false;

  push(event: SubscriptionObservationEvent): void {
    if (this.waiter) {
      const resolve = this.waiter;
      this.waiter = null;
      resolve(event);
      return;
    }
    this.queue.push(event);
  }

  async next(): Promise<SubscriptionObservationEvent> {
    const event = this.queue.shift();
    if (event) return event;
    return new Promise((resolve) => {
      this.waiter = resolve;
    });
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

function makeSnapshot(id: string, status: AgentSnapshotPayload["status"]): AgentSnapshotPayload {
  return {
    id,
    provider: "codex",
    cwd: "/tmp/subscription-wave192",
    model: null,
    lastUserMessageAt: null,
    persistence: null,
    status,
    createdAt: "2026-12-30T00:00:00.000Z",
    updatedAt: "2026-12-30T00:00:00.000Z",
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

function createHarness(
  options: {
    open?: (record: AgentSubscription, attempt: number) => ObservationSession | Error;
  } = {},
) {
  const store = createMemoryAgentSubscriptionStore();
  const sessions = new Map<string, ObservationSession>();
  const messages: Array<{ recipientId: string; text: string }> = [];
  const attempts = new Map<string, number>();
  const rootWork = new Set<string>();
  const delivery: SubscriptionMessages = {
    async enqueue(input) {
      messages.push({ recipientId: input.recipientId, text: input.text });
      return {
        status: "queued",
        messageId: input.messageId ?? `wave192-${messages.length}`,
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
    serverId: "wave192-local",
    logger: createTestLogger(),
    retryDelayMs: 1,
    maxRetryDelayMs: 2,
    messages: () => delivery,
    callerIsActive: async () => true,
    open: async (record) => {
      const key = `${record.subscriberAgentId}:${record.targetAgentId}`;
      const attempt = (attempts.get(key) ?? 0) + 1;
      attempts.set(key, attempt);
      const result = options.open?.(record, attempt);
      if (result instanceof Error) throw result;
      const session: ObservationSession = result ?? new ObservationSession();
      sessions.set(key, session);
      return session;
    },
    hasLocalRootWork: (agentId) => rootWork.has(agentId),
    wasTurnTriggeredOnlyByNotificationFrom: () => false,
    getLocalTargetInfo: async (agentId) => ({
      title: agentId,
      status: "idle",
      waitingOn: 0,
      archived: false,
      lastSettledTurnId: null,
    }),
  });
  return { store, subscriptions, sessions, messages, attempts, rootWork };
}

const activeSubscriptions: Array<ReturnType<typeof createHarness>["subscriptions"]> = [];
afterEach(async () => {
  await Promise.all(activeSubscriptions.splice(0).map((subscription) => subscription.close()));
});

test("reconnects after an observation failure and delivers only the recovered outcome", async () => {
  const h = createHarness({
    open: (_record, attempt) =>
      attempt === 1 ? new Error("temporary host failure") : new ObservationSession(),
  });
  activeSubscriptions.push(h.subscriptions);
  await h.subscriptions.start();
  await h.subscriptions.subscribe({
    subscriberAgentId: "parent",
    targetAgentId: "child",
    initiallyActive: true,
  });

  await vi.waitFor(() => expect(h.attempts.get("parent:child")).toBe(2));
  const stream = h.sessions.get("parent:child");
  if (!stream) throw new Error("expected reconnected observation session");
  stream.push({
    kind: "outcome",
    status: "idle",
    final: makeSnapshot("child", "idle"),
    lastMessage: "reconnected result",
    error: null,
    turnId: "turn-reconnected",
  });

  await vi.waitFor(() => expect(h.messages).toHaveLength(1));
  expect(h.messages[0]?.text).toContain("reconnected result");
});

test("suppresses archive cancellation and removes the subscription on target closure", async () => {
  const h = createHarness();
  activeSubscriptions.push(h.subscriptions);
  await h.subscriptions.start();
  await h.subscriptions.subscribe({
    subscriberAgentId: "parent",
    targetAgentId: "child",
    initiallyActive: true,
  });
  const stream = h.sessions.get("parent:child");
  if (!stream) throw new Error("expected observation session");

  const releaseArchive = h.subscriptions.beginAgentArchive("child");
  stream.push({
    kind: "outcome",
    status: "idle",
    final: makeSnapshot("child", "idle"),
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

test("closes and cancels active observation without deleting its durable subscription record", async () => {
  const h = createHarness();
  await h.subscriptions.start();
  await h.subscriptions.subscribe({
    subscriberAgentId: "parent",
    targetAgentId: "child",
    initiallyActive: true,
  });
  const stream = h.sessions.get("parent:child");
  if (!stream) throw new Error("expected observation session");

  await h.subscriptions.close();
  await h.subscriptions.close();

  expect(stream.closed).toBe(true);
  await expect(h.store.listBySubscriber("parent")).resolves.toHaveLength(1);
});
