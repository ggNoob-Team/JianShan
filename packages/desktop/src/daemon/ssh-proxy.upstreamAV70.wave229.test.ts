import { Duplex, PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

class MemoryServer extends EventEmitter {
  closed = false;
  listening = false;
  readonly port = 43123;

  listen(_port: number, _host: string, callback: () => void): this {
    this.listening = true;
    callback();
    return this;
  }

  address(): { port: number } {
    return { port: this.port };
  }

  close(callback?: (error?: Error) => void): this {
    this.closed = true;
    this.listening = false;
    callback?.();
    return this;
  }
}

class MemorySocket extends Duplex {
  readonly clientWrites: string[] = [];

  _read(): void {}

  _write(
    chunk: Buffer | string,
    _encoding: BufferEncoding,
    callback: (error?: Error) => void,
  ): void {
    this.clientWrites.push(chunk.toString());
    callback();
  }

  pushFromClient(value: string): void {
    this.push(value);
  }
}

class MemoryChild extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  killed = false;

  kill(): boolean {
    this.killed = true;
    return true;
  }
}

const mocks = vi.hoisted(() => ({
  createServer: vi.fn(),
  spawn: vi.fn(),
}));

vi.mock("node:net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:net")>()),
  createServer: mocks.createServer,
}));

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: mocks.spawn,
}));

let createSshProxy: typeof import("./ssh-proxy.js").createSshProxy;
let buildSshProxyArgs: typeof import("./ssh-proxy.js").buildSshProxyArgs;
let buildSshSpawnEnv: typeof import("./ssh-proxy.js").buildSshSpawnEnv;
let resolveSshFailureDetail: typeof import("./ssh-proxy.js").resolveSshFailureDetail;

beforeAll(async () => {
  ({ createSshProxy, buildSshProxyArgs, buildSshSpawnEnv, resolveSshFailureDetail } =
    await import("./ssh-proxy.js"));
});

beforeEach(() => {
  mocks.createServer.mockReset();
  mocks.spawn.mockReset();
});

function prepare(): {
  server: MemoryServer;
  child: MemoryChild;
  accept(socket: Duplex): void;
} {
  const server = new MemoryServer();
  const child = new MemoryChild();
  let accept: ((socket: Duplex) => void) | undefined;
  mocks.createServer.mockImplementation((handler: (socket: Duplex) => void) => {
    accept = handler;
    return server;
  });
  mocks.spawn.mockReturnValue(child);
  return {
    server,
    child,
    accept(socket: Duplex) {
      if (!accept) throw new Error("Server handler was not installed");
      accept(socket);
    },
  };
}

describe("ssh proxy upstream AV70", () => {
  it("builds a validated direct stream command and rejects unsafe targets", () => {
    expect(buildSshProxyArgs({ host: "dev@example.test" })).toEqual([
      "-T",
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=10",
      "-o",
      "ClearAllForwardings=yes",
      "-o",
      "ExitOnForwardFailure=yes",
      "-W",
      "127.0.0.1:6767",
      "dev@example.test",
    ]);
    expect(
      buildSshProxyArgs({ host: "dev@example.test", sshPort: 2222, daemonPort: 7000 }),
    ).toContain("127.0.0.1:7000");
    expect(() => buildSshProxyArgs({ host: "bad host" })).toThrow("SSH host is invalid");
    expect(() => buildSshProxyArgs({ host: "dev.example", sshPort: 0 })).toThrow(
      "SSH port must be between 1 and 65535",
    );
  });

  it("sanitizes the SSH child environment without mutating the caller environment", () => {
    const base = {
      PATH: "/bin",
      ELECTRON_RUN_AS_NODE: "1",
      ELECTRON_NO_ATTACH_CONSOLE: "1",
      PASEO_DESKTOP_MANAGED: "true",
    };

    const env = buildSshSpawnEnv(base, "linux");

    expect(env).toEqual(base);
    expect(base).toEqual({
      PATH: "/bin",
      ELECTRON_RUN_AS_NODE: "1",
      ELECTRON_NO_ATTACH_CONSOLE: "1",
      PASEO_DESKTOP_MANAGED: "true",
    });
  });

  it("allocates an in-memory websocket endpoint before accepting a tunnel", async () => {
    const { server } = prepare();

    const endpoint = await createSshProxy({ host: "dev@example.test", daemonPort: 7000 });

    expect(endpoint.url).toBe("ws://127.0.0.1:43123/ws");
    expect(server.listening).toBe(true);
    expect(mocks.spawn).not.toHaveBeenCalled();
    endpoint.close();
    expect(server.closed).toBe(true);
  });

  it("starts one SSH child per accepted in-memory socket and pipes both directions", async () => {
    const { child, accept } = prepare();
    const socket = new MemorySocket();
    const childWrites: string[] = [];
    child.stdin.on("data", (chunk: Buffer | string) => childWrites.push(chunk.toString()));

    const endpoint = await createSshProxy({ host: "dev@example.test", daemonPort: 7000 });
    accept(socket);
    expect(mocks.spawn).toHaveBeenCalledWith(
      "ssh",
      expect.arrayContaining(["-W", "127.0.0.1:7000", "dev@example.test"]),
      expect.objectContaining({ stdio: ["pipe", "pipe", "pipe"], windowsHide: true }),
    );

    socket.pushFromClient("request-by-client");
    child.stdout.push("response-by-ssh");
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(childWrites).toEqual(["request-by-client"]);
    expect(socket.clientWrites).toEqual(["response-by-ssh"]);
    endpoint.close();
  });

  it("records bounded SSH stderr and reports a non-zero child exit to the endpoint", async () => {
    const { child, accept } = prepare();
    const socket = new MemorySocket();
    const socketErrors: string[] = [];
    socket.on("error", (error: Error) => socketErrors.push(error.message));
    const endpoint = await createSshProxy({ host: "dev@example.test" });
    accept(socket);

    child.stderr.push("permission denied\n");
    child.emit("exit", 255, null);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(endpoint.failureDetail()).toBe("permission denied");
    expect(socketErrors).toEqual(["permission denied"]);
    endpoint.close();
  });

  it("recovers failure detail from an exit signal and clears it only through a fresh endpoint", async () => {
    const { child, accept } = prepare();
    const socket = new PassThrough();
    socket.on("error", () => undefined);
    const endpoint = await createSshProxy({ host: "dev@example.test" });
    accept(socket);
    child.emit("exit", null, "SIGTERM");

    expect(endpoint.failureDetail()).toBe("ssh exited with signal SIGTERM");
    expect(resolveSshFailureDetail(null, "  stderr detail  ")).toBe("stderr detail");
    expect(resolveSshFailureDetail("explicit failure", "stderr detail")).toBe("explicit failure");
    endpoint.close();
  });

  it("kills the child when the client socket closes and close is idempotent", async () => {
    const { child, accept, server } = prepare();
    const socket = new PassThrough();
    const endpoint = await createSshProxy({ host: "dev@example.test" });
    accept(socket);
    socket.emit("close");
    expect(child.killed).toBe(true);

    endpoint.close();
    endpoint.close();
    expect(server.closed).toBe(true);
    expect(child.killed).toBe(true);
  });

  it("rejects a server listen error and cleans the in-memory server", async () => {
    const server = new MemoryServer();
    mocks.createServer.mockReturnValue(server);
    server.listen = function listenWithError(): MemoryServer {
      this.emit("error", new Error("address unavailable"));
      return this;
    };

    const proxy = createSshProxy({ host: "dev@example.test" });

    await expect(proxy).rejects.toThrow("address unavailable");
    expect(server.closed).toBe(true);
  });
});
