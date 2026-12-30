import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import type { ManagedProcessInspection } from "../server/managed-processes/managed-processes.js";
import { writtenDuringThisBoot } from "../server/pid-lock.js";
import { TerminalCleanupNotConfirmedError } from "./terminal-cleanup-error.js";
import {
  connectTerminalWorker,
  probeTerminalWorkerSocket,
  type TerminalWorkerConnection,
} from "./terminal-worker-client.js";
import {
  createTerminalWorkerProcessInspector,
  type ProcessTableEntry,
  type TerminalWorkerProcessInspector,
} from "./terminal-worker-processes.js";
import type { TerminalWorkerRequest, TerminalWorkerResponse } from "./terminal-worker-protocol.js";
import {
  readUnconfirmedTerminalCleanup,
  reapTerminalWorkers,
  retryUnconfirmedTerminalCleanup,
  type ReapTerminalWorkersOptions,
} from "./terminal-worker-reaper.js";
import {
  readTerminalWorkerRecord,
  terminalWorkerDirectory,
  writeTerminalCleanupRecord,
  writeTerminalWorkerRecord,
  type TerminalWorkerRecord,
} from "./terminal-worker-record.js";

// Keep ownership classification, descendant discovery, atomic record persistence,
// retry selection and runtime pruning real. No OS process or socket is consulted.
vi.mock("../server/pid-lock.js", () => ({ writtenDuringThisBoot: vi.fn() }));
vi.mock("./terminal-worker-client.js", () => ({
  connectTerminalWorker: vi.fn(),
  probeTerminalWorkerSocket: vi.fn(),
}));
vi.mock("./terminal-worker-processes.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./terminal-worker-processes.js")>()),
  createTerminalWorkerProcessInspector: vi.fn(),
}));
const boundary = vi.hoisted(() => ({
  kill: vi.fn<typeof process.kill>(),
  treeKill: vi.fn<(pid: number, signal: string, done: () => void) => void>(),
  delay:
    vi.fn<(ms: number, value?: undefined, options?: { signal: AbortSignal }) => Promise<void>>(),
}));
vi.mock("tree-kill", () => ({ default: boundary.treeKill }));
vi.mock("node:timers/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:timers/promises")>()),
  setTimeout: boundary.delay,
}));

const workerPid = 2201;
const shell = { id: "terminal-1", pid: 2202, startedAt: "2026-12-30T00:01:00.000Z" };
const missing = () => Object.assign(new Error("No such process"), { code: "ESRCH" });
function alive(
  pid: number,
  startedAt: string,
  commandLine: string | null = "shell",
): ManagedProcessInspection {
  return { status: "alive", snapshot: { pid, startedAt, commandLine } };
}
function row(pid: number, ppid: number, sessionId: number | null = shell.pid): ProcessTableEntry {
  return { pid, ppid, sessionId, startedAt: pid === shell.pid ? shell.startedAt : `birth-${pid}` };
}
function record(home: string, pid = workerPid): TerminalWorkerRecord {
  const recordId = `record-${pid}`;
  return {
    recordId,
    pid,
    bootId: "boot-201",
    createdAt: "2026-12-30T00:00:00.000Z",
    protocolVersion: 8,
    paseoVersion: "0.22.4",
    socketPath: join(home, `worker-${recordId}.sock`),
    secret: `fixture-${pid}`,
    runtime: null,
    terminals: [shell],
  };
}
function stubProcess(platform: NodeJS.Platform) {
  vi.stubGlobal(
    "process",
    new Proxy(process, {
      get(target, key) {
        if (key === "kill") return boundary.kill;
        if (key === "platform") return platform;
        return Reflect.get(target, key);
      },
    }),
  );
}
function fixture() {
  const home = createTempDirSync("terminal-reaper-wave201-");
  const worker = record(home);
  const file = writeTerminalWorkerRecord(home, worker);
  const cleanup = join(terminalWorkerDirectory(home), `closing-${worker.recordId}.json`);
  const inspect = vi
    .fn<TerminalWorkerProcessInspector["inspect"]>()
    .mockResolvedValue({ status: "not-found" });
  const listProcesses = vi
    .fn<TerminalWorkerProcessInspector["listProcesses"]>()
    .mockResolvedValue([]);
  const readEnvironment = vi
    .fn<TerminalWorkerProcessInspector["readEnvironment"]>()
    .mockResolvedValue(null);
  const inspector = {
    reportsSessions: true,
    reportsBirthTimes: true,
    inspect,
    listProcesses,
    readEnvironment,
  } satisfies TerminalWorkerProcessInspector;
  vi.mocked(createTerminalWorkerProcessInspector).mockReturnValue(inspector);
  const log = vi.fn<NonNullable<ReapTerminalWorkersOptions["log"]>>();
  const reap = (options: Partial<ReapTerminalWorkersOptions> = {}) =>
    reapTerminalWorkers({
      paseoHome: home,
      inspector,
      log,
      gracefulMs: 0,
      confirmMs: 0,
      ...options,
    });
  return {
    home,
    worker,
    file,
    cleanup,
    inspector,
    inspect,
    listProcesses,
    readEnvironment,
    log,
    reap,
  };
}
function signals() {
  return boundary.kill.mock.calls.filter(([, signal]) => signal !== 0);
}

class Connection extends EventEmitter implements TerminalWorkerConnection {
  connected = true;
  readonly protocolVersion = 8;
  readonly workerPid: number;
  constructor(pid = workerPid) {
    super();
    this.workerPid = pid;
  }
  readonly disconnect = vi.fn(() => {
    this.connected = false;
    this.emit("close");
  });
  readonly send = vi.fn<TerminalWorkerConnection["send"]>(
    (request: TerminalWorkerRequest, done) => {
      done(null);
      const response: TerminalWorkerResponse = {
        type: "response",
        requestId: request.requestId,
        ok: true,
      };
      this.emit("message", response);
      return true;
    },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  stubProcess("linux");
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-30T01:00:00Z") });
  vi.mocked(writtenDuringThisBoot).mockReturnValue(true);
  vi.mocked(probeTerminalWorkerSocket).mockResolvedValue("accepting");
  vi.mocked(connectTerminalWorker).mockRejectedValue(new Error("no connection"));
  boundary.kill.mockImplementation(() => {
    throw missing();
  });
  boundary.treeKill.mockImplementation((_pid, _signal, done) => {
    done();
  });
  boundary.delay.mockImplementation(async (ms, _value, options) => {
    if (options)
      return new Promise<void>((resolve) => {
        options.signal.addEventListener(
          "abort",
          () => {
            resolve();
          },
          { once: true },
        );
      });
    vi.setSystemTime(Date.now() + ms);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("record retirement and durable cleanup", () => {
  it("retires a previous boot without any process lookup and prunes only the unused runtime", async () => {
    const f = fixture();
    const peer = { ...record(f.home, 2210), runtime: "peer-copy" };
    const peerFile = writeTerminalWorkerRecord(f.home, peer);
    const directory = terminalWorkerDirectory(f.home);
    for (const copy of ["peer-copy", "unused-copy"]) {
      mkdirSync(join(directory, copy));
      writeFileSync(join(directory, copy, "paseo-terminal-worker-runtime.json"), "{}");
    }
    vi.mocked(writtenDuringThisBoot).mockReturnValue(false);
    expect(await f.reap({ recordPaths: [f.file] })).toEqual({
      records: 1,
      retired: 1,
      signaled: [],
    });
    expect(existsSync(f.file)).toBe(false);
    expect(await readTerminalWorkerRecord(peerFile)).toEqual(peer);
    expect(existsSync(join(directory, "unused-copy"))).toBe(false);
    expect(existsSync(join(directory, "peer-copy"))).toBe(true);
    expect(f.inspect).not.toHaveBeenCalled();
    expect(boundary.kill).not.toHaveBeenCalled();
    expect(probeTerminalWorkerSocket).not.toHaveBeenCalled();
    expect(f.log).toHaveBeenCalledExactlyOnceWith(
      "Retired terminal worker record from an earlier boot",
      { recordPath: f.file },
    );
  });

  it("reports the exact unreadable record while leaving its bytes untouched and never creating an invented cleanup", async () => {
    const f = fixture();
    writeFileSync(f.file, "not-json");
    const failed = f.reap();
    await expect(failed).rejects.toBeInstanceOf(TerminalCleanupNotConfirmedError);
    await expect(failed).rejects.toMatchObject({
      code: "TERMINAL_CLEANUP_NOT_CONFIRMED",
      unresolved: [],
      unreadableRecords: [{ path: f.file, error: expect.stringMatching(/JSON|Unexpected token/) }],
    });
    await expect(readUnconfirmedTerminalCleanup(f.home)).rejects.toMatchObject({
      unreadableRecords: [{ path: f.file }],
    });
    expect(readFileSync(f.file, "utf8")).toBe("not-json");
    expect(existsSync(f.cleanup)).toBe(false);
    expect(boundary.kill).not.toHaveBeenCalled();
    expect(connectTerminalWorker).not.toHaveBeenCalled();
  });

  it("preserves the live identity and writes a separate closing record when the process table cannot be read", async () => {
    const f = fixture();
    boundary.kill.mockReturnValue(true);
    f.inspect.mockResolvedValue(alive(shell.pid, shell.startedAt));
    f.listProcesses.mockRejectedValue(new Error("table denied"));
    const detail = "not signaled: process table unavailable: table denied";
    const unresolved = [
      { pid: workerPid, role: "worker", reason: "inspection failed", detail },
      { pid: shell.pid, role: "terminal program", reason: "inspection failed", detail },
    ];
    const reported = unresolved.map((entry) => ({ ...entry, recordPath: f.cleanup }));
    await expect(f.reap({ gracefulMs: 300 })).rejects.toMatchObject({
      code: "TERMINAL_CLEANUP_NOT_CONFIRMED",
      unresolved: reported,
      unreadableRecords: [],
    });
    expect(await readUnconfirmedTerminalCleanup(f.home)).toEqual(reported);
    expect(await readTerminalWorkerRecord(f.file)).toStrictEqual(f.worker);
    expect(await readTerminalWorkerRecord(f.cleanup)).toStrictEqual({
      ...f.worker,
      closing: { unresolved },
    });
    expect(boundary.kill.mock.calls).toEqual([[workerPid, 0]]);
    expect(connectTerminalWorker).not.toHaveBeenCalled();
    expect(f.log).toHaveBeenCalledWith("Cannot list processes for terminal cleanup", {
      error: "table denied",
    });
  });

  it("merges terminals recorded after failure into the retry without inspecting a healthy peer", async () => {
    const f = fixture();
    const added = { id: "new-terminal", pid: 2211, startedAt: "new-birth" };
    const closingRecord: Parameters<typeof writeTerminalCleanupRecord>[1] = {
      ...f.worker,
      closing: {
        unresolved: [
          {
            pid: shell.pid,
            role: "terminal program",
            reason: "still alive",
            detail: "survived SIGKILL",
          },
        ],
      },
    };
    expect(await writeTerminalCleanupRecord(f.home, closingRecord)).toBe(f.cleanup);
    expect(await readTerminalWorkerRecord(f.cleanup)).toStrictEqual(closingRecord);
    writeTerminalWorkerRecord(f.home, { ...f.worker, terminals: [shell, added] });
    const peer = record(f.home, 2220);
    const peerFile = writeTerminalWorkerRecord(f.home, peer);
    await retryUnconfirmedTerminalCleanup(f.home);
    expect(f.inspect.mock.calls).toEqual([[shell.pid], [added.pid]]);
    expect(boundary.kill.mock.calls).toEqual([[workerPid, 0]]);
    expect(await readUnconfirmedTerminalCleanup(f.home)).toEqual([]);
    expect(existsSync(f.file)).toBe(false);
    expect(existsSync(f.cleanup)).toBe(false);
    expect(await readTerminalWorkerRecord(peerFile)).toEqual(peer);
    await retryUnconfirmedTerminalCleanup(f.home);
    expect(boundary.kill.mock.calls).toEqual([[workerPid, 0]]);
    expect(f.listProcesses).toHaveBeenCalledTimes(1);
  });
});

describe("candidate identity and descendant safety", () => {
  it("walks parent links and session members only once, rechecking birth times before each attempted termination", async () => {
    const f = fixture();
    const child = row(2301, shell.pid);
    const grandchild = row(2302, child.pid, null);
    const reused = row(2303, shell.pid);
    const unowned = row(2304, 1, null);
    const table = [row(shell.pid, workerPid), child, grandchild, reused, unowned];
    f.listProcesses.mockResolvedValue(table);
    const byPid = new Map(table.map((entry) => [entry.pid, entry]));
    const live = new Set([shell.pid, child.pid, grandchild.pid]);
    f.inspect.mockImplementation(async (pid) => {
      if (pid === reused.pid) return alive(pid, "later occupant");
      const entry = byPid.get(pid);
      if (!entry || !live.has(pid)) return { status: "not-found" };
      return alive(pid, entry.startedAt);
    });
    boundary.kill.mockImplementation((pid, signal) => {
      if (signal === 0) throw missing();
      live.delete(pid);
      return true;
    });
    expect(await f.reap()).toEqual({
      records: 1,
      retired: 1,
      signaled: [shell.pid, child.pid, grandchild.pid],
    });
    expect(signals()).toEqual([
      [-2202, "SIGKILL"],
      [2202, "SIGKILL"],
      [-2301, "SIGKILL"],
      [2301, "SIGKILL"],
      [-2302, "SIGKILL"],
      [2302, "SIGKILL"],
    ]);
    expect(f.listProcesses).toHaveBeenCalledTimes(1);
    expect(f.readEnvironment).not.toHaveBeenCalled();
    expect(f.inspect).not.toHaveBeenCalledWith(unowned.pid);
    expect(existsSync(f.file)).toBe(false);
  });

  it("takes only proven members of a departed shell, retaining the root identity for the unknown member", async () => {
    const f = fixture();
    f.listProcesses.mockResolvedValue([row(2301, 1), row(2302, 1), row(2303, 1), row(2304, 1)]);
    f.readEnvironment
      .mockResolvedValueOnce(["PASEO_TERMINAL_ID=terminal-1"])
      .mockResolvedValueOnce(["PATH=/virtual"])
      .mockResolvedValueOnce(["PASEO_TERMINAL_ID=other"])
      .mockResolvedValueOnce(null);
    f.inspect
      .mockResolvedValueOnce({ status: "not-found" })
      .mockResolvedValueOnce(alive(2301, "birth-2301"))
      .mockResolvedValueOnce({ status: "not-found" });
    const unresolved = {
      pid: shell.pid,
      role: "terminal program",
      reason: "inspection failed",
      detail: "session member 2302 cannot be identified: its environment carries no terminal id",
    };
    await expect(f.reap()).rejects.toMatchObject({
      unresolved: [{ ...unresolved, recordPath: f.cleanup }],
    });
    expect(f.readEnvironment.mock.calls).toEqual([[2301], [2302], [2303], [2304]]);
    expect(signals()).toEqual([
      [-2301, "SIGKILL"],
      [2301, "SIGKILL"],
    ]);
    expect(await readTerminalWorkerRecord(f.cleanup)).toEqual({
      ...f.worker,
      terminals: [shell],
      closing: { unresolved: [unresolved] },
    });
    expect(f.log).toHaveBeenCalledWith(
      "Ignoring a session member that does not carry its terminal's id",
      { pid: 2303, terminalId: shell.id },
    );
    expect(connectTerminalWorker).not.toHaveBeenCalled();
  });

  it("keeps a missing leader for retry if a session member's environment cannot be inspected", async () => {
    const f = fixture();
    f.listProcesses.mockResolvedValue([row(2305, 1)]);
    f.readEnvironment.mockRejectedValue(new Error("access denied"));
    await expect(f.reap()).rejects.toMatchObject({
      unresolved: [
        {
          pid: shell.pid,
          role: "terminal program",
          reason: "inspection failed",
          detail: "session member 2305 cannot be identified: environment unreadable: access denied",
          recordPath: f.cleanup,
        },
      ],
    });
    expect(signals()).toEqual([]);
    expect(f.inspect.mock.calls).toEqual([[shell.pid]]);
    expect(await readTerminalWorkerRecord(f.file)).toEqual(f.worker);
  });

  it("never walks a reused leader's descendants or a process without a recorded birth time", async () => {
    const f = fixture();
    const incomplete = { id: "unverified", pid: 2299, startedAt: null };
    writeTerminalWorkerRecord(f.home, { ...f.worker, terminals: [shell, incomplete] });
    f.listProcesses.mockResolvedValue([
      { ...row(shell.pid, 1), startedAt: "new-birth" },
      row(2306, shell.pid),
    ]);
    f.inspect.mockImplementation(async (pid) =>
      pid === shell.pid ? { status: "not-found" } : alive(pid, "new-birth"),
    );
    const unresolved = {
      pid: 2299,
      role: "terminal program",
      reason: "inspection failed",
      detail: "birth time unavailable",
    };
    await expect(f.reap()).rejects.toMatchObject({
      unresolved: [{ ...unresolved, recordPath: f.cleanup }],
    });
    expect(await readTerminalWorkerRecord(f.cleanup)).toEqual({
      ...f.worker,
      terminals: [incomplete],
      closing: { unresolved: [unresolved] },
    });
    expect(f.log).toHaveBeenCalledWith(
      "Not walking a terminal program pid reused before the process table was read",
      { pid: shell.pid, terminalId: shell.id },
    );
    expect(f.inspect).not.toHaveBeenCalledWith(2306);
    expect(f.readEnvironment).not.toHaveBeenCalled();
    expect(signals()).toEqual([]);
  });
});

describe("worker shutdown and reauthorization", () => {
  it("requests shutdown, disconnects and polls until both worker and PTY are gone without escalation", async () => {
    const f = fixture();
    const connection = new Connection();
    vi.mocked(connectTerminalWorker).mockResolvedValue(connection);
    boundary.kill.mockReturnValueOnce(true).mockReturnValueOnce(true);
    f.inspect
      .mockResolvedValueOnce(alive(shell.pid, shell.startedAt))
      .mockResolvedValueOnce(alive(shell.pid, shell.startedAt));
    f.listProcesses.mockResolvedValue([row(shell.pid, workerPid)]);
    expect(await f.reap({ gracefulMs: 3000 })).toEqual({ records: 1, retired: 1, signaled: [] });
    expect(connectTerminalWorker).toHaveBeenCalledExactlyOnceWith({
      socketPath: f.worker.socketPath,
      secret: f.worker.secret,
      timeoutMs: 2000,
    });
    expect(connection.send).toHaveBeenCalledExactlyOnceWith(
      { type: "shutdown", requestId: expect.stringMatching(/^[\da-f-]{36}$/) },
      expect.any(Function),
    );
    expect(connection.disconnect).toHaveBeenCalledTimes(1);
    expect(boundary.delay.mock.calls.map(([ms]) => ms)).toEqual([3000, 100]);
    expect(boundary.delay.mock.calls[0][2]?.signal.aborted).toBe(true);
    expect(signals()).toEqual([]);
    expect(f.inspect.mock.calls).toEqual([[shell.pid], [shell.pid], [shell.pid]]);
    expect(existsSync(f.file)).toBe(false);
  });

  it("escalates only after the graceful window, then confirms the surviving worker and PTY are gone", async () => {
    const f = fixture();
    const connection = new Connection();
    connection.send.mockImplementationOnce((_request, done) => {
      done(new Error("IPC closed"));
      return false;
    });
    vi.mocked(connectTerminalWorker).mockResolvedValueOnce(connection);
    const start = Date.now();
    const live = new Set([workerPid, shell.pid]);
    const attempts: Array<[number, number]> = [];
    boundary.kill.mockImplementation((pid, signal) => {
      if (signal === 0) {
        if (!live.has(pid)) throw missing();
        return true;
      }
      attempts.push([pid, Date.now() - start]);
      live.delete(pid);
      return true;
    });
    f.inspect.mockImplementation(async (pid) =>
      live.has(pid) ? alive(pid, shell.startedAt) : { status: "not-found" },
    );
    f.listProcesses.mockResolvedValue([row(shell.pid, workerPid)]);
    expect(await f.reap({ gracefulMs: 200, confirmMs: 100 })).toEqual({
      records: 1,
      retired: 1,
      signaled: [workerPid, shell.pid],
    });
    expect(connection.disconnect).toHaveBeenCalledTimes(1);
    expect(attempts).toEqual([
      [workerPid, 200],
      [-shell.pid, 200],
      [shell.pid, 200],
    ]);
    expect(signals()).toEqual([
      [workerPid, "SIGKILL"],
      [-shell.pid, "SIGKILL"],
      [shell.pid, "SIGKILL"],
    ]);
    expect(f.log).toHaveBeenCalledWith("Force-killed terminal worker", {
      pid: workerPid,
      recordPath: f.file,
    });
    expect(f.log).toHaveBeenCalledWith("Force-killed terminal program", {
      pid: shell.pid,
      terminalId: shell.id,
      recordPath: f.file,
    });
    expect(await readUnconfirmedTerminalCleanup(f.home)).toEqual([]);
    expect(existsSync(f.file)).toBe(false);
  });

  it("does not terminate an accepting legacy socket whose handshake identifies a different worker", async () => {
    const f = fixture();
    const legacy = { ...f.worker, socketPath: join(f.home, "legacy.sock"), terminals: [] };
    writeTerminalWorkerRecord(f.home, legacy);
    const connection = new Connection(2244);
    boundary.kill.mockReturnValue(true);
    vi.mocked(connectTerminalWorker).mockResolvedValueOnce(connection);
    // Re-checking a legacy worker after the refusal still needs confirmation.
    vi.mocked(probeTerminalWorkerSocket)
      .mockResolvedValueOnce("accepting")
      .mockResolvedValueOnce("accepting")
      .mockResolvedValue("unknown");
    const unresolved = {
      pid: workerPid,
      role: "worker",
      reason: "inspection failed",
      detail: "worker socket probe inconclusive",
    };
    await expect(f.reap()).rejects.toMatchObject({
      unresolved: [{ ...unresolved, recordPath: f.cleanup }],
    });
    expect(connectTerminalWorker).toHaveBeenCalledExactlyOnceWith({
      socketPath: legacy.socketPath,
      secret: legacy.secret,
      timeoutMs: 1000,
    });
    expect(connection.disconnect).toHaveBeenCalledTimes(1);
    expect(connection.send).not.toHaveBeenCalled();
    expect(signals()).toEqual([]);
    expect(await readTerminalWorkerRecord(f.file)).toEqual(legacy);
    expect(await readTerminalWorkerRecord(f.cleanup)).toEqual({
      ...legacy,
      closing: { unresolved: [unresolved] },
    });
  });

  it("rechecks a failed shutdown connection and does not signal a reused worker pid", async () => {
    const f = fixture();
    writeTerminalWorkerRecord(f.home, { ...f.worker, terminals: [] });
    boundary.kill.mockReturnValue(true);
    vi.mocked(probeTerminalWorkerSocket)
      .mockResolvedValueOnce("accepting")
      .mockResolvedValueOnce("refused");
    f.inspect.mockResolvedValue(alive(workerPid, "2026-12-30T00:05:00Z", "another program"));
    expect(await f.reap({ gracefulMs: 50 })).toEqual({ records: 1, retired: 1, signaled: [] });
    expect(f.log).toHaveBeenCalledWith("Terminal worker did not accept a shutdown request", {
      pid: workerPid,
      error: "no connection",
    });
    expect(f.inspect.mock.calls).toEqual([[workerPid]]);
    expect(signals()).toEqual([]);
    expect(existsSync(f.file)).toBe(false);
  });

  it("retires an unverified refused worker with a diagnostic rather than authorizing a signal", async () => {
    const f = fixture();
    boundary.kill.mockReturnValue(true);
    vi.mocked(probeTerminalWorkerSocket).mockResolvedValue("refused");
    f.inspect.mockResolvedValueOnce({ status: "error", error: new Error("denied") });
    expect(await f.reap({ gracefulMs: 100 })).toEqual({ records: 1, retired: 1, signaled: [] });
    expect(f.log).toHaveBeenCalledWith(
      "Cannot verify live terminal worker pid after refused socket; retiring record without signaling",
      { pid: workerPid, recordPath: f.file, reason: "inspection failed: denied" },
    );
    expect(connectTerminalWorker).not.toHaveBeenCalled();
    expect(boundary.kill.mock.calls).toEqual([[workerPid, 0]]);
    expect(existsSync(f.file)).toBe(false);
  });

  it("skips a second process-table lookup when a stranded worker vanishes at its last liveness probe", async () => {
    const f = fixture();
    writeTerminalWorkerRecord(f.home, { ...f.worker, terminals: [] });
    boundary.kill.mockReturnValueOnce(true);
    vi.mocked(probeTerminalWorkerSocket).mockResolvedValue("refused");
    f.inspect.mockResolvedValueOnce(
      alive(workerPid, f.worker.createdAt, `node --paseo-terminal-worker ${f.worker.recordId}`),
    );
    expect(await f.reap()).toEqual({ records: 1, retired: 1, signaled: [] });
    expect(f.inspect.mock.calls).toEqual([[workerPid]]);
    expect(boundary.kill.mock.calls).toEqual([
      [workerPid, 0],
      [workerPid, 0],
    ]);
    expect(connectTerminalWorker).not.toHaveBeenCalled();
  });

  it("uses the tree termination boundary on Windows and never walks programs without birth-time support", async () => {
    const f = fixture();
    stubProcess("win32");
    boundary.kill.mockReturnValueOnce(true).mockReturnValueOnce(true);
    expect(
      await f.reap({
        inspector: { ...f.inspector, reportsBirthTimes: false, reportsSessions: false },
      }),
    ).toEqual({ records: 1, retired: 1, signaled: [workerPid] });
    expect(boundary.treeKill).toHaveBeenCalledExactlyOnceWith(
      workerPid,
      "SIGKILL",
      expect.any(Function),
    );
    expect(f.inspect).not.toHaveBeenCalled();
    expect(f.listProcesses).not.toHaveBeenCalled();
    expect(signals()).toEqual([]);
  });

  it("persists only a surviving program after denied delivery and retires it on the next confirmed inspection", async () => {
    const f = fixture();
    const settled = { id: "done", pid: 2298, startedAt: "done-birth" };
    const original = { ...f.worker, terminals: [shell, settled] };
    writeTerminalWorkerRecord(f.home, original);
    f.inspect.mockImplementation(async (pid) =>
      pid === shell.pid ? alive(pid, shell.startedAt) : { status: "not-found" },
    );
    f.listProcesses.mockResolvedValue([row(shell.pid, workerPid)]);
    boundary.kill.mockImplementation((pid, signal) => {
      if (signal === 0 || pid < 0) throw missing();
      throw Object.assign(new Error("denied"), { code: "EPERM" });
    });
    const remaining = {
      pid: shell.pid,
      role: "terminal program",
      reason: "still alive",
      detail: "survived SIGKILL",
    };
    await expect(f.reap({ confirmMs: 100 })).rejects.toMatchObject({
      unresolved: [{ ...remaining, recordPath: f.cleanup }],
      unreadableRecords: [],
    });
    expect(signals()).toEqual([
      [-shell.pid, "SIGKILL"],
      [shell.pid, "SIGKILL"],
    ]);
    expect(await readTerminalWorkerRecord(f.file)).toStrictEqual(original);
    expect(await readTerminalWorkerRecord(f.cleanup)).toStrictEqual({
      ...original,
      terminals: [shell],
      closing: { unresolved: [remaining] },
    });
    f.inspect.mockResolvedValue({ status: "not-found" });
    f.listProcesses.mockResolvedValue([]);
    await retryUnconfirmedTerminalCleanup(f.home);
    expect(existsSync(f.cleanup)).toBe(false);
    expect(existsSync(f.file)).toBe(false);
    expect(signals()).toEqual([
      [-shell.pid, "SIGKILL"],
      [shell.pid, "SIGKILL"],
    ]);
  });
});
