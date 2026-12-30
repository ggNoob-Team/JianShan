import { EventEmitter } from "node:events";
import { createServer as createHttpServer } from "node:http";
import type { Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fsState, MemoryNetServer, createConnectionMock, createServerMock } = vi.hoisted(() => {
  interface MemoryStats {
    uid: number;
    mode: number;
    ino: number;
    dev: number;
    kind: "directory" | "socket" | "file";
    isDirectory(): boolean;
    isSocket(): boolean;
  }

  class MemorySocket {
    readonly listeners = new Map<string, Array<() => void>>();
    pauseCalls = 0;
    destroyCalls = 0;

    once(event: string, listener: () => void): this {
      const listeners = this.listeners.get(event) ?? [];
      listeners.push(listener);
      this.listeners.set(event, listeners);
      return this;
    }

    pause(): this {
      this.pauseCalls += 1;
      return this;
    }

    destroy(): void {
      this.destroyCalls += 1;
      for (const listener of this.listeners.get("close") ?? []) listener();
      this.listeners.delete("close");
    }
  }

  class MemoryNetServerImpl {
    static readonly instances: MemoryNetServerImpl[] = [];
    static failNextListen = false;
    readonly acceptedHandler: (socket: MemorySocket) => void;
    readonly errorListeners: Array<(error: Error) => void> = [];
    readonly noArgListeners = new Map<"listening" | "close", Array<() => void>>();
    readonly listenOptions: Array<{ path: string; readableAll: boolean; writableAll: boolean }> =
      [];
    listening = false;
    closeCalls = 0;

    constructor(acceptedHandler: (socket: MemorySocket) => void) {
      this.acceptedHandler = acceptedHandler;
      MemoryNetServerImpl.instances.push(this);
    }

    static reset(): void {
      MemoryNetServerImpl.instances.length = 0;
      MemoryNetServerImpl.failNextListen = false;
    }

    once(event: "error", listener: (error: Error) => void): this;
    once(event: "listening" | "close", listener: () => void): this;
    once(
      event: "error" | "listening" | "close",
      listener: ((error: Error) => void) | (() => void),
    ): this {
      if (event === "error") this.errorListeners.push(listener as (error: Error) => void);
      else {
        const listeners = this.noArgListeners.get(event) ?? [];
        listeners.push(listener as () => void);
        this.noArgListeners.set(event, listeners);
      }
      return this;
    }

    off(event: "error", listener: (error: Error) => void): this;
    off(event: "listening" | "close", listener: () => void): this;
    off(
      event: "error" | "listening" | "close",
      listener: ((error: Error) => void) | (() => void),
    ): this {
      if (event === "error") {
        const index = this.errorListeners.indexOf(listener as (error: Error) => void);
        if (index >= 0) this.errorListeners.splice(index, 1);
      } else {
        const listeners = this.noArgListeners.get(event) ?? [];
        this.noArgListeners.set(
          event,
          listeners.filter((candidate) => candidate !== listener),
        );
      }
      return this;
    }

    emit(event: "error", error: Error): void;
    emit(event: "listening" | "close"): void;
    emit(event: "error" | "listening" | "close", error?: Error): void {
      if (event === "error") {
        const listeners = this.errorListeners.splice(0);
        for (const listener of listeners) listener(error ?? new Error("memory server error"));
        return;
      }
      const listeners = this.noArgListeners.get(event) ?? [];
      this.noArgListeners.delete(event);
      for (const listener of listeners) listener();
    }

    listen(
      options: { path: string; readableAll: boolean; writableAll: boolean },
      callback: () => void,
    ): this {
      this.listenOptions.push(options);
      queueMicrotask(() => {
        if (MemoryNetServerImpl.failNextListen) {
          MemoryNetServerImpl.failNextListen = false;
          this.emit("error", new Error("memory bind failed"));
          return;
        }
        this.listening = true;
        memoryFsState.endpoint = {
          uid: memoryFsState.uid,
          mode: 0o777,
          ino: memoryFsState.nextIno++,
          dev: 9,
          kind: "socket",
          isDirectory: () => false,
          isSocket: () => true,
        };
        callback();
      });
      return this;
    }

    close(callback: () => void): this {
      this.closeCalls += 1;
      this.listening = false;
      queueMicrotask(callback);
      return this;
    }

    connect(socket = new MemorySocket()): MemorySocket {
      this.acceptedHandler(socket);
      return socket;
    }
  }

  const memoryFsState = {
    uid: 501,
    nextIno: 100,
    directory: null as MemoryStats | null,
    endpoint: null as MemoryStats | null,
    unlinkCalls: [] as string[],
    chmodCalls: [] as Array<{ path: string; mode: number }>,
    mkdirCalls: [] as Array<{ path: string; mode: number; recursive: boolean }>,
    probeMode: "missing" as "missing" | "refused" | "in-use" | "changed",
  };

  const connectionFactory = vi.fn((_path: string, connected: () => void) => {
    const probe = Object.assign(new EventEmitter(), { destroy: vi.fn() });
    queueMicrotask(() => {
      if (memoryFsState.probeMode === "refused") {
        const error = new Error("connection refused");
        Object.assign(error, { code: "ECONNREFUSED" });
        probe.emit("error", error);
      } else if (memoryFsState.probeMode === "in-use") {
        connected();
      }
    });
    return probe;
  });

  const serverFactory = vi.fn(
    (handler: (socket: MemorySocket) => void) => new MemoryNetServerImpl(handler),
  );

  return {
    fsState: memoryFsState,
    MemoryNetServer: MemoryNetServerImpl,
    createConnectionMock: connectionFactory,
    createServerMock: serverFactory,
  };
});

vi.mock("node:net", () => ({
  createConnection: createConnectionMock,
  createServer: createServerMock,
}));
vi.mock("node:fs/promises", () => ({
  chmod: vi.fn(async (path: string, mode: number) => {
    fsState.chmodCalls.push({ path, mode });
    if (fsState.endpoint) fsState.endpoint.mode = mode;
    if (fsState.directory) fsState.directory.mode = mode;
  }),
  lstat: vi.fn(
    async (
      path: string,
    ): Promise<{
      uid: number;
      mode: number;
      ino: number;
      dev: number;
      isDirectory(): boolean;
      isSocket(): boolean;
    }> => {
      if (path.endsWith("/paseo")) {
        if (!fsState.directory) {
          const error = new Error("missing directory");
          Object.assign(error, { code: "ENOENT" });
          throw error;
        }
        return fsState.directory;
      }
      if (!fsState.endpoint) {
        if (fsState.probeMode === "missing") {
          const error = new Error("missing endpoint");
          Object.assign(error, { code: "ENOENT" });
          throw error;
        }
        if (fsState.probeMode === "changed") {
          return {
            uid: fsState.uid,
            mode: 0o600,
            ino: fsState.nextIno++,
            dev: 9,
            isDirectory: () => false,
            isSocket: () => true,
          };
        }
      }
      if (fsState.endpoint) {
        return {
          ...fsState.endpoint,
          isDirectory: () => fsState.endpoint?.kind === "directory",
          isSocket: () => fsState.endpoint?.kind === "socket",
        };
      }
      return {
        uid: fsState.uid,
        mode: 0o600,
        ino: 100,
        dev: 9,
        isDirectory: () => false,
        isSocket: () => false,
      };
    },
  ),
  mkdir: vi.fn(async (_path: string, options: { recursive: boolean; mode: number }) => {
    fsState.mkdirCalls.push({ path: _path, ...options });
    fsState.directory = {
      uid: fsState.uid,
      mode: options.mode,
      ino: fsState.nextIno++,
      dev: 9,
      kind: "directory",
      isDirectory: () => true,
      isSocket: () => false,
    };
  }),
  unlink: vi.fn(async (path: string) => {
    fsState.unlinkCalls.push(path);
    fsState.endpoint = null;
  }),
}));

import {
  isOwnerSocket,
  isUnixOwnerEndpoint,
  removeStaleUnixSocket,
  startOwnerListener,
} from "./owner-ipc.js";

function resetMemory(): void {
  fsState.uid = 501;
  fsState.nextIno = 100;
  fsState.directory = null;
  fsState.endpoint = null;
  fsState.unlinkCalls.length = 0;
  fsState.chmodCalls.length = 0;
  fsState.mkdirCalls.length = 0;
  fsState.probeMode = "missing";
  MemoryNetServer.reset();
  createConnectionMock.mockClear();
  createServerMock.mockClear();
}

describe("owner IPC public contract", () => {
  beforeEach(resetMemory);

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("recognizes only the normalized Unix owner endpoint and rejects Windows or unknown paths", () => {
    const home = "/workspaces/paseo";
    const options = {
      platform: "linux" as NodeJS.Platform,
      env: {},
      tmpDir: "/tmp/runtime",
      uid: 501,
    };

    expect(
      isUnixOwnerEndpoint(home, "/tmp/runtime/paseo-501/owner-3a2d3e535329d465.sock", options),
    ).toBe(true);
    expect(isUnixOwnerEndpoint(home, "/tmp/runtime/paseo-501/not-owner.sock", options)).toBe(false);
    expect(
      isUnixOwnerEndpoint(home, "\\\\.\\pipe\\paseo-owner-secret", { platform: "win32" }),
    ).toBe(false);
    expect(isOwnerSocket({} as Socket)).toBe(false);
  });

  it("marks only ready accepted sockets, forwards them, and releases resources on close", async () => {
    const httpServer = createHttpServer();
    httpServer.removeAllListeners("connection");
    const observed = new Promise<boolean>((resolve) => {
      httpServer.once("connection", (socket) => resolve(isOwnerSocket(socket)));
    });
    const listener = await startOwnerListener("/home/paseo", httpServer, {
      env: { XDG_RUNTIME_DIR: "/runtime" },
      uid: fsState.uid,
    });

    expect(listener).not.toBeNull();
    expect(fsState.mkdirCalls).toEqual([{ path: "/runtime/paseo", recursive: true, mode: 0o700 }]);
    expect(fsState.chmodCalls).toEqual([
      { path: "/runtime/paseo/owner-390e8fc04e5385ac.sock", mode: 0o600 },
    ]);

    const server = MemoryNetServer.instances[0];
    const heldSocket = server.connect();
    expect(heldSocket.pauseCalls).toBe(0);
    expect(await observed).toBe(true);

    await listener!.close();
    expect(heldSocket.destroyCalls).toBe(1);
    expect(server.closeCalls).toBe(1);
    expect(fsState.unlinkCalls).toHaveLength(1);
    await listener!.close();
    expect(server.closeCalls).toBe(1);
  });

  it("rejects unknown objects without deleting them or probing a non-socket", async () => {
    fsState.probeMode = "missing";
    fsState.endpoint = {
      uid: fsState.uid,
      mode: 0o600,
      ino: fsState.nextIno++,
      dev: 9,
      kind: "file",
      isDirectory: () => false,
      isSocket: () => false,
    };

    await expect(removeStaleUnixSocket("/runtime/paseo-501/owner.sock")).rejects.toThrow(
      "non-socket endpoint",
    );
    expect(fsState.unlinkCalls).toEqual([]);
    expect(createConnectionMock).not.toHaveBeenCalled();
  });

  it("removes a refused stale socket only after the probe and preserves a live endpoint", async () => {
    fsState.endpoint = {
      uid: fsState.uid,
      mode: 0o600,
      ino: fsState.nextIno++,
      dev: 9,
      kind: "socket",
      isDirectory: () => false,
      isSocket: () => true,
    };
    fsState.probeMode = "refused";

    await expect(removeStaleUnixSocket("/runtime/paseo-501/owner.sock")).resolves.toBeUndefined();
    expect(createConnectionMock).toHaveBeenCalledTimes(1);
    expect(fsState.unlinkCalls).toEqual(["/runtime/paseo-501/owner.sock"]);

    fsState.endpoint = {
      uid: fsState.uid,
      mode: 0o600,
      ino: fsState.nextIno++,
      dev: 9,
      kind: "socket",
      isDirectory: () => false,
      isSocket: () => true,
    };
    fsState.probeMode = "in-use";
    await expect(removeStaleUnixSocket("/runtime/paseo-501/owner.sock")).rejects.toThrow(
      "Unix socket is in use",
    );
    expect(fsState.unlinkCalls).toHaveLength(1);
  });

  it("rejects a startup bind failure and recovers on the next attempt", async () => {
    MemoryNetServer.failNextListen = true;
    const first = await startOwnerListener("/home/paseo", createHttpServer(), {
      env: { XDG_RUNTIME_DIR: "/runtime" },
      uid: fsState.uid,
    }).catch((error: unknown) => error);
    expect(first).toBeInstanceOf(Error);
    expect((first as Error).message).toBe("memory bind failed");

    const recovered = await startOwnerListener("/home/paseo", createHttpServer(), {
      env: { XDG_RUNTIME_DIR: "/runtime" },
      uid: fsState.uid,
    });
    expect(recovered).not.toBeNull();
    expect(MemoryNetServer.instances).toHaveLength(2);
    await recovered!.close();
  });
});
