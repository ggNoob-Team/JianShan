import { getEventListeners, once } from "node:events";
import { Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAbortError,
  killProcessTarget,
  ProxiedChildProcess,
  type ProxiedChildProcessOptions,
} from "./proxied-child-process.js";
import type { ProxiedStdioTuple } from "./protocol.js";

// No underlying descriptor or connect call: the test supplies bytes via push().
class MemoryPipe extends Socket {
  readonly writes: Buffer[] = [];
  override _read(): void {}
  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    done: (error?: Error | null) => void,
  ): void {
    this.writes.push(Buffer.from(chunk));
    done();
  }
}

const pipes: ProxiedStdioTuple = ["pipe", "pipe", "pipe"];
function fixture(options: Partial<ProxiedChildProcessOptions> = {}) {
  const settled = vi.fn();
  const refChanged = vi.fn();
  const child = new ProxiedChildProcess({
    command: "fixture",
    args: ["arg with spaces"],
    stdio: ["ignore", "ignore", "ignore"],
    detached: false,
    killSignal: "SIGTERM",
    onRefChange: refChanged,
    onSettled: settled,
    ...options,
  });
  const events = vi.fn();
  child.on("spawn", () => events("spawn"));
  child.on("error", (error: Error) => events("error", error));
  child.on("exit", (code, signal) => events("exit", code, signal));
  child.on("close", (code, signal) => events("close", code, signal));
  return { child, settled, refChanged, events };
}

beforeEach(() => {
  vi.spyOn(process, "kill").mockReturnValue(true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("proxied child stream lifecycle", () => {
  it("keeps queued input across a failed socket attempt, waits for every descriptor, and drains output after exit", async () => {
    const { child, settled, events, refChanged } = fixture({ stdio: pipes });
    const { stdin, stdout, stderr } = child;
    if (!stdin || !stdout || !stderr) throw new Error("Missing piped stdio");
    expect(child.asChildProcess()).toBe(child);
    expect(child.stdio).toEqual([stdin, stdout, stderr, null, null]);
    expect(child.spawnfile).toBe("fixture");
    expect(child.spawnargs).toEqual(["fixture", "arg with spaces"]);
    const first = new MemoryPipe();
    const duplicate = new MemoryPipe();
    const queued = vi.fn();
    stdin.write("queued", queued);
    child.attachSocket(0, first);
    child.attachSocket(0, duplicate);
    expect(duplicate.destroyed).toBe(true);
    first.emit("error", new Error("retry"));
    child.resetForRetry();
    expect(first.destroyed).toBe(true);
    expect(first.listenerCount("error")).toBe(0);
    expect(queued).not.toHaveBeenCalled();
    expect(first.writes).toEqual([]);

    const input = new MemoryPipe();
    const out = new MemoryPipe();
    const err = new MemoryPipe();
    const inRef = vi.spyOn(input, "ref");
    const inUnref = vi.spyOn(input, "unref");
    const errUnref = vi.spyOn(err, "unref");
    const outRef = vi.spyOn(out, "ref");
    const chunks: Buffer[] = [];
    const diagnostics: string[] = [];
    stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    stderr.setEncoding("utf8").on("data", (chunk: string) => diagnostics.push(chunk));
    child.attachSocket(0, input);
    expect(child.unref().unref()).toBe(child);
    expect(child.isRefed).toBe(false);
    expect(inUnref).toHaveBeenCalledTimes(1);
    child.ref();
    expect(inRef).toHaveBeenCalledTimes(1);
    child.unref();
    child.attachSocket(2, err);
    expect(errUnref).toHaveBeenCalledTimes(1);
    child.handleSpawned(501);
    expect(events).not.toHaveBeenCalled();
    expect(input.writes).toEqual([]);
    child.attachSocket(1, out);
    expect(events.mock.calls).toEqual([["spawn"]]);
    expect(input.writes).toEqual([Buffer.from("queued")]);
    child.resetForRetry();
    child.ref().ref();
    expect(child.isRefed).toBe(true);
    expect(outRef).toHaveBeenCalledTimes(1);
    expect(refChanged).toHaveBeenCalledTimes(4);
    await new Promise<void>((resolve, reject) => {
      stdin.write(" live", (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    expect(queued).toHaveBeenCalledTimes(1);
    expect(Buffer.concat(input.writes).toString()).toBe("queued live");
    const closed = once(child, "close");
    const stdoutClosed = once(stdout, "close");
    out.push(Buffer.from([0, 255, 1]));
    child.handleExit(7, null);
    child.handleExit(99, null);
    expect(child.hasProcessExited).toBe(true);
    expect(child.isActive).toBe(true);
    expect(input.destroyed).toBe(true);
    out.push(null);
    await stdoutClosed;
    expect(chunks).toEqual([Buffer.from([0, 255, 1])]);
    expect(events.mock.calls).toEqual([["spawn"], ["exit", 7, null]]);
    expect(settled).not.toHaveBeenCalled();
    err.push(Buffer.from("trailing diagnostic"));
    err.push(null);
    await expect(closed).resolves.toEqual([7, null]);
    expect(diagnostics).toEqual(["trailing diagnostic"]);
    expect(events.mock.calls).toEqual([["spawn"], ["exit", 7, null], ["close", 7, null]]);
    expect(settled).toHaveBeenCalledTimes(1);
    expect(child.isActive).toBe(false);
    expect([out.destroyed, err.destroyed]).toEqual([true, true]);
    const late = new MemoryPipe();
    child.attachSocket(1, late);
    expect(late.destroyed).toBe(true);
  });

  it("retains an early exit until the last pipe attaches and closes an unconsumed stream", async () => {
    const { child, events, settled } = fixture({ stdio: ["ignore", "pipe", "ignore"] });
    child.handleSpawned(81);
    child.handleExit(null, "SIGINT");
    expect(events).not.toHaveBeenCalled();
    const out = new MemoryPipe();
    out.push(Buffer.from("unread"));
    out.push(null);
    const closed = once(child, "close");
    child.attachSocket(1, out);
    await expect(closed).resolves.toEqual([null, "SIGINT"]);
    expect(events.mock.calls).toEqual([
      ["spawn"],
      ["exit", null, "SIGINT"],
      ["close", null, "SIGINT"],
    ]);
    expect(child.signalCode).toBe("SIGINT");
    expect(child.kill()).toBe(false);
    expect(settled).toHaveBeenCalledTimes(1);
    expect(process.kill).not.toHaveBeenCalled();
  });

  it("fails a partially staged child exactly once and disposes a late detached pid", () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const { child, events, settled } = fixture({
      stdio: pipes,
      detached: true,
      timeout: 50,
      signal: controller.signal,
    });
    const socket = new MemoryPipe();
    child.attachSocket(1, socket);
    const failure = Object.assign(new Error("missing command"), { code: "ENOENT", errno: -2 });
    child.failBeforeSpawn(failure);
    child.resetForRetry();
    child.failAfterHelperCrash(new Error("late failure"));
    child.failBeforeSpawn(new Error("duplicate"));
    child.handleSpawned(120);
    controller.abort();
    expect(events.mock.calls).toEqual([
      ["error", failure],
      ["close", -2, null],
    ]);
    expect(socket.destroyed).toBe(true);
    expect(child.stdin?.destroyed).toBe(true);
    expect(child.isActive).toBe(false);
    expect(child.pid).toBeUndefined();
    expect(settled).toHaveBeenCalledTimes(1);
    expect(process.kill).toHaveBeenCalledExactlyOnceWith(-120, "SIGKILL");
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("distinguishes explicit signal closure from an unspecified pre-spawn error", () => {
    const failed = fixture();
    const signaled = fixture();
    const error = new Error("helper offline");
    failed.child.failBeforeSpawn(error);
    signaled.child.failBeforeSpawn(error, null, "SIGTERM");
    expect(failed.events.mock.calls).toEqual([
      ["error", error],
      ["close", -1, null],
    ]);
    expect(signaled.events.mock.calls).toEqual([
      ["error", error],
      ["close", null, "SIGTERM"],
    ]);
  });

  it("tears down a running child on helper loss without synthesizing a normal exit", () => {
    const { child, events, settled } = fixture({ stdio: pipes });
    const input = new MemoryPipe();
    const output = new MemoryPipe();
    const errors = new MemoryPipe();
    child.attachSocket(0, input);
    child.attachSocket(1, output);
    child.attachSocket(2, errors);
    child.handleSpawned(73);
    const failure = new Error("helper lost");
    child.failAfterHelperCrash(failure);
    child.handleExit(0, null);
    child.failAfterHelperCrash(failure);
    expect(events.mock.calls).toEqual([["spawn"], ["error", failure], ["close", null, "SIGKILL"]]);
    expect(process.kill).toHaveBeenCalledExactlyOnceWith(73, "SIGKILL");
    expect(child.killed).toBe(true);
    expect(child.hasProcessExited).toBe(false);
    expect([input.destroyed, output.destroyed, errors.destroyed]).toEqual([true, true, true]);
    expect(settled).toHaveBeenCalledTimes(1);
  });
});

describe("proxied process cancellation and signals", () => {
  it("keeps abort cause and delivers cancellation requested before pid assignment", () => {
    const controller = new AbortController();
    const reason = new Error("caller left");
    const { child, events } = fixture({ signal: controller.signal, killSignal: "SIGINT" });
    controller.abort(reason);
    expect(child.killed).toBe(true);
    expect(process.kill).not.toHaveBeenCalled();
    expect(events).toHaveBeenCalledExactlyOnceWith(
      "error",
      expect.objectContaining({
        name: "AbortError",
        code: "ABORT_ERR",
        cause: reason,
        message: "The operation was aborted",
      }),
    );
    child.handleSpawned(23);
    child.handleExit(null, "SIGINT");
    expect(process.kill).toHaveBeenCalledExactlyOnceWith(23, "SIGINT");
    expect(events.mock.calls.slice(1)).toEqual([
      ["spawn"],
      ["exit", null, "SIGINT"],
      ["close", null, "SIGINT"],
    ]);
    expect(createAbortError()).not.toHaveProperty("cause");
  });

  it("aborts the detached group but disarms timeout and abort guards after normal exit", () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const aborted = fixture({
      signal: controller.signal,
      detached: true,
      killSignal: 9,
      timeout: 100,
    });
    const other = new AbortController();
    const completed = fixture({ timeout: 100, signal: other.signal });
    completed.child.handleSpawned(40);
    aborted.child.handleSpawned(41);
    completed.child.handleExit(0, null);
    controller.abort("stop");
    aborted.child.handleExit(null, "SIGKILL");
    other.abort();
    vi.advanceTimersByTime(150);
    expect(process.kill).toHaveBeenCalledExactlyOnceWith(-41, 9);
    expect(aborted.child.killed).toBe(true);
    expect(aborted.events).toHaveBeenCalledWith(
      "error",
      expect.objectContaining({ cause: "stop", code: "ABORT_ERR" }),
    );
    expect(completed.events.mock.calls).toEqual([["spawn"], ["exit", 0, null], ["close", 0, null]]);
    expect(getEventListeners(other.signal, "abort")).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    { detached: true, target: -92 },
    { detached: false, target: 92 },
  ])(
    "signals the correct target once at the timeout (detached=$detached)",
    ({ detached, target }) => {
      vi.useFakeTimers();
      const { child } = fixture({ detached, killSignal: "SIGQUIT", timeout: 75 });
      child.handleSpawned(92);
      vi.advanceTimersByTime(74);
      expect(process.kill).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(child.killed).toBe(true);
      child[Symbol.dispose]();
      child.handleExit(null, "SIGQUIT");
      expect(process.kill).toHaveBeenCalledExactlyOnceWith(target, "SIGQUIT");
    },
  );

  it("exposes no child IPC, and repeated disposal terminates only once", () => {
    const { child } = fixture();
    expect(child.stdio).toEqual([null, null, null, null, null]);
    child.handleSpawned(104);
    child.disconnect();
    expect(child.connected).toBe(false);
    expect(child.send()).toBe(false);
    child[Symbol.dispose]();
    child[Symbol.dispose]();
    child.handleExit(null, "SIGTERM");
    expect(process.kill).toHaveBeenCalledExactlyOnceWith(104, "SIGTERM");
  });

  it("falls back only on missing groups and propagates permission errors", () => {
    const missing = Object.assign(new Error("missing"), { code: "ESRCH" });
    const denied = Object.assign(new Error("permission"), { code: "EPERM" });
    const kill = vi.mocked(process.kill);
    kill.mockImplementationOnce(() => {
      throw missing;
    });
    expect(killProcessTarget(112, true, "SIGINT")).toBe(true);
    expect(kill.mock.calls).toEqual([
      [-112, "SIGINT"],
      [112, "SIGINT"],
    ]);
    kill.mockImplementation(() => {
      throw missing;
    });
    expect(killProcessTarget(113, true, "SIGTERM")).toBe(false);
    const { child } = fixture();
    child.handleSpawned(114);
    expect(child.kill()).toBe(false);
    expect(child.killed).toBe(false);
    kill.mockImplementation(() => {
      throw denied;
    });
    expect(() => killProcessTarget(115, true, 9)).toThrow(denied);
    expect(() => killProcessTarget(116, false, 9)).toThrow(denied);
    expect(() => child.kill()).toThrow(denied);
    expect(kill.mock.calls.slice(2)).toEqual([
      [-113, "SIGTERM"],
      [113, "SIGTERM"],
      [114, "SIGTERM"],
      [-115, 9],
      [116, 9],
      [114, "SIGTERM"],
    ]);
    child.handleExit(0, null);
  });
});
