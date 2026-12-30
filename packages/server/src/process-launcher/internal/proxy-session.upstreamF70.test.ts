import type { SpawnOptions } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { Socket } from "node:net";
import { constants } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  encodeSocketHeader,
  type DaemonToHelperMessage,
  type HelperToDaemonMessage,
  type ProxiedStdioTuple,
} from "./protocol.js";
import { ProxiedChildProcess } from "./proxied-child-process.js";
import { ProxySession, type SpawnDispatchPayload } from "./proxy-session.js";

// The session owns the real dispatch queue, timers, header parser and child streams.
// Only the OS boundaries are replaced. No server binds, process starts or paths are touched.
const boundary = vi.hoisted(() => ({
  spawn: vi.fn<(command: string, args: string[], options: SpawnOptions) => Helper>(),
  createServer: vi.fn<(accept: (socket: Socket) => void) => MemoryServer>(),
  mkdir: vi.fn<() => Promise<void>>(),
  mkdtemp: vi.fn<(prefix: string) => Promise<string>>(),
  chmod: vi.fn<() => Promise<void>>(),
  rm: vi.fn<() => Promise<void>>(),
  signal: vi.fn<typeof process.kill>(),
}));
vi.mock("node:child_process", () => ({ spawn: boundary.spawn }));
vi.mock("./worker-source.js", () => ({ WORKER_SOURCE: "in-memory-helper" }));
vi.mock("node:fs/promises", () => ({
  mkdir: boundary.mkdir,
  mkdtemp: boundary.mkdtemp,
  chmod: boundary.chmod,
  rm: boundary.rm,
}));
vi.mock("node:net", async (importOriginal) => {
  const netModule = await importOriginal<typeof import("node:net")>();
  return { Socket: netModule.Socket, default: { createServer: boundary.createServer } };
});
vi.mock("node:os", async (importOriginal) => {
  const osModule = await importOriginal<typeof import("node:os")>();
  return {
    constants: osModule.constants,
    default: { constants: osModule.constants, tmpdir: () => "/fallback" },
  };
});

class MemorySocket extends Socket {
  override _read(): void {}
  feed(bytes: Buffer) {
    this.push(bytes);
    this.emit("readable");
  }
}

class MemoryServer extends EventEmitter {
  readonly unref = vi.fn();
  readonly close = vi.fn();
  readonly listen = vi.fn((_path: string) => this.emit("listening"));
  accept() {
    const socket = new MemorySocket();
    this.emit("connection", socket);
    return socket;
  }
}

class Helper extends EventEmitter {
  connected = true;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  exitOnDisconnect = true;
  readonly channel = { ref: vi.fn(), unref: vi.fn() };
  readonly ref = vi.fn();
  readonly unref = vi.fn();
  readonly kill = vi.fn((_signal: NodeJS.Signals) => true);
  readonly disconnect = vi.fn(() => {
    this.connected = false;
    this.emit("disconnect");
    if (this.exitOnDisconnect) this.exit(0);
  });
  readonly initialized = new Promise<void>((resolve) => {
    this.once("init", resolve);
  });
  readonly send = vi.fn((message: DaemonToHelperMessage) => {
    if (message.type === "init") this.emit("init");
    return true;
  });
  get init() {
    const first = this.send.mock.calls[0]?.[0];
    if (first?.type !== "init") throw new Error("Missing helper init");
    return first;
  }
  deliver(message: HelperToDaemonMessage) {
    this.emit("message", message);
  }
  exit(code: number) {
    this.exitCode = code;
    this.connected = false;
    this.emit("exit", code, null);
  }
}

const base = "/virtual";
const dir = join(base, "pl-abcdef");
const noPipes: ProxiedStdioTuple = ["ignore", "ignore", "ignore"];
const output: ProxiedStdioTuple = ["ignore", "pipe", "ignore"];
const timeout = 100;

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setImmediate", "clearImmediate"] });
  boundary.mkdir.mockResolvedValue(undefined);
  boundary.mkdtemp.mockImplementation(async (prefix) => `${prefix}abcdef`);
  boundary.chmod.mockResolvedValue(undefined);
  boundary.rm.mockResolvedValue(undefined);
  boundary.signal.mockReturnValue(true);
  const env: NodeJS.ProcessEnv = {
    LANG: "C",
    NODE_OPTIONS: "--inspect",
    VITEST_WORKER_ID: "x",
    TSX_TEST: "x",
    NODE_DEBUG: "x",
    UNSET: undefined,
  };
  vi.stubGlobal(
    "process",
    new Proxy(process, {
      get(target, key) {
        if (key === "env") return env;
        if (key === "kill") return boundary.signal;
        return Reflect.get(target, key);
      },
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function boot(socketBaseDir = base) {
  const helper = new Helper();
  const server = new MemoryServer();
  boundary.createServer.mockImplementationOnce((accept) => server.on("connection", accept));
  boundary.spawn.mockReturnValue(helper);
  const onClosed = vi.fn();
  const onRetireRequested = vi.fn((session: ProxySession, _reason: string) =>
    session.markRetired(),
  );
  const session = new ProxySession({
    socketBaseDir,
    responseTimeoutMs: timeout,
    helperCommand: { executable: "fixture-helper", args: ["--ipc"] },
    onClosed,
    onRetireRequested,
  });
  async function ready() {
    await helper.initialized;
    helper.deliver({ type: "ready", pid: 700 });
    await session.ready;
  }
  return { session, server, helper, onClosed, onRetireRequested, ready };
}

function dispatch(session: ProxySession, command: string, stdio = noPipes, detached = false) {
  const payload: SpawnDispatchPayload = {
    command,
    args: ["one arg"],
    stdio,
    detached,
    shell: false,
    cwd: "/project",
    env: { MODE: "test" },
  };
  const socketError = vi.fn();
  const events = vi.fn();
  const handle = new ProxiedChildProcess({
    command,
    args: payload.args,
    stdio,
    detached,
    killSignal: "SIGTERM",
    onRefChange: () => session.updateHelperRef(),
    onSettled: () => settle(),
  });
  handle.on("spawn", () => events("spawn"));
  handle.on("exit", (code, signal) => events("exit", code, signal));
  handle.on("error", (error) => events("error", error));
  handle.on("close", (code, signal) => events("close", code, signal));
  const settle = session.dispatch(payload, handle, socketError);
  return { handle, events, socketError, payload, settle };
}

function header(helper: Helper, id: number) {
  return encodeSocketHeader(Buffer.from(helper.init.tokenHex, "hex"), id, 1);
}

describe("proxy session boot and request routing", () => {
  it("queues until ready, omits cancelled dispatches, and keeps fast exits open for late stdout", async () => {
    const { session, helper, server, onClosed } = boot();
    expect(session.helperPid).toBeNull();
    expect(session.isAcceptingSpawns).toBe(true);
    const cancelled = dispatch(session, "cancelled");
    cancelled.settle();
    cancelled.settle();
    const running = dispatch(session, "fast", output);
    const sibling = dispatch(session, "sibling");
    await helper.initialized;
    expect(server.listen).toHaveBeenCalledExactlyOnceWith(join(dir, "s"));
    expect(boundary.chmod).toHaveBeenCalledExactlyOnceWith(dir, 0o700);
    expect(boundary.spawn).toHaveBeenCalledExactlyOnceWith("fixture-helper", ["--ipc"], {
      env: { LANG: "C", ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    expect(helper.init).toEqual({
      type: "init",
      socketPath: join(dir, "s"),
      tokenHex: expect.stringMatching(/^[a-f0-9]{32}$/),
    });
    helper.emit("message", { type: "ready", pid: "invalid" });
    expect(helper.send).toHaveBeenCalledTimes(1);
    helper.deliver({ type: "ready", pid: 700 });
    helper.deliver({ type: "ready", pid: 999 });
    await session.ready;
    expect(session.helperPid).toBe(700);
    expect(helper.send.mock.calls.slice(1)).toEqual([
      [{ type: "spawn", id: 2, ...running.payload }],
      [{ type: "spawn", id: 3, ...sibling.payload }],
    ]);
    helper.deliver({ type: "spawned", id: 3, pid: 703 });
    helper.deliver({ type: "spawned", id: 2, pid: 702 });
    helper.deliver({ type: "exit", id: 2, code: 8, signal: null });
    expect(running.events).not.toHaveBeenCalled();
    helper.deliver({ type: "exit", id: 3, code: 0, signal: null });
    expect(sibling.events.mock.calls).toEqual([["spawn"], ["exit", 0, null], ["close", 0, null]]);
    const chunks: Buffer[] = [];
    running.handle.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
    const closed = once(running.handle, "close");
    const socket = server.accept();
    const bytes = header(helper, 2);
    socket.feed(bytes.subarray(0, 7));
    expect(running.events).not.toHaveBeenCalled();
    socket.feed(Buffer.concat([bytes.subarray(7), Buffer.from("payload")]));
    socket.push(null);
    await expect(closed).resolves.toEqual([8, null]);
    expect(Buffer.concat(chunks).toString()).toBe("payload");
    expect(running.events.mock.calls).toEqual([["spawn"], ["exit", 8, null], ["close", 8, null]]);
    expect(running.handle.pid).toBe(702);
    expect(helper.channel.unref).toHaveBeenCalledTimes(1);
    expect(cancelled.events).not.toHaveBeenCalled();
    const closing = session.close();
    expect(session.close()).toBe(closing);
    await closing;
    expect(session.helperPid).toBeNull();
    expect(helper.send).toHaveBeenLastCalledWith({ type: "close" });
    expect(helper.disconnect).toHaveBeenCalledTimes(1);
    expect(helper.kill).not.toHaveBeenCalled();
    expect(server.close).toHaveBeenCalledTimes(1);
    expect(boundary.rm).toHaveBeenCalledExactlyOnceWith(dir, { recursive: true, force: true });
    expect(onClosed).toHaveBeenCalledExactlyOnceWith(session, false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects malformed, foreign, unknown and stalled headers without consuming a valid dispatch", async () => {
    const { session, server, helper, ready } = boot();
    await ready();
    const child = dispatch(session, "read", output);
    helper.deliver({ type: "spawned", id: 1, pid: 701 });
    const invalid = header(helper, 1);
    invalid.writeUInt32BE(9, 20);
    const foreign = header(helper, 1);
    foreign[0] ^= 1;
    for (const bytes of [invalid, foreign, header(helper, 92)]) {
      const rejected = server.accept();
      rejected.feed(bytes);
      expect(rejected.destroyed).toBe(true);
      expect(rejected.listenerCount("readable")).toBe(0);
    }
    const interrupted = server.accept();
    interrupted.emit("error", new Error("lost header"));
    expect(interrupted.destroyed).toBe(true);
    const stalled = server.accept();
    stalled.feed(Buffer.from([1]));
    vi.advanceTimersByTime(4999);
    expect(stalled.destroyed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(stalled.destroyed).toBe(true);
    expect(stalled.listenerCount("readable")).toBe(0);
    expect(child.events).not.toHaveBeenCalled();
    const valid = server.accept();
    const closed = once(child.handle, "close");
    valid.feed(header(helper, 1));
    helper.deliver({ type: "exit", id: 1, code: 0, signal: null });
    valid.push(null);
    await expect(closed).resolves.toEqual([0, null]);
    expect(child.events.mock.calls).toEqual([["spawn"], ["exit", 0, null], ["close", 0, null]]);
    await session.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("separates serialized spawn errors from socket retries and ignores stale replies", async () => {
    const { session, helper, ready } = boot();
    await ready();
    const failed = dispatch(session, "missing");
    const retry = dispatch(session, "retry", output);
    const serialized = {
      message: "spawn missing ENOENT",
      code: "ENOENT",
      errno: -2,
      path: "missing",
      syscall: "spawn missing",
      spawnargs: ["one arg"],
    };
    helper.deliver({
      type: "socket_error",
      id: 2,
      code: "ECONNREFUSED",
      message: "socket removed",
    });
    helper.deliver({ type: "error", id: 1, error: serialized });
    helper.deliver({ type: "error", id: 1, error: { message: "stale" } });
    helper.deliver({ type: "exit", id: 2, code: 0, signal: null });
    helper.deliver({ type: "socket_error", id: 2, message: "stale" });
    helper.deliver({ type: "spawned", id: 2, pid: 902 });
    expect(boundary.signal).toHaveBeenCalledExactlyOnceWith(902, "SIGKILL");
    expect(failed.events.mock.calls).toEqual([
      ["error", expect.objectContaining(serialized)],
      ["close", -2, null],
    ]);
    expect(retry.socketError).toHaveBeenCalledExactlyOnceWith("ECONNREFUSED", "socket removed");
    expect(retry.events).not.toHaveBeenCalled();
    expect(retry.handle.isActive).toBe(true);
    retry.handle.resetForRetry();
    const settle = session.dispatch(retry.payload, retry.handle, retry.socketError);
    helper.deliver({ type: "error", id: 3, error: { message: "retry denied", errno: -13 } });
    expect(retry.events.mock.calls).toEqual([
      ["error", expect.objectContaining({ message: "retry denied" })],
      ["close", -13, null],
    ]);
    settle();
    await session.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("mirrors ref state and retires only after the live child settles", async () => {
    const { session, helper, ready, onClosed } = boot();
    await ready();
    expect(helper.channel.unref).toHaveBeenCalledTimes(1);
    const active = dispatch(session, "active");
    active.handle.unref();
    expect(helper.channel.unref).toHaveBeenCalledTimes(2);
    active.handle.ref();
    expect(helper.ref).toHaveBeenCalledTimes(2);
    expect(helper.channel.ref).toHaveBeenCalledTimes(2);
    helper.deliver({ type: "spawned", id: 1, pid: 701 });
    session.markRetired();
    session.markRetired();
    expect(session.isRetired).toBe(true);
    expect(session.isAcceptingSpawns).toBe(false);
    expect(session.helperPid).toBeNull();
    const rejected = dispatch(session, "late");
    await new Promise<void>((resolve) => process.nextTick(resolve));
    expect(rejected.events.mock.calls).toEqual([
      ["error", expect.objectContaining({ code: "EPIPE", path: "late", syscall: "spawn late" })],
      ["close", -constants.errno.EPIPE, null],
    ]);
    expect(helper.disconnect).not.toHaveBeenCalled();
    helper.deliver({ type: "exit", id: 1, code: null, signal: "SIGTERM" });
    expect(helper.disconnect).toHaveBeenCalledTimes(1);
    await session.close();
    expect(onClosed).toHaveBeenCalledExactlyOnceWith(session, false);
    expect(active.events.mock.calls).toEqual([
      ["spawn"],
      ["exit", null, "SIGTERM"],
      ["close", null, "SIGTERM"],
    ]);
  });
});
