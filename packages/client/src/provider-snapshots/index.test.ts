import { expect, test } from "vitest";
import type {
  GetProvidersSnapshotResponseMessage,
  SessionOutboundMessage,
} from "@getpaseo/protocol/messages";
import { ProviderSnapshotUpdates } from "./index.js";

type Update = Extract<SessionOutboundMessage, { type: "providers_snapshot_update" }>;
type Snapshot = GetProvidersSnapshotResponseMessage["payload"];

const update = (snapshotHash: string, subscriptionId = "subscription-1", cwd = "/repo"): Update =>
  ({
    type: "providers_snapshot_update",
    payload: {
      subscriptionId,
      cwd,
      entries: [],
      snapshotHash,
      generatedAt: "2026-12-28T00:00:00.000Z",
    },
  }) satisfies Update;

const snapshot = (snapshotHash: string): Snapshot => ({
  cwd: "/repo",
  entries: [],
  snapshotHash,
  generatedAt: "2026-12-28T00:00:01.000Z",
  requestId: "fetch-1",
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

test("ignores provider announcements for inactive observations", async () => {
  const fetched: (string | undefined)[] = [];
  const emitted: Update[] = [];
  const updates = new ProviderSnapshotUpdates({
    active: () => false,
    fetch: async (cwd) => {
      fetched.push(cwd);
      return snapshot("hash-1");
    },
    emit: (value) => emitted.push(value),
    failed: () => {
      throw new Error("unexpected failure");
    },
  });

  updates.receive(update("hash-1"));
  await flush();

  expect(fetched).toEqual([]);
  expect(emitted).toEqual([]);
});

test("fetches an active announcement and emits the fetched body with its subscription", async () => {
  const emitted: Update[] = [];
  const updates = new ProviderSnapshotUpdates({
    active: () => true,
    fetch: async (cwd) => {
      expect(cwd).toBe("/repo");
      return snapshot("hash-1");
    },
    emit: (value) => emitted.push(value),
    failed: () => {
      throw new Error("unexpected failure");
    },
  });

  updates.receive(update("hash-1"));
  await flush();

  expect(emitted).toEqual([
    {
      type: "providers_snapshot_update",
      payload: { ...snapshot("hash-1"), subscriptionId: "subscription-1" },
    },
  ]);
});

test("coalesces an in-flight announcement when the fetched hash already covers the newer event", async () => {
  const request = deferred<Snapshot>();
  let fetches = 0;
  const emitted: Update[] = [];
  const updates = new ProviderSnapshotUpdates({
    active: () => true,
    fetch: async () => {
      fetches += 1;
      return request.promise;
    },
    emit: (value) => emitted.push(value),
    failed: () => {
      throw new Error("unexpected failure");
    },
  });

  updates.receive(update("hash-1"));
  await flush();
  updates.receive(update("hash-1"));
  request.resolve(snapshot("hash-1"));
  await flush();

  expect(fetches).toBe(1);
  expect(emitted).toHaveLength(1);
  expect(emitted[0]?.payload.snapshotHash).toBe("hash-1");
});

test("refetches when an announcement arrives with a hash not covered by the in-flight response", async () => {
  const first = deferred<Snapshot>();
  const second = deferred<Snapshot>();
  let fetches = 0;
  const emitted: Update[] = [];
  const updates = new ProviderSnapshotUpdates({
    active: () => true,
    fetch: async () => {
      fetches += 1;
      return fetches === 1 ? first.promise : second.promise;
    },
    emit: (value) => emitted.push(value),
    failed: () => {
      throw new Error("unexpected failure");
    },
  });

  updates.receive(update("hash-1"));
  await flush();
  updates.receive(update("hash-2"));
  first.resolve(snapshot("hash-1"));
  await flush();
  expect(fetches).toBe(2);
  expect(emitted).toEqual([]);
  second.resolve(snapshot("hash-2"));
  await flush();

  expect(emitted).toHaveLength(1);
  expect(emitted[0]?.payload.snapshotHash).toBe("hash-2");
});

test("reports fetch failures and clear prevents a late response from being emitted", async () => {
  const request = deferred<Snapshot>();
  const failures: unknown[] = [];
  const emitted: Update[] = [];
  const updates = new ProviderSnapshotUpdates({
    active: () => true,
    fetch: async () => request.promise,
    emit: (value) => emitted.push(value),
    failed: (error) => failures.push(error),
  });

  updates.receive(update("hash-1"));
  await flush();
  updates.clear();
  request.resolve(snapshot("hash-1"));
  await flush();
  expect(emitted).toEqual([]);

  const rejected = Promise.reject(new Error("provider fetch failed"));
  const failing = new ProviderSnapshotUpdates({
    active: () => true,
    fetch: async () => rejected,
    emit: () => {
      throw new Error("unexpected emission");
    },
    failed: (error) => failures.push(error),
  });
  failing.receive(update("hash-2"));
  await flush();

  expect(failures).toEqual([new Error("provider fetch failed")]);
});
