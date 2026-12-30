import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import { TerminalRenameUnsupportedError } from "./terminal-rename-error.js";
import type { TerminalReplayEvent, TerminalReplayMetadata } from "./terminal-replay.js";
import { connectTerminalWorker, type TerminalWorkerConnection } from "./terminal-worker-client.js";
import { launchTerminalWorker } from "./terminal-worker-launch.js";
import type { TerminalWorkerProcessInspector } from "./terminal-worker-processes.js";
import { identifyTerminalWorker } from "./terminal-worker-ownership.js";
import {
  TERMINAL_WORKER_PROTOCOL_VERSION,
  type TerminalWorkerRequest,
  type TerminalWorkerToParentMessage,
  type WorkerListedTerminal,
} from "./terminal-worker-protocol.js";
import { reapTerminalWorkers } from "./terminal-worker-reaper.js";
import {
  listTerminalWorkerRecords,
  terminalWorkerRecordPath,
  type TerminalWorkerRecord,
} from "./terminal-worker-record.js";
import { pruneTerminalWorkerRuntimes } from "./terminal-worker-runtime.js";
import {
  createWorkerTerminalManager,
  startWorkerTerminalManager,
  type DaemonTerminalManager,
} from "./worker-terminal-manager.js";

// Keep the manager, worker pool and protocol real. No process, socket, home or boot probes.
vi.mock("./terminal-worker-client.js", () => ({ connectTerminalWorker: vi.fn() }));
vi.mock("./terminal-worker-launch.js", () => ({ launchTerminalWorker: vi.fn() }));
vi.mock("./terminal-worker-ownership.js", () => ({ identifyTerminalWorker: vi.fn() }));
vi.mock("./terminal-worker-processes.js", () => ({
  createTerminalWorkerProcessInspector: (): TerminalWorkerProcessInspector => ({
    reportsSessions: false,
    reportsBirthTimes: false,
    inspect: async () => ({ status: "not-found" }),
    listProcesses: async () => [],
    readEnvironment: async () => null,
  }),
}));
vi.mock("./terminal-worker-reaper.js", () => ({ reapTerminalWorkers: vi.fn() }));
vi.mock("./terminal-worker-record.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./terminal-worker-record.js")>()),
  listTerminalWorkerRecords: vi.fn(),
}));
vi.mock("./terminal-worker-runtime.js", () => ({ pruneTerminalWorkerRuntimes: vi.fn() }));
vi.mock("../server/pid-lock.js", () => ({ writtenDuringThisBoot: () => true }));
vi.mock("../server/paseo-env.js", () => ({ createExternalProcessEnv: () => ({}) }));
vi.mock("./paseo-cli-path.js", () => ({ resolvePaseoCliExecutablePath: () => null }));

const cwd = resolve("/fixture/project");
const workspaceId = "workspace";
const protocol: number = TERMINAL_WORKER_PROTOCOL_VERSION;
const metadata: TerminalReplayMetadata = {
  rows: 24,
  cols: 80,
  retainedHistoryLines: 42,
  revision: 9,
  replayPreamble: "\x1b[?1h",
};
const begin: TerminalReplayEvent = { type: "begin", metadata };
const data: TerminalReplayEvent = { type: "data", data: Uint8Array.of(65, 66) };
const end: TerminalReplayEvent = { type: "end" };
const lostExit = { exitCode: null, signal: null, lastOutputLines: [] };

function listed(id: string): WorkerListedTerminal {
  return {
    terminal: { id, name: `shell-${id}`, cwd, workspaceId, title: `title-${id}`, activity: null },
    state: { rows: 24, cols: 80, hasOutput: false, createdAt: "2026-01-01T00:00:00Z" },
    activityToken: `token-${id}`,
    replayPreamble: "",
  };
}

function deferred<T>() {
  let resolveValue!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolveValue = resolvePromise;
  });
  return { promise, resolve: resolveValue };
}

class MemoryWorker extends EventEmitter implements TerminalWorkerConnection {
  connected = true;
  readonly sent: TerminalWorkerRequest[] = [];
  sendError: Error | null = null;
  constructor(
    readonly listing: WorkerListedTerminal[],
    readonly workerPid = 101,
    readonly protocolVersion = protocol,
  ) {
    super();
  }
  nextRequest(): Promise<TerminalWorkerRequest> {
    return new Promise((resolveRequest) => {
      this.once("sent", resolveRequest);
    });
  }
  send(request: TerminalWorkerRequest, done: (error: Error | null) => void): boolean {
    this.sent.push(request);
    this.emit("sent", request);
    done(this.sendError);
    if (this.sendError) return false;
    if (request.type === "listTerminals") this.reply(request, this.listing);
    return true;
  }
  last() {
    const request = this.sent.at(-1);
    if (!request) throw new Error("No worker request");
    return request;
  }
  deliver(event: TerminalWorkerToParentMessage) {
    this.emit("message", event);
  }
  reply({ requestId }: TerminalWorkerRequest, result?: unknown) {
    this.deliver({ type: "response", requestId, ok: true, result });
  }
  replay({ requestId }: TerminalWorkerRequest, event: TerminalReplayEvent) {
    this.deliver({ type: "terminalReplay", requestId, event });
  }
  disconnect() {
    this.connected = false;
    this.emit("close");
  }
}

function session(manager: DaemonTerminalManager, id = "a") {
  const value = manager.getTerminal(id);
  if (!value) throw new Error(`Missing adopted terminal ${id}`);
  return value;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("worker terminal recovery", () => {
  it("reconciles surviving and lost sessions before retrying queued work on the new connection", async () => {
    const worker = new MemoryWorker([listed("a"), listed("lost")]);
    const recovery = deferred<TerminalWorkerConnection>();
    const reconnect = vi.fn(() => recovery.promise);
    const manager = createWorkerTerminalManager({ worker, reconnect });
    expect(await manager.adoptTerminals()).toBe(2);
    const a = session(manager);
    const lost = session(manager, "lost");
    const exited = vi.fn();
    lost.onExit(exited);
    const messages = vi.fn();
    a.subscribe(messages);
    await Promise.resolve();
    expect(messages.mock.calls).toEqual([[{ type: "snapshotReady" }]]);
    const oldSink = vi.fn();
    const failed = manager.replayTerminal("a", undefined, oldSink);
    const obsolete = worker.last();
    worker.replay(obsolete, begin);
    worker.disconnect();
    const queued = manager.captureTerminal("a", { start: 0, end: 2, stripAnsi: false });
    await expect(failed).rejects.toThrow("Terminal worker connection closed");
    expect(worker.sent.map((r) => r.type)).toEqual(["listTerminals", "replayTerminal"]);
    const survivor = listed("a");
    survivor.state = { rows: 38, cols: 109, hasOutput: true };
    survivor.replayPreamble = metadata.replayPreamble;
    survivor.activityToken = "renewed";
    const next = new MemoryWorker([survivor, listed("b")]);
    const adoption = next.nextRequest();
    recovery.resolve(next);
    expect(await adoption).toMatchObject({ type: "listTerminals" });
    const retried = await next.nextRequest();
    expect(manager.getTerminal("a")).toBe(a);
    expect(a.getSize()).toEqual({ rows: 38, cols: 109 });
    expect(a.hasOutput()).toBe(true);
    expect(a.getReplayPreamble()).toBe(metadata.replayPreamble);
    expect(messages.mock.calls).toEqual([[{ type: "snapshotReady" }], [{ type: "snapshotReady" }]]);
    expect(manager.validateTerminalActivityToken("a", "renewed")).toBe("valid");
    expect(manager.validateTerminalActivityToken("a", "token-a")).toBe("invalid");
    expect(manager.validateTerminalActivityToken("lost", "token-lost")).toBe("unknown");
    expect(exited).toHaveBeenCalledExactlyOnceWith(lostExit);
    expect(lost.getExitInfo()).toEqual(lostExit);
    expect((await manager.getTerminals(cwd)).map((item) => item.id)).toEqual(["a", "b"]);
    expect(next.sent.map((r) => r.type)).toEqual(["listTerminals", "captureTerminal"]);
    expect(retried).toMatchObject({ terminalId: "a", start: 0, end: 2, stripAnsi: false });
    next.reply(retried, { lines: ["recovered"], totalLines: 1 });
    await expect(queued).resolves.toEqual({ lines: ["recovered"], totalLines: 1 });
    const sink = vi.fn();
    const replay = manager.replayTerminal("a", undefined, sink);
    const current = next.last();
    worker.emit("close");
    worker.replay(obsolete, data);
    worker.reply(obsolete, metadata);
    worker.replay(current, end);
    next.replay(current, begin);
    next.replay(current, end);
    next.reply(current, metadata);
    await expect(replay).resolves.toEqual(metadata);
    expect(sink.mock.calls).toEqual([[begin], [end]]);
    expect(oldSink.mock.calls).toEqual([[begin]]);
    expect(reconnect).toHaveBeenCalledTimes(1);
    await manager.detach();
    expect(next.connected).toBe(false);
  });

  it("ends all mirrors when the worker is confirmed gone and rejects work queued during recovery", async () => {
    const worker = new MemoryWorker([listed("a"), listed("b")]);
    const recovery = deferred<null>();
    const manager = createWorkerTerminalManager({ worker, reconnect: () => recovery.promise });
    await manager.adoptTerminals();
    const exits = vi.fn();
    session(manager).onExit(exits);
    session(manager, "b").onExit(exits);
    const changed = vi.fn();
    manager.subscribeTerminalsChanged(changed);
    worker.disconnect();
    const pending = manager.killTerminalAndWait("a");
    recovery.resolve(null);
    await expect(pending).rejects.toThrow("Terminal worker is not running");
    expect(exits.mock.calls).toEqual([[lostExit], [lostExit]]);
    expect(changed).toHaveBeenLastCalledWith({ cwd, terminals: [] });
    expect(manager.listDirectories()).toEqual([]);
    expect(manager.validateTerminalActivityToken("b", "token-b")).toBe("unknown");
    await manager.detach();
  });

  it("drops a connection that arrives during close, without adopting it or repeating cleanup", async () => {
    const worker = new MemoryWorker([listed("a")]);
    const recovery = deferred<TerminalWorkerConnection>();
    const replacement = new MemoryWorker([listed("late")]);
    const closeTerminals = vi.fn(async () => {});
    const manager = createWorkerTerminalManager({
      worker,
      closeTerminals,
      reconnect: () => recovery.promise,
    });
    await manager.adoptTerminals();
    worker.disconnect();
    const closing = manager.closeTerminals();
    expect(manager.closeTerminals()).toBe(closing);
    expect(closeTerminals).not.toHaveBeenCalled();
    recovery.resolve(replacement);
    await closing;
    expect(replacement.connected).toBe(false);
    expect(replacement.sent).toEqual([]);
    expect(closeTerminals).toHaveBeenCalledTimes(1);
    expect(manager.listDirectories()).toEqual([]);
    expect(manager.validateTerminalActivityToken("a", "token-a")).toBe("unknown");
  });
});

describe("request-scoped replay and shutdown", () => {
  it("cancels only the failing viewer, ignores its trailing frames and drains the healthy viewer before detaching", async () => {
    const worker = new MemoryWorker([listed("a")]);
    const manager = createWorkerTerminalManager({ worker });
    await manager.adoptTerminals();
    const failure = new Error("viewer closed");
    const broken = vi.fn((event: TerminalReplayEvent) => {
      if (event.type === "data") throw failure;
    });
    const healthy = vi.fn();
    const first = manager.replayTerminal("a", { scrollbackLines: 0 }, broken);
    const one = worker.last();
    const second = manager.replayTerminal("a", { scrollbackLines: 10 }, healthy);
    const two = worker.last();
    expect(one).toMatchObject({
      type: "replayTerminal",
      terminalId: "a",
      options: { scrollbackLines: 0 },
    });
    expect(two).toMatchObject({
      type: "replayTerminal",
      terminalId: "a",
      options: { scrollbackLines: 10 },
    });
    const draining = manager.detach({ afterPendingRequests: true });
    worker.replay(one, begin);
    worker.replay(two, begin);
    worker.replay(one, data);
    worker.replay(one, end);
    worker.reply(one, metadata);
    await expect(first).rejects.toBe(failure);
    expect(worker.connected).toBe(true);
    worker.replay(two, data);
    worker.replay(two, end);
    worker.reply(two, metadata);
    worker.replay(two, data);
    await expect(second).resolves.toEqual(metadata);
    await draining;
    expect(broken.mock.calls).toEqual([[begin], [data]]);
    expect(healthy.mock.calls).toEqual([[begin], [data], [end]]);
    expect(worker.connected).toBe(false);
    expect(manager.listDirectories()).toEqual([]);
    expect(worker.sent.map((r) => r.type)).toEqual([
      "listTerminals",
      "replayTerminal",
      "replayTerminal",
    ]);
  });

  it("expires stalled and failed sends without leaking timers or accepting late frames", async () => {
    vi.useFakeTimers();
    const worker = new MemoryWorker([listed("a")]);
    const manager = createWorkerTerminalManager({ worker, requestTimeoutMs: 250 });
    await manager.adoptTerminals();
    const sink = vi.fn();
    const stalled = manager.replayTerminal("a", undefined, sink);
    const first = worker.last();
    const expired = expect(stalled).rejects.toThrow(
      "Terminal worker request timed out: replayTerminal",
    );
    await vi.advanceTimersByTimeAsync(250);
    await expired;
    worker.sendError = new Error("write refused");
    await expect(manager.replayTerminal("a", undefined, sink)).rejects.toThrow("write refused");
    const refused = worker.last();
    worker.sendError = null;
    const retry = manager.replayTerminal("a", undefined, sink);
    worker.replay(first, data);
    worker.reply(first, null);
    worker.replay(refused, end);
    worker.reply(refused, null);
    worker.replay(worker.last(), begin);
    worker.replay(worker.last(), end);
    worker.reply(worker.last(), metadata);
    await expect(retry).resolves.toEqual(metadata);
    expect(sink.mock.calls).toEqual([[begin], [end]]);
    expect(vi.getTimerCount()).toBe(0);
    await manager.detach({ afterPendingRequests: true });
  });

  it("rejects all outstanding calls on shutdown and ignores late responses and output", async () => {
    const worker = new MemoryWorker([listed("a")]);
    const reconnect = vi.fn(async () => null);
    const manager = createWorkerTerminalManager({ worker, reconnect });
    await manager.adoptTerminals();
    const sink = vi.fn();
    const messages = vi.fn();
    session(manager).subscribe(messages);
    const replay = manager.replayTerminal("a", undefined, sink);
    const replayRequest = worker.last();
    const capture = manager.captureTerminal("a");
    const captureRequest = worker.last();
    await Promise.all([
      expect(replay).rejects.toThrow("Terminal worker connection closed"),
      expect(capture).rejects.toThrow("Terminal worker connection closed"),
      manager.closeTerminals(),
    ]);
    worker.replay(replayRequest, data);
    worker.reply(replayRequest, metadata);
    worker.reply(captureRequest, { lines: ["stale"], totalLines: 1 });
    worker.deliver({
      type: "terminalMessage",
      terminalId: "a",
      message: { type: "output", data: "late" },
      replayPreamble: "",
    });
    expect(messages.mock.calls).toEqual([[{ type: "snapshotReady" }]]);
    expect(sink).not.toHaveBeenCalled();
    expect(reconnect).not.toHaveBeenCalled();
    expect(worker.sent.map((r) => r.type)).toEqual([
      "listTerminals",
      "replayTerminal",
      "captureTerminal",
      "shutdown",
    ]);
    expect(manager.listDirectories()).toEqual([]);
    await expect(manager.captureTerminal("a")).rejects.toThrow("Terminal worker is not running");
  });
});

describe("adopted terminal sessions", () => {
  it("updates the session mirror and stops title, output and command callbacks on unsubscribe", async () => {
    const worker = new MemoryWorker([listed("a")]);
    const manager = createWorkerTerminalManager({ worker });
    await manager.adoptTerminals();
    const a = session(manager);
    const title = vi.fn();
    const command = vi.fn();
    const output = vi.fn();
    const offTitle = a.onTitleChange(title);
    const offCommand = a.onCommandFinished(command);
    const offOutput = a.subscribe(output);
    const cancelled = vi.fn();
    a.onTitleChange(cancelled)();
    a.subscribe(cancelled)();
    await Promise.resolve();
    expect(cancelled).not.toHaveBeenCalled();
    expect(a.createdAt).toBe("2026-01-01T00:00:00Z");
    const rename = manager.setTerminalTitle("a", "   server logs   ");
    expect(worker.last()).toMatchObject({
      type: "setTitle",
      terminalId: "a",
      title: "server logs",
    });
    worker.reply(worker.last(), true);
    await expect(rename).resolves.toBe(true);
    worker.deliver({ type: "terminalTitleChange", terminalId: "a", title: "server logs" });
    expect(a.getTitle()).toBe("server logs");
    worker.deliver({ type: "terminalTitleChange", terminalId: "a" });
    const live = {
      type: "terminalMessage",
      terminalId: "a",
      message: { type: "output", data: "hello", revision: 10 },
      replayPreamble: "\x1b[?2004h",
    } satisfies TerminalWorkerToParentMessage;
    worker.deliver(live);
    worker.deliver({ type: "terminalCommandFinished", terminalId: "a", info: { exitCode: 7 } });
    offCommand();
    offTitle();
    offOutput();
    worker.deliver(live);
    worker.deliver({ type: "terminalCommandFinished", terminalId: "a", info: { exitCode: 0 } });
    worker.deliver({ type: "terminalTitleChange", terminalId: "a", title: "background" });
    expect(title.mock.calls).toEqual([["title-a"], ["server logs"], [undefined]]);
    expect(command.mock.calls).toEqual([[{ exitCode: 7 }]]);
    expect(output.mock.calls).toEqual([[{ type: "snapshotReady" }], [live.message]]);
    expect(a.hasOutput()).toBe(true);
    expect(a.getReplayPreamble()).toBe(live.replayPreamble);
    expect(a.getTitle()).toBe("background");
    const defaultColors = { foreground: "#ffffff", background: "#000000" };
    a.send({ type: "resize", rows: 30, cols: 90 });
    a.send({ type: "palette", defaultColors });
    expect(a.getSize()).toEqual({ rows: 30, cols: 90 });
    expect(a.getDefaultColors?.()).toEqual(defaultColors);
    expect(worker.sent.slice(-2)).toMatchObject([
      { type: "send", terminalId: "a", message: { type: "resize", rows: 30, cols: 90 } },
      { type: "send", terminalId: "a", message: { type: "palette", defaultColors } },
    ]);
    await manager.detach();
  });

  it("clears attention once and retires listeners and workspace contributions on exit", async () => {
    vi.useFakeTimers({ now: 4100 });
    const worker = new MemoryWorker([listed("a")]);
    const manager = createWorkerTerminalManager({ worker });
    await manager.adoptTerminals();
    const a = session(manager);
    const contributions = vi.fn();
    const changes = vi.fn();
    const off = manager.subscribeTerminalWorkspaceContributionChanged(contributions);
    const unsubscribe = a.onActivityChange(changes);
    const activity = {
      state: "attention",
      attentionReason: "needs_input",
      changedAt: 4000,
    } satisfies NonNullable<WorkerListedTerminal["terminal"]["activity"]>;
    worker.deliver({ type: "terminalActivityChange", terminalId: "a", previous: null, activity });
    expect(a.clearActivityAttention()).toBe(true);
    expect(a.clearActivityAttention()).toBe(false);
    expect(a.getActivity()).toEqual({ state: "attention", changedAt: 4100 });
    unsubscribe();
    a.setActivity("working");
    expect(a.getActivity()).toEqual({ state: "working", changedAt: 4100 });
    expect(worker.sent.slice(1)).toMatchObject([
      { type: "clearAttention", terminalId: "a" },
      { type: "setActivity", terminalId: "a", state: "working" },
    ]);
    const waiting = a.killAndWait({ gracefulTimeoutMs: 20, forceTimeoutMs: 30 });
    expect(worker.last()).toMatchObject({
      type: "killTerminalAndWait",
      terminalId: "a",
      options: { gracefulTimeoutMs: 20, forceTimeoutMs: 30 },
    });
    worker.deliver({ type: "terminalExit", terminalId: "a", info: lostExit });
    worker.reply(worker.last());
    await waiting;
    off();
    worker.deliver({
      type: "terminalActivityChange",
      terminalId: "a",
      previous: activity,
      activity: null,
    });
    worker.deliver({ type: "terminalExit", terminalId: "a", info: lostExit });
    const contribution = { terminalId: "a", cwd, workspaceId };
    expect(contributions.mock.calls).toEqual([[contribution], [contribution]]);
    expect(changes.mock.calls).toEqual([[{ previous: null, activity }]]);
    expect(a.getExitInfo()).toEqual(lostExit);
    expect(await manager.clearTerminalAttention("a")).toBe(false);
    await manager.detach();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps activity scoped to the owning workspace, including while a worker request fails", async () => {
    const own = listed("a");
    own.terminal.activity = { state: "idle", changedAt: 300, attentionReason: "finished" };
    const shared = listed("shared");
    shared.terminal.workspaceId = "other";
    const elsewhere = listed("outside");
    elsewhere.terminal.cwd = `${cwd}-sibling`;
    const worker = new MemoryWorker([own, shared, elsewhere]);
    const manager = createWorkerTerminalManager({ worker });
    await manager.adoptTerminals();
    const scoped = await manager.getTerminals(cwd, { workspaceId });
    expect(scoped.map((a) => [a.id, a.cwd, a.workspaceId])).toEqual([["a", cwd, workspaceId]]);
    const clear = manager.clearTerminalAttention("a");
    expect(worker.last()).toMatchObject({ type: "clearAttention", terminalId: "a" });
    worker.reply(worker.last());
    await expect(clear).resolves.toBe(true);
    const refused = manager.setTerminalActivity("a", "working");
    worker.deliver({
      type: "response",
      requestId: worker.last().requestId,
      ok: false,
      error: "busy",
    });
    await expect(refused).rejects.toThrow("busy");
    expect(session(manager).getActivity()).toEqual(own.terminal.activity);
    const retry = manager.setTerminalActivity("a", "working");
    expect(worker.last()).toMatchObject({ type: "setActivity", terminalId: "a", state: "working" });
    worker.reply(worker.last());
    await expect(retry).resolves.toBe(true);
    const changes = vi.fn();
    const unsubscribe = manager.subscribeTerminalActivity(changes);
    worker.deliver({
      type: "terminalActivityChange",
      terminalId: "a",
      previous: own.terminal.activity,
      activity: { state: "working", changedAt: 301 },
    });
    unsubscribe();
    expect(changes).toHaveBeenCalledExactlyOnceWith({
      terminalId: "a",
      name: "shell-a",
      cwd,
      workspaceId,
      previous: own.terminal.activity,
      activity: { state: "working", changedAt: 301 },
    });
    expect(session(manager, "shared").getActivity()).toBeNull();
    expect(await manager.setTerminalActivity("absent", "idle")).toBe(false);
    await manager.detach();
  });

  it("discards the token of an unannounced creation and accepts a retry with a fresh token", async () => {
    const worker = new MemoryWorker([]);
    const manager = createWorkerTerminalManager({
      worker,
      resolveCreateEnvironment: () => ({ baseEnv: { LANG: "C" }, paseoCliPath: null }),
    });
    const create = () => manager.createTerminal({ id: "a", cwd, workspaceId });
    const failed = create();
    const first = worker.last();
    if (first.type !== "createTerminal" || !first.options.activityToken)
      throw new Error("Expected token on create");
    expect(manager.validateTerminalActivityToken("a", first.options.activityToken)).toBe("valid");
    worker.reply(first);
    await expect(failed).rejects.toThrow(
      "Terminal worker completed creation without a terminalCreated event",
    );
    expect(manager.validateTerminalActivityToken("a", first.options.activityToken)).toBe("unknown");
    const retry = create();
    const second = worker.last();
    if (second.type !== "createTerminal" || !second.options.activityToken)
      throw new Error("Missing retry token");
    expect(second.options.baseEnv).toEqual({ LANG: "C" });
    const { terminal, state } = listed("a");
    worker.deliver({ type: "terminalCreated", terminal, state });
    worker.reply(first);
    worker.reply(second);
    expect(await retry).toBe(session(manager));
    expect(manager.validateTerminalActivityToken("a", first.options.activityToken)).toBe("invalid");
    expect(manager.validateTerminalActivityToken("a", second.options.activityToken)).toBe("valid");
    await manager.detach();
  });
});

function recordFile(paseoHome: string, pid: number, protocolVersion = protocol) {
  const path = terminalWorkerRecordPath(paseoHome, pid);
  const record: TerminalWorkerRecord = {
    pid,
    recordId: `record-${pid}`,
    bootId: null,
    createdAt: "2026-01-01T00:00:00Z",
    protocolVersion,
    paseoVersion: "1.2.3",
    socketPath: `memory-${pid}`,
    secret: `fixture-${pid}`,
    terminals: [],
  };
  return { path, record, workerRecordPath: path };
}

function startupOptions() {
  return {
    paseoHome: createTempDirSync("worker-manager-"),
    paseoVersion: "1.2.3",
    logger: pino({ level: "silent" }),
  };
}

describe("worker discovery and recovery through the daemon pool", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(identifyTerminalWorker).mockResolvedValue({ status: "owned" });
    vi.mocked(pruneTerminalWorkerRuntimes).mockResolvedValue({ removed: [], failed: [] });
    vi.mocked(reapTerminalWorkers).mockResolvedValue({ records: 1, retired: 1, signaled: [] });
  });

  it("cleans up only ineligible records and refuses a newer worker until an explicit close", async () => {
    const options = startupOptions();
    const stale = recordFile(options.paseoHome, 10);
    const obsolete = recordFile(options.paseoHome, 11, protocol - 2);
    const newer = recordFile(options.paseoHome, 12, protocol + 1);
    vi.mocked(listTerminalWorkerRecords).mockResolvedValue([stale, obsolete, newer]);
    vi.mocked(identifyTerminalWorker).mockResolvedValueOnce({ status: "stranded" });
    const manager = await startWorkerTerminalManager(options);
    expect(reapTerminalWorkers).toHaveBeenCalledTimes(2);
    expect(reapTerminalWorkers).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ recordPaths: [stale.path], gracefulMs: 0 }),
    );
    expect(reapTerminalWorkers).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ recordPaths: [obsolete.path] }),
    );
    expect(manager.getUnavailableError?.()).toMatchObject({
      code: "terminal_worker_incompatible",
      protocolVersion: protocol + 1,
      paseoVersion: "1.2.3",
    });
    await expect(manager.getTerminals(cwd)).rejects.toBe(manager.getUnavailableError?.());
    expect(connectTerminalWorker).not.toHaveBeenCalled();
    expect(launchTerminalWorker).not.toHaveBeenCalled();
    await manager.closeTerminals();
    expect(vi.mocked(reapTerminalWorkers).mock.calls.map(([input]) => input.recordPaths)).toEqual([
      [stale.path],
      [obsolete.path],
      undefined,
    ]);
  });

  it("adopts the current worker before its predecessor and routes recovery only to the affected worker", async () => {
    const options = startupOptions();
    const old = recordFile(options.paseoHome, 100, protocol - 1);
    const current = recordFile(options.paseoHome, 101);
    vi.mocked(listTerminalWorkerRecords).mockResolvedValue([old, current]);
    const worker = new MemoryWorker([listed("a")]);
    const draining = new MemoryWorker([listed("old")], 100, protocol - 1);
    const recovered = new MemoryWorker([listed("a"), listed("new")]);
    vi.mocked(connectTerminalWorker)
      .mockResolvedValueOnce(worker)
      .mockResolvedValueOnce(draining)
      .mockResolvedValueOnce(recovered);
    const manager = await startWorkerTerminalManager(options);
    expect(vi.mocked(connectTerminalWorker).mock.calls.map(([input]) => input.socketPath)).toEqual([
      current.record.socketPath,
      old.record.socketPath,
    ]);
    expect((await manager.getTerminals(cwd)).map((item) => item.id)).toEqual(["a", "old"]);
    await expect(manager.setTerminalTitle("old", "new title")).rejects.toBeInstanceOf(
      TerminalRenameUnsupportedError,
    );
    const a = session(manager);
    const adoption = recovered.nextRequest();
    worker.disconnect();
    const request = manager.captureTerminal("a");
    expect(await adoption).toMatchObject({ type: "listTerminals" });
    const capture = await recovered.nextRequest();
    expect(capture).toMatchObject({ type: "captureTerminal", terminalId: "a" });
    recovered.reply(capture, { lines: ["back"], totalLines: 1 });
    await expect(request).resolves.toEqual({ lines: ["back"], totalLines: 1 });
    expect(connectTerminalWorker).toHaveBeenLastCalledWith({
      socketPath: current.record.socketPath,
      secret: current.record.secret,
      timeoutMs: 500,
    });
    expect(session(manager)).toBe(a);
    expect(session(manager, "new").name).toBe("shell-new");
    expect(draining.sent.map((r) => r.type)).toEqual(["listTerminals"]);
    await manager.detach();
    expect(draining.connected).toBe(false);
    expect(recovered.connected).toBe(false);
    expect(reapTerminalWorkers).not.toHaveBeenCalled();
  });

  it("waits for the final kill acknowledgement before detaching a drained worker and pruning its runtime", async () => {
    const options = startupOptions();
    const old = recordFile(options.paseoHome, 100, protocol - 1);
    const draining = new MemoryWorker([listed("old")], 100, protocol - 1);
    vi.mocked(listTerminalWorkerRecords).mockResolvedValue([old]);
    vi.mocked(connectTerminalWorker).mockResolvedValueOnce(draining);
    const manager = await startWorkerTerminalManager({ ...options, eagerLaunch: false });
    expect(pruneTerminalWorkerRuntimes).toHaveBeenCalledExactlyOnceWith(options.paseoHome);
    const pruned = deferred<string>();
    vi.mocked(pruneTerminalWorkerRuntimes).mockImplementationOnce(async (home) => {
      pruned.resolve(home);
      return { removed: ["drained-copy"], failed: [] };
    });
    const kill = manager.killTerminalAndWait("old", { gracefulTimeoutMs: 100 });
    const request = draining.last();
    expect(request).toMatchObject({
      type: "killTerminalAndWait",
      terminalId: "old",
      options: { gracefulTimeoutMs: 100 },
    });
    draining.deliver({ type: "terminalExit", terminalId: "old", info: lostExit });
    expect(await manager.getTerminals(cwd)).toEqual([]);
    expect(draining.connected).toBe(true);
    expect(pruneTerminalWorkerRuntimes).toHaveBeenCalledTimes(1);
    draining.reply(request);
    await kill;
    await expect(pruned.promise).resolves.toBe(options.paseoHome);
    expect(draining.connected).toBe(false);
    expect(pruneTerminalWorkerRuntimes).toHaveBeenCalledTimes(2);
    expect(launchTerminalWorker).not.toHaveBeenCalled();
    expect(reapTerminalWorkers).not.toHaveBeenCalled();
    await manager.detach();
  });

  it("retires a stranded worker on reconnect and reaps its own record even if cleanup fails", async () => {
    const options = startupOptions();
    const file = recordFile(options.paseoHome, 101);
    vi.mocked(listTerminalWorkerRecords).mockResolvedValue([file]);
    const worker = new MemoryWorker([listed("a")]);
    vi.mocked(connectTerminalWorker).mockResolvedValueOnce(worker);
    const manager = await startWorkerTerminalManager(options);
    const a = session(manager);
    vi.mocked(identifyTerminalWorker).mockResolvedValueOnce({ status: "stranded" });
    vi.mocked(reapTerminalWorkers).mockRejectedValueOnce(new Error("cleanup unconfirmed"));
    worker.disconnect();
    await expect(manager.captureTerminal("a")).rejects.toThrow("Terminal worker is not running");
    expect(reapTerminalWorkers).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ recordPaths: [file.path], gracefulMs: 0 }),
    );
    expect(a.getExitInfo()).toEqual(lostExit);
    expect(manager.listDirectories()).toEqual([]);
    expect(connectTerminalWorker).toHaveBeenCalledTimes(1);
    await manager.detach();
  });

  it("counts unreachable and unreadable records against the limit and retries launch after capacity returns", async () => {
    const options = startupOptions();
    const unreachable = recordFile(options.paseoHome, 11);
    vi.mocked(listTerminalWorkerRecords).mockResolvedValue([
      unreachable,
      { path: "unreadable.json", error: new Error("corrupt") },
    ]);
    vi.mocked(identifyTerminalWorker).mockResolvedValue({
      status: "unknown",
      reason: "probe failed",
    });
    vi.mocked(connectTerminalWorker).mockRejectedValueOnce(new Error("unreachable"));
    const manager = await startWorkerTerminalManager(options);
    await expect(manager.createTerminal({ cwd, workspaceId })).rejects.toThrow(
      "2 terminal workers are already running",
    );
    expect(launchTerminalWorker).not.toHaveBeenCalled();
    const fresh = recordFile(options.paseoHome, 101);
    vi.mocked(listTerminalWorkerRecords).mockResolvedValue([]);
    vi.mocked(launchTerminalWorker).mockResolvedValue({
      record: fresh.record,
      recordPath: fresh.path,
    });
    const worker = new MemoryWorker([]);
    vi.mocked(connectTerminalWorker).mockResolvedValueOnce(worker);
    const adoption = worker.nextRequest();
    const creation = manager.createTerminal({ cwd, workspaceId, id: "a" });
    expect(await adoption).toMatchObject({ type: "listTerminals" });
    const create = await worker.nextRequest();
    expect(create).toMatchObject({
      type: "createTerminal",
      options: { id: "a", workspaceId, cwd, baseEnv: {}, paseoCliPath: null },
    });
    const { terminal, state } = listed("a");
    worker.deliver({ type: "terminalCreated", terminal, state });
    worker.reply(create);
    expect(await creation).toBe(session(manager));
    expect(launchTerminalWorker).toHaveBeenCalledExactlyOnceWith({
      paseoHome: options.paseoHome,
      paseoVersion: options.paseoVersion,
    });
    await manager.closeTerminals();
    expect(worker.connected).toBe(false);
    expect(reapTerminalWorkers).toHaveBeenCalledTimes(1);
  });
});
