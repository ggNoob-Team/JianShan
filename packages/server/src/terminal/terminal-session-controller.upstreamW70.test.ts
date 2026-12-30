import pino from "pino";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  decodeTerminalStreamFrame,
  encodeTerminalResizePayload,
  TerminalStreamOpcode,
} from "@getpaseo/protocol/binary-frames/index";

import { SessionDelivery } from "../server/session/owned-subscriptions/index.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../server/messages.js";
import { TerminalSessionController } from "./terminal-session-controller.js";
import type { TerminalManager, TerminalsChangedListener } from "./terminal-manager.js";
import type {
  ClientMessage,
  ServerMessage,
  TerminalSession,
  TerminalExitInfo,
} from "./terminal.js";
import type { TerminalReplayMetadata, TerminalReplaySink } from "./terminal-replay.js";
import { MAX_CLIENT_BUFFERED_BYTES, MAX_TERMINAL_OUTPUT_FRAME_BYTES } from "./terminal-restore.js";
import { TerminalWorkerIncompatibleError } from "./terminal-worker-pool.js";
import { TerminalRenameUnsupportedError } from "./terminal-rename-error.js";

describe("TerminalSessionController upstream lifecycle", () => {
  it("rejects a list request when the terminal manager is absent", async () => {
    const messages: SessionOutboundMessage[] = [];
    const controller = new TerminalSessionController({
      terminalManager: null,
      emit: (message) => {
        messages.push(message);
      },
      hasBinaryChannel: () => false,
      isPathWithinRoot: (root, candidate) => root === candidate || candidate.startsWith(`${root}/`),
      sessionLogger: pino({ level: "silent" }),
    });
    const delivery = new SessionDelivery(
      () => {},
      () => {},
    );
    const source = {};
    delivery.attach(source, true);

    await expect(
      controller.dispatch(
        {
          type: "list_terminals_request",
          requestId: "missing-worker",
          cwd: "/workspace",
        },
        delivery,
      ),
    ).rejects.toThrow("Terminal manager not available");
    expect(messages).toEqual([]);
    await delivery.close();
  });

  it("starts and stops cleanly without a manager or subscriptions", async () => {
    const controller = new TerminalSessionController({
      terminalManager: null,
      emit: () => {},
      hasBinaryChannel: () => false,
      isPathWithinRoot: () => false,
      sessionLogger: pino({ level: "silent" }),
    });

    controller.start();
    expect(controller.getMetrics()).toEqual({
      directorySubscriptionCount: 0,
      streamSubscriptionCount: 0,
    });
    controller.dispose();
    expect(controller.getMetrics()).toEqual({
      directorySubscriptionCount: 0,
      streamSubscriptionCount: 0,
    });
  });
});

const cwd = "/workspace";
const workspaceId = "workspace-1";
const terminalId = "term";
const info = {
  id: terminalId,
  name: "shell",
  workspaceId,
  activity: null,
  createdAt: null,
  isScript: false,
};
const metadata: TerminalReplayMetadata = {
  rows: 24,
  cols: 80,
  retainedHistoryLines: 17,
  revision: 4,
  replayPreamble: "\x1b[?2004h",
};
const opcode = TerminalStreamOpcode;

function sendReplay(sink: TerminalReplaySink) {
  sink({ type: "begin", metadata });
  sink({ type: "data", data: Buffer.from("re") });
  sink({ type: "data", data: Buffer.from("played") });
  sink({ type: "end" });
  return metadata;
}

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

function harness(
  options: { modern?: boolean; chunked?: boolean; binary?: boolean; buffered?: number | null } = {},
) {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const sent: ClientMessage[] = [];
  let size = { rows: 24, cols: 80 };
  let title: string | undefined;
  const outputs = new Set<(message: ServerMessage) => void>();
  const exits = new Set<(exit: TerminalExitInfo) => void>();
  const changed = new Set<TerminalsChangedListener>();
  const metadataListeners = new Set<() => void>();
  const terminal: TerminalSession = {
    id: terminalId,
    name: "shell",
    cwd,
    workspaceId,
    send(message) {
      sent.push(message);
      if (message.type === "resize") size = { rows: message.rows, cols: message.cols };
    },
    subscribe(listener) {
      outputs.add(listener);
      return () => {
        outputs.delete(listener);
      };
    },
    onExit(listener) {
      exits.add(listener);
      return () => {
        exits.delete(listener);
      };
    },
    onCommandFinished: () => () => {},
    onTitleChange: () => () => {},
    onActivityChange: () => () => {},
    getSize: () => size,
    hasOutput: () => true,
    getReplayPreamble: () => "",
    getTitle: () => title,
    getActivity: () => null,
    setActivity: () => {},
    clearActivityAttention: () => false,
    getExitInfo: () => null,
    kill: () => {},
    killAndWait: async () => {},
  };
  const sessions: TerminalSession[] = [terminal];
  const within = (root: string, path: string) => path === root || path.startsWith(`${root}/`);
  const manager = {
    getUnavailableError: vi.fn<NonNullable<TerminalManager["getUnavailableError"]>>(() => null),
    getTerminals: vi.fn<TerminalManager["getTerminals"]>(async (root, filter) =>
      sessions.filter(
        (t) =>
          within(root, t.cwd) && (!filter?.workspaceId || t.workspaceId === filter.workspaceId),
      ),
    ),
    createTerminal: vi.fn<TerminalManager["createTerminal"]>().mockResolvedValue(terminal),
    registerCwdEnv: () => {},
    validateTerminalActivityToken: () => "unknown",
    getTerminal: (id) => sessions.find((t) => t.id === id),
    replayTerminal: vi.fn<TerminalManager["replayTerminal"]>(async (_id, _options, sink) =>
      sendReplay(sink),
    ),
    setTerminalTitle: vi.fn<TerminalManager["setTerminalTitle"]>(async (id, value) => {
      if (id !== terminalId) return false;
      title = value;
      return true;
    }),
    setTerminalActivity: async () => true,
    clearTerminalAttention: async () => false,
    killTerminal: vi.fn<TerminalManager["killTerminal"]>(),
    killTerminalAndWait: vi
      .fn<TerminalManager["killTerminalAndWait"]>()
      .mockResolvedValue(undefined),
    captureTerminal: vi
      .fn<TerminalManager["captureTerminal"]>()
      .mockResolvedValue({ lines: ["line two", "line three"], totalLines: 9 }),
    listDirectories: () => [...new Set(sessions.map((t) => t.cwd))],
    killAll: () => {},
    subscribeTerminalsChanged(listener) {
      changed.add(listener);
      return () => {
        changed.delete(listener);
      };
    },
    subscribeTerminalActivity: () => () => {},
    subscribeTerminalWorkspaceContributionChanged: () => () => {},
  } satisfies TerminalManager;
  const messages: SessionOutboundMessage[] = [];
  const binary: { source: object; bytes: Uint8Array }[] = [];
  const order: string[] = [];
  const delivery = new SessionDelivery(
    (_source, message) => {
      messages.push(message);
      order.push(message.type);
    },
    (source, bytes) => {
      binary.push({ source, bytes });
      order.push("binary");
    },
  );
  const source = { viewer: "primary" };
  delivery.attach(source, options.modern ?? true);
  const controller = new TerminalSessionController({
    terminalManager: manager,
    emit(message) {
      if (!delivery.reply(message)) {
        messages.push(message);
        order.push(message.type);
      }
    },
    hasBinaryChannel: () => options.binary ?? true,
    supportsChunkedReplay: () => options.chunked ?? false,
    getClientBufferedAmount: () => (options.buffered === undefined ? 0 : options.buffered),
    isPathWithinRoot: within,
    listTerminalWorkspaceRefs: async () => [
      { cwd, workspaceId },
      { cwd: "/workspace/nested", workspaceId: "nested" },
    ],
    subscribeTerminalMetadata(listener) {
      metadataListeners.add(listener);
      return () => {
        metadataListeners.delete(listener);
      };
    },
    sessionLogger: pino({ level: "silent" }),
  });
  onTestFinished(async () => {
    controller.dispose();
    vi.useRealTimers();
    await delivery.close();
  });
  function request(message: SessionInboundMessage, viewer: object = source) {
    return delivery.request(viewer, message, async () => {
      await controller.dispatch(message, delivery);
    });
  }
  function release(subscriptionId: string, viewer: object = source) {
    return delivery.request(
      viewer,
      { type: "subscription.release.request", subscriptionId, requestId: "release" },
      () => delivery.release(subscriptionId),
    );
  }
  function frames(viewer: object = source) {
    return binary
      .filter((entry) => entry.source === viewer)
      .map(({ bytes }) => {
        const frame = decodeTerminalStreamFrame(bytes);
        if (!frame) throw new Error("Invalid terminal stream frame");
        return {
          slot: frame.slot,
          opcode: frame.opcode,
          text: Buffer.from(frame.payload).toString("utf8"),
        };
      });
  }
  function publish(message: ServerMessage) {
    for (const listener of outputs) listener(message);
  }
  function exit() {
    for (const listener of exits) listener({ exitCode: 0, signal: null, lastOutputLines: [] });
  }
  function notify(path: string) {
    for (const listener of changed)
      listener({
        cwd: path,
        terminals: [
          { id: terminal.id, name: terminal.name, cwd: terminal.cwd, workspaceId, activity: null },
        ],
      });
  }
  return {
    controller,
    delivery,
    manager,
    terminal,
    sessions,
    source,
    request,
    release,
    frames,
    publish,
    exit,
    notify,
    messages,
    binary,
    order,
    sent,
    listeners: () => ({
      output: outputs.size,
      exit: exits.size,
      directory: changed.size,
      metadata: metadataListeners.size,
    }),
  };
}

const noListeners = { output: 0, exit: 0, directory: 0, metadata: 0 };
const noSubscriptions = { streamSubscriptionCount: 0, directorySubscriptionCount: 0 };
const live = {
  type: "subscribe_terminal_request",
  terminalId,
  requestId: "live",
  restore: { mode: "live" },
} satisfies SessionInboundMessage;
const restore = {
  type: "subscribe_terminal_request",
  terminalId,
  requestId: "restore",
  restore: { mode: "visible-snapshot" },
} satisfies SessionInboundMessage;

function streamId(f: ReturnType<typeof harness>, viewer: object = f.source) {
  const ids = f.delivery.subscriptionIds(viewer, "terminal-output");
  expect(ids).toHaveLength(1);
  return ids[0];
}

describe("TerminalSessionController manager-backed behavior", () => {
  it("refreshes the directory after a real change and sends input and owner-authorized resizes", async () => {
    const f = harness({ modern: false, binary: false });
    f.controller.start();
    await f.request({ type: "subscribe_terminals_request", cwd, requestId: "dir-1" });
    expect(f.messages).toEqual([
      { type: "terminals_changed", payload: { cwd, requestId: "dir-1", terminals: [info] } },
    ]);
    expect(f.listeners()).toEqual({ ...noListeners, directory: 1, metadata: 1 });
    expect(await f.controller.hasDirectorySubscription({ cwd: "/workspace/sub" }, f.source)).toBe(
      true,
    );
    expect(
      await f.controller.hasDirectorySubscription({ cwd: "/workspace/nested/sub" }, f.source),
    ).toBe(false);
    const sub = { ...f.terminal, id: "sub", cwd: "/workspace/sub" };
    f.sessions.push(sub, {
      ...sub,
      id: "other",
      cwd: "/workspace/nested/sub",
      workspaceId: "nested",
    });
    f.notify("/unrelated");
    f.notify(sub.cwd);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.messages.slice(1)).toEqual([
      { type: "terminals_changed", payload: { cwd, terminals: [info, { ...info, id: "sub" }] } },
    ]);
    await f.request({
      type: "terminal_input",
      terminalId,
      message: { type: "input", data: "x\r" },
    });
    const resize = { type: "resize", rows: 34, cols: 107 } satisfies ClientMessage;
    await f.request({
      type: "terminal_input",
      terminalId,
      message: { ...resize, intent: "claim" },
    });
    expect(f.terminal.getSize()).toEqual({ rows: 34, cols: 107 });
    await f.request({
      type: "terminal_input",
      terminalId,
      message: { ...resize, intent: "update" },
    });
    await f.request(
      { type: "terminal_input", terminalId, message: { ...resize, rows: 70, intent: "update" } },
      {},
    );
    expect(f.sent).toEqual([{ type: "input", data: "x\r" }, resize]);
    await f.request({
      type: "terminal_input",
      terminalId,
      message: { ...resize, rows: 39, intent: "update" },
    });
    expect(f.sent).toEqual([{ type: "input", data: "x\r" }, resize, { ...resize, rows: 39 }]);
    expect(f.terminal.getSize()).toEqual({ rows: 39, cols: 107 });
    await f.request({ type: "unsubscribe_terminals_request", cwd });
    expect(f.controller.getMetrics()).toEqual(noSubscriptions);
    expect(f.listeners()).toEqual(noListeners);
    expect(f.delivery.registrationCount).toBe(0);
    f.notify(cwd);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.messages).toHaveLength(2);
  });

  it("assembles legacy replay bytes and applies only post-capture output after the saved modes", async () => {
    const f = harness();
    await f.request(restore);
    const subscriptionId = streamId(f);
    expect(f.messages).toEqual([
      {
        type: "subscribe_terminal_response",
        payload: { terminalId, slot: 0, subscriptionId, requestId: "restore", error: null },
      },
    ]);
    expect(f.manager.replayTerminal).not.toHaveBeenCalled();
    f.publish({ type: "output", revision: 4, data: "included in snapshot" });
    f.publish({ type: "output", revision: 5, data: "new" });
    f.publish({ type: "snapshotReady" });
    f.publish({ type: "output", data: "+unversioned" });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.manager.replayTerminal).toHaveBeenCalledExactlyOnceWith(
      terminalId,
      { scrollbackLines: 200 },
      expect.any(Function),
    );
    expect(f.frames()).toEqual([{ slot: 0, opcode: opcode.Restore, text: "replayed" }]);
    await vi.advanceTimersByTimeAsync(5);
    expect(f.frames()).toEqual([
      { slot: 0, opcode: opcode.Restore, text: "replayed" },
      { slot: 0, opcode: opcode.Output, text: metadata.replayPreamble + "new+unversioned" },
    ]);
    expect(f.order).toEqual(["subscribe_terminal_response", "binary", "binary"]);
    await f.release(subscriptionId);
    expect(f.delivery.registrationCount).toBe(0);
    expect(f.listeners()).toEqual(noListeners);
  });

  it("reports missing terminals without registering, then unsubscribes an actual live stream and drops queued and late output", async () => {
    const f = harness({ modern: false });
    await f.request({ ...live, terminalId: "missing", requestId: "missing-1" });
    await f.request({ type: "unsubscribe_terminal_request", terminalId: "missing" });
    expect(f.messages).toEqual([
      {
        type: "subscribe_terminal_response",
        payload: { terminalId: "missing", error: "Terminal not found", requestId: "missing-1" },
      },
    ]);
    expect(f.delivery.registrationCount).toBe(0);
    expect(f.controller.getMetrics()).toEqual(noSubscriptions);
    await f.request({ ...live, restore: { mode: "live", size: { rows: 33, cols: 99 } } });
    expect(f.messages[1]).toEqual({
      type: "subscribe_terminal_response",
      payload: { terminalId, slot: 0, error: null, requestId: "live" },
    });
    expect(f.sent).toEqual([{ type: "resize", rows: 33, cols: 99 }]);
    expect(f.listeners()).toEqual({ ...noListeners, output: 1, exit: 1 });
    expect(f.controller.getMetrics().streamSubscriptionCount).toBe(1);
    f.publish({ type: "snapshotReady" });
    await vi.advanceTimersByTimeAsync(0);
    f.publish({ type: "output", data: "delivered" });
    f.publish({ type: "output", data: "queued" });
    expect(f.frames()).toEqual([{ slot: 0, opcode: opcode.Output, text: "delivered" }]);
    await f.request({ type: "unsubscribe_terminal_request", terminalId });
    expect(f.controller.getMetrics()).toEqual(noSubscriptions);
    expect(f.delivery.registrationCount).toBe(0);
    expect(f.listeners()).toEqual(noListeners);
    f.publish({ type: "output", data: "late" });
    f.exit();
    await vi.advanceTimersByTimeAsync(10);
    expect(f.frames()).toEqual([{ slot: 0, opcode: opcode.Output, text: "delivered" }]);
    expect(f.messages).toHaveLength(2);
    expect(f.manager.replayTerminal).not.toHaveBeenCalled();
  });

  it("releases the attempted registration if the source has no binary channel", async () => {
    const f = harness({ binary: false });
    await f.request(live);
    expect(f.messages).toEqual([
      {
        type: "subscribe_terminal_response",
        payload: { terminalId, requestId: "live", error: "No terminal stream slots available" },
      },
    ]);
    expect(f.controller.getMetrics()).toEqual(noSubscriptions);
    expect(f.delivery.registrationCount).toBe(0);
    expect(f.listeners()).toEqual(noListeners);
  });
});

describe("stream ownership, recovery and completion", () => {
  it("keeps binary input, resize, output and release scoped to their source and slot", async () => {
    const f = harness();
    const peer = { viewer: "peer" };
    f.delivery.attach(peer, true);
    await f.request(live);
    await f.request({ ...live, requestId: "peer" }, peer);
    const first = streamId(f);
    const second = streamId(f, peer);
    expect(f.messages).toEqual([
      {
        type: "subscribe_terminal_response",
        payload: { terminalId, slot: 0, subscriptionId: first, requestId: "live", error: null },
      },
      {
        type: "subscribe_terminal_response",
        payload: { terminalId, slot: 1, subscriptionId: second, requestId: "peer", error: null },
      },
    ]);
    f.publish({ type: "snapshotReady" });
    await vi.advanceTimersByTimeAsync(0);
    const input = {
      slot: 0,
      opcode: opcode.Input,
      payload: Buffer.from("界\r"),
    } satisfies import("@getpaseo/protocol/binary-frames/index").TerminalStreamFrame;
    f.controller.handleBinaryFrame(input, peer);
    f.controller.handleBinaryFrame({ ...input, payload: Buffer.alloc(0) }, f.source);
    f.controller.handleBinaryFrame(
      { slot: 0, opcode: opcode.Resize, payload: Buffer.from("bad") },
      f.source,
    );
    expect(f.sent).toEqual([]);
    f.controller.handleBinaryFrame(input, f.source);
    f.controller.handleBinaryFrame(
      {
        slot: 1,
        opcode: opcode.Resize,
        payload: encodeTerminalResizePayload({ rows: 42, cols: 117, intent: "claim" }),
      },
      peer,
    );
    expect(f.sent).toEqual([
      { type: "input", data: "界\r" },
      { type: "resize", rows: 42, cols: 117 },
    ]);
    expect(f.terminal.getSize()).toEqual({ rows: 42, cols: 117 });
    await f.release(first, peer);
    expect(f.controller.getMetrics().streamSubscriptionCount).toBe(2);
    f.publish({ type: "output", data: "both" });
    expect(f.frames()).toEqual([{ slot: 0, opcode: opcode.Output, text: "both" }]);
    expect(f.frames(peer)).toEqual([{ slot: 1, opcode: opcode.Output, text: "both" }]);
    expect(f.delivery.permitsBinary(f.source, f.binary[0].bytes)).toBe(true);
    expect(f.delivery.permitsBinary(peer, f.binary[0].bytes)).toBe(false);
    await f.release(first);
    expect(f.delivery.permitsBinary(f.source, f.binary[0].bytes)).toBe(false);
    f.controller.handleBinaryFrame(input, f.source);
    expect(f.sent).toHaveLength(2);
    f.publish({ type: "output", data: "only-peer" });
    await vi.advanceTimersByTimeAsync(5);
    expect(f.frames()).toEqual([{ slot: 0, opcode: opcode.Output, text: "both" }]);
    expect(f.frames(peer)).toEqual([
      { slot: 1, opcode: opcode.Output, text: "both" },
      { slot: 1, opcode: opcode.Output, text: "only-peer" },
    ]);
    await f.delivery.detach(peer);
    expect(f.delivery.registrationCount).toBe(0);
    expect(f.listeners()).toEqual(noListeners);
  });

  it("finishes chunked replay before flushing final output and emitting exactly one owned exit", async () => {
    const f = harness({ chunked: true });
    const capture = gate();
    f.manager.replayTerminal.mockImplementationOnce(async (_id, _options, sink) => {
      await capture.wait;
      return sendReplay(sink);
    });
    await f.request({ ...restore, restore: { mode: "full-snapshot", scrollbackLines: 1200 } });
    const subscriptionId = streamId(f);
    f.publish({ type: "snapshotReady", revision: 1 });
    f.publish({ type: "output", data: "stale", revision: 3 });
    f.publish({ type: "output", data: "final", revision: 5 });
    f.exit();
    f.exit();
    expect(f.frames()).toEqual([]);
    expect(f.order).toEqual(["subscribe_terminal_response"]);
    capture.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.manager.replayTerminal).toHaveBeenCalledExactlyOnceWith(
      terminalId,
      { scrollbackLines: 1200 },
      expect.any(Function),
    );
    expect(f.frames()).toEqual([
      {
        slot: 0,
        opcode: opcode.ReplayBegin,
        text: JSON.stringify({ rows: 24, cols: 80, retainedHistoryLines: 17 }),
      },
      { slot: 0, opcode: opcode.ReplayData, text: "re" },
      { slot: 0, opcode: opcode.ReplayData, text: "played" },
      { slot: 0, opcode: opcode.ReplayEnd, text: "" },
      { slot: 0, opcode: opcode.Output, text: metadata.replayPreamble + "final" },
    ]);
    expect(f.order).toEqual([
      "subscribe_terminal_response",
      "binary",
      "binary",
      "binary",
      "binary",
      "binary",
      "terminal_stream_exit",
    ]);
    expect(f.messages[1]).toEqual({
      type: "terminal_stream_exit",
      payload: { terminalId, subscriptionId },
    });
    expect(f.delivery.registrationCount).toBe(0);
    expect(f.listeners()).toEqual(noListeners);
    expect(f.controller.getMetrics()).toEqual(noSubscriptions);
  });

  it("detaches immediately on explicit release during replay and discards late frames and completion", async () => {
    const f = harness({ chunked: true });
    const capture = gate();
    f.manager.replayTerminal.mockImplementationOnce(async (_id, _options, sink) => {
      await capture.wait;
      return sendReplay(sink);
    });
    await f.request(restore);
    const id = streamId(f);
    f.publish({ type: "snapshotReady" });
    f.publish({ type: "output", data: "pending", revision: 8 });
    expect(f.manager.replayTerminal).toHaveBeenCalledTimes(1);
    const releasing = f.release(id);
    expect(f.listeners()).toEqual(noListeners);
    expect(f.controller.getMetrics()).toEqual(noSubscriptions);
    f.publish({ type: "output", data: "late" });
    f.exit();
    capture.open();
    await releasing;
    await vi.advanceTimersByTimeAsync(10);
    expect(f.delivery.registrationCount).toBe(0);
    expect(f.frames()).toEqual([]);
    expect(f.order).toEqual(["subscribe_terminal_response"]);
  });

  it("reports modern replay failure with its subscription id and preserves the sibling live viewer", async () => {
    const f = harness();
    f.manager.replayTerminal.mockRejectedValueOnce(new Error("capture unavailable"));
    await f.request(restore);
    const failed = streamId(f);
    const peer = { viewer: "live" };
    f.delivery.attach(peer, true);
    await f.request(live, peer);
    f.publish({ type: "snapshotReady" });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.messages.slice(2)).toEqual([
      {
        type: "terminal_stream_exit",
        payload: { terminalId, subscriptionId: failed, error: "capture unavailable" },
      },
    ]);
    expect(f.delivery.sourceRegistrationCount(f.source)).toBe(0);
    expect(f.delivery.sourceRegistrationCount(peer)).toBe(1);
    f.publish({ type: "output", data: "still alive" });
    expect(f.frames()).toEqual([]);
    expect(f.frames(peer)).toEqual([{ slot: 1, opcode: opcode.Output, text: "still alive" }]);
    expect(f.manager.killTerminal).not.toHaveBeenCalled();
    await f.delivery.detach(peer);
    expect(f.listeners()).toEqual(noListeners);
  });

  it("allows a legacy viewer to retry a failed snapshot on readiness without losing newer output", async () => {
    const f = harness({ modern: false });
    f.manager.replayTerminal.mockRejectedValueOnce(new Error("worker reconnecting"));
    await f.request(restore);
    f.publish({ type: "snapshotReady" });
    await vi.advanceTimersByTimeAsync(10);
    expect(f.frames()).toEqual([]);
    expect(f.order).toEqual(["subscribe_terminal_response"]);
    expect(f.controller.getMetrics().streamSubscriptionCount).toBe(1);
    f.publish({ type: "output", data: "after cut", revision: 6 });
    f.publish({ type: "snapshotReady" });
    await vi.advanceTimersByTimeAsync(5);
    expect(f.frames()).toEqual([
      { slot: 0, opcode: opcode.Restore, text: "replayed" },
      { slot: 0, opcode: opcode.Output, text: metadata.replayPreamble + "after cut" },
    ]);
    expect(f.manager.replayTerminal).toHaveBeenCalledTimes(2);
    await f.delivery.detach(f.source);
    expect(f.listeners()).toEqual(noListeners);
  });

  it("limits catch-up to a recent window and resumes the full replay policy on reconnect", async () => {
    const f = harness({ buffered: MAX_CLIENT_BUFFERED_BYTES + 1 });
    await f.request({ ...restore, restore: { mode: "full-snapshot" } });
    f.publish({ type: "snapshotReady" });
    await vi.advanceTimersByTimeAsync(10);
    f.publish({ type: "output", data: "x".repeat(MAX_TERMINAL_OUTPUT_FRAME_BYTES + 1) });
    await vi.advanceTimersByTimeAsync(10);
    f.publish({ type: "snapshotReady" });
    await vi.advanceTimersByTimeAsync(10);
    expect(f.manager.replayTerminal.mock.calls.map(([id, options]) => [id, options])).toEqual([
      [terminalId, undefined],
      [terminalId, { scrollbackLines: 500 }],
      [terminalId, undefined],
    ]);
    const snapshot = [
      { slot: 0, opcode: opcode.Restore, text: "replayed" },
      { slot: 0, opcode: opcode.Output, text: metadata.replayPreamble },
    ];
    expect(f.frames()).toEqual([...snapshot, ...snapshot, ...snapshot]);
    await f.delivery.detach(f.source);
    expect(f.listeners()).toEqual(noListeners);
  });

  it("bounds a pending viewer's live tail and releases its listeners without killing the terminal", async () => {
    const f = harness();
    await f.request(restore);
    const id = streamId(f);
    f.publish({ type: "output", data: "a".repeat(MAX_CLIENT_BUFFERED_BYTES) });
    expect(f.controller.getMetrics().streamSubscriptionCount).toBe(1);
    f.publish({ type: "output", data: "!" });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.messages.slice(1)).toEqual([
      {
        type: "terminal_stream_exit",
        payload: {
          terminalId,
          subscriptionId: id,
          error: "Terminal replay live tail exceeded the buffer; attach again",
        },
      },
    ]);
    expect(f.listeners()).toEqual(noListeners);
    expect(f.delivery.registrationCount).toBe(0);
    f.publish({ type: "snapshotReady" });
    expect(f.frames()).toEqual([]);
    expect(f.manager.replayTerminal).not.toHaveBeenCalled();
    expect(f.manager.killTerminalAndWait).not.toHaveBeenCalled();
  });
});

describe("workspace terminal operations", () => {
  it("reports an incompatible worker instead of an empty list and rolls back directory ownership", async () => {
    const f = harness();
    const failure = new TerminalWorkerIncompatibleError({
      paseoVersion: "2.0.0",
      protocolVersion: 99,
    });
    f.manager.getUnavailableError.mockReturnValue(failure);
    await f.request({ type: "subscribe_terminals_request", requestId: "watch" });
    await f.request({ type: "list_terminals_request", requestId: "list", cwd });
    expect(f.messages).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "watch",
          requestType: "subscribe_terminals_request",
          error: failure.message,
          code: "terminal_worker_incompatible",
        },
      },
      {
        type: "rpc_error",
        payload: {
          requestId: "list",
          requestType: "list_terminals_request",
          error: failure.message,
          code: "terminal_worker_incompatible",
        },
      },
    ]);
    expect(f.delivery.registrationCount).toBe(0);
    expect(f.listeners()).toEqual(noListeners);
    f.manager.getUnavailableError.mockReturnValue(null);
    f.sessions.push(
      { ...f.terminal, id: "extra", cwd: "/workspace/sub" },
      { ...f.terminal, id: "nested", cwd: "/workspace/nested", workspaceId: "nested" },
    );
    await f.request({ type: "list_terminals_request", requestId: "retry", workspaceId });
    expect(f.messages[2]).toEqual({
      type: "list_terminals_response",
      payload: {
        requestId: "retry",
        terminals: [
          { ...info, cwd },
          { ...info, id: "extra", cwd: "/workspace/sub" },
        ],
      },
    });
  });

  it("resolves the deepest legacy workspace, forwards size and palette, and rejects inactive workspaces", async () => {
    const f = harness({ modern: false });
    const path = "/workspace/nested/tools";
    const defaultColors = { background: "#101010", foreground: "#eeeeee" };
    const nested = { ...f.terminal, cwd: path, workspaceId: "nested" };
    f.manager.createTerminal.mockResolvedValueOnce(nested);
    await f.request({
      type: "create_terminal_request",
      requestId: "open",
      cwd: path,
      size: { rows: 27, cols: 89 },
      name: "shell",
      defaultColors,
    });
    expect(f.manager.createTerminal).toHaveBeenCalledExactlyOnceWith({
      cwd: path,
      workspaceId: "nested",
      name: "shell",
      command: undefined,
      args: undefined,
      rows: 27,
      cols: 89,
      defaultColors,
    });
    await f.request({ type: "create_terminal_request", requestId: "outside", cwd: "/elsewhere" });
    await f.request({
      type: "create_terminal_request",
      requestId: "gone",
      cwd,
      workspaceId: "inactive",
    });
    expect(f.manager.createTerminal).toHaveBeenCalledTimes(1);
    expect(f.messages).toEqual([
      {
        type: "create_terminal_response",
        payload: {
          requestId: "open",
          terminal: {
            id: terminalId,
            cwd: path,
            name: "shell",
            workspaceId: "nested",
            activity: null,
          },
          error: null,
        },
      },
      {
        type: "create_terminal_response",
        payload: { requestId: "outside", terminal: null, error: "workspaceId is required" },
      },
      {
        type: "create_terminal_response",
        payload: {
          requestId: "gone",
          terminal: null,
          error: "Workspace inactive is not active or does not exist",
        },
      },
    ]);
    f.sessions.splice(0, 1, nested);
    const palette = {
      type: "terminal_input",
      terminalId,
      message: { type: "palette", intent: "update", defaultColors },
    } satisfies SessionInboundMessage;
    await f.request(palette, {});
    expect(f.sent).toEqual([]);
    await f.request(palette);
    expect(f.sent).toEqual([{ type: "palette", defaultColors }]);
  });

  it("trims titles, reports legacy-worker limitations, and preserves capture ranges and totals", async () => {
    const f = harness();
    const rename = {
      type: "terminal.rename.request",
      terminalId,
      title: "  build  ",
      requestId: "rename",
    } satisfies SessionInboundMessage;
    await f.request(rename);
    expect(f.terminal.getTitle()).toBe("build");
    await f.request({ ...rename, title: "   ", requestId: "blank" });
    await f.request({ ...rename, title: "a".repeat(201), requestId: "long" });
    f.manager.setTerminalTitle.mockRejectedValueOnce(
      new TerminalRenameUnsupportedError("open a new terminal"),
    );
    await f.request({ ...rename, title: "next", requestId: "old" });
    expect(f.manager.setTerminalTitle.mock.calls).toEqual([
      [terminalId, "build"],
      [terminalId, "next"],
    ]);
    expect(f.messages).toEqual([
      {
        type: "terminal.rename.response",
        payload: { requestId: "rename", success: true, error: null },
      },
      {
        type: "terminal.rename.response",
        payload: { requestId: "blank", success: false, error: "Title is required" },
      },
      {
        type: "terminal.rename.response",
        payload: { requestId: "long", success: false, error: "Title is too long" },
      },
      {
        type: "terminal.rename.response",
        payload: { requestId: "old", success: false, error: "open a new terminal" },
      },
    ]);
    const capture = {
      type: "capture_terminal_request",
      terminalId,
      requestId: "read",
      start: 1,
      end: 2,
      stripAnsi: false,
    } satisfies SessionInboundMessage;
    await f.request(capture);
    expect(f.manager.captureTerminal).toHaveBeenCalledExactlyOnceWith(terminalId, {
      start: 1,
      end: 2,
      stripAnsi: false,
    });
    f.manager.captureTerminal.mockRejectedValueOnce(new Error("gone"));
    await f.request({ ...capture, requestId: "failed" });
    await f.request({ ...capture, terminalId: "absent", requestId: "absent" });
    expect(f.manager.captureTerminal).toHaveBeenCalledTimes(2);
    expect(f.messages.slice(4)).toEqual([
      {
        type: "capture_terminal_response",
        payload: {
          requestId: "read",
          terminalId,
          lines: ["line two", "line three"],
          totalLines: 9,
        },
      },
      {
        type: "capture_terminal_response",
        payload: { requestId: "failed", terminalId, lines: [], totalLines: 0 },
      },
      {
        type: "capture_terminal_response",
        payload: { requestId: "absent", terminalId: "absent", lines: [], totalLines: 0 },
      },
    ]);
  });

  it("detaches a stream even when kill fails, and limits archive cleanup to the requested workspace", async () => {
    const f = harness();
    f.sessions.push({ ...f.terminal, id: "shared", workspaceId: "other" });
    await f.request(live);
    const subscriptionId = streamId(f);
    f.publish({ type: "snapshotReady" });
    await vi.advanceTimersByTimeAsync(0);
    f.manager.killTerminalAndWait.mockRejectedValueOnce(new Error("worker busy"));
    await f.request({ type: "kill_terminal_request", terminalId, requestId: "kill" });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.messages.slice(1)).toEqual([
      { type: "terminal_stream_exit", payload: { terminalId, subscriptionId } },
      {
        type: "kill_terminal_response",
        payload: { terminalId, requestId: "kill", success: false },
      },
    ]);
    expect(f.listeners()).toEqual(noListeners);
    expect(f.delivery.registrationCount).toBe(0);
    await f.controller.killTerminalsForWorkspace(workspaceId);
    expect(f.manager.killTerminalAndWait.mock.calls).toEqual([
      [terminalId],
      [terminalId, { gracefulTimeoutMs: 2000, forceTimeoutMs: 1500 }],
    ]);
    expect(f.controller.killTerminalForClose("shared")).toEqual({
      terminalId: "shared",
      success: true,
    });
    expect(f.manager.killTerminal).toHaveBeenCalledExactlyOnceWith("shared");
  });
});
