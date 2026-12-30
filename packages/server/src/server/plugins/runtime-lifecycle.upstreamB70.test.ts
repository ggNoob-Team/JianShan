import { EventEmitter } from "node:events";
import path from "node:path";
import type { PluginWorktreeCreateInput, TunnelEvent } from "@getpaseo/plugin/server";
import type { ProviderEvent, ProviderUpdateReport } from "@getpaseo/plugin/server/provider";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { compileDirectoryPlugin } from "./compiler.js";
import {
  PluginProcessRequestSchema,
  type PluginProcessMessage,
  type PluginProcessRequest,
} from "./plugin-process-protocol.js";
import { PluginRuntime, type PluginPaseoSessionHost, type spawnPluginChild } from "./runtime.js";
import type { PluginSessionSocket } from "./session-socket.js";

// The directory compiler normally forks a worker even when the plugin child is injected.
vi.mock("./compiler.js", () => ({
  compileDirectoryPlugin: vi.fn<typeof compileDirectoryPlugin>(),
}));

const directory = path.resolve("virtual-plugins", "review");
const settingsDirectory = path.resolve("virtual-settings");
const id = "review";
const provider = { id: "reviewer", label: "Reviewer", hasStatus: true };
const tunnel = { id: "preview", label: "Preview" };
const ready: Extract<PluginProcessMessage, { type: "ready" }> = {
  type: "ready",
  methods: ["read"],
  subscriptions: ["changes"],
  providers: [provider],
  usageSources: [{ id: "quota", label: "Quota", provider: provider.id }],
  tunnelProviders: [tunnel],
  hooks: ["workspace.archive.after"],
  worktreeManager: { hasRemove: true, hasRestore: false },
};

type RequestType = PluginProcessRequest["type"];
function hasType<K extends RequestType>(
  packet: PluginProcessRequest,
  type: K,
): packet is PluginProcessRequest & { type: K } {
  return packet.type === type;
}

type Child = ReturnType<typeof spawnPluginChild>;
class MemoryChild
  extends EventEmitter<{
    message: [value: unknown];
    close: [code: number | null, signal: NodeJS.Signals | null];
  }>
  implements Child
{
  connected = true;
  killed = false;
  private exited = false;
  readonly packets: PluginProcessRequest[] = [];
  sendFailure: Error | null = null;
  autoStop = true;

  send(message: PluginProcessRequest, callback?: (error: Error | null) => void) {
    this.packets.push(PluginProcessRequestSchema.parse(message));
    const failure = this.sendFailure;
    this.sendFailure = null;
    callback?.(failure);
    if (message.type === "shutdown" && this.autoStop && !failure)
      queueMicrotask(() => this.exit(0));
    return !failure;
  }

  take<K extends RequestType>(type: K) {
    const packet = this.packets.shift();
    if (!packet || !hasType(packet, type))
      throw new Error(`Expected ${type}, got ${packet?.type ?? "no packet"}`);
    return packet;
  }

  reply(message: PluginProcessMessage) {
    this.emit("message", message);
  }
  result(request: { requestId: string }, output: unknown) {
    this.reply({ type: "result", requestId: request.requestId, output });
  }
  disconnect() {
    this.connected = false;
  }
  exit(code: number) {
    if (this.exited) return;
    this.exited = true;
    this.connected = false;
    this.emit("close", code, null);
  }
  kill(signal: NodeJS.Signals = "SIGTERM") {
    this.killed = true;
    this.connected = false;
    if (!this.exited) {
      this.exited = true;
      this.emit("close", null, signal);
    }
    return true;
  }
}

function harness() {
  const sockets: PluginSessionSocket[] = [];
  const received: { socket: PluginSessionSocket; data: unknown; binary: unknown }[] = [];
  const attach = vi.fn<PluginPaseoSessionHost["attachPluginSocket"]>(async (_pluginId, socket) => {
    sockets.push(socket);
    socket.on("message", (data, binary) => {
      received.push({ socket, data, binary });
    });
    return { closed: new Promise<void>((resolve) => socket.once("close", () => resolve())) };
  });
  const notify = vi
    .fn<PluginPaseoSessionHost["sendPluginNotification"]>()
    .mockReturnValue({ status: "delivered" });
  const sessionHost = { attachPluginSocket: attach, sendPluginNotification: notify };
  const failures = vi.fn<(pluginId: string, reason: string) => void>();
  const settings = vi.fn<(pluginId: string, settingsId: string) => void>();
  const tunnels = vi.fn<(pluginId: string) => void>();
  const children: MemoryChild[] = [];
  const spawnChild = vi.fn(() => {
    const child = new MemoryChild();
    children.push(child);
    return child;
  });
  const runtime = new PluginRuntime(createTestLogger(), "0.22.4", {
    settingsDirectory,
    sessionHost,
    spawnChild,
    onUnexpectedExit: failures,
    onSettingsChanged: settings,
    onTunnelProvidersChanged: tunnels,
  });
  function latest() {
    const child = children.at(-1);
    if (!child) throw new Error("The plugin did not request a child");
    return child;
  }
  async function start(pluginId = id) {
    const loading = runtime.startPlugin(pluginId, directory);
    await vi.advanceTimersByTimeAsync(0);
    const child = latest();
    expect(child.take("initialize")).toEqual({
      type: "initialize",
      pluginId,
      pluginDirectory: directory,
      appVersion: "0.22.4",
      settingsDirectory: path.join(settingsDirectory, pluginId),
      bundle: "server-payload",
    });
    child.reply(ready);
    await loading;
    return child;
  }
  return {
    runtime,
    spawnChild,
    start,
    latest,
    children,
    sessionHost,
    attach,
    notify,
    sockets,
    received,
    failures,
    settings,
    tunnels,
  };
}

let host: ReturnType<typeof harness>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(compileDirectoryPlugin).mockResolvedValue({
    manifest: { id: "manifest-name", name: "Review tools" },
    serverBundle: "server-payload",
    clientBundle: "client-payload",
  });
  host = harness();
});

afterEach(async () => {
  try {
    const stopping = host.runtime.stopAll();
    for (const child of host.children) child.exit(0);
    await stopping;
  } finally {
    vi.useRealTimers();
    vi.clearAllMocks();
  }
});

test("publishes only after ready and replaces capability registrations without replacing the plugin", async () => {
  const { runtime, sessionHost, spawnChild, settings, tunnels } = host;
  const loading = runtime.startPlugin(id, directory);
  await vi.advanceTimersByTimeAsync(0);
  const child = host.latest();
  expect(child.take("initialize").pluginId).toBe(id);
  expect(runtime.catalog()).toEqual([]);
  await expect(runtime.invoke(id, "read", {})).rejects.toThrow("Plugin is not available: review");
  child.reply(ready);
  await loading;
  expect(runtime.catalog()).toMatchObject([{ id, clientBundle: "client-payload" }]);
  expect(runtime.getProviderRegistrations(id)).toEqual([provider]);
  expect(runtime.getUsageSourceRegistrations(id)).toEqual(ready.usageSources);
  expect(runtime.getTunnelProviderRegistrations(id)).toEqual([tunnel]);
  expect(runtime.hasWorktreeManager({ operation: "remove", preferredPluginId: id })).toBe(true);
  expect(runtime.hasWorktreeManager({ operation: "restore" })).toBe(false);
  expect(runtime.hasHook("workspace.archive.after")).toBe(true);
  await expect(runtime.startPlugin(id, directory)).rejects.toThrow(
    "Plugin is already running: review",
  );
  expect(() => runtime.bindPaseoSessionHost(sessionHost)).toThrow(
    "Cannot replace the plugin session host while running",
  );
  expect(spawnChild).toHaveBeenCalledTimes(1);
  child.reply({ type: "hooks.changed", hooks: [] });
  child.reply({ type: "settings.changed", settingsId: "display" });
  child.reply({
    type: "worktree_manager.changed",
    worktreeManager: { hasRemove: false, hasRestore: true },
  });
  child.reply({
    type: "tunnel_providers.changed",
    tunnelProviders: [{ id: "relay", label: "Relay" }],
  });
  expect(settings.mock.calls).toEqual([[id, "display"]]);
  expect(tunnels.mock.calls).toEqual([[id]]);
  expect(runtime.hasHook("workspace.archive.after")).toBe(false);
  expect(runtime.hasWorktreeManager({ operation: "remove" })).toBe(false);
  expect(runtime.hasWorktreeManager({ operation: "restore", preferredPluginId: id })).toBe(true);
  await expect(runtime.getTunnelProviderStatus(id, tunnel.id)).rejects.toThrow(
    "Plugin review does not contribute tunnel provider preview",
  );
  expect(runtime.getTunnelProviderRegistrations(id)).toEqual([{ id: "relay", label: "Relay" }]);
  expect(child.packets).toEqual([]);
});

test("recovers the same id from session attachment refusal, a fatal handshake and a missed ready deadline", async () => {
  const { runtime, attach, failures } = host;
  const refused = new Error("host unavailable");
  attach.mockRejectedValueOnce(refused);
  await expect(runtime.startPlugin(id, directory)).rejects.toBe(refused);
  expect(host.latest().killed).toBe(true);
  expect(host.latest().packets).toEqual([]);
  const broken = runtime.startPlugin(id, directory);
  await vi.advanceTimersByTimeAsync(0);
  const failed = host.latest();
  failed.take("initialize");
  failed.reply({ type: "fatal", error: "invalid settings" });
  await expect(broken).rejects.toThrow("invalid settings");
  expect(failed.packets).toEqual([{ type: "paseo_close" }]);
  expect(failed.killed).toBe(true);
  const timeout = expect(runtime.startPlugin(id, directory)).rejects.toThrow(
    "Plugin review did not initialize",
  );
  await vi.advanceTimersByTimeAsync(30_000);
  await timeout;
  const expired = host.latest();
  expect(expired.killed).toBe(true);
  expect(host.sockets.map((socket) => socket.readyState)).toEqual([3, 3]);
  expect(runtime.catalog()).toEqual([]);
  const live = await host.start();
  expired.reply(ready);
  expect(runtime.catalog().map((plugin) => plugin.id)).toEqual([id]);
  const read = runtime.invoke(id, "read", { revision: 4 });
  live.result(live.take("invoke"), { revision: 4 });
  await expect(read).resolves.toEqual({ revision: 4 });
  expect(failures).not.toHaveBeenCalled();
  expect(
    runtime
      .getLogs(id)
      .filter((entry) => entry.stream === "stderr")
      .map((entry) => entry.message),
  ).toEqual([
    "[paseo] Plugin failed to load: host unavailable",
    "[paseo] Plugin failed to load: invalid settings",
    "[paseo] Plugin failed to load: Plugin review did not initialize",
  ]);
});

test("correlates mixed out-of-order replies by child and request, ignoring failed sends, duplicates and late results", async () => {
  const { runtime } = host;
  const first = await host.start();
  const second = await host.start("mirror");
  const left = runtime.invoke(id, "read", { key: "left" });
  const right = runtime.invoke(id, "read", { key: "right" });
  const usage = runtime.fetchUsage(id, "quota", { period: "week" });
  const a = first.take("invoke");
  const b = first.take("invoke");
  const c = first.take("usage.fetch");
  expect([a.input, b.input, c.input]).toEqual([
    { key: "left" },
    { key: "right" },
    { period: "week" },
  ]);
  expect(new Set([a.requestId, b.requestId, c.requestId]).size).toBe(3);
  second.result(a, "wrong plugin");
  first.result(c, { remaining: 12 });
  first.reply({ type: "error", requestId: b.requestId, error: "unreadable" });
  first.result(b, "duplicate");
  first.result(a, "left row");
  await expect(right).rejects.toThrow("unreadable");
  await expect(Promise.all([left, usage])).resolves.toEqual(["left row", { remaining: 12 }]);
  const brokenPipe = new Error("IPC write rejected");
  first.sendFailure = brokenPipe;
  await expect(runtime.invoke(id, "read", "stale")).rejects.toBe(brokenPipe);
  const stale = first.take("invoke");
  const timed = expect(runtime.invoke(id, "read", "expired")).rejects.toThrow(
    "Plugin RPC timed out: review.read",
  );
  const expired = first.take("invoke");
  await vi.advanceTimersByTimeAsync(30_000);
  await timed;
  const retry = runtime.invoke(id, "read", "retry");
  first.result(stale, "old");
  first.result(expired, "too late");
  first.result(first.take("invoke"), "fresh");
  await expect(retry).resolves.toBe("fresh");
  expect(vi.getTimerCount()).toBe(0);
});

test("retries a rejected session redial only on a fresh hello, without replacing live RPC state", async () => {
  const { runtime, sockets, attach, received, failures } = host;
  const child = await host.start();
  const errors = vi.fn<(id: string, reason?: string) => void>();
  const off = runtime.subscribe(errors);
  const pending = runtime.invoke(id, "read", "before redial");
  const rpc = child.take("invoke");
  child.reply({ type: "paseo_close" });
  expect(sockets[0]?.readyState).toBe(3);
  child.reply({ type: "paseo_frame", data: "stale", isBinary: false });
  child.reply({ type: "paseo_frame", data: new Uint8Array([9]), isBinary: true });
  expect(attach).toHaveBeenCalledTimes(1);
  const hello = JSON.stringify({ type: "hello", clientId: "replacement" });
  attach.mockRejectedValueOnce(new Error("host busy"));
  child.reply({ type: "paseo_frame", data: hello, isBinary: false });
  await vi.advanceTimersByTimeAsync(0);
  expect(errors.mock.calls).toEqual([[id, "Plugin session could not be re-attached: review"]]);
  child.reply({ type: "paseo_frame", data: hello, isBinary: false });
  child.reply({ type: "paseo_frame", data: hello, isBinary: false });
  await vi.advanceTimersByTimeAsync(0);
  expect(attach).toHaveBeenCalledTimes(3);
  const replacement = sockets[1];
  if (!replacement) throw new Error("Missing replacement socket");
  expect(received).toEqual([{ socket: replacement, data: hello, binary: false }]);
  replacement.send("host reply");
  expect(child.take("paseo_frame")).toEqual({
    type: "paseo_frame",
    data: "host reply",
    isBinary: false,
  });
  child.result(rpc, "same request");
  await expect(pending).resolves.toBe("same request");
  off();
  await runtime.stopPluginById(id);
  expect(replacement.readyState).toBe(3);
  expect(failures).not.toHaveBeenCalled();
});

function sink() {
  return { event: vi.fn<(event: unknown) => void>(), closed: vi.fn<(reason?: string) => void>() };
}

test("buffers subscription events before acknowledgement, detaches once and allows the same feed to reopen after refusal", async () => {
  const { runtime } = host;
  const child = await host.start();
  const refused = runtime.startSubscription(id, "changes", { since: 3 });
  const first = child.take("subscribe");
  child.reply({ type: "error", requestId: first.requestId, error: "revision pruned" });
  await expect(refused.ready).rejects.toThrow("revision pruned");
  refused.release();
  const feed = runtime.startSubscription(id, "changes", { since: 9 });
  const second = child.take("subscribe");
  expect(second.subscriptionId).not.toBe(first.subscriptionId);
  child.reply({ type: "subscription.event", subscriptionId: first.subscriptionId, event: "old" });
  child.reply({ type: "subscription.event", subscriptionId: second.subscriptionId, event: 10 });
  child.result(second, null);
  await feed.ready;
  const consumer = sink();
  feed.attach(consumer);
  child.reply({ type: "subscription.event", subscriptionId: second.subscriptionId, event: 11 });
  feed.release();
  feed.release();
  child.reply({
    type: "subscription.closed",
    subscriptionId: second.subscriptionId,
    error: "late",
  });
  expect(consumer.event.mock.calls).toEqual([[10], [11]]);
  expect(consumer.closed).not.toHaveBeenCalled();
  expect(child.packets).toEqual([{ type: "unsubscribe", subscriptionId: second.subscriptionId }]);
});

const target = { id: "workspace", host: "localhost", port: 8080 };
function exposure() {
  return {
    onEvent: vi.fn<(event: TunnelEvent) => void>(),
    onClosed: vi.fn<(error?: string) => void>(),
  };
}

test("crash clears the live feed, RPC, provider negotiation and tunnel, but a normal replacement shutdown reports no exit", async () => {
  const { runtime, failures } = host;
  const child = await host.start();
  const unexpected = vi.fn<(pluginId: string, reason: string) => void>();
  const exit = runtime.subscribeUnexpectedExit(unexpected);
  const invalidations = vi.fn<(pluginId: string, error?: string) => void>();
  const unsubscribe = runtime.subscribe(invalidations);
  const feed = runtime.startSubscription(id, "changes", {});
  const request = child.take("subscribe");
  child.result(request, null);
  await feed.ready;
  const consumer = sink();
  feed.attach(consumer);
  const callbacks = exposure();
  const handle = runtime.openTunnel(id, tunnel.id, "view", target, callbacks);
  expect(child.take("tunnel.open")).toEqual({
    type: "tunnel.open",
    exposureId: "view",
    providerId: tunnel.id,
    target,
  });
  child.reply({ type: "tunnel.event", exposureId: "view", event: { type: "connecting" } });
  const reason = "Plugin process exited: review";
  const pending = expect(runtime.invoke(id, "read", 1)).rejects.toThrow(reason);
  const connecting = expect(
    runtime.connectProvider(id, provider.id, { versions: [1], capabilities: [] }),
  ).rejects.toThrow(reason);
  child.exit(17);
  await Promise.all([pending, connecting, handle.close()]);
  feed.release();
  expect(consumer.closed.mock.calls).toEqual([[reason]]);
  expect(callbacks.onEvent.mock.calls).toEqual([[{ type: "connecting" }]]);
  expect(callbacks.onClosed.mock.calls).toEqual([[reason]]);
  expect(failures.mock.calls).toEqual([[id, reason]]);
  expect(unexpected.mock.calls).toEqual([[id, reason]]);
  expect(invalidations.mock.calls).toEqual([[id, reason]]);
  expect(runtime.getProviderRegistrations(id)).toEqual([]);
  expect(runtime.getTunnelProviderRegistrations(id)).toEqual([]);
  expect(runtime.hasWorktreeManager()).toBe(false);
  const replacement = await host.start();
  const active = runtime.startSubscription(id, "changes", {});
  const listener = sink();
  active.attach(listener);
  replacement.result(replacement.take("subscribe"), null);
  await active.ready;
  await runtime.stopAll();
  expect(listener.closed.mock.calls).toEqual([["Plugin stopped: review"]]);
  expect(replacement.packets).toEqual([{ type: "shutdown" }]);
  expect(replacement.killed).toBe(false);
  expect(host.sockets.map((socket) => socket.readyState)).toEqual([3, 3]);
  expect(unexpected.mock.calls).toEqual([[id, reason]]);
  expect(failures.mock.calls).toEqual([[id, reason]]);
  exit();
  unsubscribe();
});

async function connect(child: MemoryChild) {
  const pending = host.runtime.connectProvider(id, provider.id, {
    versions: [1],
    capabilities: ["prompt.message"],
  });
  const { connectionId } = child.take("provider.connect");
  child.reply({
    type: "provider.connected",
    connectionId,
    version: 1,
    capabilities: ["prompt.message", "future.extension"],
  });
  const connection = await pending;
  expect(connection.capabilities).toEqual(["prompt.message"]);
  return { connectionId, connection };
}

test("isolates provider acknowledgements, rejects sends on disconnect and reports failure for an accepted session before it opens", async () => {
  const child = await host.start();
  const { connection, connectionId } = await connect(child);
  const events = vi.fn<(event: ProviderEvent) => void>();
  connection.onEvent(events);
  const opening = connection.send({
    type: "session.open",
    sessionId: "draft",
    requestId: "open",
    history: "skip",
    config: { cwd: directory, env: {}, settings: {}, mcpServers: {}, persist: false },
  });
  const first = child.take("provider.send");
  const rejected = connection.send({ type: "catalog", requestId: "catalog" });
  const second = child.take("provider.send");
  expect(first.acceptanceId).not.toBe(second.acceptanceId);
  child.reply({
    type: "provider.rejected",
    connectionId,
    acceptanceId: second.acceptanceId,
    error: "catalog stalled",
  });
  child.reply({ type: "provider.accepted", connectionId, acceptanceId: first.acceptanceId });
  await expect(rejected).rejects.toThrow("catalog stalled");
  await opening;
  const interrupt = expect(
    connection.send({ type: "session.interrupt", requestId: "interrupt", sessionId: "draft" }),
  ).rejects.toThrow("transport lost");
  expect(child.take("provider.send").input).toEqual({
    type: "session.interrupt",
    requestId: "interrupt",
    sessionId: "draft",
  });
  child.reply({ type: "provider.closed", connectionId, error: "transport lost" });
  await interrupt;
  expect(events.mock.calls).toEqual([
    [{ type: "session.runtime_failed", sessionId: "draft", error: { message: "transport lost" } }],
  ]);
  await expect(connection.send({ type: "catalog", requestId: "old" })).rejects.toThrow(
    "Provider connection is closed",
  );
  const next = await connect(child);
  expect(next.connectionId).not.toBe(connectionId);
  const closing = next.connection.close();
  expect(child.take("provider.close").connectionId).toBe(next.connectionId);
  child.reply({ type: "provider.closed", connectionId: next.connectionId });
  await closing;
  await next.connection.close();
  expect(child.packets).toEqual([]);
});

test("rejects capability escalation on a child session without poisoning another provider connection", async () => {
  const child = await host.start();
  const first = await connect(child);
  const other = await connect(child);
  const events = vi.fn<(event: ProviderEvent) => void>();
  first.connection.onEvent(events);
  const opened: ProviderEvent = {
    type: "session.opened",
    sessionId: "main",
    restoration: "core",
    capabilities: ["prompt.message"],
    cwd: directory,
  };
  child.reply({ type: "provider.event", connectionId: first.connectionId, event: opened });
  child.reply({
    type: "provider.event",
    connectionId: first.connectionId,
    event: { ...opened, sessionId: "extra", capabilities: ["session.configure"] },
  });
  expect(events.mock.calls).toEqual([
    [opened],
    [
      {
        type: "session.runtime_failed",
        sessionId: "main",
        error: { message: "Provider session selected an unoffered capability: session.configure" },
      },
    ],
  ]);
  expect(child.take("provider.close").connectionId).toBe(first.connectionId);
  await expect(
    other.connection.send({ type: "session.close", requestId: "unknown", sessionId: "main" }),
  ).rejects.toThrow("Unknown provider session: main");
  const live = other.connection.send({ type: "catalog", requestId: "retry" });
  const sent = child.take("provider.send");
  expect(sent.connectionId).toBe(other.connectionId);
  child.reply({
    type: "provider.accepted",
    connectionId: other.connectionId,
    acceptanceId: sent.acceptanceId,
  });
  await live;
  expect(child.killed).toBe(false);
});

test("keeps long provider updates alive past inspection deadlines and routes cancellation and progress by request id", async () => {
  const { runtime } = host;
  const child = await host.start();
  const report = vi.fn<(progress: ProviderUpdateReport) => void>();
  const controller = new AbortController();
  const update = runtime.updateProvider(id, provider.id, { signal: controller.signal, report });
  const operation = child.take("provider.installation.update");
  const inspection = expect(
    runtime.inspectProviderInstallation(id, provider.id, { signal: new AbortController().signal }),
  ).rejects.toThrow("Plugin RPC timed out: review.provider.installation.inspect");
  const probe = child.take("provider.installation.inspect");
  child.reply({
    type: "provider.installation.report",
    requestId: probe.requestId,
    report: { type: "stderr", text: "not an update" },
  });
  await vi.advanceTimersByTimeAsync(35_000);
  await inspection;
  expect(child.take("provider.installation.cancel").requestId).toBe(probe.requestId);
  child.reply({
    type: "provider.installation.report",
    requestId: operation.requestId,
    report: { type: "stdout", text: "unpacking" },
  });
  child.result(operation, { status: "succeeded", message: "installed v2" });
  await expect(update).resolves.toEqual({ status: "succeeded", message: "installed v2" });
  const another = runtime.updateProvider(id, provider.id, { signal: controller.signal, report });
  const cancelled = child.take("provider.installation.update");
  const reason = new Error("operator stopped update");
  controller.abort(reason);
  await expect(another).rejects.toBe(reason);
  child.reply({
    type: "provider.installation.report",
    requestId: cancelled.requestId,
    report: { type: "message", text: "late" },
  });
  expect(child.packets).toEqual([
    { type: "provider.installation.cancel", requestId: cancelled.requestId },
  ]);
  expect(report.mock.calls).toEqual([[{ type: "stdout", text: "unpacking" }]]);
});

test("reuses an exposure after IPC failure and distinguishes a close acknowledgement from a lost one", async () => {
  const { runtime } = host;
  const child = await host.start();
  const callbacks = exposure();
  const open = () => runtime.openTunnel(id, tunnel.id, "t1", target, callbacks);
  child.sendFailure = new Error("transport busy");
  const failed = open();
  await vi.advanceTimersByTimeAsync(0);
  await failed.close();
  expect(callbacks.onClosed.mock.calls).toEqual([["transport busy"]]);
  child.take("tunnel.open");
  const retry = open();
  child.take("tunnel.open");
  expect(open).toThrow("Duplicate tunnel exposure: t1");
  child.reply({
    type: "tunnel.event",
    exposureId: "t1",
    event: { type: "ready", url: "https://preview.invalid" },
  });
  const closing = retry.close();
  expect(child.take("tunnel.close").exposureId).toBe("t1");
  child.reply({ type: "tunnel.closed", exposureId: "t1", error: "upstream closed" });
  await closing;
  child.reply({ type: "tunnel.event", exposureId: "t1", event: { type: "connecting" } });
  expect(callbacks.onEvent.mock.calls).toEqual([
    [{ type: "ready", url: "https://preview.invalid" }],
  ]);
  const last = open();
  const timeout = last.close();
  await vi.advanceTimersByTimeAsync(4_999);
  expect(callbacks.onClosed.mock.calls).toEqual([["transport busy"], ["upstream closed"]]);
  await vi.advanceTimersByTimeAsync(1);
  await timeout;
  await last.close();
  expect(callbacks.onClosed.mock.calls).toEqual([
    ["transport busy"],
    ["upstream closed"],
    [undefined],
  ]);
  expect(child.packets.map((packet) => packet.type)).toEqual(["tunnel.open", "tunnel.close"]);
});

test("shares one worktree creation deadline across ordered claimants and starts a fresh budget on retry", async () => {
  const { runtime } = host;
  const last = await host.start("zulu");
  const first = await host.start("alpha");
  const input: PluginWorktreeCreateInput = {
    kind: "branch-off",
    repoRoot: directory,
    sourceCheckout: directory,
    branch: "demo",
    slug: "demo",
    path: path.join(directory, "demo"),
    baseRef: "main",
    untrusted: false,
  };
  const expired = expect(runtime.createWorktree(input)).rejects.toThrow(
    "Plugin zulu worktree.create failed: Plugin RPC timed out: zulu.worktree.create",
  );
  const attempt = first.take("worktree.create");
  expect(attempt.request).toEqual(input);
  expect(last.packets).toEqual([]);
  await vi.advanceTimersByTimeAsync(90_000);
  first.result(attempt, null);
  await vi.advanceTimersByTimeAsync(0);
  const fallback = last.take("worktree.create");
  await vi.advanceTimersByTimeAsync(29_999);
  expect(last.packets).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  await expired;
  expect(last.take("worktree.cancel").requestId).toBe(fallback.requestId);
  const retry = runtime.createWorktree(input);
  last.result(fallback, { type: "created", path: "stale" });
  await vi.advanceTimersByTimeAsync(31_000);
  first.result(first.take("worktree.create"), { type: "created", path: input.path });
  await expect(retry).resolves.toEqual({ pluginId: "alpha", path: input.path });
  expect(last.packets).toEqual([]);
});

test("keeps notification keys retryable after delivery errors and forgets delivered keys when the plugin stops", async () => {
  const { runtime, notify } = host;
  const child = await host.start();
  const input = { title: "  Build  ", body: "  Ready  ", key: "head-1" };
  notify.mockImplementationOnce(() => {
    throw new Error("delivery offline");
  });
  child.reply({ type: "notification.send", requestId: "offline", input });
  await vi.advanceTimersByTimeAsync(0);
  expect(child.take("notification.error")).toEqual({
    type: "notification.error",
    requestId: "offline",
    error: "delivery offline",
  });
  child.reply({ type: "notification.send", requestId: "retry", input });
  child.reply({ type: "notification.send", requestId: "repeat", input });
  await vi.advanceTimersByTimeAsync(0);
  const delivered = notify.mock.calls[1]?.[0];
  expect(delivered).toMatchObject({ pluginId: id, title: "Build", body: "Ready" });
  expect(child.take("notification.result")).toEqual({
    type: "notification.result",
    requestId: "retry",
    result: { status: "sent", notificationId: delivered?.notificationId },
  });
  expect(child.take("notification.result")).toEqual({
    type: "notification.result",
    requestId: "repeat",
    result: { status: "deduplicated" },
  });
  expect(notify).toHaveBeenCalledTimes(2);
  await runtime.stopPluginById(id);
  const replacement = await host.start();
  replacement.reply({ type: "notification.send", requestId: "again", input });
  await vi.advanceTimersByTimeAsync(0);
  expect(notify).toHaveBeenCalledTimes(3);
  expect(replacement.take("notification.result").result).toEqual({
    status: "sent",
    notificationId: notify.mock.calls[2]?.[0].notificationId,
  });
});

test("a retiring child cannot unpublish a new instance or route a stale hello into it", async () => {
  const { runtime, failures, attach } = host;
  const old = await host.start();
  old.autoStop = false;
  const pending = expect(runtime.invoke(id, "read", 3)).rejects.toThrow("Plugin stopped: review");
  old.take("invoke");
  const retiring = runtime.stopPluginById(id);
  await pending;
  expect(old.packets).toEqual([{ type: "shutdown" }]);
  await expect(runtime.stopPluginById(id)).resolves.toBe(false);
  const replacement = await host.start();
  old.reply({ type: "paseo_close" });
  old.reply({ type: "paseo_frame", data: JSON.stringify({ type: "hello" }), isBinary: false });
  old.exit(0);
  await expect(retiring).resolves.toBe(true);
  expect(attach).toHaveBeenCalledTimes(2);
  expect(failures).not.toHaveBeenCalled();
  expect(host.sockets.map((socket) => socket.readyState)).toEqual([3, 1]);
  const rpc = runtime.invoke(id, "read", 4);
  replacement.result(replacement.take("invoke"), 5);
  await expect(rpc).resolves.toBe(5);
  replacement.disconnect();
  const stopping = runtime.stopPluginById(id);
  await vi.advanceTimersByTimeAsync(1_999);
  expect(replacement.killed).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await expect(stopping).resolves.toBe(true);
  expect(replacement.killed).toBe(true);
  expect(replacement.packets).toEqual([]);
  expect(failures).not.toHaveBeenCalled();
});
