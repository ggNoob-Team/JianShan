import { expect, test } from "vitest";

import { AgentTurnBusyError } from "../agent-prompt.js";
import { createAgentMessageDelivery } from "./delivery.js";
import { parseAgentMessages, type AgentPromptSource } from "./envelope.js";
import { createMemoryAgentMessageQueueStore } from "./internal/memory-store.js";

function barrier() {
  let release!: () => void;
  const reached = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { reached, release };
}

function channel() {
  const listeners = new Set<(recipientId: string) => void>();
  return {
    subscribe(listener: (recipientId: string) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(recipientId: string) {
      for (const listener of listeners) listener(recipientId);
    },
    count: () => listeners.size,
  };
}

function deliveryPorts() {
  const state = channel();
  const stop = channel();
  const timers = new Map<() => void, number>();
  const errors: unknown[] = [];
  const dependencies = {
    store: createMemoryAgentMessageQueueStore(),
    subscribe: state.subscribe,
    onStop: stop.subscribe,
    schedule(delay: number, fire: () => void) {
      timers.set(fire, delay);
      return () => timers.delete(fire);
    },
    onError(error: unknown, context: { recipientId: string; messageIds: readonly string[] }) {
      errors.push({ error, ...context });
    },
  };
  return { dependencies, state, stop, timers, errors };
}

test("a second steer recovers a busy batch without sweeping the human queue or blocking another recipient", async () => {
  const { dependencies, errors, timers } = deliveryPorts();
  const entered = barrier();
  const release = barrier();
  let running = true;
  const attempts: string[][] = [];
  const accepted: Array<{
    recipient: string;
    behavior: string;
    replace: boolean;
    idleOnly: boolean;
    messages: ReturnType<typeof parseAgentMessages> | string;
  }> = [];
  const delivery = createAgentMessageDelivery({
    ...dependencies,
    isRunning: () => running,
    async dispatch(request) {
      attempts.push([...request.messageIds]);
      if (!request.admit()) throw new Error("unexpected invalidation");
      if (attempts.length === 1) {
        entered.release();
        await release.reached;
        throw new AgentTurnBusyError("compaction in progress");
      }
      if (typeof request.prompt !== "string") throw new Error("expected a text batch");
      accepted.push({
        recipient: request.recipientId,
        behavior: request.activeTurnBehavior,
        replace: request.replaceRunning,
        idleOnly: request.idleOnly,
        messages: parseAgentMessages(request.prompt) ?? request.prompt,
      });
      return request.idleOnly ? "turn_started" : "steered";
    },
  });
  const worker = { kind: "agent-message", agentId: "worker" } satisfies AgentPromptSource;
  const parent = { recipientId: "parent", source: worker };
  try {
    const human = await delivery.enqueue({
      recipientId: "parent",
      messageId: "human",
      text: "Later",
    });
    const report = await delivery.enqueue({ ...parent, messageId: "report", text: "Results" });
    const first = await delivery.enqueue({
      ...parent,
      messageId: "first",
      text: "Review",
      activeTurnBehavior: "steer",
    });
    await entered.reached;
    const next = await delivery.enqueue({
      ...parent,
      messageId: "next",
      text: "Correction",
      activeTurnBehavior: "steer",
    });
    const peer = await delivery.enqueue({
      recipientId: "peer",
      source: worker,
      messageId: "peer-note",
      text: "Independent",
      activeTurnBehavior: "steer",
    });
    await expect(peer.dispatched).resolves.toBe("steered");
    expect(attempts).toEqual([["report", "first"], ["peer-note"]]);
    expect((await delivery.list("parent")).items.map(({ id, state }) => [id, state])).toEqual([
      ["human", "queued"],
      ["report", "dispatching"],
      ["first", "dispatching"],
      ["next", "queued"],
    ]);
    release.release();
    await expect(
      Promise.all([report.dispatched, first.dispatched, next.dispatched]),
    ).resolves.toEqual(["steered", "steered", "steered"]);
    expect(delivery.pendingMessageIds("parent")).toEqual(["human"]);
    running = false;
    delivery.notifyTurnEnded("parent");
    await expect(human.dispatched).resolves.toBe("turn_started");
    expect(attempts).toEqual([
      ["report", "first"],
      ["peer-note"],
      ["report", "first", "next"],
      ["human"],
    ]);
    expect(accepted).toEqual([
      {
        recipient: "peer",
        behavior: "steer",
        replace: false,
        idleOnly: false,
        messages: [{ id: "peer-note", source: worker, text: "Independent" }],
      },
      {
        recipient: "parent",
        behavior: "steer",
        replace: false,
        idleOnly: false,
        messages: [
          { id: "report", source: worker, text: "Results" },
          { id: "first", source: worker, text: "Review" },
          { id: "next", source: worker, text: "Correction" },
        ],
      },
      { recipient: "parent", behavior: "steer", replace: false, idleOnly: true, messages: "Later" },
    ]);
  } finally {
    release.release();
    await delivery.close();
  }
  expect(await dependencies.store.listAll()).toEqual([]);
  expect(timers.size).toBe(0);
  expect(errors).toEqual([]);
});

test("Stop between a promotion write and its acknowledgement invalidates that release, not the subsequent retry", async () => {
  const { dependencies, stop, errors } = deliveryPorts();
  const committed = barrier();
  const acknowledge = barrier();
  const sent: Array<[readonly string[], string, boolean]> = [];
  const delivery = createAgentMessageDelivery({
    ...dependencies,
    store: {
      ...dependencies.store,
      async promote(recipient, id, urgency) {
        const result = await dependencies.store.promote(recipient, id, urgency);
        committed.release();
        await acknowledge.reached;
        return result;
      },
    },
    isRunning: () => true,
    async dispatch(request) {
      if (!request.admit()) throw new Error("stale promotion");
      sent.push([request.messageIds, request.activeTurnBehavior, request.replaceRunning]);
      return "turn_started";
    },
  });
  try {
    const receipt = await delivery.enqueue({ recipientId: "agent", messageId: "fix", text: "Fix" });
    const promoting = delivery.promote("agent", "fix", "steer");
    await committed.reached;
    stop.emit("agent");
    acknowledge.release();
    const stale = await promoting;
    if (stale.status !== "promoted") throw new Error(stale.status);
    expect(await stale.dispatched).toEqual([]);
    expect(sent).toEqual([]);
    expect(await delivery.list("agent")).toMatchObject({
      held: true,
      items: [{ id: "fix", seq: 1, held: true, urgency: null, state: "queued" }],
    });
    expect(delivery.dispatchOf("agent", "fix")).toBe(receipt.dispatched);
    const retry = await delivery.promote("agent", "fix", "interrupt");
    if (retry.status !== "promoted") throw new Error(retry.status);
    expect(await retry.dispatched).toEqual(["fix"]);
    expect(await receipt.dispatched).toBe("turn_started");
    expect(sent).toEqual([[["fix"], "interrupt", true]]);
    expect(await delivery.list("agent")).toEqual({ held: false, items: [] });
    expect(errors).toEqual([]);
  } finally {
    acknowledge.release();
    await delivery.close();
  }
});

test("concurrent dispatch waits release only their own subscriptions on abort, permission and withdrawal", async () => {
  const { dependencies, state, stop, timers, errors } = deliveryPorts();
  const permissions = new Set<string>();
  const sent: string[] = [];
  const delivery = createAgentMessageDelivery({
    ...dependencies,
    isRunning: () => true,
    hasPendingPermission: (id) => permissions.has(id),
    async dispatch(request) {
      sent.push(...request.messageIds);
      return "turn_started";
    },
  });
  const first = await delivery.enqueue({ recipientId: "a", messageId: "a1", text: "first" });
  const second = await delivery.enqueue({ recipientId: "b", messageId: "b1", text: "second" });
  const controller = new AbortController();
  const canceled = delivery.waitForDispatch("a", controller.signal);
  const checkpoint = delivery.waitForDispatch("a", new AbortController().signal);
  const withdrawn = delivery.waitForDispatch("b", new AbortController().signal);
  expect(state.count()).toBe(4);
  expect(stop.count()).toBe(1);
  controller.abort();
  await expect(canceled).rejects.toMatchObject({ name: "AbortError", message: "Wait aborted" });
  expect(state.count()).toBe(3);
  permissions.add("a");
  state.emit("a");
  await checkpoint;
  expect(state.count()).toBe(2);
  expect(delivery.hasReadyFollowUp("a")).toBe(false);
  expect(delivery.hasReadyFollowUp("b")).toBe(true);
  expect(delivery.dispatchOf("a", "a1")).toBe(first.dispatched);
  await delivery.withdraw("b", "b1");
  await withdrawn;
  await expect(second.dispatched).rejects.toMatchObject({
    name: "AbortError",
    reason: "withdrawn",
  });
  expect(state.count()).toBe(1);
  expect(delivery.pendingMessageIds("b")).toEqual([]);
  expect(delivery.pendingMessageIds("a")).toEqual(["a1"]);
  const closing = delivery.close();
  expect(delivery.close()).toBe(closing);
  await closing;
  expect([state.count(), stop.count(), timers.size]).toEqual([0, 0, 0]);
  stop.emit("a");
  expect(await dependencies.store.listAll()).toMatchObject([
    { recipientId: "a", id: "a1", state: "queued", held: false },
  ]);
  expect(sent).toEqual([]);
  expect(errors).toEqual([]);
});

test("shutdown hands a failed in-flight steer back to storage and restart releases it after a failed resume", async () => {
  const { dependencies, errors, state, stop } = deliveryPorts();
  const inFlight = barrier();
  const failTransport = barrier();
  const first = createAgentMessageDelivery({
    ...dependencies,
    isRunning: () => true,
    async dispatch(request) {
      if (!request.admit()) throw new Error("unexpected invalidation");
      inFlight.release();
      await failTransport.reached;
      throw new Error("transport shut down");
    },
  });
  const source = { kind: "agent-message", agentId: "author" } satisfies AgentPromptSource;
  await first.enqueue({
    recipientId: "reviewer",
    messageId: "note",
    source,
    activeTurnBehavior: "steer",
    text: "Recheck",
  });
  await inFlight.reached;
  const closing = first.close();
  expect([state.count(), stop.count()]).toEqual([0, 0]);
  failTransport.release();
  await closing;
  const saved = await dependencies.store.listAll();
  expect(saved).toMatchObject([
    { id: "note", state: "queued", held: false, urgency: "steer", seq: 1 },
  ]);
  expect(saved[0]).not.toHaveProperty("dispatchAttemptedAt");
  expect(errors).toEqual([]);

  const resume = barrier();
  const resumeFailure = new Error("restart resume refused");
  const sent: Array<{
    ids: readonly string[];
    behavior: string;
    replace: boolean;
    messages: ReturnType<typeof parseAgentMessages>;
  }> = [];
  const restarted = createAgentMessageDelivery({
    ...dependencies,
    isRunning: () => true,
    async dispatch(request) {
      if (!request.admit()) throw new Error("unexpected invalidation");
      sent.push({
        ids: request.messageIds,
        behavior: request.activeTurnBehavior,
        replace: request.replaceRunning,
        messages: parseAgentMessages(String(request.prompt)),
      });
      return "steered";
    },
  });
  try {
    await restarted.start({
      async waitForResume() {
        await resume.reached;
        throw resumeFailure;
      },
    });
    const dispatched = restarted.dispatchOf("reviewer", "note");
    if (!dispatched) throw new Error("missing restored dispatch");
    restarted.notifyTurnEnded("reviewer");
    expect(sent).toEqual([]);
    resume.release();
    await expect(dispatched).resolves.toBe("steered");
    expect(sent).toEqual([
      {
        ids: ["note"],
        behavior: "steer",
        replace: false,
        messages: [{ id: "note", text: "Recheck", source }],
      },
    ]);
    expect(errors).toEqual([{ error: resumeFailure, recipientId: "reviewer", messageIds: [] }]);
  } finally {
    resume.release();
    await restarted.close();
  }
  expect(await dependencies.store.listAll()).toEqual([]);
});

test("retry after a failed removal acknowledges the stored dispatch without a second provider handoff", async () => {
  const { dependencies, errors } = deliveryPorts();
  const cleanupFailure = new Error("queue write interrupted");
  const actions: string[] = [];
  const delivery = createAgentMessageDelivery({
    ...dependencies,
    store: {
      ...dependencies.store,
      async remove() {
        actions.push("remove");
        throw cleanupFailure;
      },
    },
    async dispatch(request) {
      if (!request.admit()) throw new Error("unexpected invalidation");
      actions.push(`dispatch:${request.prompt}`);
      return "turn_started";
    },
    async onDelivered({ id, fingerprint }) {
      actions.push(`delivered:${id}:${fingerprint}`);
    },
  });
  const message = {
    recipientId: "agent",
    messageId: "work",
    fingerprint: "fp-work",
    text: "Review",
  };
  try {
    const original = await delivery.enqueue(message);
    await delivery.waitForDispatch("agent", new AbortController().signal);
    expect(await original.dispatched).toBe("turn_started");
    expect(delivery.pendingMessageIds("agent")).toEqual([]);
    expect(await dependencies.store.listAll()).toMatchObject([
      { id: "work", fingerprint: "fp-work", state: "dispatching" },
    ]);
    const retry = await delivery.enqueue(message);
    expect(await retry.dispatched).toBe("turn_started");
    await delivery.waitForDispatch("agent", new AbortController().signal);
    await expect(
      delivery.enqueue({ ...message, fingerprint: "changed", text: "Different" }),
    ).rejects.toThrow("agent_request_key_conflict");
  } finally {
    await delivery.close();
  }
  expect(actions).toEqual(["dispatch:Review", "delivered:work:fp-work", "remove"]);
  expect(errors).toEqual([{ error: cleanupFailure, recipientId: "agent", messageIds: ["work"] }]);

  const restored = createAgentMessageDelivery({
    ...dependencies,
    async readHistory(recipientId) {
      actions.push(`history:${recipientId}`);
      return [{ type: "user_message", clientMessageId: "work", text: "Review" }];
    },
    async dispatch() {
      actions.push("unexpected replay");
      return "turn_started";
    },
  });
  await restored.start();
  await restored.waitForDispatch("agent", new AbortController().signal);
  await restored.close();
  expect(actions).toEqual(["dispatch:Review", "delivered:work:fp-work", "remove", "history:agent"]);
  expect(errors).toEqual([{ error: cleanupFailure, recipientId: "agent", messageIds: ["work"] }]);
  expect(await dependencies.store.listAll()).toEqual([]);
});

test("withdrawal while the store confirms a batch rebuilds the prompt and isolates failing listeners", async () => {
  const { dependencies, errors } = deliveryPorts();
  const marked = barrier();
  const release = barrier();
  const batches: string[][] = [];
  const accepted: Array<ReturnType<typeof parseAgentMessages>> = [];
  const delivery = createAgentMessageDelivery({
    ...dependencies,
    store: {
      ...dependencies.store,
      async markDispatching(recipient, ids, attemptedAt) {
        const rows = await dependencies.store.markDispatching(recipient, ids, attemptedAt);
        batches.push([...ids]);
        marked.release();
        await release.reached;
        return rows;
      },
    },
    async dispatch(request) {
      if (!request.admit()) throw new Error("unexpected invalidation");
      accepted.push(parseAgentMessages(String(request.prompt)));
      return "turn_started";
    },
  });
  const listenerFailure = new Error("inbox observer failed");
  const withdrawalFailure = new Error("withdrawal observer failed");
  const observed: string[] = [];
  const detachFault = delivery.onEnqueued(() => {
    throw listenerFailure;
  });
  const detachEnqueued = delivery.onEnqueued(({ id }) => {
    observed.push(`queued:${id}`);
  });
  const detachFailure = delivery.onWithdrawn(async () => {
    throw withdrawalFailure;
  });
  const detachWithdrawn = delivery.onWithdrawn(({ id, reason }) => {
    observed.push(`${reason}:${id}`);
  });
  const source = { kind: "agent-message", agentId: "worker" } satisfies AgentPromptSource;
  try {
    const obsolete = await delivery.enqueue({
      recipientId: "parent",
      messageId: "obsolete",
      source,
      text: "Outdated",
    });
    detachFault();
    const correction = await delivery.enqueue({
      recipientId: "parent",
      messageId: "correction",
      source: { kind: "agent-message", agentId: "editor" },
      text: "Use this",
      activeTurnBehavior: "steer",
    });
    await marked.reached;
    expect(
      delivery.withdrawPending(
        "parent",
        (sender) => sender.kind === "agent-message" && sender.agentId === "worker",
      ),
    ).toBe(1);
    await expect(obsolete.dispatched).rejects.toMatchObject({
      name: "AbortError",
      reason: "withdrawn",
    });
    expect(accepted).toEqual([]);
    release.release();
    expect(await correction.dispatched).toBe("turn_started");
    expect(batches).toEqual([["obsolete", "correction"], ["correction"]]);
    expect(accepted).toEqual([
      [
        {
          id: "correction",
          source: { kind: "agent-message", agentId: "editor" },
          text: "Use this",
        },
      ],
    ]);
    expect(observed).toEqual(["queued:obsolete", "queued:correction", "withdrawn:obsolete"]);
    expect(errors).toEqual([
      { error: listenerFailure, recipientId: "parent", messageIds: ["obsolete"] },
      { error: withdrawalFailure, recipientId: "parent", messageIds: ["obsolete"] },
    ]);
    detachEnqueued();
    detachFailure();
    detachWithdrawn();
    const later = await delivery.enqueue({
      recipientId: "parent",
      messageId: "later",
      source,
      text: "Later",
    });
    await delivery.withdraw("parent", "later");
    await expect(later.dispatched).rejects.toMatchObject({ reason: "withdrawn" });
    expect(observed).toEqual(["queued:obsolete", "queued:correction", "withdrawn:obsolete"]);
    expect(errors).toHaveLength(2);
  } finally {
    release.release();
    await delivery.close();
  }
  expect(await dependencies.store.listAll()).toEqual([]);
});
