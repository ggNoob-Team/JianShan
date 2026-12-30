import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { createTempDirSync } from "../test-utils/temp-dir.js";
import {
  terminalWorkerDirectory,
  writeTerminalCleanupRecord,
  writeTerminalWorkerRecord,
} from "./terminal-worker-record.js";

const boundary = vi.hoisted(() => ({
  treeKill: vi.fn(),
  connect: vi.fn(async () => {
    throw new Error("socket disabled");
  }),
  identify: vi.fn(async () => ({ status: "gone" as const })),
  authorize: vi.fn(async () => ({ status: "gone" as const })),
}));

vi.mock("tree-kill", () => ({ default: boundary.treeKill }));
vi.mock("../server/pid-lock.js", () => ({ writtenDuringThisBoot: () => false }));
vi.mock("./terminal-worker-client.js", () => ({ connectTerminalWorker: boundary.connect }));
vi.mock("./terminal-worker-runtime.js", () => ({
  pruneTerminalWorkerRuntimes: async () => ({ removed: [], failed: [] }),
}));
vi.mock("./terminal-worker-processes.js", () => ({
  collectDescendants: () => [],
  createTerminalWorkerProcessInspector: () => ({ inspect: async () => ({ status: "not-found" }) }),
}));
vi.mock("./terminal-worker-ownership.js", () => ({
  classifyTerminalProgramProcess: () => ({ status: "gone" }),
  identifyTerminalWorker: boundary.identify,
  authorizeTerminalWorkerTermination: boundary.authorize,
}));

const { readUnconfirmedTerminalCleanup, retryUnconfirmedTerminalCleanup } =
  await import("./terminal-worker-reaper.js");

function closingRecord(recordId: string) {
  return {
    recordId,
    pid: 7301,
    bootId: "old-boot",
    createdAt: "2026-12-30T00:00:00.000Z",
    protocolVersion: 5,
    paseoVersion: "0.22.4",
    socketPath: "/tmp/disabled-worker.sock",
    secret: "secret",
    terminals: [],
    closing: {
      unresolved: [
        { pid: 7302, role: "worker" as const, reason: "still alive" as const, detail: "offline" },
      ],
    },
  };
}

describe("terminal worker reaper Wave193 recovery", () => {
  it("does nothing when no cleanup record exists", async () => {
    const home = createTempDirSync("reaper-wave193-empty-");
    await retryUnconfirmedTerminalCleanup(home);
    expect(boundary.treeKill).not.toHaveBeenCalled();
    expect(boundary.connect).not.toHaveBeenCalled();
  });

  it("retires a closing record after mocked gone ownership and preserves no unresolved entries", async () => {
    const home = createTempDirSync("reaper-wave193-closing-");
    await writeTerminalCleanupRecord(home, closingRecord("11111111-1111-4111-8111-111111111111"));
    await retryUnconfirmedTerminalCleanup(home);
    expect(await readUnconfirmedTerminalCleanup(home)).toEqual([]);
    expect(boundary.treeKill).not.toHaveBeenCalled();
    expect(boundary.connect).not.toHaveBeenCalled();
  });

  it("leaves an active worker record alone when it is not marked for cleanup", async () => {
    const home = createTempDirSync("reaper-wave193-active-");
    writeTerminalWorkerRecord(home, {
      recordId: "22222222-2222-4222-8222-222222222222",
      pid: 7303,
      bootId: "current-boot",
      createdAt: "2026-12-30T00:00:00.000Z",
      protocolVersion: 5,
      paseoVersion: "0.22.4",
      socketPath: path.join(home, "worker.sock"),
      secret: "secret",
      terminals: [],
      runtime: null,
    });
    await retryUnconfirmedTerminalCleanup(home);
    expect(await readUnconfirmedTerminalCleanup(home)).toEqual([]);
    expect(boundary.identify).not.toHaveBeenCalled();
  });

  it("fails closed when the cleanup record cannot be parsed", async () => {
    const home = createTempDirSync("reaper-wave193-corrupt-");
    const directory = terminalWorkerDirectory(home);
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, "closing-corrupt.json"), "broken");
    await expect(readUnconfirmedTerminalCleanup(home)).rejects.toThrow(
      "Terminal cleanup was not confirmed",
    );
    expect(boundary.treeKill).not.toHaveBeenCalled();
  });
});
