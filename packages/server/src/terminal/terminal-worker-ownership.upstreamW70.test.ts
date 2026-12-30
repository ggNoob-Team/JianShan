import { describe, expect, it } from "vitest";

import { identifyTerminalWorker } from "./terminal-worker-ownership.js";
import type { TerminalWorkerRecord } from "./terminal-worker-record.js";

const recordId = "11111111-1111-4111-8111-111111111111";

function record(overrides: Partial<TerminalWorkerRecord> = {}): TerminalWorkerRecord {
  return {
    recordId,
    pid: 701,
    bootId: null,
    createdAt: "2026-12-28T00:00:00.000Z",
    protocolVersion: 5,
    paseoVersion: "0.22.4",
    socketPath: "/tmp/paseo-worker-upstream.sock",
    secret: "offline-secret",
    terminals: [],
    ...overrides,
  };
}

describe("terminal worker ownership upstream recovery", () => {
  it("keeps a refused live worker unresolved when process identity is inconclusive", async () => {
    const inspected: number[] = [];
    const result = await identifyTerminalWorker(record(), {
      checkPid: () => "alive",
      probeSocket: async () => "refused",
      inspector: {
        inspect: async (pid) => {
          inspected.push(pid);
          return { status: "error", error: new Error("procfs unavailable") };
        },
      },
    });

    expect(result).toEqual({
      status: "unverified",
      reason: "inspection failed: procfs unavailable",
    });
    expect(inspected).toEqual([701]);
  });

  it("retires a refused pid reused after the worker record was created", async () => {
    const result = await identifyTerminalWorker(record(), {
      checkPid: () => "alive",
      probeSocket: async () => "refused",
      inspector: {
        inspect: async () => ({
          status: "alive",
          snapshot: {
            pid: 701,
            startedAt: "2026-12-28T00:10:00.000Z",
            commandLine:
              "node terminal-worker.mjs --paseo-terminal-worker 11111111-1111-4111-8111-111111111111",
          },
        }),
      },
    });

    expect(result).toEqual({
      status: "unrelated",
      reason: "process started after worker record was created",
    });
  });
});
