import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { createTempDirSync } from "../test-utils/temp-dir.js";
import { terminalWorkerDirectory, writeTerminalCleanupRecord } from "./terminal-worker-record.js";

const boundary = vi.hoisted(() => ({
  treeKill: vi.fn(),
  connectWorker: vi.fn(async () => {
    throw new Error("network boundary must not be reached");
  }),
  identify: vi.fn(async () => ({ status: "gone" as const })),
  authorize: vi.fn(async () => ({ status: "gone" as const })),
}));

vi.mock("tree-kill", () => ({ default: boundary.treeKill }));
vi.mock("../server/pid-lock.js", () => ({ writtenDuringThisBoot: () => false }));
vi.mock("./terminal-worker-client.js", () => ({ connectTerminalWorker: boundary.connectWorker }));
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

function closingRecord() {
  return {
    recordId: "11111111-1111-4111-8111-111111111111",
    pid: 7001,
    bootId: "boot-old",
    createdAt: "2026-12-29T00:00:00.000Z",
    protocolVersion: 5,
    paseoVersion: "0.22.4",
    socketPath: path.join("/tmp", "never-used-terminal-worker.sock"),
    secret: "offline-secret",
    terminals: [],
    closing: {
      unresolved: [
        {
          pid: 7002,
          role: "worker" as const,
          reason: "still alive" as const,
          detail: "offline boundary record",
        },
      ],
    },
  };
}

describe("terminal worker reaper isolated lifecycle", () => {
  it("reads a production-shaped unresolved cleanup record without touching OS boundaries", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-29T01:02:03.000Z"));
    try {
      const home = createTempDirSync("terminal-reaper-isolated-read-");
      await writeTerminalCleanupRecord(home, closingRecord());

      const unresolved = await readUnconfirmedTerminalCleanup(home);
      expect(unresolved).toEqual([
        {
          pid: 7002,
          role: "worker",
          reason: "still alive",
          detail: "offline boundary record",
          recordPath: path.join(
            terminalWorkerDirectory(home),
            "closing-11111111-1111-4111-8111-111111111111.json",
          ),
        },
      ]);
      expect(boundary.treeKill).not.toHaveBeenCalled();
      expect(boundary.connectWorker).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries an expired closing record through mocked liveness and retires it without signals", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-29T02:03:04.000Z"));
    try {
      const home = createTempDirSync("terminal-reaper-isolated-retry-");
      await writeTerminalCleanupRecord(home, closingRecord());

      await retryUnconfirmedTerminalCleanup(home);
      expect(await readUnconfirmedTerminalCleanup(home)).toEqual([]);
      expect(boundary.treeKill).not.toHaveBeenCalled();
      expect(boundary.connectWorker).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails closed on unreadable cleanup state while every external boundary remains untouched", async () => {
    const home = createTempDirSync("terminal-reaper-isolated-corrupt-");
    const workerDirectory = terminalWorkerDirectory(home);
    mkdirSync(workerDirectory, { recursive: true });
    writeFileSync(path.join(workerDirectory, "closing-corrupt.json"), "not-json");

    await expect(readUnconfirmedTerminalCleanup(home)).rejects.toThrow(
      "Terminal cleanup was not confirmed",
    );
    expect(boundary.treeKill).not.toHaveBeenCalled();
    expect(boundary.connectWorker).not.toHaveBeenCalled();
  });
});
