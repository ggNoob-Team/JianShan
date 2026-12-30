import { ChildProcess } from "node:child_process";
import { getEventListeners } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, expect, test, vi } from "vitest";
import { execFileWithSpawn } from "./exec-file.js";

class MemoryChild extends ChildProcess {
  override readonly stdin = null;
  override readonly stdout = new PassThrough();
  override readonly stderr = new PassThrough();
  readonly killSignals: Array<NodeJS.Signals | number> = [];
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly events: string[] = [];

  override emit(event: string | symbol, ...args: unknown[]): boolean {
    if (typeof event === "string") this.events.push(event);
    return super.emit(event, ...args);
  }

  kill(signal: NodeJS.Signals | number = "SIGTERM"): boolean {
    this.killed = true;
    this.killSignals.push(signal);
    return true;
  }

  close(code: number | null, signal: NodeJS.Signals | null): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.stdout.end();
    this.stderr.end();
    this.emit("exit", code, signal);
    this.emit("close", code, signal);
  }
}

function memorySpawn(child: MemoryChild): () => ChildProcess {
  return () => child;
}

afterEach(() => {
  vi.useRealTimers();
});

test("captures output with the requested encoding and settles only after close", async () => {
  const child = new MemoryChild();
  const result = execFileWithSpawn(memorySpawn(child), "memory-command", ["encode"], {
    encoding: "base64",
  });

  child.stdout.push(Buffer.from("héllo"));
  child.stderr.push(Buffer.from("diagnostic"));
  child.close(0, null);

  await expect(result).resolves.toEqual({
    stdout: Buffer.from("héllo").toString("base64"),
    stderr: Buffer.from("diagnostic").toString("base64"),
  });
  expect(child.events).toEqual(["exit", "close"]);
  expect(child.stdout.destroyed).toBe(false);
  expect(child.stderr.destroyed).toBe(false);
});

test("rejects stdout that exceeds maxBuffer with truncated output and destroys both pipes", async () => {
  const child = new MemoryChild();
  const result = execFileWithSpawn(memorySpawn(child), "memory-command", ["large"], {
    maxBuffer: 4,
  });

  child.stdout.push(Buffer.from("12345"));
  expect(child.killSignals).toEqual(["SIGTERM"]);
  expect(child.stdout.destroyed).toBe(true);
  expect(child.stderr.destroyed).toBe(true);
  child.close(0, null);

  await expect(result).rejects.toMatchObject({
    code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    cmd: "memory-command large",
    stdout: "1234",
    stderr: "",
  });
});

test("turns a timeout into a killed command error and cleans its timer", async () => {
  vi.useFakeTimers();
  const child = new MemoryChild();
  const result = execFileWithSpawn(memorySpawn(child), "memory-command", ["slow"], {
    timeout: 100,
    killSignal: "SIGKILL",
  });

  vi.advanceTimersByTime(100);
  expect(child.killSignals).toEqual(["SIGKILL"]);
  child.close(null, "SIGKILL");

  await expect(result).rejects.toMatchObject({
    killed: true,
    code: null,
    signal: "SIGKILL",
    cmd: "memory-command slow",
    stdout: "",
    stderr: "",
  });
  expect(vi.getTimerCount()).toBe(0);
});

test("cancels an active command, preserves the abort cause, and removes the abort listener", async () => {
  const child = new MemoryChild();
  const controller = new AbortController();
  const result = execFileWithSpawn(memorySpawn(child), "memory-command", ["cancel"], {
    signal: controller.signal,
  });

  child.stdout.push("partial output");
  controller.abort("user canceled");
  expect(child.killSignals).toEqual(["SIGTERM"]);
  expect(child.stdout.destroyed).toBe(true);
  expect(child.stderr.destroyed).toBe(true);
  child.close(null, "SIGTERM");

  await expect(result).rejects.toMatchObject({
    name: "AbortError",
    code: "ABORT_ERR",
    cause: "user canceled",
    cmd: "memory-command cancel",
    stdout: "partial output",
    stderr: "",
  });
  expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
});

test("propagates a mid-stream child error with output collected before close", async () => {
  const child = new MemoryChild();
  const failure = Object.assign(new Error("memory transport failed"), {
    code: "EPIPE",
    errno: -32,
  });
  const result = execFileWithSpawn(memorySpawn(child), "memory-command", ["broken"]);

  child.stdout.push("partial");
  child.stderr.push("warning");
  child.emit("error", failure);
  child.close(null, null);

  await expect(result).rejects.toMatchObject({
    message: "memory transport failed",
    code: "EPIPE",
    errno: -32,
    cmd: "memory-command broken",
    stdout: "partial",
    stderr: "warning",
  });
  expect(child.events).toEqual(["error", "exit", "close"]);
});
