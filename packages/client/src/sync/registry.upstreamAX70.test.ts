import { afterEach, expect, test } from "vitest";
import type {
  QueuedAgentMessagePayload,
  SessionOutboundMessage,
} from "@getpaseo/protocol/messages";
import { AgentQueueCollection } from "@getpaseo/protocol/sync/resources";
import { OwnedSubscriptions } from "../connection/owned.js";
import {
  SyncedStoreRegistry,
  type SyncHost,
  type SyncRequestMessage,
  type SyncResponse,
  type SyncSnapshot,
  type SyncStore,
} from "./registry.js";
import type { CollectionState } from "./collection-reducer.js";

type QueueResponse = Extract<
  SessionOutboundMessage,
  { type: typeof AgentQueueCollection.responseType }
>["payload"];
type QueueUpdate = Extract<
  SessionOutboundMessage,
  { type: typeof AgentQueueCollection.updateType }
>;
type Delta = QueueUpdate["payload"]["event"];
type Meta = NonNullable<Delta["meta"]>;
type Item = QueuedAgentMessagePayload;
type Store = SyncStore<CollectionState<Item, Meta>>;

function queued(id: string, seq: number, text: string): Item {
  return {
    id,
    seq,
    text,
    enqueuedAt: "2026-12-01T12:00:00.000Z",
    sender: { kind: "user" },
    held: false,
    state: "queued",
  };
}

interface PendingRequest {
  message: SyncRequestMessage;
  resolve(value: QueueResponse): void;
  reject(error: Error): void;
}

function createTransport() {
  const requests: PendingRequest[] = [];
  const failures: unknown[] = [];
  let releaseCount = 0;
  const subscriptions = new OwnedSubscriptions({
    release: async () => {
      releaseCount += 1;
    },
    failed: (error) => {
      failures.push(error);
    },
  });
  subscriptions.restore();
  const host: SyncHost = {
    request(message) {
      return new Promise<SyncResponse>((resolve, reject) => {
        requests.push({ message, resolve, reject });
      });
    },
    observe: (request) => subscriptions.observe(request),
  };
  return {
    host,
    requests,
    requestAt(index: number) {
      const pending = requests[index];
      if (!pending) throw new Error(`Missing sync request ${index}`);
      return pending;
    },
    subscriptions,
    failures,
    get releaseCount() {
      return releaseCount;
    },
  };
}

function snapshotResponse(epoch: string, headSeq: number, snapshotItems: Item[]): QueueResponse {
  return {
    requestId: `snapshot-${headSeq}`,
    subscriptionId: "subscription-1",
    sync: { mode: "snapshot", epoch, headSeq, hasNewer: false },
    snapshot: {
      items: snapshotItems.map((value, index) => ({ seq: index + 1, value })),
      meta: { held: false },
    },
    error: null,
  };
}

function changesResponse(
  epoch: string,
  headSeq: number,
  delta: Delta,
  hasNewer = false,
): QueueResponse {
  return {
    requestId: `changes-${headSeq}`,
    subscriptionId: "subscription-1",
    sync: { mode: "changes", epoch, headSeq, hasNewer },
    delta,
    error: null,
  };
}

function liveFrame(epoch: string, prevSeq: number, seq: number, event: Delta): QueueUpdate {
  return {
    type: AgentQueueCollection.updateType,
    payload: {
      subscriptionId: "subscription-1",
      epoch,
      prevSeq,
      seq,
      event,
    },
  };
}

function collectionItems(store: Store): Item[] {
  return [...(store.getSnapshot().data?.items ?? [])];
}

function stateWithItems(
  state: CollectionState<Item, Meta> | null,
  next: Item[],
): CollectionState<Item, Meta> | null {
  if (!state) return null;
  return { ...state, items: next, byId: new Map(next.map((item) => [item.id, item])) };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

test("shares one subscription and publishes live collection updates to every store", async () => {
  const transport = createTransport();
  const registry = new SyncedStoreRegistry({ host: transport.host });
  const first = registry.store(AgentQueueCollection, { agentId: "shared" });
  const second = registry.store(AgentQueueCollection, { agentId: "shared" });
  const unsubscribeFirst = first.subscribe(() => {});
  const unsubscribeSecond = second.subscribe(() => {});
  cleanups.push(unsubscribeFirst, unsubscribeSecond);

  expect(transport.requests).toHaveLength(1);
  expect(transport.requests[0]?.message).toMatchObject({
    type: "agent.queue.sync.request",
    args: { agentId: "shared" },
    subscribe: {},
  });
  transport.requestAt(0).resolve(snapshotResponse("epoch-a", 1, [queued("one", 1, "initial")]));
  await expect.poll(() => first.getSnapshot().status).toBe("ready");
  expect(collectionItems(second)).toEqual([queued("one", 1, "initial")]);

  transport.subscriptions.receive(
    liveFrame("epoch-a", 1, 2, {
      upserts: [{ seq: 2, value: queued("two", 2, "published") }],
      removals: [],
      meta: { held: true },
    }),
  );

  expect(collectionItems(first)).toEqual([
    queued("one", 1, "initial"),
    queued("two", 2, "published"),
  ]);
  expect(collectionItems(second)).toEqual(collectionItems(first));
  expect(first.getSnapshot().data?.meta).toEqual({ held: true });
  expect(second.getSnapshot().data?.meta).toEqual({ held: true });
  expect(transport.failures).toEqual([]);
});

test("ignores duplicate and older live changes while applying a newer removal", async () => {
  const transport = createTransport();
  const registry = new SyncedStoreRegistry({ host: transport.host });
  const store = registry.store(AgentQueueCollection, { agentId: "duplicates" });
  const notifications: SyncSnapshot<CollectionState<Item, Meta>>[] = [];
  const unsubscribe = store.subscribe(() => notifications.push(store.getSnapshot()));
  cleanups.push(unsubscribe);
  transport
    .requestAt(0)
    .resolve(snapshotResponse("epoch-a", 4, [queued("one", 1, "old"), queued("two", 2, "keep")]));
  await expect.poll(() => store.getSnapshot().status).toBe("ready");
  const notificationCount = notifications.length;

  const duplicate = liveFrame("epoch-a", 4, 4, {
    upserts: [{ seq: 4, value: queued("one", 1, "duplicate") }],
    removals: [],
  });
  const older = liveFrame("epoch-a", 4, 3, {
    upserts: [{ seq: 3, value: queued("two", 2, "older") }],
    removals: [],
  });
  for (const frame of [duplicate, older]) {
    transport.subscriptions.receive(frame);
  }
  expect(collectionItems(store)).toEqual([queued("one", 1, "old"), queued("two", 2, "keep")]);
  expect(notifications).toHaveLength(notificationCount);
  expect(store.getSnapshot().data?.meta).toEqual({ held: false });

  transport.subscriptions.receive(
    liveFrame("epoch-a", 4, 5, {
      upserts: [{ seq: 5, value: queued("three", 3, "new") }],
      removals: [{ id: "one", seq: 5 }],
      meta: { held: true },
    }),
  );
  expect(store.getSnapshot().data?.meta).toEqual({ held: true });
  expect(collectionItems(store)).toEqual([queued("two", 2, "keep"), queued("three", 3, "new")]);
});

test("catches up a gap before replaying the held live frame", async () => {
  const transport = createTransport();
  const registry = new SyncedStoreRegistry({ host: transport.host });
  const store = registry.store(AgentQueueCollection, { agentId: "gap" });
  const unsubscribe = store.subscribe(() => {});
  cleanups.push(unsubscribe);
  transport.requestAt(0).resolve(snapshotResponse("epoch-a", 1, [queued("one", 1, "initial")]));
  await expect.poll(() => store.getSnapshot().status).toBe("ready");

  transport.subscriptions.receive(
    liveFrame("epoch-a", 2, 3, {
      upserts: [{ seq: 3, value: queued("three", 3, "live") }],
      removals: [],
    }),
  );
  await expect.poll(() => transport.requests).toHaveLength(2);
  expect(transport.requests[1]?.message).toMatchObject({ sync: { epoch: "epoch-a", afterSeq: 1 } });
  transport
    .requestAt(1)
    .resolve(
      changesResponse(
        "epoch-a",
        2,
        { upserts: [{ seq: 2, value: queued("two", 2, "catch-up") }], removals: [] },
        true,
      ),
    );
  await expect.poll(() => transport.requests).toHaveLength(3);
  expect(transport.requests[2]?.message).toMatchObject({ sync: { epoch: "epoch-a", afterSeq: 2 } });
  transport.requestAt(2).resolve(changesResponse("epoch-a", 3, { upserts: [], removals: [] }));

  await expect
    .poll(() => collectionItems(store))
    .toEqual([queued("one", 1, "initial"), queued("two", 2, "catch-up")]);
  expect(store.getSnapshot().status).toBe("ready");
});

test("restores the subscription after an in-memory disconnect and keeps the cursor", async () => {
  const transport = createTransport();
  const registry = new SyncedStoreRegistry({ host: transport.host });
  const store = registry.store(AgentQueueCollection, { agentId: "reconnect" });
  const unsubscribe = store.subscribe(() => {});
  cleanups.push(unsubscribe);
  transport.requestAt(0).resolve(snapshotResponse("epoch-a", 1, [queued("one", 1, "before")]));
  await expect.poll(() => store.getSnapshot().status).toBe("ready");

  transport.subscriptions.disconnected();
  registry.disconnected();
  expect(store.getSnapshot().status).toBe("stale");
  transport.subscriptions.restore();
  await expect.poll(() => transport.requests).toHaveLength(2);
  expect(transport.requests[1]?.message).toMatchObject({
    sync: { epoch: "epoch-a", afterSeq: 1 },
    subscribe: {},
  });
  transport.requestAt(1).resolve(
    changesResponse("epoch-a", 2, {
      upserts: [{ seq: 2, value: queued("two", 2, "after reconnect") }],
      removals: [],
    }),
  );
  await expect.poll(() => store.getSnapshot().status).toBe("ready");
  expect(collectionItems(store)).toEqual([
    queued("one", 1, "before"),
    queued("two", 2, "after reconnect"),
  ]);
});

test("keeps optimistic changes pending, rolls them back, and settles committed changes", async () => {
  const transport = createTransport();
  const registry = new SyncedStoreRegistry({ host: transport.host });
  const store = registry.store(AgentQueueCollection, { agentId: "optimistic" });
  const unsubscribe = store.subscribe(() => {});
  cleanups.push(unsubscribe);
  transport.requestAt(0).resolve(snapshotResponse("epoch-a", 1, [queued("one", 1, "server")]));
  await expect.poll(() => store.getSnapshot().status).toBe("ready");

  const draft = store.optimistic({
    key: "draft",
    apply: (state) => stateWithItems(state, [...(state?.items ?? []), queued("local", 2, "draft")]),
  });
  expect(collectionItems(store)).toEqual([queued("one", 1, "server"), queued("local", 2, "draft")]);
  expect([...store.getSnapshot().pending]).toEqual(["draft"]);
  draft.rollback();
  expect(collectionItems(store)).toEqual([queued("one", 1, "server")]);
  expect([...store.getSnapshot().pending]).toEqual([]);

  const committed = store.optimistic({
    key: "server-change",
    apply: (state) => stateWithItems(state, [...(state?.items ?? []), queued("two", 2, "local")]),
    settled: (state) => state.byId.get("two")?.text === "server",
  });
  committed.commit();
  expect([...store.getSnapshot().pending]).toEqual(["server-change"]);
  await expect.poll(() => transport.requests).toHaveLength(2);
  transport.requestAt(1).resolve(
    changesResponse("epoch-a", 2, {
      upserts: [{ seq: 2, value: queued("two", 2, "server") }],
      removals: [],
    }),
  );
  await expect.poll(() => [...store.getSnapshot().pending]).toEqual([]);
  expect(collectionItems(store)).toEqual([queued("one", 1, "server"), queued("two", 2, "server")]);
});

test("releases the host subscription and discards a late initial response", async () => {
  const transport = createTransport();
  const registry = new SyncedStoreRegistry({ host: transport.host });
  const store = registry.store(AgentQueueCollection, { agentId: "released" });
  const unsubscribe = store.subscribe(() => {});
  transport.requestAt(0).resolve(snapshotResponse("epoch-a", 1, [queued("kept", 1, "cached")]));
  await expect.poll(() => store.getSnapshot().status).toBe("ready");
  unsubscribe();
  await expect.poll(() => transport.releaseCount).toBe(1);
  expect(store.getSnapshot().status).toBe("loading");
  expect(store.getSnapshot().data).toBeNull();

  const late = registry.store(AgentQueueCollection, { agentId: "late" });
  const unsubscribeLate = late.subscribe(() => {});
  unsubscribeLate();
  transport.requestAt(1).resolve(snapshotResponse("epoch-a", 1, [queued("late", 1, "ignored")]));
  await Promise.resolve();
  expect(late.getSnapshot().status).toBe("loading");
  expect(late.getSnapshot().data).toBeNull();
  expect(transport.failures).toEqual([]);
});
