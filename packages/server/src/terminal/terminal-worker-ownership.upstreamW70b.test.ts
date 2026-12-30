import { describe, expect, it } from "vitest";

import { identifyTerminalWorker } from "./terminal-worker-ownership.js";
import type { TerminalWorkerRecord } from "./terminal-worker-record.js";

const record: TerminalWorkerRecord = {
  recordId: "11111111-1111-4111-8111-111111111111",
  pid: 4242,
  bootId: null,
  createdAt: "2026-12-29T00:00:00.000Z",
  protocolVersion: 5,
  paseoVersion: "0.22.4",
  socketPath: "/tmp/offline-worker.sock",
  secret: "offline-secret",
  terminals: [],
};

describe("terminal worker ownership upstream recovery", () => {
  it("classifies accepting sockets without process inspection", async () => {
    const inspected: number[] = [];
    const result = await identifyTerminalWorker(record, {
      checkPid: () => "alive",
      probeSocket: async () => "accepting",
      inspector: {
        inspect: async (pid) => {
          inspected.push(pid);
          return { status: "error", error: new Error("must not inspect") };
        },
      },
    });
    expect(result).toEqual({ status: "owned" });
    expect(inspected).toEqual([]);
  });

  it("distinguishes dead, permission-denied, inconclusive, and refused workers", async () => {
    await expect(
      identifyTerminalWorker(record, {
        checkPid: () => "gone",
        inspector: { inspect: async () => ({ status: "error", error: new Error("unused") }) },
        probeSocket: async () => "refused",
      }),
    ).resolves.toEqual({ status: "gone" });
    await expect(
      identifyTerminalWorker(record, {
        checkPid: () => "eperm",
        inspector: { inspect: async () => ({ status: "error", error: new Error("unused") }) },
        probeSocket: async () => "refused",
      }),
    ).resolves.toMatchObject({ status: "unrelated" });
    await expect(
      identifyTerminalWorker(record, {
        checkPid: () => "alive",
        inspector: {
          inspect: async () => ({ status: "error", error: new Error("procfs unavailable") }),
        },
        probeSocket: async () => "unknown",
      }),
    ).resolves.toEqual({ status: "unknown", reason: "worker socket probe inconclusive" });
  });
});
