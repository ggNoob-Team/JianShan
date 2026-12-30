import { afterEach, expect, test } from "vitest";
import { defineSyncCollection } from "@getpaseo/protocol/sync/descriptor";
import {
  SyncedStoreRegistry,
  type SyncHost,
  type SyncRequestMessage,
  type SyncResponse,
  type SyncSnapshot,
  type SyncStore,
} from "./registry.js";
import type { CollectionState } from "./collection-reducer.js";
import type { OwnedSubscription, SubscriptionObserver } from "../connection/owned.js";

interface Item {
  id: string;
  value: string;
}
interface Meta {
  version: number;
}
const resource = defineSyncCollection<"registry.upstream.g70", { id: string }, Item, Meta>({
  prefix: "registry.upstream.g70",
  key: (args) => args.id,
  itemId: (item) => item.id,
});
const snapshot = (version: number, items: Item[]): SyncResponse => ({
  requestId: `snapshot-${version}`,
  subscriptionId: "subscription-1",
  sync: { mode: "snapshot", epoch: "epoch-1", headSeq: version, hasNewer: version === 1 },
  snapshot: { items: items.map((value, index) => ({ seq: index + 1, value })), meta: { version } },
  error: null,
});
interface PendingRequest {
  message: SyncRequestMessage;
  resolve(value: SyncResponse): void;
  reject(error: Error): void;
}
function createHost(): {
  host: SyncHost;
  requests: PendingRequest[];
  subscriptions: Array<{ releaseCount: number }>;
} {
  const requests: PendingRequest[] = [];
  const subscriptions: Array<{ releaseCount: number }> = [];
  const host: SyncHost = {
    request(message) {
      return new Promise<SyncResponse>((resolve, reject) => {
        requests.push({ message, resolve, reject });
      });
    },
    observe<T extends { subscriptionId: string }>(
      request: (accept: (value: T) => void) => Promise<T>,
    ): OwnedSubscription<T> {
      const state: { observer: SubscriptionObserver<T> | null; releaseCount: number } = {
        observer: null,
        releaseCount: 0,
      };
      subscriptions.push(state);
      const ready = new Promise<T>((resolve, reject) => {
        void request((value) => {
          state.observer?.snapshot(value);
          resolve(value);
        }).catch((error: unknown) => {
          state.observer?.error?.(error);
          reject(error);
        });
      });
      void ready.catch(() => undefined);
      const handle: OwnedSubscription<T> = {
        get subscriptionId() {
          return null;
        },
        ready,
        subscribe(observer) {
          state.observer = observer;
          return () => {
            if (state.observer === observer) state.observer = null;
          };
        },
        async release() {
          state.releaseCount += 1;
        },
      };
      return handle;
    },
  };
  return { host, requests, subscriptions };
}

function entries(store: SyncStore<CollectionState<Item, Meta>>): Item[] {
  return [...(store.getSnapshot().data?.items ?? [])];
}
const stores: Array<SyncStore<CollectionState<Item, Meta>>> = [];
afterEach(() => stores.splice(0));

test("shares one subscription, folds the initial snapshot, and publishes incremental collection updates", async () => {
  const fake = createHost();
  const registry = new SyncedStoreRegistry({ host: fake.host });
  const first = registry.store(resource, { id: "shared" });
  const second = registry.store(resource, { id: "shared" });
  stores.push(first, second);
  const unsubscribeFirst = first.subscribe(() => {});
  const unsubscribeSecond = second.subscribe(() => {});

  expect(fake.subscriptions).toHaveLength(1);
  expect(fake.requests).toHaveLength(1);
  expect(fake.requests[0]?.message).toMatchObject({
    type: "registry.upstream.g70.sync.request",
    args: { id: "shared" },
    subscribe: {},
  });
  fake.requests[0]!.resolve(snapshot(1, [{ id: "one", value: "initial" }]));
  await expect.poll(() => first.getSnapshot().status).toBe("stale");
  expect(entries(first)).toEqual([{ id: "one", value: "initial" }]);
  expect(entries(second)).toEqual(entries(first));

  expect(fake.requests).toHaveLength(2);
  expect(fake.requests[1]?.message).toMatchObject({ sync: { epoch: "epoch-1", afterSeq: 1 } });
  fake.requests[1]!.resolve({
    requestId: "changes-2",
    sync: { mode: "changes", epoch: "epoch-1", headSeq: 2, hasNewer: false },
    delta: {
      upserts: [{ value: { id: "two", value: "incremental" }, seq: 2 }],
      removals: [],
      meta: { version: 2 },
    },
    error: null,
  });
  await expect.poll(() => first.getSnapshot().status).toBe("ready");
  await expect
    .poll(() => entries(second))
    .toEqual([
      { id: "one", value: "initial" },
      { id: "two", value: "incremental" },
    ]);
  unsubscribeFirst();
  expect(fake.subscriptions[0]?.releaseCount).toBe(0);
  unsubscribeSecond();
  await expect.poll(() => fake.subscriptions[0]?.releaseCount).toBe(1);
});

test("moves a failed initial subscription to error and retries with a fresh request", async () => {
  const fake = createHost();
  const registry = new SyncedStoreRegistry({
    host: fake.host,
    backoff: { initialMs: 1_000, maxMs: 1_000 },
  });
  const store = registry.store(resource, { id: "retry" });
  stores.push(store);
  const unsubscribe = store.subscribe(() => {});
  fake.requests[0]!.reject(new Error("temporary sync failure"));
  await expect.poll(() => store.getSnapshot().status).toBe("error");
  expect(store.getSnapshot().error?.message).toBe("temporary sync failure");

  store.retry();
  await expect.poll(() => fake.requests.length).toBe(2);
  fake.requests[1]!.resolve(snapshot(1, [{ id: "recovered", value: "after retry" }]));
  await expect.poll(() => store.getSnapshot().status).toBe("stale");
  expect(entries(store)).toEqual([{ id: "recovered", value: "after retry" }]);
  unsubscribe();
});

test("drops a late initial response after the last reference releases the partition", async () => {
  const fake = createHost();
  const registry = new SyncedStoreRegistry({ host: fake.host });
  const store = registry.store(resource, { id: "expired" });
  stores.push(store);
  const changes: SyncSnapshot<CollectionState<Item, Meta>>[] = [];
  const unsubscribe = store.subscribe(() => changes.push(store.getSnapshot()));
  const firstRequest = fake.requests[0];
  if (!firstRequest) throw new Error("Expected an initial sync request");
  unsubscribe();
  await expect.poll(() => fake.subscriptions[0]?.releaseCount).toBe(1);

  firstRequest.resolve(snapshot(1, [{ id: "late", value: "must be ignored" }]));
  await Promise.resolve();
  expect(store.getSnapshot().status).toBe("loading");
  expect(store.getSnapshot().data).toBeNull();
  expect(changes).toEqual([]);
});
