import type { SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonToHelperMessage, HelperToDaemonMessage } from "./protocol.js";
import { ProxySession } from "./proxy-session.js";

const boundary = vi.hoisted(() => ({
  spawn: vi.fn<(command: string, args: string[], options: SpawnOptions) => MemoryHelper>(),
  createServer: vi.fn<(accept: (socket: Socket) => void) => MemoryServer>(),
  mkdir: vi.fn<() => Promise<void>>(),
  mkdtemp: vi.fn<(prefix: string) => Promise<string>>(),
  chmod: vi.fn<() => Promise<void>>(),
  rm: vi.fn<() => Promise<void>>(),
}));

vi.mock("node:child_process", () => ({ spawn: boundary.spawn }));
vi.mock("./worker-source.js", () => ({ WORKER_SOURCE: "memory-worker" }));
vi.mock("node:fs/promises", () => ({
  mkdir: boundary.mkdir,
  mkdtemp: boundary.mkdtemp,
  chmod: boundary.chmod,
  rm: boundary.rm,
}));
vi.mock("node:net", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:net")>();
  return { Socket: actual.Socket, default: { createServer: boundary.createServer } };
});
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    constants: actual.constants,
    default: { constants: actual.constants, tmpdir: () => "/fallback" },
  };
});

class MemoryServer extends EventEmitter {
  readonly listen = vi.fn(() => this.emit("listening"));
  readonly close = vi.fn(() => this.emit("close"));
  readonly unref = vi.fn();
}

class MemoryHelper extends EventEmitter {
  connected = true;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  exitOnDisconnect = true;
  readonly channel = { ref: vi.fn(), unref: vi.fn() };
  readonly ref = vi.fn();
  readonly unref = vi.fn();
  readonly kill = vi.fn((signal: NodeJS.Signals) => {
    this.signalCode = signal;
    this.connected = false;
    this.emit("exit", null, signal);
  });
  readonly disconnect = vi.fn(() => {
    this.connected = false;
    this.emit("disconnect");
    if (this.exitOnDisconnect) this.exit(0);
  });
  readonly initialized = new Promise<void>((resolve) => this.once("init", resolve));
  readonly send = vi.fn((message: DaemonToHelperMessage) => {
    if (message.type === "init") this.emit("init");
    return true;
  });

  get init(): Extract<DaemonToHelperMessage, { type: "init" }> {
    const message = this.send.mock.calls[0]?.[0];
    if (!message || message.type !== "init") throw new Error("Missing helper init");
    return message;
  }

  exit(code: number): void {
    this.exitCode = code;
    this.connected = false;
    this.emit("exit", code, null);
  }

  deliver(message: HelperToDaemonMessage): void {
    this.emit("message", message);
  }
}

function makeSession(
  input: {
    socketBaseDir?: string;
    responseTimeoutMs?: number;
    logger?: { warn?: (fields: Record<string, unknown>, message: string) => void };
  } = {},
) {
  const helper = new MemoryHelper();
  const server = new MemoryServer();
  boundary.createServer.mockImplementationOnce((accept) => {
    server.on("connection", accept);
    return server;
  });
  boundary.spawn.mockReturnValueOnce(helper);
  const onClosed = vi.fn();
  const onRetireRequested = vi.fn();
  const session = new ProxySession({
    socketBaseDir: input.socketBaseDir,
    responseTimeoutMs: input.responseTimeoutMs ?? 100,
    helperCommand: { executable: "memory-helper", args: ["--memory"] },
    logger: input.logger,
    onClosed,
    onRetireRequested,
  });
  return { session, helper, server, onClosed, onRetireRequested };
}

async function makeReady(input: Parameters<typeof makeSession>[0] = {}) {
  const fixture = makeSession(input);
  await fixture.helper.initialized;
  fixture.helper.deliver({ type: "ready", pid: 700 });
  await fixture.session.ready;
  return fixture;
}

beforeEach(() => {
  vi.clearAllMocks();
  boundary.mkdir.mockResolvedValue(undefined);
  boundary.mkdtemp.mockImplementation(async (prefix) => `${prefix}memory`);
  boundary.chmod.mockResolvedValue(undefined);
  boundary.rm.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ProxySession upstream AI70 Wave223", () => {
  it("falls back from an overlong preferred socket base and boots through the memory helper", async () => {
    const fixture = makeSession({ socketBaseDir: `${"x".repeat(120)}/too-long` });
    const starting = fixture.session.ready;
    await fixture.helper.initialized;
    fixture.helper.deliver({ type: "ready", pid: 701 });
    await starting;

    expect(boundary.mkdir).toHaveBeenCalledWith("/fallback", { recursive: true });
    expect(fixture.server.listen).toHaveBeenCalledWith("/fallback/pl-memory/s");
    expect(fixture.session.helperPid).toBe(701);
    expect(fixture.session.isAcceptingSpawns).toBe(true);
    await fixture.session.close();
    expect(fixture.onClosed).toHaveBeenCalledWith(fixture.session, false);
  });

  it("cleans the socket server and reports a helper startup error without leaving a ready session", async () => {
    const fixture = makeSession();
    const failure = new Error("helper refused to start");
    const starting = fixture.session.ready;
    await fixture.helper.initialized;
    fixture.helper.emit("error", failure);

    await expect(starting).rejects.toBe(failure);
    expect(fixture.session.helperPid).toBeNull();
    expect(fixture.session.isAcceptingSpawns).toBe(false);
    expect(fixture.server.close).toHaveBeenCalledTimes(1);
    expect(boundary.rm).toHaveBeenCalledWith("/fallback/pl-memory", {
      recursive: true,
      force: true,
    });
    expect(fixture.onClosed).toHaveBeenCalledWith(fixture.session, true);
  });

  it("logs post-listen server errors while retaining the ready helper", async () => {
    const logger = { warn: vi.fn() };
    const fixture = await makeReady({ logger });
    const serverFailure = new Error("memory socket warning");
    fixture.server.emit("error", serverFailure);

    expect(logger.warn).toHaveBeenCalledWith(
      { err: serverFailure },
      "Process launcher Unix socket server error",
    );
    expect(fixture.session.helperPid).toBe(700);
    await fixture.session.close();
  });

  it("force-kills a helper that ignores graceful close and still releases the socket directory", async () => {
    vi.useFakeTimers();
    const fixture = await makeReady();
    fixture.helper.exitOnDisconnect = false;

    const closing = fixture.session.close();
    await Promise.resolve();
    vi.advanceTimersByTime(2_000);
    await closing;

    expect(fixture.helper.send).toHaveBeenLastCalledWith({ type: "close" });
    expect(fixture.helper.kill).toHaveBeenCalledWith("SIGKILL");
    expect(fixture.server.close).toHaveBeenCalledTimes(1);
    expect(boundary.rm).toHaveBeenCalledWith("/fallback/pl-memory", {
      recursive: true,
      force: true,
    });
    expect(fixture.session.helperPid).toBeNull();
  });
});
