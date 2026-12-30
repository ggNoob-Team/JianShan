import { readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createTempDir } from "../../../test-utils/temp-dir.js";
import { createChangeRequestWatches } from "./index.js";
import type { ChangeRequestRouter } from "../../../services/change-request-router.js";
import type {
  ChangeRequestSnapshot,
  ChangeRequestSource,
} from "../../../services/change-request-source.js";
import {
  createMemoryAgentMessageQueueStore,
  createAgentMessageDelivery,
  parseAgentMessages,
} from "../agent-messages/index.js";
import { AgentBackgroundWorkStore } from "../background-work/index.js";
import { MessageReceipts } from "../../message-receipts/index.js";
import pino from "pino";

const url = "https://github.com/owner/repo/pull/42";
const reviewUrl = `${url}#pullrequestreview-1`;
const snapshot: ChangeRequestSnapshot = {
  state: "open",
  headSha: "abc",
  checksState: "pending",
  checks: [],
  reviewDecision: null,
  activity: [],
};

function createHarness(home: string) {
  const callbacks = new Map<string, Parameters<ChangeRequestSource["observe"]>[1]>();
  const messages: Array<{ recipientId: string; text: string }> = [];
  const busy = new Set<string>();
  const errors: unknown[] = [];
  const enqueued: string[] = [];
  const store = createMemoryAgentMessageQueueStore();
  const source: ChangeRequestSource = {
    resolve: (input) => input,
    describe: () => "owner/repo #42",
    observe: (address, callback) => {
      callbacks.set(address, callback);
      queueMicrotask(() => callback.snapshot(snapshot));
      return () => callbacks.delete(address);
    },
  };
  const router: ChangeRequestRouter = {
    async resolve(input) {
      return { forge: "github", url: source.resolve(input) };
    },
    source(forge) {
      return forge === "github" ? source : null;
    },
  };
  const backgroundWork = new AgentBackgroundWorkStore();
  const receipts = new MessageReceipts(join(home, "agent-requests"));
  const delivery = createAgentMessageDelivery({
    store,
    paseoHome: home,
    isRunning: (id) => busy.has(id),
    canSteer: () => true,
    async dispatch(request) {
      if (!request.admit()) throw new Error("Dispatch was withdrawn");
      const message = { recipientId: request.recipientId, text: String(request.prompt) };
      messages.push(message);
      return "turn_started";
    },
    async onDelivered({ recipientId, id, fingerprint }) {
      if (fingerprint)
        await receipts.complete({ agentId: recipientId, messageId: id, fingerprint });
    },
    onError(error) {
      errors.push(error);
    },
  });
  delivery.onEnqueued(({ id }) => {
    enqueued.push(id);
  });
  const watches = createChangeRequestWatches({
    router,
    paseoHome: home,
    logger: pino({ enabled: false }),
    isActive: async () => true,
    messages: () => delivery,
    receipts: () => receipts,
    backgroundWork,
  });
  return {
    watches,
    callbacks,
    messages,
    backgroundWork,
    store,
    busy,
    delivery,
    enqueued,
    observer() {
      const current = callbacks.get(url);
      if (!current) throw new Error("No active change request observation");
      return current;
    },
    async close() {
      try {
        await watches.close();
      } finally {
        await delivery.close();
      }
      expect(errors).toEqual([]);
    },
  };
}

test("rejects subscriptions when persisted watches are malformed", async () => {
  const home = await createTempDir("change-request-watches-upstream-");
  await writeFile(join(home, "change-request-watches.json"), "not-json", "utf8");
  const h = createHarness(home);
  try {
    await h.watches.start();
    await expect(h.watches.subscribe("agent-1", url)).rejects.toThrow(
      "Change request watches could not recover.",
    );
  } finally {
    await h.close();
  }

  await writeFile(join(home, "change-request-watches.json"), "[]", "utf8");
  const recovered = createHarness(home);
  try {
    await recovered.watches.start();
    await recovered.watches.subscribe("agent-1", url);
    const activeWork = recovered.backgroundWork.list("agent-1");
    expect(activeWork).toHaveLength(1);
    expect(activeWork[0]).toMatchObject({
      id: `daemon:change-request-watch:${url}`,
      kind: "monitor",
    });
    await expect(recovered.watches.unsubscribe("agent-1", url)).resolves.toEqual({
      url,
      removed: true,
    });
    expect(recovered.backgroundWork.list("agent-1")).toEqual([]);
  } finally {
    await recovered.close();
  }
});

test("withdraws a watch, clears background work, and releases observation without a notification", async () => {
  const home = await createTempDir("change-request-watches-upstream-");
  const h = createHarness(home);
  try {
    await h.watches.start();
    await h.watches.subscribe("agent-1", url);
    await expect(h.watches.unsubscribe("agent-1", url)).resolves.toEqual({ url, removed: true });
    expect(h.backgroundWork.list("agent-1")).toEqual([]);
    expect(h.callbacks.has(url)).toBe(false);
    expect(h.messages).toEqual([]);
  } finally {
    await h.close();
  }
});

afterEach(() => {
  vi.useRealTimers();
});

test("restores a persisted watch after restart and allows the restored watcher to unsubscribe", async () => {
  const home = await createTempDir("change-request-watches-upstream-restart-");
  const first = createHarness(home);
  try {
    await first.watches.start();
    await first.watches.subscribe("agent-1", url);
  } finally {
    await first.close();
  }

  const restored = createHarness(home);
  try {
    await restored.watches.start();
    expect(restored.callbacks.has(url)).toBe(true);
    expect(restored.backgroundWork.list("agent-1")).toHaveLength(1);
    await expect(restored.watches.unsubscribe("agent-1", url)).resolves.toEqual({
      url,
      removed: true,
    });
    expect(restored.backgroundWork.list("agent-1")).toEqual([]);
  } finally {
    await restored.close();
  }
});

const review: ChangeRequestSnapshot["activity"][number] = {
  kind: "review",
  id: "r1",
  url: reviewUrl,
  updatedAt: "2026-12-01T12:00:10Z",
};
const reviewed: ChangeRequestSnapshot = { ...snapshot, activity: [review] };
const sourceOfUpdate = { kind: "change-request-update", url };
const heading = `Paseo change request update for ${url}`;
const newReview = `New review: ${reviewUrl}`;

async function readWatches(home: string): Promise<unknown> {
  return JSON.parse(await readFile(join(home, "change-request-watches.json"), "utf8"));
}

async function pendingId(home: string) {
  const [record] = z
    .tuple([z.object({ url: z.literal(url), pendingDigest: z.object({ id: z.uuid() }) })])
    .parse(await readWatches(home));
  return record.pendingDigest.id;
}

async function startWatching() {
  const home = await createTempDir("change-request-digest-");
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout"],
    now: Date.parse("2026-12-01T12:00:00Z"),
  });
  const h = createHarness(home);
  await h.delivery.start();
  await h.watches.start();
  await h.watches.subscribe("agent-1", url);
  return { ...h, home };
}

// An idempotent subscription is serialized behind the timer's asynchronous handoff.
async function advanceWindow(h: ReturnType<typeof createHarness>, ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await h.watches.subscribe("agent-1", url);
}

test("coalesces CI failure, settlement, review edits and recovery at the original deadline", async () => {
  const h = await startWatching();
  try {
    const observer = h.observer();
    const checkUrl = `${url}/checks/17`;
    const lint: ChangeRequestSnapshot["checks"][number] = {
      id: "lint",
      name: "lint",
      state: "failed",
      url: checkUrl,
    };
    const failed: ChangeRequestSnapshot = {
      ...snapshot,
      checksState: "failed",
      checks: [lint, { id: "unit", name: "unit", state: "pending" }],
    };
    await observer.snapshot(failed);
    const digest = await pendingId(h.home);
    await observer.snapshot(failed);
    await vi.advanceTimersByTimeAsync(10_000);
    observer.error(new Error("forge unavailable"));
    await expect(h.watches.subscribe("agent-1", url)).resolves.toMatchObject({
      stale: true,
      subscribed: true,
      checks: failed.checks,
      headSha: "abc",
    });
    const settled: ChangeRequestSnapshot = {
      ...reviewed,
      checksState: "failed",
      checks: [lint, { id: "unit", name: "unit", state: "passed" }],
    };
    await observer.snapshot(settled);
    await expect(h.watches.subscribe("agent-1", url)).resolves.toMatchObject({
      stale: false,
      checks: settled.checks,
    });
    await vi.advanceTimersByTimeAsync(5_000);
    const edited = { ...review, updatedAt: "2026-12-01T12:00:15Z" };
    await observer.snapshot({ ...settled, activity: [edited] });
    const passed: ChangeRequestSnapshot = { ...reviewed, checksState: "passed" };
    await observer.snapshot(passed);
    expect(observer.knownActivity?.()).toEqual(new Set(["r1"]));
    expect(observer.knownActivityRevisions?.()).toEqual({ r1: edited.updatedAt });
    const events = [
      `Check failed on abc: "lint" (${checkUrl})`,
      "Checks settled with failures on abc.",
      newReview,
      `Updated review: ${reviewUrl}`,
      "Checks passed on abc.",
    ];
    await advanceWindow(h, 14_999);
    expect(h.enqueued).toEqual([]);
    expect(await readWatches(h.home)).toMatchObject([
      {
        seenActivity: ["r1"],
        activityUpdatedAt: { r1: edited.updatedAt },
        pendingDigest: { id: digest, recipients: [{ agentId: "agent-1", events }] },
      },
    ]);
    await advanceWindow(h, 1);
    const id = `change-request-digest:${digest}:agent-1`;
    const text = [heading, ...events].join("\n");
    expect(h.enqueued).toEqual([id]);
    expect(await h.store.listAll()).toMatchObject([
      {
        id,
        recipientId: "agent-1",
        text,
        source: sourceOfUpdate,
        state: "queued",
        unarchive: false,
      },
    ]);
    const dispatched = h.delivery.dispatchOf("agent-1", id);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(h.messages).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await expect(dispatched).resolves.toBe("turn_started");
    expect(
      h.messages.map(({ recipientId, text: prompt }) => ({
        recipientId,
        updates: parseAgentMessages(prompt),
      })),
    ).toEqual([{ recipientId: "agent-1", updates: [{ id, text, source: sourceOfUpdate }] }]);
    await observer.snapshot({ ...passed, activity: [edited] });
    await observer.snapshot(passed);
    await advanceWindow(h, 32_000);
    expect(h.enqueued).toEqual([id]);
    expect(h.messages).toHaveLength(1);
  } finally {
    await h.close();
  }
});

test("rotates a partially handed-off digest and retries only the missed events per recipient", async () => {
  const h = await startWatching();
  try {
    h.busy.add("agent-2");
    await h.watches.subscribe("agent-2", url);
    const observer = h.observer();
    await observer.snapshot(reviewed);
    const first = await pendingId(h.home);
    vi.spyOn(h.store, "enqueue").mockRejectedValueOnce(new Error("queue offline"));
    await advanceWindow(h, 30_000);
    const retry = await pendingId(h.home);
    expect(retry).not.toBe(first);
    expect(await readWatches(h.home)).toMatchObject([
      { pendingDigest: { id: retry, recipients: [{ agentId: "agent-1", events: [newReview] }] } },
    ]);
    const firstId = `change-request-digest:${first}:agent-2`;
    expect(h.enqueued).toEqual([firstId]);
    expect(await h.store.listByRecipient("agent-1")).toEqual([]);
    await vi.advanceTimersByTimeAsync(5_000);
    await observer.snapshot({ ...reviewed, checksState: "passed" });
    await advanceWindow(h, 24_999);
    expect(h.enqueued).toEqual([firstId]);
    await advanceWindow(h, 1);
    const retryId = `change-request-digest:${retry}:agent-1`;
    const freshId = `change-request-digest:${retry}:agent-2`;
    const success = "Checks passed on abc.";
    expect(h.enqueued).toEqual([firstId, retryId, freshId]);
    expect(await h.store.listByRecipient("agent-1")).toMatchObject([
      { id: retryId, text: [heading, newReview, success].join("\n") },
    ]);
    expect(await h.store.listByRecipient("agent-2")).toMatchObject([
      { id: firstId, text: `${heading}\n${newReview}` },
      { id: freshId, text: `${heading}\n${success}` },
    ]);
    const deliveries = [
      h.delivery.dispatchOf("agent-1", retryId),
      h.delivery.dispatchOf("agent-2", firstId),
      h.delivery.dispatchOf("agent-2", freshId),
    ];
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.messages.map((m) => m.recipientId)).toEqual(["agent-1"]);
    h.busy.delete("agent-2");
    h.delivery.notifyTurnEnded("agent-2");
    await expect(Promise.all(deliveries)).resolves.toEqual([
      "turn_started",
      "turn_started",
      "turn_started",
    ]);
    expect(h.messages.map(({ text }) => parseAgentMessages(text)?.map(({ id }) => id))).toEqual([
      [retryId],
      [firstId, freshId],
    ]);
  } finally {
    await h.close();
  }
});

test("unsubscribe cancels an open digest and late callbacks cannot contaminate a replacement watch", async () => {
  const h = await startWatching();
  try {
    const old = h.observer();
    await old.snapshot(reviewed);
    expect(await readWatches(h.home)).toMatchObject([
      { pendingDigest: { recipients: [{ agentId: "agent-1", events: [newReview] }] } },
    ]);
    await expect(h.watches.unsubscribe("agent-1", url)).resolves.toEqual({ url, removed: true });
    await old.snapshot({ ...reviewed, state: "merged" });
    expect(await readWatches(h.home)).toEqual([]);
    expect(h.backgroundWork.list("agent-1")).toEqual([]);
    await h.watches.subscribe("agent-1", url);
    const current = h.observer();
    await old.snapshot(reviewed);
    await old.snapshot({ ...reviewed, state: "closed" });
    await advanceWindow(h, 32_000);
    expect(current.knownActivity?.()).toEqual(new Set());
    expect(h.enqueued).toEqual([]);
    expect(h.messages).toEqual([]);
    await current.snapshot(reviewed);
    await advanceWindow(h, 30_000);
    expect(await h.store.listAll()).toMatchObject([
      { recipientId: "agent-1", text: `${heading}\n${newReview}` },
    ]);
  } finally {
    await h.close();
  }
});

test("withdraws a queued terminal update before the busy recipient resumes", async () => {
  const h = await startWatching();
  try {
    h.busy.add("agent-1");
    const observer = h.observer();
    await observer.snapshot({ ...reviewed, state: "merged" });
    expect(h.callbacks.has(url)).toBe(false);
    expect(h.backgroundWork.list("agent-1")).toEqual([]);
    const id = `change-request-digest:${await pendingId(h.home)}:agent-1`;
    await vi.advanceTimersByTimeAsync(30_000);
    await observer.snapshot(reviewed);
    expect(await readWatches(h.home)).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await h.store.listAll()).toMatchObject([
      { id, text: `${heading}\n${newReview}\nChange request merged.`, state: "queued" },
    ]);
    const withdrawn = vi.fn();
    h.delivery.onWithdrawn(withdrawn);
    await expect(h.watches.unsubscribe("agent-1", ` ${url} `)).resolves.toEqual({
      url,
      removed: true,
    });
    expect(withdrawn).toHaveBeenCalledWith(
      expect.objectContaining({
        id,
        recipientId: "agent-1",
        reason: "withdrawn",
        source: sourceOfUpdate,
      }),
    );
    h.busy.delete("agent-1");
    h.delivery.notifyTurnEnded("agent-1");
    await vi.advanceTimersByTimeAsync(32_000);
    expect(await h.store.listAll()).toEqual([]);
    expect(h.messages).toEqual([]);
  } finally {
    await h.close();
  }
});
