import { describe, expect, test } from "vitest";
import {
  defineSyncCollection,
  type SyncCollectionDelta,
  type SyncCollectionSnapshot,
} from "@getpaseo/protocol/sync/descriptor";
import type { OwnedSubscription } from "../session/owned-subscriptions/index.js";
import type { SessionDelivery } from "../session/owned-subscriptions/index.js";
import { handleSyncRequest, type SyncBackend } from "./handler.js";
import { createMemoryCollectionBackend } from "./memory-collection.js";
import { VersionedCollection } from "./versioned-collection.js";

const Directory = defineSyncCollection<
  "upstream.directory",
  { workspaceId: string },
  { id: string; title: string },
  { held: boolean }
>({
  prefix: "upstream.directory",
  key: ({ workspaceId }) => workspaceId,
  itemId: (item) => item.id,
});

function ownerFixture() {
  const controller = new AbortController();
  const emitted: unknown[] = [];
  let released = false;
  let stopped = false;
  const delivery: Pick<SessionDelivery, "begin"> = {
    begin: (
      _family: string,
      requestedId: string | undefined,
      stop: (id: string) => void | Promise<void>,
    ): OwnedSubscription => ({
      id: "assigned-subscription",
      responseId: requestedId ?? "assigned-subscription",
      source: {},
      signal: controller.signal,
      emit: (message) => emitted.push(message),
      emitBinary: () => undefined,
      emitAndWait: async () => undefined,
      emitBinaryAndWait: async () => undefined,
      release: async () => {
        released = true;
        stopped = true;
        await stop("assigned-subscription");
      },
    }),
  };
  return {
    controller,
    delivery,
    emitted,
    get released() {
      return released;
    },
    get stopped() {
      return stopped;
    },
  };
}

describe("upstream sync contract", () => {
  test("keeps semantic fingerprints stable while expiring old tombstones", () => {
    const collection = new VersionedCollection<{ id: string; title: string }>({
      getId: (value) => value.id,
      fingerprint: (value) => value.title.trim().toLowerCase(),
      maxTombstones: 1,
    });

    expect(collection.replace({ id: "a", title: " Same " })).toEqual({
      kind: "upsert",
      seq: 1,
      value: { id: "a", title: " Same " },
    });
    expect(collection.replace({ id: "a", title: "same" })).toBeNull();
    collection.replace({ id: "b", title: "B" });
    collection.remove("a");
    collection.remove("b");

    expect(collection.readAfter(2)).toEqual({
      mode: "snapshot",
      reason: "cursor_expired",
      headSeq: 4,
      values: [],
      removals: [],
    });
  });

  test("evicts idle partitions after the last subscriber and closes source listeners", async () => {
    const active: Array<[string, boolean]> = [];
    let reads = 0;
    let sourceNotify: ((args: { workspaceId: string }) => void) | undefined;
    let listenerRemoved = false;
    const backend = createMemoryCollectionBackend({
      resource: Directory,
      read: async () => {
        reads += 1;
        return { items: [{ id: "a", title: `read-${reads}` }], meta: { held: false } };
      },
      onChange: (notify) => {
        sourceNotify = notify;
        return () => {
          listenerRemoved = true;
          sourceNotify = undefined;
        };
      },
      onActiveChange: (args, isActive) => active.push([args.workspaceId, isActive]),
      maxRetainedPartitions: 1,
    });

    const detach = backend.subscribe({ workspaceId: "workspace-a" }, () => undefined);
    const first = await backend.read({ workspaceId: "workspace-a" });
    backend.evict({ workspaceId: "workspace-a" });
    detach();
    const second = await backend.read({ workspaceId: "workspace-a" });

    expect(first.epoch).not.toBe(second.epoch);
    expect(active).toEqual([
      ["workspace-a", true],
      ["workspace-a", false],
    ]);
    expect(reads).toBe(2);
    const listener = sourceNotify;
    if (!listener) throw new Error("Memory backend did not register its source listener");
    listener({ workspaceId: "workspace-a" });
    backend.close();
    expect(listenerRemoved).toBe(true);
  });

  test("returns an error response and detaches when a subscribed read fails", async () => {
    const fixture = ownerFixture();
    let detached = false;
    const backend: SyncBackend<
      { workspaceId: string },
      SyncCollectionSnapshot<{ id: string; title: string }, { held: boolean }>,
      SyncCollectionDelta<{ id: string; title: string }, { held: boolean }>,
      SyncCollectionDelta<{ id: string; title: string }, { held: boolean }>
    > = {
      read: async () => {
        throw new Error("source unavailable");
      },
      subscribe: () => () => {
        detached = true;
      },
    };

    await handleSyncRequest({
      resource: Directory,
      backend,
      delivery: fixture.delivery,
      emitForSource: (message) => fixture.emitted.push(message),
      request: {
        requestId: "sync-failure",
        args: { workspaceId: "workspace-a" },
        subscribe: { subscriptionId: "client-subscription" },
      },
      sourceSocket: {},
      authorize: async () => undefined,
    });

    expect(fixture.emitted).toEqual([
      {
        type: "upstream.directory.sync.response",
        payload: {
          requestId: "sync-failure",
          error: "source unavailable",
        },
      },
    ]);
    expect(fixture.released).toBe(true);
    expect(fixture.stopped).toBe(true);
    expect(detached).toBe(true);
    expect(fixture.controller.signal.aborted).toBe(false);
  });
});
