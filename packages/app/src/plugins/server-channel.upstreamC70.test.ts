import { afterEach, describe, expect, it, vi } from "vitest";
import type { OwnedSubscription, SubscriptionObserver } from "@getpaseo/client";
import {
  DaemonClient,
  type AgentQueueStore,
  type AgentBackgroundWorkItem,
} from "@getpaseo/client/internal/daemon-client";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import {
  createHostServerChannel,
  createMutableServerChannel,
  createServerPaseoApi,
  createServerPluginInvoke,
  observeOnServerChannel,
  type ServerChannelSource,
} from "./server-channel";

// Real client identities for the SDK, with an unreachable transport boundary.
// Each test replaces only the methods that its synthetic host answers.
function endpoint(label: string) {
  return new DaemonClient({
    url: "ws://offline.invalid",
    clientId: label,
    reconnect: { enabled: false },
    transportFactory: () => {
      throw new Error("Unexpected transport creation");
    },
  });
}
function listeners() {
  const set = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    },
    emit() {
      for (const listener of set) listener();
    },
    count: () => set.size,
  };
}
function directory() {
  const runtime = listeners(),
    registry = listeners();
  const entries = new Map<string, { connectionStatus: string; client: DaemonClient | null }>();
  const source: ServerChannelSource = {
    getHosts: () => Array.from(entries.keys(), (id) => ({ serverId: id })),
    getSnapshot: (id) => entries.get(id) ?? null,
    subscribeAll: runtime.subscribe,
    subscribeHostList: registry.subscribe,
  };
  return {
    source,
    runtime,
    registry,
    set(id: string, client: DaemonClient | null, connectionStatus = "online") {
      entries.set(id, { connectionStatus, client });
      runtime.emit();
      registry.emit();
    },
    drop(id: string) {
      entries.delete(id);
      registry.emit();
    },
  };
}
// Hold on to the actual observer passed by the channel so that tests can deliver
// an already scheduled frame even after the transport has been detached.
function stream<T extends object>(subscriptionId: string, payload: T) {
  const initial = { ...payload, subscriptionId };
  const start = Promise.withResolvers<typeof initial>();
  const observers = new Set<SubscriptionObserver<typeof initial>>();
  const released = vi.fn(async () => undefined);
  const handle: OwnedSubscription<T> = {
    subscriptionId,
    ready: start.promise,
    release: released,
    subscribe(observer) {
      observers.add(observer);
      return () => {
        observers.delete(observer);
      };
    },
  };
  function capture() {
    const [observer] = observers;
    if (!observer) throw new Error(`No listener on ${subscriptionId}`);
    return observer;
  }
  function accept() {
    capture().snapshot(initial);
    start.resolve(initial);
  }
  return { initial, start, observers, released, handle, capture, accept };
}
function collector() {
  return { snapshot: vi.fn(), update: vi.fn(), binary: vi.fn(), error: vi.fn() };
}
function event(id: string, value: string): SessionOutboundMessage {
  return { type: "plugin.rpc.event", payload: { subscriptionId: id, event: value } };
}
const serverId = "desk";
const agentId = "assistant";
const request = { requestId: "req" };
afterEach(() => {
  vi.restoreAllMocks();
});

describe("server-bound plugin RPCs", () => {
  it("shares host listeners, ignores other hosts and reconnects an existing invoker without replaying a failed call", async () => {
    const devices = directory();
    const first = endpoint("first"),
      second = endpoint("second");
    const firstInvoke = vi
      .spyOn(first, "invokePluginRpc")
      .mockRejectedValueOnce(new Error("Task list busy"));
    const secondInvoke = vi
      .spyOn(second, "invokePluginRpc")
      .mockResolvedValue({ tasks: ["retry"] });
    const channel = createHostServerChannel(devices.source, serverId);
    const lifetime = new AbortController();
    const invoke = createServerPluginInvoke({
      channel,
      pluginId: "tasks",
      lifetime: lifetime.signal,
    });
    const seen: boolean[] = [];
    const stop = channel.subscribe(() => {
      seen.push(channel.isOnline());
    });
    const changed = vi.fn();
    const other = channel.subscribe(changed);
    expect([devices.registry.count(), devices.runtime.count()]).toEqual([1, 1]);
    const input = { project: "docs" };
    await expect(invoke("task.list", input)).rejects.toThrow("Paseo host is disconnected: desk");
    devices.set("unrelated", second);
    expect(seen).toEqual([]);
    devices.set(serverId, first, "connecting");
    devices.set(serverId, first);
    devices.set(serverId, first);
    await expect(invoke("task.list", input)).rejects.toThrow("Task list busy");
    expect(firstInvoke).toHaveBeenCalledExactlyOnceWith("tasks", "task.list", input);
    other();
    expect(devices.runtime.count()).toBe(1);
    devices.drop(serverId);
    await expect(invoke("task.list", input)).rejects.toThrow("Paseo host is disconnected: desk");
    devices.set(serverId, second);
    expect(secondInvoke).not.toHaveBeenCalled();
    await expect(invoke("task.list", input)).resolves.toEqual({ tasks: ["retry"] });
    expect(seen).toEqual([false, true, false, true]);
    expect(changed).toHaveBeenCalledTimes(2);
    lifetime.abort();
    await expect(invoke("task.list", input)).rejects.toThrow("Plugin has stopped");
    expect(secondInvoke).toHaveBeenCalledExactlyOnceWith("tasks", "task.list", input);
    stop();
    expect([devices.registry.count(), devices.runtime.count()]).toEqual([0, 0]);
  });
  it("uses the explicit client resolver, gates borrowed host access on status, and invalidates saved handles on disposal", async () => {
    const devices = directory();
    const stale = endpoint("stale"),
      current = endpoint("current");
    const cached = vi.spyOn(stale, "listHosts").mockRejectedValue(new Error("stale client"));
    const list = vi
      .spyOn(current, "listHosts")
      .mockResolvedValue({ self: { serverId, label: "Laptop" }, hosts: [] });
    const send = vi.spyOn(current, "sendAgentMessage").mockResolvedValue({});
    const getClient = vi.fn((id: string) => (id === serverId ? current : null));
    const channel = createHostServerChannel({ ...devices.source, getClient }, serverId);
    const lifetime = new AbortController();
    const dispose = vi.fn();
    const api = createServerPaseoApi({
      channel,
      signal: lifetime.signal,
      requireOnline: true,
      onDispose: dispose,
    });
    const handle = api.agents.ref(agentId);
    devices.set(serverId, stale, "connecting");
    expect(() => api.hosts.list()).toThrow("Paseo host is disconnected: desk");
    expect(() => api.hosts.observe()).toThrow("Paseo host is disconnected: desk");
    expect(() => handle.timeline.subscribe(vi.fn())).toThrow("Paseo host is disconnected: desk");
    devices.set(serverId, stale);
    await expect(api.hosts.list()).resolves.toEqual({
      self: { serverId, label: "Laptop" },
      hosts: [],
    });
    expect(list).toHaveBeenCalledTimes(1);
    expect(cached).not.toHaveBeenCalled();
    expect(getClient).toHaveBeenLastCalledWith(serverId);
    await handle.send("resume");
    expect(send).toHaveBeenCalledExactlyOnceWith(agentId, "resume", undefined);
    lifetime.abort();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(() => api.hosts.list()).toThrow("Paseo API is disposed");
    await expect(handle.send("stale")).rejects.toThrow("Paseo client is released: desk");
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("owned observations", () => {
  it("does not replay the old snapshot to late observers, or deliver stale binary, error or update frames after replacement", async () => {
    const first = endpoint("before"),
      second = endpoint("after");
    const channel = createMutableServerChannel(serverId, first);
    const a = stream("a", { version: 1 }),
      b = stream("b", { version: 2 });
    const open = vi.fn((current: DaemonClient, _signal: AbortSignal) =>
      current === first ? a.handle : b.handle,
    );
    const sub = observeOnServerChannel(channel, open);
    const early = collector();
    const detach = sub.subscribe(early);
    const stale = a.capture();
    a.accept();
    await expect(sub.ready).resolves.toEqual({ version: 1, subscriptionId: "a" });
    channel.setClient(first);
    expect(open).toHaveBeenCalledTimes(1);
    channel.setClient(null);
    expect(sub.subscriptionId).toBeNull();
    expect(a.observers.size).toBe(0);
    expect(a.released).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][1].aborted).toBe(true);
    const late = collector();
    sub.subscribe(late);
    expect(late.snapshot).not.toHaveBeenCalled();
    channel.setClient(second);
    expect(sub.subscriptionId).toBe("b");
    stale.snapshot({ subscriptionId: "a", version: 99 });
    stale.binary?.(Uint8Array.of(1));
    stale.update(event("a", "old"));
    stale.error?.(new Error("closed"));
    b.accept();
    const replay = collector();
    sub.subscribe(replay);
    expect(early.snapshot.mock.calls).toEqual([[a.initial], [b.initial]]);
    expect(late.snapshot).toHaveBeenCalledExactlyOnceWith(b.initial);
    expect(replay.snapshot).toHaveBeenCalledExactlyOnceWith(b.initial);
    expect(early.error).not.toHaveBeenCalled();
    expect(early.binary).not.toHaveBeenCalled();
    expect(early.update).not.toHaveBeenCalled();
    detach();
    const bytes = Uint8Array.of(8, 9);
    b.capture().binary?.(bytes);
    b.capture().update(event("b", "new"));
    expect(late.binary).toHaveBeenCalledExactlyOnceWith(bytes);
    expect(replay.update).toHaveBeenCalledExactlyOnceWith(event("b", "new"));
    expect(early.update).not.toHaveBeenCalled();
    await expect(sub.ready).resolves.toEqual(a.initial);
    const closing = sub.release();
    expect(sub.release()).toBe(closing);
    await closing;
    expect(b.released).toHaveBeenCalledTimes(1);
    expect(b.observers.size).toBe(0);
    expect(open.mock.calls[1][1].aborted).toBe(true);
    expect(() => sub.subscribe(collector())).toThrow("Subscription released");
    channel.setClient(first);
    expect(open).toHaveBeenCalledTimes(2);
    channel.dispose();
    channel.dispose();
    channel.setClient(second);
    expect(channel.getClient()).toBeNull();
    expect(channel.isOnline()).toBe(false);
  });
  it("distinguishes same-tick acknowledgement from cancellation and waits for the active teardown", async () => {
    const channel = createMutableServerChannel(serverId, endpoint("host"));
    const accepted = stream("ok", request);
    const closing = Promise.withResolvers<undefined>();
    accepted.released.mockReturnValueOnce(closing.promise);
    const sub = observeOnServerChannel(channel, () => accepted.handle);
    accepted.start.resolve(accepted.initial);
    const completed = vi.fn();
    const released = sub.release().then(completed);
    await expect(sub.ready).resolves.toEqual(accepted.initial);
    expect(sub.subscriptionId).toBeNull();
    expect(accepted.observers.size).toBe(0);
    expect(completed).not.toHaveBeenCalled();
    closing.resolve(undefined);
    await released;
    expect(completed).toHaveBeenCalledTimes(1);
    expect(accepted.released).toHaveBeenCalledTimes(1);
    const refused = stream("refused", request);
    const next = observeOnServerChannel(channel, () => refused.handle);
    const release = next.release();
    refused.start.reject(new Error("late failure"));
    await expect(next.ready).rejects.toThrow("Subscription released");
    await release;
    expect(refused.released).toHaveBeenCalledTimes(1);
  });
  it("ends the failed generation on a synchronous open failure, then accepts a fresh observation and reports a terminal refusal", async () => {
    const channel = createMutableServerChannel(serverId);
    const open = vi
      .fn<() => OwnedSubscription<{ requestId: string }>>()
      .mockImplementationOnce(() => {
        throw new Error("Capability missing");
      });
    const sub = observeOnServerChannel(channel, open);
    const failed = collector();
    sub.subscribe(failed);
    channel.setClient(endpoint("old"));
    await expect(sub.ready).rejects.toThrow("Capability missing");
    expect(failed.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: "Capability missing" }),
    );
    channel.setClient(endpoint("replacement"));
    expect(open).toHaveBeenCalledTimes(1);
    const ready = stream("retry", request);
    const retry = observeOnServerChannel(channel, () => ready.handle);
    const observer = collector();
    retry.subscribe(observer);
    ready.accept();
    await expect(retry.ready).resolves.toEqual(ready.initial);
    const error = new Error("Access revoked");
    ready.capture().error?.(error);
    expect(observer.error).toHaveBeenCalledExactlyOnceWith(error);
    expect(ready.released).toHaveBeenCalledTimes(1);
    expect(() => retry.subscribe(collector())).toThrow("Subscription released");
  });
  it("rejects a late SDK mount after the installation stopped without acquiring a queue or channel listener", () => {
    const devices = directory();
    const client = endpoint("late");
    const queue = vi.spyOn(client, "agentQueue");
    devices.set(serverId, client);
    const channel = createHostServerChannel(devices.source, serverId);
    const parent = new AbortController();
    parent.abort();
    const onDispose = vi.fn();
    const api = createServerPaseoApi({ channel, signal: parent.signal, onDispose });
    expect(onDispose).toHaveBeenCalledTimes(1);
    expect(() => api.agents.ref(agentId).queue.subscribe(vi.fn())).toThrow(
      "Paseo client is released: desk",
    );
    expect(() => api.hosts.observe()).toThrow("Paseo API is disposed");
    expect(queue).not.toHaveBeenCalled();
    expect([devices.registry.count(), devices.runtime.count()]).toEqual([0, 0]);
  });
  it("links caller cancellation to a single SDK stream, leaving sibling subscriptions attached until plugin stop", async () => {
    const host = endpoint("host");
    const channel = createMutableServerChannel(serverId, host);
    const first = stream("one", request),
      second = stream("two", request);
    const observe = vi
      .spyOn(host, "observeEvents")
      .mockReturnValueOnce(first.handle)
      .mockReturnValueOnce(second.handle);
    const caller = new AbortController(),
      plugin = new AbortController();
    const api = createServerPaseoApi({ channel, signal: plugin.signal });
    const stopped = new AbortController();
    stopped.abort();
    const cancelled = api.observeEvents(["project.update"], { signal: stopped.signal });
    await expect(cancelled.ready).rejects.toThrow("Subscription released");
    expect(observe).not.toHaveBeenCalled();
    const one = api.observeEvents(["project.update"], {
      signal: caller.signal,
      notifications: true,
    });
    const two = api.observeEvents(["plugin.notification"]);
    first.accept();
    second.accept();
    await Promise.all([one.ready, two.ready]);
    expect(observe).toHaveBeenNthCalledWith(1, ["project.update"], {
      signal: expect.any(AbortSignal),
      notifications: true,
    });
    caller.abort();
    expect(first.released).toHaveBeenCalledTimes(1);
    expect(observe.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(second.released).not.toHaveBeenCalled();
    expect(two.subscriptionId).toBe("two");
    plugin.abort();
    await api.dispose();
    expect(second.released).toHaveBeenCalledTimes(1);
    expect(observe.mock.calls[1][1]?.signal?.aborted).toBe(true);
    expect(() => api.observeEvents(["project.update"])).toThrow("Paseo API is disposed");
  });
});

describe("server-bound SDK projections", () => {
  it("announces timeline restoration before the new epoch and rewind, then stops on a host error", async () => {
    const a = endpoint("a"),
      b = endpoint("b");
    const channel = createMutableServerChannel(serverId, a);
    const before = stream("timeline-1", { requestId: "r1", agentIds: [agentId] });
    const after = stream("timeline-2", { requestId: "r2", agentIds: [agentId] });
    const subscribeA = vi.spyOn(a, "observeTimeline").mockReturnValue(before.handle);
    const subscribeB = vi.spyOn(b, "observeTimeline").mockReturnValue(after.handle);
    const api = createServerPaseoApi({ channel, signal: new AbortController().signal });
    const update = vi.fn();
    const timeline = api.agents.ref(agentId).timeline.subscribe(update);
    const stale = before.capture();
    before.accept();
    await timeline.ready;
    expect(update).not.toHaveBeenCalled();
    expect(subscribeA).toHaveBeenCalledExactlyOnceWith([agentId], {
      signal: expect.any(AbortSignal),
    });
    channel.setClient(null);
    expect(timeline.subscriptionId).toBeNull();
    channel.setClient(b);
    expect(subscribeB).toHaveBeenCalledExactlyOnceWith([agentId], {
      signal: expect.any(AbortSignal),
    });
    const receiver = after.capture();
    after.accept();
    stale.update({ type: "agent.timeline.replacement", payload: { agentId, epoch: "obsolete" } });
    receiver.update(event("timeline-2", "unrelated"));
    receiver.update({ type: "agent.timeline.replacement", payload: { agentId, epoch: "next" } });
    receiver.update({
      type: "agent.timeline.rewind",
      payload: { agentId, epoch: "next", seq: 9, retireFromSeq: 5 },
    });
    expect(timeline.subscriptionId).toBe("timeline-2");
    expect(update.mock.calls).toEqual([
      [{ agentId, subscriptionId: "timeline-2", event: { type: "subscription_restored" } }],
      [{ agentId, event: { type: "replacement", epoch: "next" } }],
      [{ agentId, event: { type: "rewind", epoch: "next", seq: 9, retireFromSeq: 5 } }],
    ]);
    receiver.error?.(new Error("history unavailable"));
    expect(update).toHaveBeenLastCalledWith({
      agentId,
      event: { type: "error", error: "history unavailable" },
    });
    channel.setClient(a);
    expect(subscribeA).toHaveBeenCalledTimes(1);
    expect(after.released).toHaveBeenCalledTimes(1);
    expect(before.released).toHaveBeenCalledTimes(1);
    await api.dispose();
  });
  it("propagates startup errors through ready and permits an explicit new timeline after the failure", async () => {
    const host = endpoint("retry");
    const channel = createMutableServerChannel(serverId, host);
    const failed = stream("first", { requestId: "r", agentIds: [agentId] }),
      fresh = stream("next", { requestId: "n", agentIds: [agentId] });
    vi.spyOn(host, "observeTimeline")
      .mockReturnValueOnce(failed.handle)
      .mockReturnValueOnce(fresh.handle);
    const api = createServerPaseoApi({ channel, signal: new AbortController().signal });
    const handle = api.agents.ref(agentId);
    const listener = vi.fn();
    const previous = handle.timeline.subscribe(listener);
    failed.start.reject(new Error("history refused"));
    await expect(previous.ready).rejects.toThrow("history refused");
    expect(listener).toHaveBeenCalledExactlyOnceWith({
      agentId,
      event: { type: "error", error: "history refused" },
    });
    expect(failed.released).toHaveBeenCalledTimes(1);
    const next = handle.timeline.subscribe(listener);
    fresh.accept();
    await next.ready;
    fresh
      .capture()
      .update({ type: "agent.timeline.replacement", payload: { agentId, epoch: "new" } });
    expect(listener).toHaveBeenLastCalledWith({
      agentId,
      event: { type: "replacement", epoch: "new" },
    });
    await next.release();
    await api.dispose();
    expect(fresh.released).toHaveBeenCalledTimes(1);
  });
  it("restores independent workspace, agent and host directory streams after a direct client replacement", async () => {
    const first = endpoint("one"),
      second = endpoint("two");
    const channel = createMutableServerChannel(serverId, first);
    function install(client: DaemonClient, label: string) {
      const page = {
        requestId: label,
        entries: [],
        pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      };
      const agents = stream(`agents-${label}`, page),
        workspaces = stream(`work-${label}`, { ...page, emptyProjects: [] });
      const hosts = stream(`hosts-${label}`, { self: { serverId, label }, hosts: [] });
      vi.spyOn(client, "observeAgents").mockReturnValue(agents.handle);
      vi.spyOn(client, "observeWorkspaces").mockReturnValue(workspaces.handle);
      vi.spyOn(client, "observeHosts").mockReturnValue(hosts.handle);
      return {
        agents,
        workspaces,
        hosts,
        accept() {
          agents.accept();
          workspaces.accept();
          hosts.accept();
        },
      };
    }
    const a = install(first, "a"),
      b = install(second, "b");
    const api = createServerPaseoApi({ channel, signal: new AbortController().signal });
    const agentChanged = vi.fn(),
      workspaceChanged = vi.fn(),
      hostChanged = collector();
    const stopAgent = api.agents.subscribe(agentChanged),
      stopWorkspace = api.workspaces.subscribe(workspaceChanged);
    const agents = api.agents.list({ subscribe: {} }),
      workspaces = api.workspaces.list({ subscribe: {} }),
      hosts = api.hosts.observe();
    hosts.subscribe(hostChanged);
    a.accept();
    const [agentPage, workspacePage, hostPage] = await Promise.all([
      agents,
      workspaces,
      hosts.ready,
    ]);
    expect([
      agentPage.subscriptionId,
      workspacePage.subscriptionId,
      hostPage.subscriptionId,
    ]).toEqual(["agents-a", "work-a", "hosts-a"]);
    channel.setClient(second);
    b.accept();
    expect([
      agentPage.subscription.subscriptionId,
      workspacePage.subscription.subscriptionId,
      hosts.subscriptionId,
    ]).toEqual(["agents-b", "work-b", "hosts-b"]);
    b.agents.capture().update({ type: "agent_update", payload: { kind: "remove", agentId } });
    b.workspaces
      .capture()
      .update({ type: "workspace_update", payload: { kind: "remove", id: "workspace-1" } });
    expect(agentChanged).toHaveBeenCalledExactlyOnceWith({ kind: "remove", agentId });
    expect(workspaceChanged).toHaveBeenCalledExactlyOnceWith({ kind: "remove", id: "workspace-1" });
    expect(hostChanged.snapshot.mock.calls).toEqual([[a.hosts.initial], [b.hosts.initial]]);
    stopAgent();
    stopWorkspace();
    await api.dispose();
    for (const generation of [a, b]) {
      expect(generation.agents.released).toHaveBeenCalledTimes(1);
      expect(generation.workspaces.released).toHaveBeenCalledTimes(1);
      expect(generation.hosts.released).toHaveBeenCalledTimes(1);
    }
  });
  it("drops a slow background-work listing once a new host has supplied a live update", async () => {
    const a = endpoint("a"),
      b = endpoint("b");
    const channel = createMutableServerChannel(serverId, a);
    const old = stream("one", request),
      fresh = stream("two", request);
    vi.spyOn(a, "observeAgentBackgroundWork").mockReturnValue(old.handle);
    vi.spyOn(b, "observeAgentBackgroundWork").mockReturnValue(fresh.handle);
    const oldList = Promise.withResolvers<AgentBackgroundWorkItem[]>(),
      newList = Promise.withResolvers<AgentBackgroundWorkItem[]>();
    vi.spyOn(a, "listAgentBackgroundWork").mockReturnValue(oldList.promise);
    vi.spyOn(b, "listAgentBackgroundWork").mockReturnValue(newList.promise);
    const api = createServerPaseoApi({ channel, signal: new AbortController().signal });
    const receive = vi.fn();
    const stop = api.agents.ref(agentId).backgroundWork.subscribe(receive);
    old.accept();
    channel.setClient(b);
    fresh.accept();
    const work: AgentBackgroundWorkItem = {
      id: "job-2",
      kind: "shell",
      description: "Running checks",
      startedAt: "2026-02-01T00:00:00Z",
    };
    fresh
      .capture()
      .update({ type: "agent.background_work.update", payload: { agentId: "other", items: [] } });
    fresh
      .capture()
      .update({ type: "agent.background_work.update", payload: { agentId, items: [work] } });
    oldList.resolve([]);
    newList.resolve([]);
    await Promise.all([oldList.promise, newList.promise]);
    expect(receive).toHaveBeenCalledExactlyOnceWith([work]);
    stop();
    expect(fresh.observers.size).toBe(0);
    await api.dispose();
  });
  it("feeds queue listeners only from the current host store, including a reconnect and an error recovery", async () => {
    function queue() {
      const events = listeners();
      let snapshot: ReturnType<AgentQueueStore["getSnapshot"]> = {
        status: "loading",
        data: null,
        hasOlder: false,
        loadingOlder: false,
        error: null,
        pending: new Set(),
      };
      const store: AgentQueueStore = {
        getSnapshot: () => snapshot,
        subscribe: events.subscribe,
        retry: vi.fn(),
        read: vi.fn(),
        optimistic: vi.fn(),
        loadOlder: vi.fn(),
      };
      return {
        store,
        count: events.count,
        update(held: boolean) {
          snapshot = {
            ...snapshot,
            status: "ready",
            error: null,
            data: { items: [], byId: new Map(), meta: { held } },
          };
          events.emit();
        },
        fail(error: Error) {
          snapshot = { ...snapshot, status: "error", error };
          events.emit();
        },
      };
    }
    const a = endpoint("a"),
      b = endpoint("b");
    const channel = createMutableServerChannel(serverId);
    const first = queue(),
      second = queue();
    vi.spyOn(a, "agentQueue").mockReturnValue(first.store);
    vi.spyOn(b, "agentQueue").mockReturnValue(second.store);
    const parent = new AbortController();
    const api = createServerPaseoApi({ channel, signal: parent.signal });
    const listener = vi.fn(),
      onError = vi.fn();
    const stop = api.agents.ref(agentId).queue.subscribe(listener, { onError });
    expect(listener).not.toHaveBeenCalled();
    channel.setClient(a);
    first.update(true);
    expect(listener).toHaveBeenCalledExactlyOnceWith({ held: true, items: [] });
    channel.setClient(null);
    expect(first.count()).toBe(0);
    first.update(false);
    expect(listener).toHaveBeenCalledTimes(1);
    second.update(false);
    channel.setClient(b);
    expect(listener).toHaveBeenLastCalledWith({ held: false, items: [] });
    expect(second.count()).toBe(1);
    const error = new Error("Queue unavailable");
    second.fail(error);
    second.fail(error);
    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
    second.update(true);
    expect(listener.mock.calls).toEqual([
      [{ held: true, items: [] }],
      [{ held: false, items: [] }],
      [{ held: true, items: [] }],
    ]);
    parent.abort();
    expect(second.count()).toBe(0);
    stop();
    channel.setClient(a);
    expect(first.count()).toBe(0);
    expect(listener).toHaveBeenCalledTimes(3);
  });
});
