import { PassThrough } from "node:stream";

import pino from "pino";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { JsonlRpcProcess } from "./jsonl-rpc-process.js";

class MemoryChild extends ChildProcess {
  declare readonly stdin: PassThrough;
  declare readonly stdout: PassThrough;
  declare readonly stderr: PassThrough;
  declare readonly stdio: ChildProcessWithoutNullStreams["stdio"];

  constructor() {
    super();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    Object.assign(this, {
      stdin,
      stdout,
      stderr,
      stdio: [stdin, stdout, stderr, undefined, undefined],
      exitCode: null,
      signalCode: null,
    });
  }

  override kill(signal?: NodeJS.Signals | number): boolean {
    queueMicrotask(() => this.emit("exit", null, signal ?? null));
    return true;
  }
}

function createMemoryChild(): MemoryChild {
  return new MemoryChild();
}

function createTransport(child: MemoryChild, timeoutMs?: number): JsonlRpcProcess {
  return new JsonlRpcProcess({
    launch: { command: "offline-provider", args: [], cwd: "/offline" },
    logger: pino({ level: "silent" }),
    defaultRequestTimeoutMs: timeoutMs,
    spawn: () => child,
  });
}

function readRequest(child: MemoryChild): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let buffered = "";
    child.stdin.on("data", (chunk) => {
      buffered += chunk.toString();
      const newline = buffered.indexOf("\n");
      if (newline < 0) return;
      resolve(JSON.parse(buffered.slice(0, newline)) as Record<string, unknown>);
    });
  });
}

function response(id: string, command: string, data: unknown): string {
  return `${JSON.stringify({ type: "response", id, command, success: true, data })}\n`;
}

const transports: JsonlRpcProcess[] = [];

beforeEach(() => {
  vi.useRealTimers();
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(transports.splice(0).map((transport) => transport.close()));
});

describe("JsonlRpcProcess upstream AQ70 Wave216", () => {
  test("ignores malformed frames, reassembles split JSON, and delivers a later valid response", async () => {
    const child = createMemoryChild();
    const transport = createTransport(child);
    transports.push(transport);
    const messages: Record<string, unknown>[] = [];
    const unsubscribe = transport.onMessage((message) => messages.push(message));

    const request = transport.request({ type: "parse-recovery" });
    const command = await readRequest(child);
    child.stdout.write("not-json\n");
    child.stdout.write('{"type":"notice","value":');
    child.stdout.write('"event"}\n');
    child.stdout.write(response(String(command.id), String(command.type), { ok: true }));

    await expect(request).resolves.toEqual({ ok: true });
    expect(messages).toEqual([{ type: "notice", value: "event" }]);
    unsubscribe();
    child.stdout.write('{"type":"notice","value":"ignored"}\n');
    await new Promise((resolve) => setImmediate(resolve));
    expect(messages).toEqual([{ type: "notice", value: "event" }]);
  });

  test("times out one request and permits a retry with a fresh correlation id", async () => {
    vi.useFakeTimers();
    const child = createMemoryChild();
    const transport = createTransport(child, 5);
    transports.push(transport);

    const firstCommandPromise = readRequest(child);
    const first = transport.request({ type: "retryable" }).catch((error: unknown) => error);
    const firstCommand = await firstCommandPromise;
    await vi.advanceTimersByTimeAsync(5);
    const timeout = await first;
    expect(timeout).toBeInstanceOf(Error);
    if (!(timeout instanceof Error)) throw new Error("expected a timeout error");
    expect(timeout.message).toContain("request timed out phase=retryable");

    const secondCommandPromise = readRequest(child);
    const second = transport.request({ type: "retryable" });
    const secondCommand = await secondCommandPromise;
    expect(secondCommand.id).not.toBe(firstCommand.id);
    child.stdout.write(response(String(secondCommand.id), String(secondCommand.type), "recovered"));
    await expect(second).resolves.toBe("recovered");
    expect(transport.closed.aborted).toBe(false);
  });

  test("close rejects every pending request, emits one termination, and is idempotent", async () => {
    const child = createMemoryChild();
    const transport = createTransport(child);
    transports.push(transport);
    const exits: unknown[] = [];
    transport.onExit((exit) => exits.push(exit));

    const pending = transport.request({ type: "never" }, null).catch((error: Error) => error);
    await readRequest(child);
    await transport.close(new Error("synthetic close"));
    await transport.close(new Error("second close"));

    await expect(pending).resolves.toMatchObject({ message: "synthetic close" });
    expect(transport.closed.aborted).toBe(true);
    expect(exits).toHaveLength(1);
    expect(() => transport.send({ type: "after-close" })).not.toThrow();
  });

  test("turns a stdin write failure into a closed transport and rejects the active request", async () => {
    const child = createMemoryChild();
    const transport = createTransport(child);
    transports.push(transport);
    const pending = transport.request({ type: "write-failure" }).catch((error: Error) => error);
    await readRequest(child);

    child.stdin.emit("error", new Error("synthetic EPIPE"));

    await expect(pending).resolves.toMatchObject({ message: "synthetic EPIPE" });
    expect(transport.closed.aborted).toBe(true);
  });
});
