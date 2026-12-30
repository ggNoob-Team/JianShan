import { Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectTerminalWorker } from "./terminal-worker-client.js";
import type { TerminalWorkerRecord } from "./terminal-worker-record.js";
import { createTerminalWorkerRecordPublisher } from "./terminal-worker-record-publisher.js";
import { FrameDecoder, encodeFrame } from "./terminal-worker-frames.js";
import {
  TERMINAL_WORKER_PROTOCOL_VERSION,
  type TerminalWorkerToParentMessage,
} from "./terminal-worker-protocol.js";

const boundary = vi.hoisted(() => ({
  createConnection: vi.fn<(path: string) => MemorySocket>(),
}));
vi.mock("node:net", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:net")>();
  return { ...actual, createConnection: boundary.createConnection };
});

class MemorySocket extends Socket {
  readonly writes: Buffer[] = [];
  override _read(): void {}

  override _write(
    chunk: Buffer | string,
    encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    this.writes.push(Buffer.isBuffer(chunk) ? Buffer.from(chunk) : Buffer.from(chunk, encoding));
    callback();
  }

  override _final(callback: (error?: Error | null) => void): void {
    callback();
  }
}

function workerRecord(): TerminalWorkerRecord {
  return {
    recordId: "record-1",
    pid: 1234,
    bootId: null,
    createdAt: "2027-01-01T00:00:00.000Z",
    protocolVersion: 1,
    paseoVersion: "test",
    socketPath: "/memory/worker.sock",
    secret: "secret",
    terminals: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  boundary.createConnection.mockImplementation(() => new MemorySocket());
});

afterEach(() => {
  vi.useRealTimers();
});

describe("terminal worker client and record publisher upstream AI70 Wave242", () => {
  it("authenticates over an in-memory framed socket, sends requests, receives events, and disconnects", async () => {
    const socket = new MemorySocket();
    boundary.createConnection.mockReturnValue(socket);
    const connected = connectTerminalWorker({
      socketPath: "/memory/worker.sock",
      secret: "secret",
    });
    socket.emit("connect");
    const hello = new FrameDecoder().push(socket.writes[0]!)[0];
    expect(hello).toEqual({
      type: "hello",
      secret: "secret",
      protocolVersion: TERMINAL_WORKER_PROTOCOL_VERSION,
    });

    socket.emit("data", encodeFrame({ type: "helloAck", pid: 4321, protocolVersion: 1 }));
    const connection = await connected;
    expect(connection.connected).toBe(true);
    expect(connection.workerPid).toBe(4321);
    expect(connection.protocolVersion).toBe(1);

    const request = {
      type: "listTerminals",
      requestId: "request-1",
    } as const;
    const callback = vi.fn();
    expect(connection.send(request, callback)).toBe(true);
    expect(new FrameDecoder().push(socket.writes[1]!)[0]).toEqual(request);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(callback).toHaveBeenCalledWith(null);

    const messages: TerminalWorkerToParentMessage[] = [];
    connection.on("message", (message) => messages.push(message));
    const event = { type: "terminalExit", terminalId: "term-1", code: 0, signal: null } as const;
    socket.emit("data", encodeFrame(event));
    expect(messages).toEqual([event]);

    const closed = vi.fn();
    connection.on("close", closed);
    connection.disconnect();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(connection.connected).toBe(false);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("rejects an unexpected first frame and destroys the in-memory socket", async () => {
    const socket = new MemorySocket();
    boundary.createConnection.mockReturnValue(socket);
    const connecting = connectTerminalWorker({
      socketPath: "/memory/worker.sock",
      secret: "secret",
    });
    socket.emit("connect");
    socket.emit("data", encodeFrame({ type: "notHelloAck" }));

    await expect(connecting).rejects.toThrow("unexpected first frame");
    expect(socket.destroyed).toBe(true);
  });

  it("times out authentication and cleans the socket without starting a worker", async () => {
    vi.useFakeTimers();
    const socket = new MemorySocket();
    boundary.createConnection.mockReturnValue(socket);
    const connecting = connectTerminalWorker({
      socketPath: "/memory/worker.sock",
      secret: "secret",
      timeoutMs: 25,
    });
    vi.advanceTimersByTime(25);

    await expect(connecting).rejects.toThrow("did not answer within 25ms");
    expect(socket.destroyed).toBe(true);
  });

  it("coalesces transient record writes to the newest state and recovers after contention", async () => {
    vi.useFakeTimers();
    const writes: TerminalWorkerRecord[] = [];
    let attempts = 0;
    const publisher = createTerminalWorkerRecordPublisher((record) => {
      attempts += 1;
      if (attempts === 1) {
        const error = new Error("busy") as NodeJS.ErrnoException;
        error.code = "EBUSY";
        throw error;
      }
      writes.push(record);
    });
    const first = workerRecord();
    const second = { ...first, terminals: [{ id: "term-2", pid: 2000, startedAt: null }] };
    const firstPromise = publisher.publish(first);
    const secondPromise = publisher.publish(second);
    vi.advanceTimersByTime(25);

    await expect(firstPromise).resolves.toBeUndefined();
    await expect(secondPromise).resolves.toBeUndefined();
    expect(writes).toEqual([second]);
  });

  it("rejects fatal publication errors and stops pending retries", async () => {
    const fatal = new Error("permission denied");
    const publisher = createTerminalWorkerRecordPublisher(() => {
      throw fatal;
    });
    await expect(publisher.publish(workerRecord())).rejects.toBe(fatal);

    vi.useFakeTimers();
    let transient = true;
    const retrying = createTerminalWorkerRecordPublisher(() => {
      if (transient) {
        const error = new Error("temporary") as NodeJS.ErrnoException;
        error.code = "EACCES";
        throw error;
      }
    });
    const pending = retrying.publish(workerRecord());
    retrying.stop();
    await expect(pending).rejects.toThrow("publisher stopped");
    transient = false;
    vi.advanceTimersByTime(100);
    await expect(retrying.publish(workerRecord())).rejects.toThrow("publisher stopped");
  });
});
