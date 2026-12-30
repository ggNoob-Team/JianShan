import { afterEach, describe, expect, test } from "vitest";

import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import {
  createManagedProcessRegistry,
  type ManagedProcessInspection,
  type ManagedProcessSnapshot,
  type ManagedProcessTable,
} from "./managed-processes.js";
import type { ProcessTerminator } from "../../utils/tree-kill.js";

const homes: string[] = [];

afterEach(async () => {
  for (const home of homes.splice(0).toReversed()) await removeTempDir(home);
});

class MemoryProcessTable implements ManagedProcessTable {
  readonly inspections = new Map<number, ManagedProcessInspection>();
  readonly inspectedPids: number[] = [];

  async inspect(pid: number): Promise<ManagedProcessInspection> {
    this.inspectedPids.push(pid);
    return this.inspections.get(pid) ?? { status: "not-found" };
  }
}

function alive(snapshot: ManagedProcessSnapshot): ManagedProcessInspection {
  return { status: "alive", snapshot };
}

describe("managed process registry ownership and recovery", () => {
  test("keeps ownership, rejects a reused PID, retries inspection errors, and never reaps twice", async () => {
    const home = await createTempDir("paseo-managed-processes-upstream-as-", { cleanup: "manual" });
    homes.push(home);
    const processTable = new MemoryProcessTable();
    processTable.inspections.set(
      5101,
      alive({
        pid: 5101,
        commandLine: "opencode serve --port 5101",
        startedAt: "owner-a-start",
      }),
    );
    processTable.inspections.set(
      5102,
      alive({
        pid: 5102,
        commandLine: "claude helper --socket 5102",
        startedAt: "owner-b-start",
      }),
    );
    const terminatedPids: number[] = [];
    const terminateProcess: ProcessTerminator = async (target) => {
      if (target.pid === undefined) throw new Error("termination target has no PID");
      terminatedPids.push(target.pid);
      return "terminated";
    };
    const registry = createManagedProcessRegistry({
      paseoHome: home,
      processTable,
      terminateProcess,
      logger: createTestLogger(),
    });

    await registry.record({
      owner: { provider: "opencode", kind: "helper-server" },
      pid: 5101,
      command: "opencode",
      args: ["serve", "--port", "5101"],
      metadata: { socket: "synthetic-a" },
    });
    await registry.record({
      owner: { provider: "claude", kind: "helper-worker" },
      pid: 5102,
      command: "claude",
      args: ["helper", "--socket", "5102"],
      metadata: { socket: "synthetic-b" },
    });

    const recorded = await registry.list();
    expect(
      recorded
        .map((record) => ({
          pid: record.pid,
          owner: record.owner,
          command: record.command,
          args: record.args,
          metadata: record.metadata,
          identity: record.identity,
        }))
        .sort((left, right) => left.pid - right.pid),
    ).toEqual([
      {
        pid: 5101,
        owner: { provider: "opencode", kind: "helper-server" },
        command: "opencode",
        args: ["serve", "--port", "5101"],
        metadata: { socket: "synthetic-a" },
        identity: { commandLine: "opencode serve --port 5101", startedAt: "owner-a-start" },
      },
      {
        pid: 5102,
        owner: { provider: "claude", kind: "helper-worker" },
        command: "claude",
        args: ["helper", "--socket", "5102"],
        metadata: { socket: "synthetic-b" },
        identity: { commandLine: "claude helper --socket 5102", startedAt: "owner-b-start" },
      },
    ]);

    const inspectionsBeforeFirstReap = processTable.inspectedPids.length;
    processTable.inspections.set(
      5101,
      alive({
        pid: 5101,
        commandLine: "opencode serve --port 5101",
        startedAt: "replacement-process-start",
      }),
    );
    processTable.inspections.set(5102, {
      status: "error",
      error: new Error("temporary process inspection failure"),
    });

    const firstReap = await registry.reapStale();
    expect(firstReap).toMatchObject({
      checked: 2,
      dead: 0,
      mismatched: 1,
      removed: 1,
      terminated: 0,
    });
    expect(firstReap.errors).toEqual([
      { id: expect.any(String), message: "temporary process inspection failure" },
    ]);
    expect(terminatedPids).toEqual([]);
    expect(processTable.inspectedPids.slice(inspectionsBeforeFirstReap).sort()).toEqual([
      5101, 5102,
    ]);
    expect((await registry.list()).map((record) => record.pid)).toEqual([5102]);

    const inspectionsBeforeRecovery = processTable.inspectedPids.length;
    processTable.inspections.set(
      5102,
      alive({
        pid: 5102,
        commandLine: "claude helper --socket 5102",
        startedAt: "owner-b-start",
      }),
    );

    const recoveredReap = await registry.reapStale();
    expect(recoveredReap).toEqual({
      checked: 1,
      dead: 0,
      mismatched: 0,
      removed: 1,
      terminated: 1,
      errors: [],
    });
    expect(terminatedPids).toEqual([5102]);
    expect(processTable.inspectedPids.slice(inspectionsBeforeRecovery)).toEqual([5102]);
    expect(await registry.list()).toEqual([]);

    const repeatedReap = await registry.reapStale();
    expect(repeatedReap).toEqual({
      checked: 0,
      dead: 0,
      mismatched: 0,
      removed: 0,
      terminated: 0,
      errors: [],
    });
    expect(terminatedPids).toEqual([5102]);
  });
});
