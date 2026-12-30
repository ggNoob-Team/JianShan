import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { AgentManager } from "../agent/agent-manager.js";
import { AgentStorage } from "../agent/agent-storage.js";
import type {
  CreateAgentCommandInput,
  CreateAgentCommandResult,
} from "../agent/create-agent/create.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import {
  createPersistedWorkspaceRecord,
  type PersistedWorkspaceRecord,
} from "../workspace-registry.js";
import { ScheduleService, ScheduleTargetGoneError } from "./service.js";
import { ScheduleStore } from "./store.js";
import type { FirstAgentContext } from "@getpaseo/protocol/messages";
import type {
  ScheduleExecutionResult,
  ScheduleRun,
  StoredSchedule,
} from "@getpaseo/protocol/schedule/types";

const roots: string[] = [];

interface Clock {
  now: Date;
}

function workspaceRecord(cwd: string, timestamp: string): PersistedWorkspaceRecord {
  return createPersistedWorkspaceRecord({
    workspaceId: "workspace-schedule-lane-v70",
    projectId: "project-schedule-lane-v70",
    cwd,
    kind: "directory",
    displayName: "schedule-lane-v70",
    title: "schedule lane v70",
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

async function createService(
  root: string,
  clock: Clock,
  runner: (schedule: StoredSchedule, runId: string) => Promise<ScheduleExecutionResult>,
  archivedWorkspaceIds: string[] = [],
): Promise<{ service: ScheduleService; agentStorage: AgentStorage }> {
  const logger = createTestLogger();
  const agentStorage = new AgentStorage(join(root, "agents"), logger);
  await mkdir(join(root, "agents"), { recursive: true });
  await agentStorage.initialize();
  const agentManager = new AgentManager({ logger });
  const createAgent = async (
    _input: CreateAgentCommandInput,
  ): Promise<CreateAgentCommandResult> => {
    throw new Error("createAgent is not expected when the runner is injected");
  };
  const createWorkspace = async (input: {
    cwd: string;
    firstAgentContext: FirstAgentContext;
  }): Promise<PersistedWorkspaceRecord> => workspaceRecord(input.cwd, clock.now.toISOString());

  return {
    agentStorage,
    service: new ScheduleService({
      paseoHome: root,
      logger,
      agentManager,
      agentStorage,
      createAgent,
      createDirectoryWorkspace: createWorkspace,
      createPaseoWorktreeWorkspace: async (input) => ({
        workspace: await createWorkspace(input),
        worktree: { branchName: "schedule-lane-v70", worktreePath: input.cwd },
        intent: { kind: "branch-off", baseBranch: "main", branchName: "schedule-lane-v70" },
        repoRoot: input.cwd,
        created: true,
      }),
      archiveWorkspace: async (workspaceId) => {
        archivedWorkspaceIds.push(workspaceId);
      },
      now: () => clock.now,
      runner,
    }),
  };
}

function newAgentTarget(cwd: string) {
  return {
    type: "new-agent" as const,
    config: {
      provider: "claude",
      cwd,
      archiveOnFinish: true,
    },
  };
}

describe("ScheduleService lane V70 lifecycle", () => {
  let root: string;
  let clock: Clock;

  beforeEach(async () => {
    root = await createTempDir("schedule-lane-v70-", { cleanup: "manual" });
    roots.push(root);
    clock = { now: new Date("2026-01-01T00:00:00.000Z") };
  });

  afterEach(async () => {
    await Promise.all(roots.splice(0).map(async (directory) => removeTempDir(directory)));
  });

  test("normalizes creation, updates cadence, and preserves pause/resume state transitions", async () => {
    const { service, agentStorage } = await createService(root, clock, async () => ({
      agentId: null,
      output: "unused",
    }));

    try {
      const created = await service.create({
        name: "  morning review  ",
        prompt: "  review the queue  ",
        cadence: { type: "every", everyMs: 60_000 },
        target: newAgentTarget(root),
        runOnCreate: false,
        maxRuns: 3,
      });
      expect(created.name).toBe("morning review");
      expect(created.prompt).toBe("review the queue");
      expect(created.nextRunAt).toBe("2026-01-01T00:01:00.000Z");

      clock.now = new Date("2026-01-01T00:00:10.000Z");
      const updated = await service.update({
        id: created.id,
        prompt: "  review the queue and report  ",
        cadence: { type: "every", everyMs: 120_000 },
        maxRuns: 4,
      });
      expect(updated.prompt).toBe("review the queue and report");
      expect(updated.cadence).toEqual({ type: "every", everyMs: 120_000 });
      expect(updated.maxRuns).toBe(4);
      expect(updated.nextRunAt).toBe("2026-01-01T00:02:10.000Z");

      clock.now = new Date("2026-01-01T00:00:20.000Z");
      const paused = await service.pause(created.id);
      expect(paused.status).toBe("paused");
      expect(paused.nextRunAt).toBeNull();
      expect(paused.pausedAt).toBe("2026-01-01T00:00:20.000Z");

      clock.now = new Date("2026-01-01T00:00:30.000Z");
      const resumed = await service.resume(created.id);
      expect(resumed.status).toBe("active");
      expect(resumed.pausedAt).toBeNull();
      expect(resumed.nextRunAt).toBe("2026-01-01T00:02:30.000Z");
    } finally {
      await agentStorage.flush();
    }
  });

  test("records a failed due run, retries the next slot, and completes at the run limit", async () => {
    let attempts = 0;
    const { service, agentStorage } = await createService(root, clock, async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("temporary provider failure");
      return { agentId: "00000000-0000-4000-8000-000000000002", output: "recovered" };
    });

    try {
      const created = await service.create({
        prompt: "run with recovery",
        cadence: { type: "every", everyMs: 60_000 },
        target: newAgentTarget(root),
        runOnCreate: true,
        maxRuns: 2,
      });

      await service.tick();
      const afterFailure = await service.inspect(created.id);
      expect(afterFailure.status).toBe("active");
      expect(afterFailure.runs).toHaveLength(1);
      expect(afterFailure.runs[0]).toMatchObject({
        status: "failed",
        error: "temporary provider failure",
        output: null,
      });
      expect(afterFailure.nextRunAt).toBe("2026-01-01T00:01:00.000Z");

      clock.now = new Date("2026-01-01T00:01:01.000Z");
      await service.tick();
      const completed = await service.inspect(created.id);
      expect(completed.status).toBe("completed");
      expect(completed.nextRunAt).toBeNull();
      expect(completed.runs).toHaveLength(2);
      expect(completed.runs[1]).toMatchObject({
        status: "succeeded",
        agentId: "00000000-0000-4000-8000-000000000002",
        output: "recovered",
        error: null,
      });
      expect(completed.lastRunAt).toBe("2026-01-01T00:01:01.000Z");
    } finally {
      await agentStorage.flush();
    }
  });

  test("marks an expired active schedule completed without firing its runner", async () => {
    let runnerCalls = 0;
    const { service, agentStorage } = await createService(root, clock, async () => {
      runnerCalls += 1;
      return { agentId: null, output: "must not run" };
    });

    try {
      const created = await service.create({
        prompt: "expired schedule",
        cadence: { type: "every", everyMs: 60_000 },
        target: newAgentTarget(root),
        runOnCreate: true,
        expiresAt: "2026-01-01T00:00:00.000Z",
      });

      await service.tick();
      const completed = await service.inspect(created.id);
      expect(completed.status).toBe("completed");
      expect(completed.nextRunAt).toBeNull();
      expect(completed.runs).toEqual([]);
      expect(runnerCalls).toBe(0);
    } finally {
      await agentStorage.flush();
    }
  });

  test("completes permanently gone targets instead of retrying them", async () => {
    const { service, agentStorage } = await createService(root, clock, async () => {
      throw new ScheduleTargetGoneError("working directory disappeared");
    });

    try {
      const created = await service.create({
        prompt: "target gone",
        cadence: { type: "every", everyMs: 60_000 },
        target: newAgentTarget(root),
        runOnCreate: true,
      });

      await service.tick();
      const completed = await service.inspect(created.id);
      expect(completed.status).toBe("completed");
      expect(completed.nextRunAt).toBeNull();
      expect(completed.runs[0]).toMatchObject({
        status: "failed",
        error: "working directory disappeared",
      });
    } finally {
      await agentStorage.flush();
    }
  });

  test("does not move the cadence cursor for a successful manual run", async () => {
    const { service, agentStorage } = await createService(root, clock, async () => ({
      agentId: "00000000-0000-4000-8000-000000000003",
      output: "manual output",
    }));
    await service.start();

    try {
      const created = await service.create({
        prompt: "manual run",
        cadence: { type: "every", everyMs: 60_000 },
        target: newAgentTarget(root),
        runOnCreate: false,
      });
      const originalNextRunAt = created.nextRunAt;

      await service.runOnce(created.id);
      const inspected = await service.inspect(created.id);
      expect(inspected.status).toBe("active");
      expect(inspected.nextRunAt).toBe(originalNextRunAt);
      expect(inspected.runs).toHaveLength(1);
      expect(inspected.runs[0]).toMatchObject({
        scheduledFor: "2026-01-01T00:00:00.000Z",
        status: "succeeded",
        output: "manual output",
      });
    } finally {
      await service.stop();
      await agentStorage.flush();
    }
  });

  test("startup recovery fails an interrupted run, archives its workspace, and advances its cursor", async () => {
    const archivedWorkspaceIds: string[] = [];
    const first = await createService(root, clock, async () => ({
      agentId: null,
      output: "unused",
    }));
    const created = await first.service.create({
      prompt: "interrupted run",
      cadence: { type: "every", everyMs: 60_000 },
      target: newAgentTarget(root),
      runOnCreate: false,
    });
    const store = new ScheduleStore(join(root, "schedules"), createTestLogger());
    const runningRun: ScheduleRun = {
      id: "run-interrupted-lane-v70",
      scheduledFor: "2026-01-01T00:00:00.000Z",
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: null,
      status: "running",
      agentId: null,
      workspaceId: "workspace-interrupted-lane-v70",
      output: null,
      error: null,
    };
    await store.update(created.id, (schedule) => ({
      ...schedule,
      nextRunAt: "2026-01-01T00:01:00.000Z",
      runs: [runningRun],
    }));
    await first.agentStorage.flush();

    const recovered = await createService(
      root,
      clock,
      async () => ({ agentId: null, output: "unused" }),
      archivedWorkspaceIds,
    );
    try {
      await recovered.service.start();
      await recovered.service.stop();
      const inspected = await recovered.service.inspect(created.id);
      expect(inspected.runs[0]).toMatchObject({
        status: "failed",
        endedAt: "2026-01-01T00:00:00.000Z",
        error: "Daemon restarted before the scheduled run completed",
      });
      expect(inspected.nextRunAt).toBe("2026-01-01T00:01:00.000Z");
      expect(archivedWorkspaceIds).toEqual(["workspace-interrupted-lane-v70"]);
    } finally {
      await recovered.agentStorage.flush();
    }
  });
});
