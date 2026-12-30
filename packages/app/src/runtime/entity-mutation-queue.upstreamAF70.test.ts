import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEntityMutationQueue } from "./entity-mutation-queue";

interface Entity {
  model: string;
  thinking: string;
  ticks: number;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = (error: unknown) => rejectPromise(error);
  });
  return { promise, resolve, reject };
}

function createHarness() {
  const bases = new Map<string, Entity>([
    ["e1", { model: "sonnet", thinking: "low", ticks: 0 }],
    ["e2", { model: "haiku", thinking: "low", ticks: 0 }],
    ["server-a:e1", { model: "sonnet", thinking: "low", ticks: 0 }],
    ["server-b:e2", { model: "haiku", thinking: "low", ticks: 0 }],
  ]);
  const overlays = new Map<string, ((base: Entity) => Entity) | null>();
  const listeners = new Set<() => void>();

  const queue = createEntityMutationQueue<Entity>({
    setOverlay: (entityKey, apply) => {
      overlays.set(entityKey, apply);
    },
    getBase: (entityKey) => bases.get(entityKey) ?? null,
    subscribeBase: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    syncTimeoutMs: 100,
  });

  const read = (entityKey: string) => {
    const base = bases.get(entityKey) ?? null;
    const apply = overlays.get(entityKey) ?? null;
    return base && apply ? apply(base) : base;
  };
  const pushBase = (entityKey: string, changes: Partial<Entity>) => {
    const base = bases.get(entityKey);
    if (!base) return;
    bases.set(entityKey, { ...base, ...changes });
    for (const listener of listeners) listener();
  };

  return { queue, read, pushBase, listenerCount: () => listeners.size };
}

function patch(slot: string, value: string) {
  return {
    slot,
    apply: (entity: Entity): Entity => ({ ...entity, [slot]: value }),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("createEntityMutationQueue upstream AF70 coverage", () => {
  it("keeps a barrier conflict ordered while coalescing only the later same-slot work", async () => {
    const h = createHarness();
    const sent: Array<{ operation: string; gate: ReturnType<typeof deferred<string>> }> = [];
    const send = (operation: string) => () => {
      const gate = deferred<string>();
      sent.push({ operation, gate });
      return gate.promise;
    };

    const first = h.queue.write({
      entityKey: "e1",
      barrier: true,
      patches: [patch("model", "opus")],
      send: send("model:opus"),
    });
    const stale = h.queue.write({
      entityKey: "e1",
      patches: [patch("thinking", "medium")],
      send: send("thinking:medium"),
    });
    const latest = h.queue.write({
      entityKey: "e1",
      patches: [
        {
          ...patch("thinking", "high"),
          isSynced: (entity) => entity.thinking === "high",
        },
      ],
      send: send("thinking:high"),
    });

    expect(h.read("e1")).toEqual({ model: "opus", thinking: "high", ticks: 0 });
    expect(sent.map(({ operation }) => operation)).toEqual(["model:opus"]);
    await expect(stale).resolves.toEqual({ status: "superseded" });

    sent[0].gate.resolve("model-ok");
    await expect(first).resolves.toEqual({ status: "applied", result: "model-ok" });
    await Promise.resolve();
    expect(sent.map(({ operation }) => operation)).toEqual(["model:opus", "thinking:high"]);

    h.pushBase("e1", { model: "opus", thinking: "high" });
    sent[1].gate.resolve("thinking-ok");
    await expect(latest).resolves.toEqual({ status: "applied", result: "thinking-ok" });
    expect(h.read("e1")).toEqual({ model: "opus", thinking: "high", ticks: 0 });
  });

  it("does not let an out-of-order stale base snapshot erase a newer optimistic slot", async () => {
    const h = createHarness();
    const firstRpc = deferred<void>();
    const secondRpc = deferred<void>();

    const first = h.queue.write({
      entityKey: "e1",
      patches: [
        {
          ...patch("thinking", "medium"),
          isSynced: (entity) => entity.thinking === "medium",
        },
      ],
      send: () => firstRpc.promise,
    });
    firstRpc.resolve();
    await expect(first).resolves.toEqual({ status: "applied", result: undefined });

    const second = h.queue.write({
      entityKey: "e1",
      patches: [
        {
          ...patch("thinking", "high"),
          isSynced: (entity) => entity.thinking === "high",
        },
      ],
      send: () => secondRpc.promise,
    });
    expect(h.read("e1")?.thinking).toBe("high");

    h.pushBase("e1", { thinking: "medium", ticks: 1 });
    expect(h.read("e1")).toEqual({ model: "sonnet", thinking: "high", ticks: 1 });

    secondRpc.resolve();
    await expect(second).resolves.toEqual({ status: "applied", result: undefined });
    h.pushBase("e1", { thinking: "high", ticks: 2 });
    expect(h.read("e1")).toEqual({ model: "sonnet", thinking: "high", ticks: 2 });
  });

  it("rolls back a failed latest write and remains usable for the recovery write", async () => {
    const h = createHarness();
    const failedRpc = deferred<void>();
    const recoveredRpc = deferred<string>();

    const failed = h.queue.write({
      entityKey: "e1",
      patches: [patch("model", "opus")],
      send: () => failedRpc.promise,
    });
    failedRpc.reject(new Error("model update failed"));
    await expect(failed).rejects.toThrow("model update failed");
    expect(h.read("e1")).toEqual({ model: "sonnet", thinking: "low", ticks: 0 });

    const recovered = h.queue.write({
      entityKey: "e1",
      patches: [
        {
          ...patch("model", "haiku"),
          isSynced: (entity) => entity.model === "haiku",
        },
      ],
      send: () => recoveredRpc.promise,
    });
    expect(h.read("e1")?.model).toBe("haiku");
    h.pushBase("e1", { model: "haiku" });
    recoveredRpc.resolve("recovered");
    await expect(recovered).resolves.toEqual({ status: "applied", result: "recovered" });
    expect(h.read("e1")?.model).toBe("haiku");
  });

  it("serializes each entity independently and isolates failure and optimistic state", async () => {
    const h = createHarness();
    const e1Rpc = deferred<void>();
    const e2Rpc = deferred<string>();

    const e1Write = h.queue.write({
      entityKey: "e1",
      patches: [patch("thinking", "high")],
      send: () => e1Rpc.promise,
    });
    const e2Write = h.queue.write({
      entityKey: "e2",
      patches: [
        {
          ...patch("thinking", "max"),
          isSynced: (entity) => entity.thinking === "max",
        },
      ],
      send: () => e2Rpc.promise,
    });

    expect(h.read("e1")?.thinking).toBe("high");
    expect(h.read("e2")?.thinking).toBe("max");
    h.pushBase("e2", { thinking: "max" });
    e2Rpc.resolve("e2-ok");
    await expect(e2Write).resolves.toEqual({ status: "applied", result: "e2-ok" });

    e1Rpc.reject(new Error("e1 failed"));
    await expect(e1Write).rejects.toThrow("e1 failed");
    expect(h.read("e1")?.thinking).toBe("low");
    expect(h.read("e2")?.thinking).toBe("max");
  });

  it("releases queued work by prefix and removes overlays after the in-flight send settles", async () => {
    const h = createHarness();
    const inFlightRpc = deferred<void>();
    const queuedRpc = deferred<void>();

    const inFlight = h.queue.write({
      entityKey: "server-a:e1",
      patches: [patch("model", "opus")],
      send: () => inFlightRpc.promise,
    });
    const queued = h.queue.write({
      entityKey: "server-a:e1",
      patches: [patch("thinking", "high")],
      send: () => queuedRpc.promise,
    });
    const other = h.queue.write({
      entityKey: "server-b:e2",
      patches: [
        {
          ...patch("thinking", "max"),
          isSynced: (entity) => entity.thinking === "max",
        },
      ],
      send: () => Promise.resolve("other-ok"),
    });

    expect(h.listenerCount()).toBe(1);
    h.queue.clearPrefix("server-a:");
    expect(h.read("server-a:e1")).toEqual({ model: "sonnet", thinking: "low", ticks: 0 });
    await expect(queued).resolves.toEqual({ status: "superseded" });

    inFlightRpc.resolve();
    await expect(inFlight).resolves.toEqual({ status: "superseded" });
    await expect(other).resolves.toEqual({ status: "applied", result: "other-ok" });
    h.pushBase("server-b:e2", { thinking: "max" });
    expect(h.read("server-b:e2")?.thinking).toBe("max");
    expect(h.listenerCount()).toBe(0);

    h.queue.clearPrefix("server-b:");
    expect(h.read("server-b:e2")).toEqual({ model: "haiku", thinking: "max", ticks: 0 });
    expect(h.listenerCount()).toBe(0);
  });
});
