import type { SpawnOptions } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  createProcessLauncher,
  type ProcessLauncher,
  type ProcessLauncherHelperCommand,
} from "./index.js";
import {
  encodeSocketHeader,
  type DaemonToHelperMessage,
  type HelperToDaemonMessage,
} from "./internal/protocol.js";

const boundary = vi.hoisted(() => ({
  spawn: vi.fn<(command: string, args: string[], options: SpawnOptions) => MemoryHelper>(),
  createServer: vi.fn<(accept: (socket: Socket) => void) => MemoryServer>(),
  mkdir: vi.fn(),
  mkdtemp: vi.fn(),
  chmod: vi.fn(),
  rm: vi.fn(),
  helpers: [] as MemoryHelper[],
  servers: [] as MemoryServer[],
}));

vi.mock("node:child_process", async () => {
  const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  return { ...actual, spawn: boundary.spawn };
});
vi.mock("node:fs/promises", () => ({
  mkdir: boundary.mkdir,
  mkdtemp: boundary.mkdtemp,
  chmod: boundary.chmod,
  rm: boundary.rm,
}));
vi.mock("node:net", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:net")>();
  return { ...actual, Socket: actual.Socket, default: { createServer: boundary.createServer } };
});
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    ...actual,
    constants: actual.constants,
    default: { constants: actual.constants, tmpdir: () => "/virtual-tmp" },
  };
});

class MemorySocket extends Socket {
  override _read(): void {}

  feed(bytes: Buffer): void {
    this.push(bytes);
    this.emit("readable");
  }
}

class MemoryServer extends EventEmitter {
  readonly listen = vi.fn((socketPath: string) => {
    this.emit("listening");
    return socketPath;
  });
  readonly close = vi.fn(() => {
    this.emit("close");
  });
  readonly unref = vi.fn();

  accept(): MemorySocket {
    const socket = new MemorySocket();
    this.emit("connection", socket);
    return socket;
  }
}

class MemoryHelper extends EventEmitter {
  connected = true;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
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
    this.exitCode = 0;
    this.emit("disconnect");
    this.emit("exit", 0, null);
  });
  readonly initialized = new Promise<void>((resolve) => this.once("init", resolve));
  readonly send = vi.fn((message: DaemonToHelperMessage) => {
    if (message.type === "init") this.emit("init");
    return true;
  });

  get init(): Extract<DaemonToHelperMessage, { type: "init" }> {
    const first = this.send.mock.calls[0]?.[0];
    if (!first || first.type !== "init") throw new Error("Missing helper init");
    return first;
  }

  deliver(message: HelperToDaemonMessage): void {
    this.emit("message", message);
  }
}

const helperCommand: ProcessLauncherHelperCommand = {
  executable: "memory-helper",
  args: ["--in-memory"],
};

beforeEach(() => {
  vi.clearAllMocks();
  boundary.helpers.length = 0;
  boundary.servers.length = 0;
  boundary.mkdir.mockResolvedValue(undefined);
  boundary.mkdtemp.mockResolvedValue("/virtual-tmp/pl-memory");
  boundary.chmod.mockResolvedValue(undefined);
  boundary.rm.mockResolvedValue(undefined);
  boundary.createServer.mockImplementation((accept) => {
    const server = new MemoryServer();
    server.on("connection", accept);
    boundary.servers.push(server);
    return server;
  });
  boundary.spawn.mockImplementation(() => {
    const helper = new MemoryHelper();
    boundary.helpers.push(helper);
    return helper;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function boot(): Promise<{
  launcher: ProcessLauncher;
  helper: MemoryHelper;
  server: MemoryServer;
}> {
  const launcher = createProcessLauncher({
    mode: "proxy",
    socketBaseDir: "/virtual-tmp",
    helperCommand,
    responseTimeoutMs: 500,
  });
  const starting = launcher.start();
  await vi.waitFor(() => expect(boundary.helpers).toHaveLength(1));
  const helper = boundary.helpers[0];
  if (!helper) throw new Error("Helper was not created");
  await helper.initialized;
  helper.deliver({ type: "ready", pid: 700 });
  await starting;
  const server = boundary.servers[0];
  if (!server) throw new Error("Server was not created");
  return { launcher, helper, server };
}

function requestId(helper: MemoryHelper): number {
  const request = helper.send.mock.calls.find(([message]) => message.type === "spawn")?.[0];
  if (!request || request.type !== "spawn") throw new Error("Missing spawn request");
  return request.id;
}

function connectStdio(
  server: MemoryServer,
  helper: MemoryHelper,
  id: number,
  fd: 0 | 1 | 2,
  data: string,
): MemorySocket {
  const socket = server.accept();
  socket.feed(encodeSocketHeader(Buffer.from(helper.init.tokenHex, "hex"), id, fd));
  socket.push(Buffer.from(data));
  socket.push(null);
  return socket;
}

describe("public process launcher with in-memory OS boundaries", () => {
  test("starts through the public proxy entry and completes a child lifecycle without a real process", async () => {
    const { launcher, helper } = await boot();
    const child = launcher.spawn("memory-command", ["hello"], {
      cwd: "/virtual-worktree",
      env: { TEST_MODE: "memory" },
      stdio: "ignore",
    });
    const closed = once(child, "close");
    const id = requestId(helper);

    helper.deliver({ type: "spawned", id, pid: 701 });
    helper.deliver({ type: "exit", id, code: 0, signal: null });

    await expect(closed).resolves.toEqual([0, null]);
    expect(helper.send.mock.calls).toContainEqual([
      expect.objectContaining({
        type: "spawn",
        command: "memory-command",
        args: ["hello"],
        cwd: "/virtual-worktree",
        env: { TEST_MODE: "memory" },
        stdio: ["ignore", "ignore", "ignore"],
      }),
    ]);
    await launcher.close();
  });

  test("spawn forwards piped stdout and stderr and preserves exit-before-close lifecycle", async () => {
    const { launcher, helper, server } = await boot();
    const child = launcher.spawn("memory-command", ["piped"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const events: string[] = [];
    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("spawn", () => events.push("spawn"));
    child.on("exit", (code, signal) => events.push(`exit:${String(code)}:${String(signal)}`));
    child.on("close", (code, signal) => events.push(`close:${String(code)}:${String(signal)}`));
    const closed = once(child, "close");
    const id = requestId(helper);

    helper.deliver({ type: "spawned", id, pid: 703 });
    connectStdio(server, helper, id, 1, "stdout\n");
    connectStdio(server, helper, id, 2, "stderr\n");
    helper.deliver({ type: "exit", id, code: 0, signal: null });

    await expect(closed).resolves.toEqual([0, null]);
    expect(Buffer.concat(stdout).toString()).toBe("stdout\n");
    expect(Buffer.concat(stderr).toString()).toBe("stderr\n");
    expect(events).toEqual(["spawn", "exit:0:null", "close:0:null"]);
    await launcher.close();
  });

  test("execFile resolves captured stdout and stderr through the public proxy entry", async () => {
    const { launcher, helper, server } = await boot();
    const result = launcher.execFile("memory-command", ["capture"]);
    const id = requestId(helper);

    helper.deliver({ type: "spawned", id, pid: 704 });
    connectStdio(server, helper, id, 1, "captured stdout\n");
    connectStdio(server, helper, id, 2, "captured stderr\n");
    helper.deliver({ type: "exit", id, code: 0, signal: null });

    await expect(result).resolves.toEqual({
      stdout: "captured stdout\n",
      stderr: "captured stderr\n",
    });
    await launcher.close();
  });

  test("execFile surfaces helper spawn errors through the public promise", async () => {
    const { launcher, helper } = await boot();
    const failed = launcher.execFile("missing-command", ["arg"]);
    const failedId = requestId(helper);
    helper.deliver({
      type: "error",
      id: failedId,
      error: {
        message: "spawn missing-command ENOENT",
        code: "ENOENT",
        errno: -2,
        path: "missing-command",
        syscall: "spawn missing-command",
        spawnargs: ["missing-command", "arg"],
      },
    });
    await expect(failed).rejects.toMatchObject({
      message: "spawn missing-command ENOENT",
      code: "ENOENT",
      errno: -2,
      path: "missing-command",
      cmd: "missing-command arg",
      stdout: "",
      stderr: "",
    });
    await launcher.close();
  });

  test("an already-canceled execFile never sends a spawn request and keeps its abort reason", async () => {
    const { launcher, helper } = await boot();
    const controller = new AbortController();
    controller.abort("user canceled");

    await expect(
      launcher.execFile("memory-command", ["cancel"], { signal: controller.signal }),
    ).rejects.toMatchObject({
      name: "AbortError",
      code: "ABORT_ERR",
      cause: "user canceled",
    });
    expect(helper.send.mock.calls.filter(([message]) => message.type === "spawn")).toEqual([]);
    await launcher.close();
  });

  test("close is idempotent and cleans the in-memory helper, server, and socket directory", async () => {
    const { launcher, helper, server } = await boot();

    await Promise.all([launcher.close(), launcher.close()]);
    expect(helper.send).toHaveBeenLastCalledWith({ type: "close" });
    expect(helper.disconnect).toHaveBeenCalledTimes(1);
    expect(server.close).toHaveBeenCalledTimes(1);
    expect(boundary.rm).toHaveBeenCalledWith("/virtual-tmp/pl-memory", {
      recursive: true,
      force: true,
    });
    expect(launcher.helperPid).toBeNull();
    await launcher.close();
    expect(helper.disconnect).toHaveBeenCalledTimes(1);
  });
});
