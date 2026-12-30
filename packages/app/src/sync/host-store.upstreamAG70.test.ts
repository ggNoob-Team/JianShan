import { describe, expect, it } from "vitest";
import type {
  CollectionState,
  SyncCollectionDescriptor,
  SyncOptimisticHandle,
  SyncOptimisticOverlay,
  SyncSnapshot,
  SyncStore,
} from "@getpaseo/client";
import type { ServerInfoStatusPayload } from "@getpaseo/protocol/messages";
import { createHostSyncStore, type HostSyncConnection, type SyncClient } from "./host-store";

interface TestItem {
  id: string;
  label: string;
}

interface TestArgs {
  scope: string;
}

type TestState = CollectionState<TestItem, string>;

const testResource = {
  kind: "collection",
  prefix: "test.host-store",
  requestType: "test.host-store.sync.request",
  responseType: "test.host-store.sync.response",
  updateType: "test.host-store.update",
  key: (args: TestArgs) => args.scope,
  itemId: (item: TestItem) => item.id,
} satisfies SyncCollectionDescriptor<string, TestArgs, TestItem, string>;

function state(label: string): TestState {
  const item = { id: label.toLowerCase(), label };
  return {
    items: [item],
    byId: new Map([[item.id, item]]),
    meta: `meta-${label}`,
  };
}

function snapshot<T>(
  data: T | null,
  status: SyncSnapshot<T>["status"] = data === null ? "loading" : "ready",
): SyncSnapshot<T> {
  return {
    status,
    data,
    hasOlder: false,
    loadingOlder: false,
    error: null,
    pending: new Set(),
  };
}

class FakeSyncStore<T> implements SyncStore<T> {
  private current: SyncSnapshot<T>;
  private readonly listeners = new Set<() => void>();
  private readonly historicalListeners = new Set<() => void>();

  subscribeCount = 0;
  releaseCount = 0;
  retryCount = 0;
  loadOlderCount = 0;

  constructor(initial: SyncSnapshot<T>) {
    this.current = initial;
  }

  getSnapshot(): SyncSnapshot<T> {
    return this.current;
  }

  subscribe(listener: () => void): () => void {
    this.subscribeCount += 1;
    this.listeners.add(listener);
    this.historicalListeners.add(listener);
    return () => {
      if (this.listeners.delete(listener)) this.releaseCount += 1;
    };
  }

  retry(): void {
    this.retryCount += 1;
  }

  loadOlder(): Promise<void> {
    this.loadOlderCount += 1;
    return Promise.resolve();
  }

  read(): Promise<T> {
    if (this.current.data === null) return Promise.reject(new Error("no data"));
    return Promise.resolve(this.current.data);
  }

  optimistic(_overlay: SyncOptimisticOverlay<T>): SyncOptimisticHandle {
    return {
      commit: () => {},
      rollback: () => {},
    };
  }

  emit(next: SyncSnapshot<T>): void {
    this.current = next;
    for (const listener of Array.from(this.listeners)) listener();
  }

  emitLate(next: SyncSnapshot<T>): void {
    this.current = next;
    for (const listener of Array.from(this.historicalListeners)) listener();
  }
}

function makeServerInfo(
  serverId: string,
  features: NonNullable<ServerInfoStatusPayload["features"]>,
): ServerInfoStatusPayload {
  return { status: "server_info", serverId, hostname: null, version: null, features };
}

function makeClient(store: SyncStore<TestState>, info: ServerInfoStatusPayload | null): SyncClient {
  return {
    getLastServerInfoMessage: () => info,
    sync: (() => store) as SyncClient["sync"],
  };
}

function makeHost(initialClient: SyncClient | null) {
  let client = initialClient;
  const listeners = new Set<() => void>();
  let subscribeCount = 0;
  let releaseCount = 0;

  const connection: HostSyncConnection = {
    getClient: () => client,
    subscribe(listener) {
      subscribeCount += 1;
      listeners.add(listener);
      return () => {
        if (listeners.delete(listener)) releaseCount += 1;
      };
    },
  };

  return {
    connection,
    get subscribeCount() {
      return subscribeCount;
    },
    get releaseCount() {
      return releaseCount;
    },
    setClient(next: SyncClient | null) {
      client = next;
      for (const listener of Array.from(listeners)) listener();
    },
  };
}

describe("createHostSyncStore", () => {
  it("switches hosts, projects stale data until the new host is ready, and isolates old updates", () => {
    const firstStore = new FakeSyncStore(snapshot(state("first")));
    const secondStore = new FakeSyncStore(snapshot<TestState>(null));
    const supported = makeServerInfo("host-first", { workspaceLabels: true });
    const firstClient = makeClient(firstStore, supported);
    const secondClient = makeClient(
      secondStore,
      makeServerInfo("host-second", { workspaceLabels: true }),
    );
    const host = makeHost(firstClient);
    const store = createHostSyncStore({
      host: host.connection,
      resource: testResource,
      args: { scope: "shared" },
      feature: "workspaceLabels",
    });
    const statuses: Array<SyncSnapshot<TestState>["status"]> = [];
    const unsubscribe = store.subscribe(() => {
      statuses.push(store.getSnapshot().status);
    });

    expect(store.getSnapshot()).toMatchObject({ status: "ready", data: state("first") });
    expect(firstStore.subscribeCount).toBe(1);

    host.setClient(secondClient);

    expect(firstStore.releaseCount).toBe(1);
    expect(secondStore.subscribeCount).toBe(1);
    expect(store.getSnapshot()).toMatchObject({
      status: "stale",
      data: state("first"),
      error: null,
    });

    firstStore.emitLate(snapshot(state("old-late")));
    expect(store.getSnapshot()).toMatchObject({ status: "stale", data: state("first") });

    secondStore.emit(snapshot(state("second")));
    expect(store.getSnapshot()).toMatchObject({ status: "ready", data: state("second") });
    expect(statuses).toEqual(["ready", "stale", "ready"]);

    unsubscribe();
    expect(host.releaseCount).toBe(1);
    expect(secondStore.releaseCount).toBe(1);
  });

  it("projects an unsupported feature as ready with no data and opens when the feature appears", () => {
    const hostStore = new FakeSyncStore(snapshot(state("supported")));
    const host = makeHost(
      makeClient(hostStore, makeServerInfo("host", { workspaceLabels: false })),
    );
    const store = createHostSyncStore({
      host: host.connection,
      resource: testResource,
      args: { scope: "feature-gated" },
      feature: "workspaceLabels",
    });
    const unsubscribe = store.subscribe(() => {});

    expect(store.getSnapshot()).toEqual(snapshot<TestState>(null, "ready"));
    expect(hostStore.subscribeCount).toBe(0);

    store.retry();
    expect(hostStore.retryCount).toBe(0);

    host.setClient(makeClient(hostStore, makeServerInfo("host", { workspaceLabels: true })));

    expect(hostStore.subscribeCount).toBe(1);
    expect(store.getSnapshot()).toMatchObject({ status: "ready", data: state("supported") });

    unsubscribe();
  });

  it("releases the host subscription while inactive and reacquires it without losing the projection", () => {
    const hostStore = new FakeSyncStore(snapshot(state("held")));
    const host = makeHost(makeClient(hostStore, makeServerInfo("host", {})));
    const store = createHostSyncStore({
      host: host.connection,
      resource: testResource,
      args: { scope: "active-toggle" },
    });
    const unsubscribe = store.subscribe(() => {});

    expect(store.getSnapshot()).toMatchObject({ status: "ready", data: state("held") });
    expect(host.subscribeCount).toBe(1);
    expect(hostStore.subscribeCount).toBe(1);

    store.setActive(false);

    expect(host.releaseCount).toBe(0);
    expect(hostStore.releaseCount).toBe(1);
    expect(store.getSnapshot()).toMatchObject({ status: "stale", data: state("held") });

    hostStore.emitLate(snapshot(state("late-while-inactive")));
    expect(store.getSnapshot()).toMatchObject({ status: "stale", data: state("held") });

    store.setActive(true);

    expect(hostStore.subscribeCount).toBe(2);
    expect(store.getSnapshot()).toMatchObject({
      status: "ready",
      data: state("late-while-inactive"),
    });

    unsubscribe();
    expect(host.releaseCount).toBe(1);
    expect(hostStore.releaseCount).toBe(2);
    expect(store.getSnapshot()).toMatchObject({
      status: "stale",
      data: state("late-while-inactive"),
    });
  });

  it("keeps a disconnected projection and makes detached commands no-ops", async () => {
    const hostStore = new FakeSyncStore(snapshot(state("cached")));
    const host = makeHost(makeClient(hostStore, makeServerInfo("host", {})));
    const store = createHostSyncStore({
      host: host.connection,
      resource: testResource,
      args: { scope: "disconnect" },
    });
    const unsubscribe = store.subscribe(() => {});

    host.setClient(null);
    expect(store.getSnapshot()).toMatchObject({ status: "stale", data: state("cached") });
    expect(hostStore.releaseCount).toBe(1);

    store.retry();
    await store.loadOlder();

    expect(hostStore.retryCount).toBe(0);
    expect(hostStore.loadOlderCount).toBe(0);
    expect(store.getSnapshot()).toMatchObject({ status: "stale", data: state("cached") });
    unsubscribe();
  });
});
