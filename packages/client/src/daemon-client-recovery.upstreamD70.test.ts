import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentSnapshotPayloadSchema,
  SessionOutboundMessageSchema,
  WSInboundMessageSchema,
  type SessionInboundMessage,
  type SessionOutboundMessage,
} from "@getpaseo/protocol/messages";
import {
  decodeFileTransferFrame,
  encodeFileTransferFrame,
  FileTransferOpcode,
} from "@getpaseo/protocol/binary-frames/index";
import {
  decodePluginFrame,
  encodePluginEventFrame,
  encodePluginOutputFrame,
  PluginFrameOpcode,
} from "@getpaseo/protocol/binary-frames/plugin";
import {
  DaemonClient,
  type DaemonTransport,
  type PluginClientBundleStore,
} from "./daemon-client.js";

const timestamp = "2026-12-20T10:00:00.000Z";
const encoder = new TextEncoder();
const serverId = "offline-workstation";
type Frame = Parameters<DaemonTransport["send"]>[0];
type Request = SessionInboundMessage["type"];

// Capture physical admission separately from drain. The real client still owns every
// waiter, codec, binary transfer, reconnect timer and subscription generation.
class LocalWire implements DaemonTransport {
  readonly sent: Frame[] = [];
  readonly close = vi.fn<(code?: number, reason?: string) => void>();
  private readonly opens = new Set<() => void>();
  private readonly closes = new Set<(event?: unknown) => void>();
  private readonly errors = new Set<(event?: unknown) => void>();
  private readonly arrivals = new Set<Parameters<DaemonTransport["onMessage"]>[0]>();
  drain: Promise<void> | undefined;
  buffered = 0;
  getBufferedAmount() {
    return this.buffered;
  }
  send(frame: Frame) {
    this.sent.push(frame);
    return this.drain;
  }
  onOpen(listener: () => void) {
    this.opens.add(listener);
    return () => this.opens.delete(listener);
  }
  onClose(listener: (event?: unknown) => void) {
    this.closes.add(listener);
    return () => this.closes.delete(listener);
  }
  onError(listener: (event?: unknown) => void) {
    this.errors.add(listener);
    return () => this.errors.delete(listener);
  }
  onMessage(listener: Parameters<DaemonTransport["onMessage"]>[0]) {
    this.arrivals.add(listener);
    return () => this.arrivals.delete(listener);
  }
  listeners() {
    return this.opens.size + this.closes.size + this.errors.size + this.arrivals.size;
  }
  open(features: Record<string, boolean> = {}) {
    for (const listener of this.opens) listener();
    this.reply("status", {
      status: "server_info",
      serverId,
      hostname: null,
      version: "0.22.4",
      features: { ownedSubscriptions: true, providerOptionControls: true, ...features },
    });
  }
  drop() {
    for (const listener of this.closes) listener({ code: 1006, reason: "link interrupted" });
  }
  deliver(data: string | Uint8Array) {
    for (const listener of this.arrivals) void listener(data, typeof data !== "string");
  }
  reply(type: SessionOutboundMessage["type"], payload: object) {
    const message = SessionOutboundMessageSchema.parse({ type, payload });
    this.deliver(JSON.stringify({ type: "session", message }));
  }
  messages() {
    const received: SessionInboundMessage[] = [];
    for (const data of this.sent) {
      if (typeof data !== "string") continue;
      const frame = WSInboundMessageSchema.parse(JSON.parse(data));
      if (frame.type === "session") received.push(frame.message);
    }
    return received;
  }
  request(type: Request, index = 0) {
    const message = this.messages().filter((frame) => frame.type === type)[index];
    if (!message || !("requestId" in message) || typeof message.requestId !== "string")
      throw new Error(`Missing ${type} #${index}`);
    return { message, id: message.requestId };
  }
  files() {
    return this.sent.flatMap((frame) => {
      if (typeof frame === "string") return [];
      const decoded = decodeFileTransferFrame(
        frame instanceof Uint8Array ? frame : new Uint8Array(frame),
      );
      if (!decoded) throw new Error("Invalid file transfer frame");
      return [decoded];
    });
  }
  beginFile(requestId: string, size: number) {
    this.deliver(
      encodeFileTransferFrame({
        opcode: FileTransferOpcode.FileBegin,
        requestId,
        metadata: {
          size,
          mime: "text/plain",
          encoding: "utf-8",
          modifiedAt: timestamp,
          revision: `rev-${requestId}`,
        },
      }),
    );
  }
  chunk(requestId: string, payload: Uint8Array) {
    this.deliver(
      encodeFileTransferFrame({ opcode: FileTransferOpcode.FileChunk, requestId, payload }),
    );
  }
  endFile(requestId: string) {
    this.deliver(encodeFileTransferFrame({ opcode: FileTransferOpcode.FileEnd, requestId }));
  }
}
const clients: DaemonClient[] = [];
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["Date", "performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
});
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  vi.useRealTimers();
});
function deferred<T>() {
  let resolve: (value: T) => void = () => {
    throw new Error("Deferred not initialized");
  };
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}
function tick(ms = 0) {
  return vi.advanceTimersByTimeAsync(ms);
}
async function connect(
  features: Record<string, boolean> = {},
  options: { bundles?: PluginClientBundleStore; heartbeat?: boolean } = {},
) {
  const wires: LocalWire[] = [];
  const client = new DaemonClient({
    url: "ws://fixture.invalid/ws",
    clientId: "offline-recovery",
    livenessHeartbeat: options.heartbeat ?? false,
    createPluginClientBundleStore: options.bundles
      ? () => {
          if (!options.bundles) throw new Error("Missing bundle store");
          return options.bundles;
        }
      : undefined,
    reconnect: { enabled: true, baseDelayMs: 50, maxDelayMs: 50 },
    transportFactory: () => {
      const wire = new LocalWire();
      wires.push(wire);
      return wire;
    },
  });
  clients.push(client);
  const started = client.connect();
  const wire = wires[0];
  wire.open(features);
  await started;
  async function reconnect(nextFeatures = features) {
    client.ensureConnected();
    const next = wires.at(-1);
    if (!next || next === wire) throw new Error("Expected replacement transport");
    next.open(nextFeatures);
    await tick();
    return next;
  }
  return { client, wire, wires, reconnect };
}
function agent(id: string, title: string) {
  return AgentSnapshotPayloadSchema.parse({
    id,
    title,
    cwd: "/fixture",
    provider: "codex",
    model: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    lastUserMessageAt: null,
    status: "idle",
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    labels: {},
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: false,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
    },
  });
}
function fetchReply(
  wire: LocalWire,
  index: number,
  snapshot: ReturnType<typeof agent> | null,
  error: string | null = null,
) {
  const requestId = wire.request("fetch_agent_request", index).id;
  wire.reply("fetch_agent_response", { requestId, agent: snapshot, error });
}
function upsert(wire: LocalWire, id: string, title: string) {
  wire.reply("agent_update", { kind: "upsert", agent: agent(id, title) });
}
function acknowledgeRelease(wire: LocalWire, subscriptionId: string, index = 0) {
  const { message, id } = wire.request("subscription.release.request", index);
  expect(message).toEqual({ type: "subscription.release.request", requestId: id, subscriptionId });
  wire.reply("subscription.release.response", { subscriptionId, requestId: id, released: true });
}
function page(requestId: string, epoch: string, seq: number) {
  const cursor = { epoch, seq };
  return {
    requestId,
    agentId: "reader",
    agent: null,
    direction: "after",
    projection: "projected",
    epoch,
    reset: false,
    staleCursor: false,
    gap: false,
    window: { minSeq: 1, maxSeq: seq, nextSeq: seq + 1 },
    startCursor: cursor,
    endCursor: cursor,
    hasOlder: true,
    hasNewer: false,
    mergeWindow: true,
    entries: [
      {
        provider: "codex",
        item: { type: "assistant_message", text: `reply ${seq}` },
        timestamp,
        seqStart: seq,
        seqEnd: seq,
        sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
        collapsed: [],
      },
    ],
    error: null,
  };
}

describe("multiplexed delivery under delayed writes", () => {
  it("settles a submitted message ahead of drain, times out a queued read and ignores its late response during the next read", async () => {
    const { client, wire } = await connect({
      agentMessageProvenance: true,
      agentMessageBatching: true,
      agentActiveTurnBehaviors: true,
    });
    const drain = deferred<void>();
    wire.drain = drain.promise;
    const send = client.sendAgentMessage("reader", "continue", {
      messageId: "local-1",
      sourceAgentId: "writer",
      sourceAgentServerId: "east",
      activeTurnBehavior: "queue",
    });
    const expired = client.fetchAgentTimeline("reader", {
      requestId: "old",
      timeout: 25,
      direction: "after",
      cursor: { epoch: "E", seq: 5 },
    });
    const timedOut = expect(expired).rejects.toMatchObject({
      code: "DAEMON_REQUEST_TIMEOUT",
      message: "No response to fetch_agent_timeline_request after 25ms",
    });
    const requestId = wire.request("send_agent_message_request").id;
    expect(wire.messages()).toEqual([
      {
        type: "send_agent_message_request",
        agentId: "reader",
        requestId,
        text: "continue",
        messageId: "local-1",
        sourceAgentId: "writer",
        sourceAgentServerId: "east",
        activeTurnBehavior: "queue",
      },
    ]);
    const receipt = {
      deliveryStatus: "queued",
      messageId: "queued-1",
      activeTurnBehavior: "queue",
      guidance: "Waiting for current turn",
    };
    wire.reply("send_agent_message_response", {
      requestId,
      agentId: "reader",
      accepted: true,
      error: null,
      ...receipt,
    });
    await expect(send).resolves.toEqual(receipt);
    await tick(25);
    await timedOut;
    const latest = client.fetchAgentTimeline("reader", {
      requestId: "new",
      direction: "after",
      cursor: { epoch: "E", seq: 6 },
      mergeWindow: true,
    });
    wire.drain = undefined;
    drain.resolve();
    await tick();
    expect(wire.messages().slice(1)).toEqual([
      {
        type: "fetch_agent_timeline_request",
        requestId: "old",
        agentId: "reader",
        direction: "after",
        cursor: { epoch: "E", seq: 5 },
      },
      {
        type: "fetch_agent_timeline_request",
        requestId: "new",
        agentId: "reader",
        direction: "after",
        cursor: { epoch: "E", seq: 6 },
        mergeWindow: true,
      },
    ]);
    wire.reply("fetch_agent_timeline_response", page("old", "E", 6));
    wire.reply("fetch_agent_timeline_response", page("new", "E", 7));
    await expect(latest).resolves.toEqual(page("new", "E", 7));
    expect(client.isConnected).toBe(true);
  });

  it("shares the physical ping but preserves independent deadlines and discards old transport pongs", async () => {
    const { client, wire, reconnect } = await connect();
    const long = client.measureLatency({ timeoutMs: 200 });
    await tick(11);
    const short = expect(client.measureLatency({ timeoutMs: 20 })).rejects.toThrow(
      "Latency measurement timed out (20ms)",
    );
    const peer = client.measureLatency({ timeoutMs: 100 });
    await tick(20);
    await short;
    expect(wire.sent.slice(1)).toEqual([JSON.stringify({ type: "ping" })]);
    await tick(8);
    wire.deliver(JSON.stringify({ type: "pong" }));
    await expect(Promise.all([long, peer])).resolves.toEqual([39, 39]);
    const interrupted = expect(client.measureLatency()).rejects.toMatchObject({
      code: "DAEMON_CONNECTION_LOST",
    });
    wire.drop();
    await interrupted;
    const next = await reconnect();
    expect(wire.listeners()).toBe(0);
    const fresh = client.measureLatency();
    await tick(4);
    wire.deliver(JSON.stringify({ type: "pong" }));
    await tick(13);
    next.deliver(JSON.stringify({ type: "pong" }));
    await expect(fresh).resolves.toBe(17);
    expect(next.sent.slice(1)).toEqual([JSON.stringify({ type: "ping" })]);
  });

  it("separates dictation errors, early finals and an older host's missing acceptance without leaking deadline timers", async () => {
    const { client, wire } = await connect();
    const baseline = vi.getTimerCount();
    const first = client.finishDictationStream("early", 3);
    const failed = expect(client.finishDictationStream("denied", 6)).rejects.toThrow(
      "recording discarded",
    );
    const fallback = client.finishDictationStream("older", 9);
    expect(wire.messages()).toEqual([
      { type: "dictation_stream_finish", dictationId: "early", finalSeq: 3 },
      { type: "dictation_stream_finish", dictationId: "denied", finalSeq: 6 },
      { type: "dictation_stream_finish", dictationId: "older", finalSeq: 9 },
    ]);
    wire.reply("dictation_stream_finish_accepted", { dictationId: "denied", timeoutMs: 250 });
    await tick();
    wire.reply("dictation_stream_final", { dictationId: "early", text: "already done" });
    wire.reply("dictation_stream_error", {
      dictationId: "denied",
      error: "recording discarded",
      retryable: false,
    });
    await failed;
    await expect(first).resolves.toEqual({ dictationId: "early", text: "already done" });
    await tick(60_001);
    wire.reply("dictation_stream_final", { dictationId: "denied", text: "too late" });
    wire.reply("dictation_stream_final", { dictationId: "older", text: "recovered" });
    await expect(fallback).resolves.toEqual({ dictationId: "older", text: "recovered" });
    expect(vi.getTimerCount()).toBe(baseline);
  });

  it("reports a stream error before acceptance and bounds a separate unacknowledged finalization", async () => {
    const { client, wire } = await connect();
    const early = expect(client.finishDictationStream("bad", 1)).rejects.toThrow("missing audio");
    const late = expect(client.finishDictationStream("never", 2)).rejects.toThrow(
      "Timeout waiting for dictation finalization (300000ms)",
    );
    wire.reply("dictation_stream_error", {
      dictationId: "bad",
      error: "missing audio",
      retryable: true,
    });
    await early;
    await tick(360_001);
    await late;
    const retry = client.finishDictationStream("never", 3);
    wire.reply("dictation_stream_final", { dictationId: "never", text: "new attempt" });
    await expect(retry).resolves.toEqual({ dictationId: "never", text: "new attempt" });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("agent catch-up and source replacement", () => {
  it("polls through a failed initial lookup, skips overlapping polls and detaches the upsert listener after the matching change", async () => {
    const { client, wire } = await connect();
    const observed: string[] = [];
    const waiting = client.waitForAgentUpsert(
      "a",
      (snapshot) => {
        observed.push(snapshot.title ?? "untitled");
        return snapshot.title === "ready";
      },
      2000,
    );
    fetchReply(wire, 0, null, "not published yet");
    await tick();
    expect(wire.messages()).toHaveLength(2);
    await tick(550);
    expect(wire.messages()).toHaveLength(2);
    fetchReply(wire, 1, agent("a", "starting"));
    await tick(200);
    expect(wire.messages()).toHaveLength(3);
    wire.reply("agent_update", { kind: "remove", agentId: "a" });
    upsert(wire, "other", "ready");
    upsert(wire, "a", "working");
    upsert(wire, "a", "ready");
    await expect(waiting).resolves.toEqual(agent("a", "ready"));
    fetchReply(wire, 2, null);
    upsert(wire, "a", "late");
    await tick(2500);
    expect(observed).toEqual(["starting", "working", "ready"]);
    expect(wire.messages()).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("continues a pending agent wait on a new socket but stops its sibling at the original deadline", async () => {
    const { client, wire, reconnect } = await connect();
    const waiting = client.waitForAgentUpsert(
      "restored",
      (snapshot) => snapshot.title === "ready",
      1200,
    );
    const timeout = expect(client.waitForAgentUpsert("absent", () => false, 480)).rejects.toThrow(
      "Timed out waiting for agent absent",
    );
    fetchReply(wire, 0, agent("restored", "pending"));
    fetchReply(wire, 1, null);
    await tick();
    expect(wire.messages()).toHaveLength(4);
    wire.drop();
    const next = await reconnect();
    await tick(250);
    expect(next.messages().map((message) => message.type)).toEqual([
      "fetch_agent_request",
      "fetch_agent_request",
    ]);
    expect(next.request("fetch_agent_request").message).toMatchObject({ agentId: "restored" });
    fetchReply(next, 0, agent("restored", "ready"));
    fetchReply(next, 1, null);
    await expect(waiting).resolves.toEqual(agent("restored", "ready"));
    await tick(230);
    await timeout;
    upsert(next, "absent", "ready");
    await tick(1000);
    expect(next.messages()).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("refreshes a two-agent timeline subscription on reconnect, ignores retired rewinds and fetches the replacement epoch", async () => {
    const { client, wire, reconnect } = await connect({
      timelineFreshnessCheck: true,
      wholeTurnTimeline: true,
      selectiveAgentTimeline: true,
    });
    const cursors = { reader: { epoch: "A", seq: 8 }, other: { epoch: "O", seq: 4 } };
    const timeline = client.observeTimeline(["reader", "other"], { cursors });
    const snapshots: string[] = [];
    const changes: SessionOutboundMessage[] = [];
    timeline.subscribe({
      snapshot: (snapshot) => {
        snapshots.push(snapshot.subscriptionId);
      },
      update: (message) => {
        changes.push(message);
      },
    });
    const initial = wire.request("agent.timeline.set_subscription.request");
    expect(initial.message).toMatchObject({ agentIds: ["reader", "other"], cursors });
    wire.reply("agent.timeline.set_subscription.response", {
      requestId: initial.id,
      subscriptionId: "old-stream",
      agentIds: ["reader", "other"],
      timelines: { reader: "current", other: "behind" },
    });
    await expect(timeline.ready).resolves.toMatchObject({
      timelines: { reader: "current", other: "behind" },
    });
    const pending = expect(
      client.fetchAgentTimeline("reader", {
        requestId: "old-read",
        direction: "before",
        cursor: cursors.reader,
        wholeTurns: true,
      }),
    ).rejects.toMatchObject({ code: "DAEMON_CONNECTION_LOST", outcome: "unknown" });
    expect(wire.request("fetch_agent_timeline_request").message).toMatchObject({
      wholeTurns: true,
      direction: "before",
      cursor: cursors.reader,
    });
    wire.drop();
    await pending;
    const next = await reconnect({ timelineFreshnessCheck: true, selectiveAgentTimeline: true });
    const replacement = next.request("agent.timeline.set_subscription.request");
    expect(replacement.message).toMatchObject({ agentIds: ["reader", "other"], cursors });
    next.reply("agent.timeline.set_subscription.response", {
      requestId: replacement.id,
      subscriptionId: "restored-stream",
      agentIds: ["reader", "other"],
      timelines: { reader: "behind", other: "current" },
    });
    await tick();
    next.reply("agent.timeline.rewind", {
      subscriptionId: "old-stream",
      agentId: "reader",
      epoch: "A",
      seq: 9,
      retireFromSeq: 6,
    });
    const replacementEvent = {
      type: "agent.timeline.replacement",
      payload: { subscriptionId: "restored-stream", agentId: "reader", epoch: "B" },
    };
    next.reply("agent.timeline.replacement", replacementEvent.payload);
    expect(snapshots).toEqual(["old-stream", "restored-stream"]);
    expect(changes).toEqual([replacementEvent]);
    const repair = client.fetchAgentTimeline("reader", {
      requestId: "repair",
      direction: "after",
      wholeTurns: true,
      cursor: cursors.reader,
      mergeWindow: true,
      toolDetailMode: "summary",
      limit: 10,
    });
    expect(next.request("fetch_agent_timeline_request").message).toEqual({
      type: "fetch_agent_timeline_request",
      agentId: "reader",
      requestId: "repair",
      direction: "after",
      cursor: cursors.reader,
      mergeWindow: true,
      toolDetailMode: "summary",
      limit: 10,
    });
    const answer = {
      ...page("repair", "B", 2),
      reset: true,
      staleCursor: true,
      retirements: [{ seq: 2, retireFromSeq: 1 }],
    };
    next.reply("fetch_agent_timeline_response", answer);
    await expect(repair).resolves.toEqual(answer);
    const release = timeline.release();
    await tick();
    acknowledgeRelease(next, "restored-stream");
    await release;
    next.reply("agent.timeline.replacement", replacementEvent.payload);
    expect(changes).toEqual([replacementEvent]);
  });
});

function directory(label: string) {
  return {
    self: { serverId, label },
    hosts: [
      {
        serverId: "child",
        label: `${label} child`,
        registrationId: "registration-2",
        source: { id: "source", key: "laptop" },
        metadata: { team: "local" },
        enabled: true,
        status: "online",
        targetDescription: "local",
        lastOnlineAt: timestamp,
        nextRetryAt: null,
        error: null,
      },
    ],
  };
}
function snapshotHosts(wire: LocalWire, subscriptionId: string, label: string) {
  const { message, id } = wire.request("hosts.list.request");
  expect(message).toEqual({ type: "hosts.list.request", observe: true, requestId: id });
  wire.reply("hosts.list.response", { requestId: id, subscriptionId, directory: directory(label) });
}
function snapshotClients(wire: LocalWire, subscriptionId: string) {
  const { message, id } = wire.request("daemon.clients.list.request");
  expect(message).toEqual({
    type: "daemon.clients.list.request",
    observe: true,
    includeInternal: true,
    requestId: id,
  });
  wire.reply("daemon.clients.list.response", { requestId: id, subscriptionId, sessions: [] });
}

describe("host directory ownership", () => {
  it("restores independent host and session observations, retires obsolete ids and releases a replacement still awaiting its snapshot", async () => {
    const { client, wire, reconnect } = await connect({ connectedHosts: true });
    const hosts = client.observeHosts();
    const sessions = client.observeConnectedClients({ includeInternal: true });
    const labels: string[] = [];
    const clientsSeen: string[] = [];
    const updates: SessionOutboundMessage[] = [];
    const stop = hosts.subscribe({
      snapshot: (value) => {
        labels.push(value.self.label);
      },
      update: (value) => {
        updates.push(value);
      },
    });
    sessions.subscribe({
      snapshot: (value) => {
        clientsSeen.push(value.subscriptionId);
      },
      update: (value) => {
        updates.push(value);
      },
    });
    snapshotClients(wire, "sessions-1");
    snapshotHosts(wire, "hosts-1", "desk");
    await expect(hosts.ready).resolves.toEqual({ ...directory("desk"), subscriptionId: "hosts-1" });
    await expect(sessions.ready).resolves.toEqual({ subscriptionId: "sessions-1", sessions: [] });
    const firstChange = { subscriptionId: "hosts-1", directory: directory("renamed") };
    wire.reply("hosts.changed", firstChange);
    expect(updates).toEqual([{ type: "hosts.changed", payload: firstChange }]);
    wire.drop();
    expect([hosts.subscriptionId, sessions.subscriptionId]).toEqual([null, null]);
    await expect(client.listHosts()).rejects.toMatchObject({ code: "host_offline" });
    const next = await reconnect();
    expect(
      next
        .messages()
        .map((m) => m.type)
        .sort(),
    ).toEqual(["daemon.clients.list.request", "hosts.list.request"]);
    const closing = sessions.release();
    snapshotHosts(next, "hosts-2", "recovered");
    snapshotClients(next, "sessions-2");
    await tick();
    acknowledgeRelease(next, "sessions-2");
    await closing;
    expect(labels).toEqual(["desk", "recovered"]);
    expect(clientsSeen).toEqual(["sessions-1"]);
    next.reply("hosts.changed", firstChange);
    next.reply("daemon.clients.changed", { subscriptionId: "sessions-2", sessions: [] });
    const recovered = { subscriptionId: "hosts-2", directory: directory("active") };
    next.reply("hosts.changed", recovered);
    expect(updates).toEqual([
      { type: "hosts.changed", payload: firstChange },
      { type: "hosts.changed", payload: recovered },
    ]);
    stop();
    next.reply("hosts.changed", recovered);
    expect(updates).toHaveLength(2);
    const release = hosts.release();
    await tick();
    acknowledgeRelease(next, "hosts-2", 1);
    await release;
    await hosts.release();
    expect(next.messages().filter((m) => m.type === "subscription.release.request")).toHaveLength(
      2,
    );
    await client.close();
    expect(next.listeners()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("disconnects on a rejected release and restores only the remaining directory observation", async () => {
    const { client, wire, reconnect } = await connect({ connectedHosts: true });
    const hosts = client.observeHosts();
    const sessions = client.observeConnectedClients({ includeInternal: true });
    snapshotHosts(wire, "h1", "work");
    snapshotClients(wire, "c1");
    await Promise.all([hosts.ready, sessions.ready]);
    const release = expect(sessions.release()).rejects.toMatchObject({
      userMessage: "registration unavailable",
      requestType: "subscription.release.request",
      message: "registration unavailable requestType=subscription.release.request code=missing",
      code: "missing",
    });
    await tick();
    const { id } = wire.request("subscription.release.request");
    wire.reply("rpc_error", {
      requestId: id,
      requestType: "subscription.release.request",
      code: "missing",
      error: "registration unavailable",
    });
    await release;
    expect(wire.close).toHaveBeenCalledWith(1001, "Subscription release failed");
    expect(client.getConnectionState()).toMatchObject({
      status: "disconnected",
      reason: "Subscription release failed",
    });
    const next = await reconnect();
    expect(next.messages().map((m) => m.type)).toEqual(["hosts.list.request"]);
    snapshotHosts(next, "h2", "work restored");
    await tick();
    expect(hosts.subscriptionId).toBe("h2");
    const final = hosts.release();
    await tick();
    acknowledgeRelease(next, "h2");
    await final;
    // The failed registration retains its rejected teardown promise. Closing still
    // disposes the new transport before reporting that original release failure.
    await expect(client.close()).rejects.toMatchObject({
      name: "DaemonRpcError",
      requestId: id,
      requestType: "subscription.release.request",
      userMessage: "registration unavailable",
      code: "missing",
    });
    expect(client.getConnectionState()).toEqual({ status: "disposed" });
    expect(next.listeners()).toBe(0);
  });

  it("renegotiates device listing and remark edits after a host upgrade without accepting a failed change", async () => {
    const { client, wire, reconnect } = await connect({ connectedHosts: true });
    await expect(client.listHostDevices()).rejects.toThrow(
      "Update the managing daemon to list hosted devices.",
    );
    await expect(client.setHostDeviceRemark("remote", "desk")).rejects.toThrow(
      "Update the managing daemon to edit device remarks.",
    );
    expect(wire.messages()).toEqual([]);
    wire.drop();
    const next = await reconnect({
      connectedHosts: true,
      hostDeviceList: true,
      hostDeviceRemarks: true,
    });
    const listing = client.listHostDevices();
    const device = {
      registrationId: "remote",
      serverId: "child",
      sourceKey: "device",
      name: "Builder",
      status: "offline",
      activityKnown: true,
      activeAgentCount: 0,
      activeControlSessionCount: 0,
      lastOnlineAt: timestamp,
      error: null,
      remark: "previous",
    };
    next.reply("hosts.devices.list.response", {
      requestId: next.request("hosts.devices.list.request").id,
      devices: [device],
    });
    await expect(listing).resolves.toEqual([device]);
    const rejected = expect(client.setHostDeviceRemark("remote", "desk")).rejects.toMatchObject({
      code: "not_found",
      userMessage: "gone",
      requestType: "hosts.devices.remark.set.request",
      message: "gone requestType=hosts.devices.remark.set.request code=not_found",
    });
    const denied = next.request("hosts.devices.remark.set.request");
    expect(denied.message).toMatchObject({ registrationId: "remote", remark: "desk" });
    next.reply("rpc_error", {
      requestId: denied.id,
      requestType: "hosts.devices.remark.set.request",
      error: "gone",
      code: "not_found",
    });
    await rejected;
    const reset = client.setHostDeviceRemark("remote", null);
    const accepted = next.request("hosts.devices.remark.set.request", 1);
    expect(accepted.message).toEqual({
      type: "hosts.devices.remark.set.request",
      requestId: accepted.id,
      registrationId: "remote",
      remark: null,
    });
    next.reply("hosts.devices.remark.set.response", {
      requestId: accepted.id,
      registrationId: "remote",
      remark: null,
    });
    await reset;
    expect(client.isConnected).toBe(true);
  });
});

const uploadTarget = {
  cwd: "/fixture",
  parentPath: "docs",
  fileName: "page.txt",
  mimeType: "text/plain",
  uploadId: "resume-page",
  chunkSize: 3,
  modifiedAt: timestamp,
};
function uploadStatus(wire: LocalWire, receivedBytes: number, error: string | null = null) {
  const { message, id } = wire.request("fs.entry.upload.status.request");
  expect(message).toEqual({
    type: "fs.entry.upload.status.request",
    requestId: id,
    cwd: "/fixture",
    parentPath: "docs",
    fileName: "page.txt",
    uploadId: "resume-page",
  });
  wire.reply("fs.entry.upload.status.response", {
    requestId: id,
    cwd: "/fixture",
    parentPath: "docs",
    uploadId: "resume-page",
    exists: true,
    receivedBytes,
    error,
  });
}
async function interruptedUpload() {
  const connection = await connect({ fsEntryUploadResume: true });
  const { client, wire } = connection;
  const data = encoder.encode("abcdefgh");
  const delayed = deferred<Uint8Array>();
  const offsets: number[] = [];
  const progress: number[] = [];
  const result = client.uploadFileEntry({
    ...uploadTarget,
    source: {
      size: data.length,
      readChunk: async (offset, length) => {
        offsets.push(offset);
        if (offsets.length === 2) return delayed.promise;
        return data.slice(offset, offset + length);
      },
    },
    onProgress: (count) => {
      progress.push(count);
    },
  });
  await tick(8);
  expect(offsets).toEqual([0, 3]);
  expect(progress).toEqual([0, 3]);
  expect(wire.files().map((frame) => frame.opcode)).toEqual([
    FileTransferOpcode.FileBegin,
    FileTransferOpcode.FileChunk,
  ]);
  wire.drop();
  await tick();
  return { ...connection, delayed, offsets, progress, result };
}

describe("interrupted binary transfers", () => {
  it("resumes a file from the daemon's partial acknowledgement, excluding a delayed old read from the replacement stream", async () => {
    const { wire, reconnect, delayed, offsets, progress, result } = await interruptedUpload();
    const next = await reconnect();
    uploadStatus(next, 2);
    await tick(8);
    const { id, message } = next.request("fs.entry.upload.request");
    expect(id).not.toBe(wire.request("fs.entry.upload.request").id);
    expect(message).toMatchObject({
      offset: 2,
      size: 8,
      uploadId: "resume-page",
      parentPath: "docs",
    });
    delayed.resolve(encoder.encode("OLD"));
    await tick();
    expect(next.files()).toEqual([
      {
        opcode: FileTransferOpcode.FileBegin,
        requestId: id,
        metadata: {
          mime: "text/plain",
          size: 8,
          encoding: "binary",
          modifiedAt: timestamp,
          fileName: "page.txt",
        },
        payload: new Uint8Array(),
      },
      { opcode: FileTransferOpcode.FileChunk, requestId: id, payload: encoder.encode("cde") },
      { opcode: FileTransferOpcode.FileChunk, requestId: id, payload: encoder.encode("fgh") },
      { opcode: FileTransferOpcode.FileEnd, requestId: id, payload: new Uint8Array() },
    ]);
    expect(offsets).toEqual([0, 3, 2, 5]);
    expect(progress).toEqual([0, 3, 2, 5, 8]);
    const saved = {
      cwd: "/fixture",
      parentPath: "docs",
      path: "docs/page.txt",
      success: true,
      alreadyExists: false,
      error: null,
      requestId: id,
    };
    next.reply("fs.entry.upload.response", saved);
    await expect(result).resolves.toEqual(saved);
    expect(wire.files()).toHaveLength(2);
  });

  it.each([
    { count: 9, error: null, expected: "Upload progress exceeded the declared file size." },
    { count: 0, error: "target removed", expected: "target removed" },
  ])(
    "refuses an unsafe resume position ($expected) before reading more bytes",
    async ({ count, error, expected }) => {
      const { result, delayed, reconnect, offsets, client } = await interruptedUpload();
      const next = await reconnect();
      const rejected = expect(result).rejects.toThrow(expected);
      uploadStatus(next, count, error);
      await rejected;
      delayed.resolve(encoder.encode("old"));
      await tick(100);
      expect(next.messages().map((m) => m.type)).toEqual(["fs.entry.upload.status.request"]);
      expect(next.files()).toEqual([]);
      expect(offsets).toEqual([0, 3]);
      expect(client.isConnected).toBe(true);
    },
  );

  it("releases the reconnect wait on disposal without starting a final transfer or retaining transport listeners", async () => {
    const { client, wires, delayed, result } = await interruptedUpload();
    const stopped = expect(result).rejects.toThrow(
      "Daemon client was disposed during upload reconnect",
    );
    await client.close();
    await stopped;
    delayed.resolve(encoder.encode("old"));
    await tick(61000);
    expect(wires.map((wire) => wire.listeners())).toEqual([0, 0]);
    expect(wires.map((wire) => wire.files().length)).toEqual([2, 0]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("isolates interleaved downloads, rejects mismatched lengths and discards late chunks after the per-file deadline", async () => {
    const { client, wire } = await connect();
    const slow = expect(
      client.readFile("/fixture", "slow", "timeout", 12, 20),
    ).rejects.toMatchObject({ code: "DAEMON_REQUEST_TIMEOUT" });
    const partial = expect(client.readFile("/fixture", "partial", "short")).rejects.toThrow(
      "File transfer incomplete: expected 5 bytes, received 2.",
    );
    const tooBig = expect(client.readFile("/fixture", "large", "limit", 3)).rejects.toThrow(
      "File is too large to display",
    );
    const valid = client.readFileConditional("/fixture", "good", {
      requestId: "good",
      ifRevision: "rev0",
    });
    wire.beginFile("timeout", 4);
    wire.beginFile("good", 5);
    wire.beginFile("short", 5);
    wire.beginFile("limit", 4);
    wire.chunk("timeout", encoder.encode("sl"));
    wire.chunk("short", encoder.encode("xx"));
    const bytes = encoder.encode("A界B");
    wire.chunk("good", bytes.slice(0, 2));
    wire.chunk("limit", encoder.encode("over"));
    wire.endFile("short");
    wire.endFile("limit");
    await partial;
    await tooBig;
    await tick(20);
    await slow;
    wire.chunk("timeout", encoder.encode("ow"));
    wire.endFile("timeout");
    wire.chunk("good", bytes.slice(2));
    wire.endFile("good");
    await expect(valid).resolves.toEqual({
      status: "modified",
      bytes,
      kind: "text",
      path: "good",
      mime: "text/plain",
      size: 5,
      modifiedAt: timestamp,
      revision: "rev-good",
    });
    const retry = client.readFileForDownload("/fixture", "slow", "timeout");
    wire.beginFile("timeout", 2);
    wire.chunk("timeout", encoder.encode("ok"));
    wire.endFile("timeout");
    await expect(retry).resolves.toMatchObject({
      bytes: encoder.encode("ok"),
      size: 2,
      revision: "rev-timeout",
    });
    expect(vi.getTimerCount()).toBe(0);
  });
});

function pluginRequest(wire: LocalWire) {
  const bytes = wire.sent.at(-1);
  if (!(bytes instanceof Uint8Array)) throw new Error("Expected a binary plugin request");
  const decoded = decodePluginFrame(bytes);
  if (decoded?.opcode !== PluginFrameOpcode.Input) throw new Error("Missing plugin input");
  return decoded;
}
function acceptFeed(wire: LocalWire, subscriptionId: string) {
  const { id, message } = wire.request("plugin.rpc.subscribe.request");
  expect(message).toEqual({
    type: "plugin.rpc.subscribe.request",
    pluginId: "preview",
    method: "watch",
    input: { workspaceId: "docs" },
    requestId: id,
  });
  wire.reply("plugin.rpc.subscribe.response", { requestId: id, subscriptionId });
}

describe("plugin data and subscriptions over shared transport", () => {
  it("matches reversed binary replies by ID while streaming events and a JSON request use the same plugin", async () => {
    const { client, wire } = await connect({ pluginSubscriptions: true });
    const feed = client.observePluginRpc("preview", "watch", { workspaceId: "docs" });
    acceptFeed(wire, "images");
    await feed.ready;
    wire.deliver(encodePluginEventFrame("images", new Uint8Array([1, 2])));
    const events: Array<string | Uint8Array> = [];
    const unsubscribe = feed.subscribe({
      snapshot: (value) => {
        events.push(value.subscriptionId);
      },
      update: (message) => {
        events.push(message.type);
      },
      binary: (value) => {
        events.push(value);
      },
    });
    const data = new Uint8Array([99, 10, 20, 30, 99]);
    const first = client.invokePluginRpc("preview", "thumbnail", data.subarray(1, 3));
    const left = pluginRequest(wire);
    const second = client.invokePluginRpc("preview", "thumbnail", data.subarray(2, 4));
    const right = pluginRequest(wire);
    expect(left.requestId).not.toBe(right.requestId);
    expect(left).toEqual({
      opcode: PluginFrameOpcode.Input,
      requestId: left.requestId,
      pluginId: "preview",
      method: "thumbnail",
      payload: new Uint8Array([10, 20]),
    });
    expect(right.payload).toEqual(new Uint8Array([20, 30]));
    const summary = client.invokePluginRpc("preview", "summary", { path: "notes.md" });
    const json = wire.request("plugin.rpc.invoke.request");
    expect(json.message).toEqual({
      type: "plugin.rpc.invoke.request",
      requestId: json.id,
      pluginId: "preview",
      method: "summary",
      input: { path: "notes.md" },
    });
    wire.deliver(encodePluginOutputFrame(right.requestId, new Uint8Array([4])));
    wire.deliver(encodePluginEventFrame("images", new Uint8Array([3])));
    wire.reply("plugin.rpc.invoke.response", { requestId: json.id, output: { pages: 2 } });
    wire.deliver(encodePluginOutputFrame(left.requestId, new Uint8Array([5])));
    await expect(Promise.all([first, second, summary])).resolves.toEqual([
      new Uint8Array([5]),
      new Uint8Array([4]),
      { pages: 2 },
    ]);
    expect(events).toEqual(["images", new Uint8Array([1, 2]), new Uint8Array([3])]);
    unsubscribe();
    const release = feed.release();
    await tick();
    acknowledgeRelease(wire, "images");
    await release;
    wire.deliver(encodePluginEventFrame("images", new Uint8Array([6])));
    expect(events).toHaveLength(3);
  });

  it("upgrades a JSON-only host, restores an event feed with a new id and aborts before any further delivery", async () => {
    const { client, wire, reconnect } = await connect();
    await expect(
      client.invokePluginRpc("preview", "thumbnail", new Uint8Array([1])),
    ).rejects.toThrow("Update the host to use plugin subscriptions and binary plugin RPC");
    await expect(
      client.invokePluginRpc("preview", "thumbnail", { parts: [new Uint8Array([2])] }),
    ).rejects.toThrow("input.parts[0] is a Uint8Array");
    expect(wire.sent).toHaveLength(1);
    wire.drop();
    const upgraded = await reconnect({ pluginSubscriptions: true });
    const stop = new AbortController();
    const feed = client.observePluginRpc(
      "preview",
      "watch",
      { workspaceId: "docs" },
      { signal: stop.signal },
    );
    const received: unknown[] = [];
    feed.subscribe({
      snapshot: (value) => {
        received.push(value.subscriptionId);
      },
      update: (message) => {
        if (message.type === "plugin.rpc.event") received.push(message.payload.event);
      },
      binary: (bytes) => {
        received.push(bytes);
      },
    });
    acceptFeed(upgraded, "before");
    await feed.ready;
    upgraded.reply("plugin.rpc.event", { subscriptionId: "before", event: { status: "started" } });
    upgraded.drop();
    const current = await reconnect({ pluginSubscriptions: true });
    acceptFeed(current, "after");
    await tick();
    current.deliver(encodePluginEventFrame("before", new Uint8Array([7])));
    current.deliver(encodePluginEventFrame("after", new Uint8Array([8])));
    stop.abort();
    await tick();
    current.reply("plugin.rpc.event", { subscriptionId: "after", event: { status: "canceled" } });
    acknowledgeRelease(current, "after");
    await feed.release();
    expect(received).toEqual(["before", { status: "started" }, "after", new Uint8Array([8])]);
    expect(current.messages().map((frame) => frame.type)).toEqual([
      "plugin.rpc.subscribe.request",
      "subscription.release.request",
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a warm catalog atomic when a response omits a changed bundle, then persists the corrected catalog after reconnect", async () => {
    const warm = { id: "tools", clientBundleHash: "version-one", clientBundle: "fixture one" };
    const load = vi.fn(async () => [warm]);
    const replace = vi.fn<PluginClientBundleStore["replace"]>().mockResolvedValue(undefined);
    const { client, wire, reconnect } = await connect(
      { plugins: true },
      { bundles: { load, replace } },
    );
    const broken = expect(client.getPluginCatalog()).rejects.toThrow(
      "Plugin catalog left out the client bundle for tools",
    );
    await tick();
    const original = wire.request("plugin.catalog.get.request");
    const advertised = [{ id: "tools", clientBundleHash: "version-one" }];
    expect(original.message).toEqual({
      type: "plugin.catalog.get.request",
      requestId: original.id,
      cachedClientBundles: advertised,
    });
    wire.reply("plugin.catalog.get.response", {
      requestId: original.id,
      plugins: [
        { id: "temporary", clientBundle: "not accepted", clientBundleHash: "tmp" },
        { id: "tools", clientBundleHash: "version-two" },
      ],
    });
    await broken;
    expect(replace).toHaveBeenCalledTimes(0);
    wire.drop();
    const next = await reconnect();
    const restored = client.getPluginCatalog();
    await tick();
    const retry = next.request("plugin.catalog.get.request");
    expect(retry.message).toEqual({
      type: "plugin.catalog.get.request",
      requestId: retry.id,
      cachedClientBundles: advertised,
    });
    const extra = { id: "recent", clientBundle: "fixture two", clientBundleHash: "second" };
    const ephemeral = { id: "legacy", clientBundle: "one-off" };
    next.reply("plugin.catalog.get.response", {
      requestId: retry.id,
      plugins: [...advertised, extra, ephemeral],
    });
    await expect(restored).resolves.toEqual([warm, extra, ephemeral]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(replace.mock.calls).toEqual([[[warm, extra]]]);
  });
});

const agentPageInfo = { nextCursor: null, prevCursor: null, hasMore: false };
function reportFor(id: string) {
  return {
    id,
    sourceId: "local",
    sourceLabel: "Local",
    account: { label: id },
    fetchedAt: timestamp,
    report: { status: "available", windows: [] },
  };
}

describe("agent discovery and provider continuity", () => {
  it("keeps active directory deltas separate from concurrent archived search and accepts a replacement generation", async () => {
    const { client, wire } = await connect({ directorySync: true, archivedAgentsFilter: true });
    const active = client.fetchAgents({
      requestId: "active",
      scope: "active",
      order: "attention",
      filter: { workspaceId: "docs" },
      page: { limit: 12 },
      sync: { generation: "first", afterSeq: 7 },
      includeBackground: false,
    });
    const archived = client.fetchAgentHistory({
      requestId: "history",
      filter: { archivedOnly: true, excludeSubagents: true },
      search: "build",
      page: { limit: 10, cursor: "older" },
      sort: [{ key: "archived_at", direction: "desc" }],
    });
    expect(wire.messages()).toEqual([
      {
        type: "fetch_agents_request",
        requestId: "active",
        scope: "active",
        order: "attention",
        filter: { workspaceId: "docs" },
        page: { limit: 12 },
        sync: { generation: "first", afterSeq: 7 },
        includeBackground: false,
      },
      {
        type: "fetch_agent_history_request",
        requestId: "history",
        filter: { archivedOnly: true, excludeSubagents: true },
        search: "build",
        page: { limit: 10, cursor: "older" },
        sort: [{ key: "archived_at", direction: "desc" }],
      },
    ]);
    const past = {
      requestId: "history",
      entries: [{ agent: { ...agent("done", "build"), archivedAt: timestamp }, project: null }],
      pageInfo: { ...agentPageInfo, prevCursor: "older" },
    };
    wire.reply("fetch_agent_history_response", past);
    const delta = {
      requestId: "active",
      entries: [{ agent: agent("now", "building"), project: null, syncSeq: 9 }],
      pageInfo: agentPageInfo,
      sync: {
        generation: "first",
        mode: "changes",
        headSeq: 9,
        removals: [{ id: "done", seq: 8 }],
      },
    };
    wire.reply("fetch_agents_response", delta);
    await expect(archived).resolves.toEqual(past);
    const current = await active;
    expect(current).toEqual(delta);
    const observed = client.fetchAgents({
      subscribe: {},
      scope: "active",
      sync: { generation: current.sync?.generation, afterSeq: current.sync?.headSeq },
      requestId: "watch",
    });
    expect(wire.request("fetch_agents_request", 1).message).toEqual({
      type: "fetch_agents_request",
      subscribe: {},
      scope: "active",
      sync: { generation: "first", afterSeq: 9 },
      requestId: "watch",
    });
    const reset = {
      mode: "snapshot",
      generation: "second",
      headSeq: 1,
      reason: "generation_changed",
      removals: [],
    };
    wire.reply("fetch_agents_response", {
      requestId: "watch",
      subscriptionId: "agents",
      pageInfo: agentPageInfo,
      entries: [],
      sync: reset,
    });
    const result = await observed;
    expect(result.sync).toEqual(reset);
    expect(result.entries).toEqual([]);
    const release = result.subscription.release();
    await tick();
    acknowledgeRelease(wire, "agents");
    await release;
  });

  it("matches overlapping resume and import status frames and recovers an import into a fresh workspace after failure", async () => {
    const { client, wire } = await connect();
    const lookup = client.fetchRecentProviderSessions({
      cwd: "/fixture",
      providers: ["codex", "claude"],
      query: "summary",
      since: timestamp,
      limit: 8,
      requestId: "recent",
    });
    const item = {
      providerId: "codex",
      providerLabel: "Codex",
      providerHandleId: "thread-2",
      cwd: "/fixture",
      title: "summary",
      firstPromptPreview: "start",
      lastPromptPreview: "end",
      lastActivityAt: timestamp,
    };
    const discovery = {
      requestId: "recent",
      entries: [item],
      filteredAlreadyImportedCount: 2,
      providerErrors: [{ provider: "claude", message: "not installed" }],
    };
    wire.reply("fetch_recent_provider_sessions_response", discovery);
    const listed = await lookup;
    expect(listed).toEqual(discovery);
    const handle = {
      providerId: listed.entries[0].providerId,
      providerHandleId: listed.entries[0].providerHandleId,
    };
    const imported = expect(
      client.importAgent({ ...handle, workspaceId: "removed" }),
    ).rejects.toThrow("workspace no longer available");
    const resumed = client.resumeAgent(
      { provider: "codex", sessionId: "thread-1" },
      { cwd: "/fixture", model: "small" },
    );
    const resume = wire.request("resume_agent_request");
    const first = wire.request("import_agent_request");
    expect(resume.message).toEqual({
      type: "resume_agent_request",
      handle: { provider: "codex", sessionId: "thread-1" },
      overrides: { cwd: "/fixture", model: "small" },
      requestId: resume.id,
    });
    expect(first.message).toEqual({
      type: "import_agent_request",
      ...handle,
      workspaceId: "removed",
      requestId: first.id,
    });
    wire.reply("status", {
      status: "agent_create_failed",
      requestId: first.id,
      error: "workspace no longer available",
    });
    await imported;
    const retry = client.importAgent({
      ...handle,
      cwd: "/fixture",
      newWorkspace: true,
      labels: { purpose: "review" },
    });
    const second = wire.request("import_agent_request", 1);
    expect(second.message).toEqual({
      type: "import_agent_request",
      ...handle,
      cwd: "/fixture",
      newWorkspace: true,
      labels: { purpose: "review" },
      requestId: second.id,
    });
    wire.reply("status", {
      status: "agent_resumed",
      agentId: "new",
      requestId: second.id,
      agent: agent("new", "imported"),
    });
    wire.reply("status", {
      status: "agent_resumed",
      agentId: "old",
      requestId: resume.id,
      agent: agent("old", "resumed"),
    });
    await expect(retry).resolves.toEqual(agent("new", "imported"));
    await expect(resumed).resolves.toEqual(agent("old", "resumed"));
    const refresh = client.refreshAgent("new", "check-history");
    const refreshed = {
      status: "agent_refreshed",
      agentId: "new",
      requestId: "check-history",
      timelineSize: 7,
      historyDiverged: true,
    };
    wire.reply("status", { ...refreshed, requestId: "previous", historyDiverged: false });
    wire.reply("status", refreshed);
    await expect(refresh).resolves.toEqual(refreshed);
  });

  it("keeps the authoritative agent on a rejected provider switch and forwards guarded edits after the replacement is accepted", async () => {
    const { client, wire } = await connect({ providerSwitching: true });
    await expect(
      client.switchAgentProvider("a", {
        provider: "claude",
        text: "continue",
        activeTurnBehavior: "queue",
      }),
    ).rejects.toThrow("Update the host to view or manage an agent's message queue.");
    expect(wire.messages()).toEqual([]);
    const previous = agent("a", "original");
    const denied = expect(
      client.switchAgentProvider("a", {
        provider: "claude",
        text: "continue",
        messageId: "switch-1",
      }),
    ).rejects.toMatchObject({ name: "AgentProviderSwitchError", message: "busy", agent: previous });
    const first = wire.request("agent.provider.switch.request");
    wire.reply("agent.provider.switch.response", {
      agentId: "a",
      requestId: first.id,
      accepted: false,
      error: "busy",
      agent: previous,
    });
    await denied;
    const retry = client.switchAgentProvider("a", {
      provider: "claude",
      model: "editor",
      modeId: "plan",
      thinkingOptionId: null,
      providerOptions: { verbosity: "low" },
      text: "continue",
      messageId: "switch-2",
    });
    const change = wire.request("agent.provider.switch.request", 1);
    expect(change.message).toEqual({
      type: "agent.provider.switch.request",
      agentId: "a",
      provider: "claude",
      model: "editor",
      modeId: "plan",
      thinkingOptionId: null,
      providerOptions: { verbosity: "low" },
      text: "continue",
      messageId: "switch-2",
      requestId: change.id,
    });
    const replacement = { ...previous, provider: "claude", model: "editor" };
    wire.reply("agent.provider.switch.response", {
      agentId: "a",
      requestId: change.id,
      accepted: true,
      error: null,
      agent: replacement,
    });
    await expect(retry).resolves.toEqual({ agent: replacement });
    const stale = expect(
      client.applyAgentConfig("a", { modelId: "old" }, { expectedProvider: "codex" }),
    ).rejects.toThrow("provider changed");
    const latest = client.setAgentOptions(
      "a",
      { verbosity: "high" },
      { expectedProvider: "claude" },
    );
    const oldEdit = wire.request("agent.config.apply.request");
    const newEdit = wire.request("agent.config.apply.request", 1);
    expect(oldEdit.message).toMatchObject({
      agentId: "a",
      expectedProvider: "codex",
      config: { modelId: "old" },
    });
    expect(newEdit.message).toMatchObject({
      agentId: "a",
      expectedProvider: "claude",
      config: { options: { verbosity: "high" } },
    });
    const notice = { type: "warning", message: "takes effect on the next prompt" };
    wire.reply("agent.config.apply.response", {
      requestId: newEdit.id,
      agentId: "a",
      accepted: true,
      error: null,
      notice,
    });
    wire.reply("agent.config.apply.response", {
      requestId: oldEdit.id,
      agentId: "a",
      accepted: false,
      error: "provider changed",
    });
    await stale;
    await expect(latest).resolves.toEqual(notice);
  });

  it("keeps route progress scoped to each candidate list and rejects one failed route without losing its peer", async () => {
    const { client, wire } = await connect();
    const candidates = [
      {
        agentId: "a",
        projectName: "docs",
        workspaceName: "main",
        title: "Index",
        cwd: "/fixture",
        recentContext: ["draft"],
      },
    ];
    const progress = vi.fn();
    const other = vi.fn();
    const left = client.routeQuickInput(
      { query: "continue index", candidates, selection: { provider: "codex", model: "small" } },
      { requestId: "left", onProgress: progress },
    );
    const right = expect(
      client.routeQuickInput(
        { query: "new review", candidates },
        { requestId: "right", onProgress: other },
      ),
    ).rejects.toMatchObject({ message: "busy", errorCode: "unavailable", errorProvider: "codex" });
    const thinking = {
      requestId: "left",
      stage: "thinking",
      candidateCount: 1,
      provider: "codex",
      model: "small",
    };
    const fallback = { ...thinking, requestId: "right", stage: "fallback" };
    wire.reply("quick_input.route.progress", thinking);
    wire.reply("quick_input.route.progress", fallback);
    wire.reply("quick_input.route.response", {
      requestId: "right",
      agentIds: [],
      action: "none",
      confidence: "low",
      reason: "none",
      explanation: null,
      error: "busy",
      errorCode: "unavailable",
      errorProvider: "codex",
    });
    await right;
    wire.reply("quick_input.route.progress", fallback);
    const validating = { ...thinking, stage: "validating" };
    wire.reply("quick_input.route.progress", validating);
    const selected = {
      requestId: "left",
      agentIds: ["a"],
      action: "existing",
      confidence: "high",
      reason: "title",
      explanation: "Index",
      error: null,
    };
    wire.reply("quick_input.route.response", selected);
    await expect(left).resolves.toEqual(selected);
    expect(progress.mock.calls).toEqual([[thinking], [validating]]);
    expect(other.mock.calls).toEqual([[fallback]]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("account reports with mixed host versions", () => {
  it("normalizes legacy unavailable and error rows, then switches to incremental results on an upgraded connection", async () => {
    const { client, wire, reconnect } = await connect({ providerUsageList: true });
    await expect(client.listUsageReports({ requestId: "agent", agentId: "a" })).resolves.toEqual({
      requestId: "agent",
      reports: [],
    });
    await expect(client.listUsageReports({ agentId: "a", reportIds: ["local"] })).rejects.toThrow(
      "agentId and reportIds cannot be combined",
    );
    expect(wire.messages()).toEqual([]);
    const usage = client.listUsageReports({
      requestId: "legacy",
      reportIds: ["local", "offline", "missing"],
      forceRefresh: true,
    });
    expect(wire.messages()).toEqual([{ type: "provider.usage.list.request", requestId: "legacy" }]);
    const windows = [{ id: "week", label: "Week", usedPct: 35, remainingPct: 65 }];
    const balances = [{ id: "remaining", label: "Remaining", unit: "requests", remaining: 7 }];
    const earlier = "2026-12-18T09:00:00.000Z";
    wire.reply("provider.usage.list.response", {
      requestId: "legacy",
      fetchedAt: timestamp,
      providers: [
        {
          providerId: "local",
          displayName: "Local",
          status: "available",
          planLabel: "Trial",
          windows,
          balances,
          fetchedAt: earlier,
        },
        {
          providerId: "unused",
          displayName: "Unused",
          status: "available",
          planLabel: null,
          windows: [],
        },
        {
          providerId: "offline",
          displayName: "Unavailable",
          status: "error",
          planLabel: null,
          error: "try later",
          windows: [],
        },
        {
          providerId: "missing",
          displayName: "Missing",
          status: "unavailable",
          planLabel: null,
          error: "no allowance",
          windows: [],
        },
      ],
    });
    await expect(usage).resolves.toEqual({
      requestId: "legacy",
      reports: [
        {
          id: "local",
          sourceId: "local",
          sourceLabel: "Local",
          account: {},
          fetchedAt: earlier,
          report: { status: "available", windows, balances, planLabel: "Trial" },
        },
        {
          id: "offline",
          sourceId: "offline",
          sourceLabel: "Unavailable",
          account: {},
          fetchedAt: timestamp,
          report: { status: "error", error: "try later" },
        },
        {
          id: "missing",
          sourceId: "missing",
          sourceLabel: "Missing",
          account: {},
          fetchedAt: timestamp,
          report: { status: "unavailable", problem: { kind: "no_quota", detail: "no allowance" } },
        },
      ],
    });
    wire.drop();
    const next = await reconnect({ usageSources: true });
    const first = vi.fn();
    const second = vi.fn();
    const abandoned = expect(
      client.listUsageReports({ requestId: "first", agentId: "a" }, first),
    ).rejects.toThrow("source paused");
    const current = client.listUsageReports(
      { requestId: "second", reportIds: ["two", "three"] },
      second,
    );
    next.reply("usage.list_reports.update", { requestId: "first", report: reportFor("one") });
    next.reply("usage.list_reports.update", { requestId: "second", report: reportFor("two") });
    next.reply("usage.list_reports.response", { requestId: "first", error: "source paused" });
    next.reply("usage.list_reports.update", { requestId: "first", report: reportFor("expired") });
    next.reply("usage.list_reports.update", { requestId: "second", report: reportFor("three") });
    next.reply("usage.list_reports.response", { requestId: "second", error: null });
    await abandoned;
    await expect(current).resolves.toEqual({
      requestId: "second",
      reports: [reportFor("two"), reportFor("three")],
    });
    expect(first.mock.calls).toEqual([[reportFor("one")]]);
    expect(second.mock.calls).toEqual([[reportFor("two")], [reportFor("three")]]);
  });
});

function queued(id: string, seq: number) {
  return {
    id,
    seq,
    enqueuedAt: timestamp,
    text: `message ${seq}`,
    sender: { kind: "user" },
    held: false,
    state: "queued",
  };
}

describe("queued turns and partial archive operations", () => {
  it("restores queue changes at the last live cursor with two consumers, ignoring retired updates until the last release", async () => {
    const { client, wire, reconnect } = await connect({ agentMessageQueue: true });
    const queue = client.agentQueue("a");
    const changes = vi.fn();
    const first = queue.subscribe(changes);
    const last = client.agentQueue("a").subscribe(() => {});
    await tick();
    expect(wire.messages()).toHaveLength(1);
    const initial = wire.request("agent.queue.sync.request");
    expect(initial.message).toEqual({
      type: "agent.queue.sync.request",
      requestId: initial.id,
      args: { agentId: "a" },
      subscribe: {},
    });
    const a = queued("one", 1);
    const b = queued("two", 2);
    wire.reply("agent.queue.sync.response", {
      requestId: initial.id,
      subscriptionId: "first",
      sync: { mode: "snapshot", epoch: "E", headSeq: 1, reason: "no_cursor" },
      snapshot: { items: [{ seq: 1, value: a }], meta: { held: false } },
      error: null,
    });
    await tick();
    wire.reply("agent.queue.update", {
      subscriptionId: "first",
      epoch: "E",
      prevSeq: 1,
      seq: 2,
      event: { upserts: [{ seq: 2, value: b }], removals: [], meta: { held: true } },
    });
    expect(queue.getSnapshot()).toMatchObject({
      status: "ready",
      data: { items: [a, b], meta: { held: true } },
    });
    first();
    changes.mockClear();
    wire.drop();
    expect(queue.getSnapshot()).toMatchObject({
      status: "stale",
      data: { items: [a, b], meta: { held: true } },
    });
    const next = await reconnect();
    const resume = next.request("agent.queue.sync.request");
    expect(resume.message).toEqual({
      type: "agent.queue.sync.request",
      requestId: resume.id,
      args: { agentId: "a" },
      subscribe: {},
      sync: { epoch: "E", afterSeq: 2 },
    });
    next.reply("agent.queue.sync.response", {
      requestId: resume.id,
      subscriptionId: "second",
      sync: { mode: "changes", epoch: "E", headSeq: 3 },
      delta: { removals: [{ id: "one", seq: 3 }], upserts: [], meta: { held: false } },
      error: null,
    });
    await tick();
    next.reply("agent.queue.update", {
      subscriptionId: "first",
      epoch: "E",
      prevSeq: 3,
      seq: 4,
      event: { removals: [{ id: "two", seq: 4 }], upserts: [] },
    });
    expect(queue.getSnapshot()).toMatchObject({
      status: "ready",
      data: { items: [b], meta: { held: false } },
    });
    const dispatching = { ...b, state: "dispatching" };
    next.reply("agent.queue.update", {
      subscriptionId: "second",
      epoch: "E",
      prevSeq: 3,
      seq: 4,
      event: { removals: [], upserts: [{ seq: 4, value: dispatching }] },
    });
    expect(queue.getSnapshot().data?.items).toEqual([dispatching]);
    expect(changes).toHaveBeenCalledTimes(0);
    last();
    await tick();
    acknowledgeRelease(next, "second");
    await tick();
    expect(next.messages().map((message) => message.type)).toEqual([
      "agent.queue.sync.request",
      "subscription.release.request",
    ]);
  });

  it("keeps a queued provider switch distinct from a completed one when a promotion races a withdrawal", async () => {
    const { client, wire } = await connect({ agentMessageQueue: true, providerSwitching: true });
    const switching = client.switchAgentProvider("agent", {
      provider: "claude",
      text: "continue",
      messageId: "switch",
      activeTurnBehavior: "queue",
    });
    const requested = wire.request("agent.provider.switch.request");
    expect(requested.message).toMatchObject({
      messageId: "switch",
      activeTurnBehavior: "queue",
      provider: "claude",
    });
    wire.reply("agent.provider.switch.response", {
      requestId: requested.id,
      agentId: "agent",
      accepted: true,
      deliveryStatus: "queued",
      messageId: "switch",
      error: null,
    });
    await expect(switching).resolves.toEqual({ deliveryStatus: "queued" });
    const promote = client.promoteAgentQueueItem("agent", "switch", "interrupt", {
      requestId: "promote",
    });
    const withdraw = client.withdrawAgentQueueItem("agent", "switch", { requestId: "withdraw" });
    const base = { agentId: "agent", messageId: "switch", error: null };
    wire.reply("agent.queue.withdraw.response", {
      ...base,
      requestId: "withdraw",
      withdrawn: false,
      reason: "already_dispatching",
    });
    wire.reply("agent.queue.promote.response", {
      ...base,
      requestId: "promote",
      promoted: true,
      dispatchedIds: ["switch", "follow-up"],
    });
    await expect(promote).resolves.toEqual({
      promoted: true,
      dispatchedIds: ["switch", "follow-up"],
    });
    await expect(withdraw).resolves.toEqual({ withdrawn: false, reason: "already_dispatching" });
    const invalid = expect(
      client.withdrawAgentQueueItem("agent", "follow-up", { requestId: "invalid" }),
    ).rejects.toThrow("Missing withdrawn queue item.");
    wire.reply("agent.queue.withdraw.response", {
      ...base,
      messageId: "follow-up",
      requestId: "invalid",
      withdrawn: true,
    });
    await invalid;
    const denied = expect(
      client.promoteAgentQueueItem("agent", "follow-up", "steer", { requestId: "retry" }),
    ).rejects.toThrow("Missing queue promote failure reason.");
    wire.reply("agent.queue.promote.response", {
      ...base,
      messageId: "follow-up",
      requestId: "retry",
      promoted: false,
    });
    await denied;
    expect(client.isConnected).toBe(true);
  });

  it("retries only the failed members of a mixed close batch and unarchives a confirmed member independently", async () => {
    const { client, wire } = await connect({ unarchiveAgent: true });
    const batch = client.closeItems(
      { agentIds: ["a", "busy"], terminalIds: ["shell", "editor"] },
      "bulk",
    );
    const partial = {
      requestId: "bulk",
      agents: [{ agentId: "a", archivedAt: timestamp }],
      failedAgents: [{ agentId: "busy", error: "uncommitted work" }],
      terminals: [
        { terminalId: "shell", success: true },
        { terminalId: "editor", success: false },
      ],
    };
    wire.reply("close_items_response", partial);
    const closed = await batch;
    expect(closed).toEqual(partial);
    const retry = client.closeItems(
      {
        agentIds: closed.failedAgents?.map((entry) => entry.agentId),
        terminalIds: closed.terminals
          .filter((entry) => !entry.success)
          .map((entry) => entry.terminalId),
      },
      "retry",
      { timeout: 50 },
    );
    const undo = client.unarchiveAgent(closed.agents[0].agentId, { requestId: "undo" });
    expect(wire.messages().slice(1)).toEqual([
      {
        type: "close_items_request",
        agentIds: ["busy"],
        terminalIds: ["editor"],
        requestId: "retry",
      },
      { type: "agent.unarchive.request", agentId: "a", requestId: "undo" },
    ]);
    wire.reply("agent.unarchive.response", { agentId: "a", requestId: "undo", error: null });
    await undo;
    const done = {
      requestId: "retry",
      agents: [{ agentId: "busy", archivedAt: timestamp }],
      terminals: [{ terminalId: "editor", success: true }],
    };
    wire.reply("close_items_response", done);
    await expect(retry).resolves.toEqual(done);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves parent scope and a skipped child while reading a nested subagent page during archival", async () => {
    const { client, wire } = await connect({
      providerSubagentArchive: true,
      projectedSubagentTimeline: true,
    });
    const lookup = client.listProviderSubagents("parent", {
      includeArchived: true,
      requestId: "tree",
    });
    const base = {
      parentAgentId: "parent",
      parentSubagentId: "branch",
      provider: "codex",
      title: "Task",
      description: null,
      status: "completed",
      createdAt: timestamp,
      updatedAt: timestamp,
      toolCallId: null,
    };
    const tree = {
      requestId: "tree",
      parentAgentId: "parent",
      subagents: [
        { ...base, id: "a" },
        { ...base, id: "b" },
      ],
      error: null,
    };
    wire.reply("agent.provider_subagents.list.response", tree);
    const result = await lookup;
    expect(result).toEqual(tree);
    const archive = client.archiveProviderSubagents("parent", {
      parentSubagentId: "branch",
      subagentIds: result.subagents.map((value) => value.id),
      requestId: "archive",
    });
    const cursor = { epoch: "child", seq: 8 };
    const reading = client.fetchProviderSubagentTimeline("parent", "b", {
      direction: "before",
      cursor,
      limit: 2,
      requestId: "child-page",
    });
    expect(wire.messages().slice(1)).toEqual([
      {
        type: "agent.provider_subagents.archive.request",
        parentAgentId: "parent",
        parentSubagentId: "branch",
        subagentIds: ["a", "b"],
        requestId: "archive",
      },
      {
        type: "agent.provider_subagents.timeline.get.request",
        parentAgentId: "parent",
        subagentId: "b",
        requestId: "child-page",
        direction: "before",
        cursor,
        limit: 2,
      },
    ]);
    const body = {
      requestId: "child-page",
      parentAgentId: "parent",
      subagentId: "b",
      provider: "codex",
      direction: "before",
      epoch: "child",
      projection: "projected",
      reset: false,
      staleCursor: false,
      gap: false,
      window: { minSeq: 1, maxSeq: 8, nextSeq: 9 },
      hasOlder: true,
      hasNewer: true,
      rows: [{ seq: 7, timestamp, item: { type: "assistant_message", text: "still here" } }],
      error: null,
    };
    const archived = {
      requestId: "archive",
      parentAgentId: "parent",
      archived: [{ subagentId: "a", archivedAt: timestamp }],
      skippedIds: ["b"],
      error: null,
    };
    wire.reply("agent.provider_subagents.timeline.get.response", body);
    wire.reply("agent.provider_subagents.archive.response", archived);
    await expect(reading).resolves.toEqual(body);
    await expect(archive).resolves.toEqual(archived);
  });
});
