import { EventEmitter } from "node:events";

import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  readDaemonInstance: vi.fn(),
  daemonLogPath: vi.fn(),
  getPidLockInfo: vi.fn(),
  isPidLockOwnerRunning: vi.fn(),
  isSamePidLock: vi.fn(),
  releasePidLock: vi.fn(),
  checkLegacyOwner: vi.fn(),
  initializeDefaultPaseoHome: vi.fn(),
  ensurePrivateDirectory: vi.fn(),
  withWorkerOwnerEndpoint: vi.fn(),
  reapTerminalWorkers: vi.fn(),
}));

vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("./daemon-files.js", () => {
  class DaemonInstanceError extends Error {
    readonly code: string;

    constructor(code: string, message: string) {
      super(message);
      this.code = code;
      this.name = "DaemonInstanceError";
    }
  }

  return {
    DaemonInstanceError,
    createDaemonNotReadyError: async (home: string) =>
      new DaemonInstanceError("DAEMON_NOT_READY", `not ready: ${home}`),
    daemonLogPath: mocks.daemonLogPath,
    readDaemonInstance: mocks.readDaemonInstance,
  };
});
vi.mock("./pid-lock.js", () => ({
  getPidLockInfo: mocks.getPidLockInfo,
  isPidLockOwnerRunning: mocks.isPidLockOwnerRunning,
  isSamePidLock: mocks.isSamePidLock,
  releasePidLock: mocks.releasePidLock,
}));
vi.mock("./default-home.js", () => ({
  checkLegacyOwner: mocks.checkLegacyOwner,
  initializeDefaultPaseoHome: mocks.initializeDefaultPaseoHome,
}));
vi.mock("./private-files.js", () => ({ ensurePrivateDirectory: mocks.ensurePrivateDirectory }));
vi.mock("./worker-owner-endpoint.js", () => ({
  withWorkerOwnerEndpoint: mocks.withWorkerOwnerEndpoint,
}));
vi.mock("../terminal/terminal-worker-reaper.js", () => ({
  reapTerminalWorkers: mocks.reapTerminalWorkers,
}));

import { startDaemonInstance, stopDaemonInstance } from "./daemon-instance.js";
import type { PidLockInfo } from "./pid-lock.js";

class MemoryChild extends EventEmitter {
  readonly pid = 44001;
  refCount = 0;
  unrefCount = 0;
  killCount = 0;

  ref(): void {
    this.refCount += 1;
  }

  unref(): void {
    this.unrefCount += 1;
  }

  kill(): boolean {
    this.killCount += 1;
    return true;
  }
}

function failChildOnNextTurn(child: MemoryChild, error: Error): void {
  queueMicrotask(() => child.emit("error", error));
}

function instance(overrides: Partial<PidLockInfo> = {}): PidLockInfo {
  return {
    pid: 44001,
    startedAt: "2026-12-30T01:00:00.000Z",
    hostname: "offline-test",
    uid: 1000,
    listen: "127.0.0.1:6767",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.daemonLogPath.mockResolvedValue("/offline/daemon.log");
  mocks.initializeDefaultPaseoHome.mockResolvedValue(undefined);
  mocks.checkLegacyOwner.mockResolvedValue(undefined);
  mocks.ensurePrivateDirectory.mockReturnValue(undefined);
  mocks.releasePidLock.mockResolvedValue(undefined);
  mocks.reapTerminalWorkers.mockResolvedValue(undefined);
  mocks.withWorkerOwnerEndpoint.mockImplementation(async (_home: string, current: PidLockInfo) => ({
    ...current,
    ownerEndpoint: "/offline/owner.sock",
  }));
});

describe("daemon instance upstream AQ70", () => {
  test("reuses an existing ready instance without initializing or spawning", async () => {
    const current = instance({ listen: "127.0.0.1:7777" });
    mocks.readDaemonInstance.mockResolvedValue(current);

    await expect(
      startDaemonInstance({
        home: "/offline/paseo-home",
        command: "/offline/daemon",
        args: [],
        env: {},
        mode: "managed",
        onAcquired: () => {
          throw new Error("existing instance must not be acquired");
        },
      }),
    ).resolves.toEqual({ instance: current, spawned: false });

    expect(mocks.initializeDefaultPaseoHome).not.toHaveBeenCalled();
    expect(mocks.ensurePrivateDirectory).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  test("rolls a child-start error into DAEMON_START_FAILED without leaking a fake child", async () => {
    const child = new MemoryChild();
    mocks.readDaemonInstance.mockResolvedValue(null);
    mocks.spawn.mockImplementation(() => {
      failChildOnNextTurn(child, new Error("offline launch failed"));
      return child;
    });

    await expect(
      startDaemonInstance({
        home: "/offline/paseo-home",
        command: "/offline/daemon",
        args: ["--offline"],
        env: {},
        mode: "deployment",
        timeoutMs: 50,
      }),
    ).rejects.toMatchObject({
      name: "DaemonInstanceError",
      code: "DAEMON_START_FAILED",
      message: expect.stringContaining("offline launch failed"),
    });
    expect(child.unrefCount).toBe(1);
    expect(child.killCount).toBe(0);
  });

  test("rejects an already-aborted start before touching startup boundaries", async () => {
    const controller = new AbortController();
    controller.abort(new Error("caller canceled"));

    await expect(
      startDaemonInstance({
        home: "/offline/paseo-home",
        command: "/offline/daemon",
        args: [],
        env: {},
        mode: "managed",
        signal: controller.signal,
      }),
    ).rejects.toThrow("caller canceled");
    expect(mocks.readDaemonInstance).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.initializeDefaultPaseoHome).not.toHaveBeenCalled();
  });

  test("idempotently cleans a stale lock without sending a process signal", async () => {
    const stale = instance({ pid: 44002 });
    mocks.getPidLockInfo.mockResolvedValue(stale);
    mocks.isPidLockOwnerRunning.mockReturnValue(false);

    await expect(stopDaemonInstance("/offline/paseo-home")).resolves.toEqual({
      action: "not_running",
      pid: stale.pid,
      forced: false,
      usedLifecycleRpc: false,
    });
    expect(mocks.releasePidLock).toHaveBeenCalledWith("/offline/paseo-home", {
      ownerPid: stale.pid,
      startedAt: stale.startedAt,
    });
    expect(mocks.reapTerminalWorkers).toHaveBeenCalledWith({
      paseoHome: "/offline/paseo-home",
      gracefulMs: undefined,
    });
  });

  test("uses the in-memory graceful owner boundary and releases the lock after exit", async () => {
    const running = instance();
    mocks.getPidLockInfo.mockResolvedValueOnce(running).mockResolvedValueOnce(null);
    mocks.isPidLockOwnerRunning.mockReturnValueOnce(true).mockReturnValueOnce(false);
    const requested: Array<PidLockInfo & { listen: string }> = [];

    await expect(
      stopDaemonInstance("/offline/paseo-home", {
        keepTerminals: true,
        requestShutdown: async (ready) => {
          requested.push(ready);
        },
        timeoutMs: 100,
      }),
    ).resolves.toEqual({
      action: "stopped",
      pid: running.pid,
      forced: false,
      usedLifecycleRpc: true,
    });
    expect(requested).toEqual([{ ...running, ownerEndpoint: "/offline/owner.sock" }]);
    expect(mocks.releasePidLock).toHaveBeenCalledWith("/offline/paseo-home", {
      ownerPid: running.pid,
      startedAt: running.startedAt,
    });
    expect(mocks.reapTerminalWorkers).not.toHaveBeenCalled();
  });
});
