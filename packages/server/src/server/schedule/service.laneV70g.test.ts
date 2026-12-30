import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { mkdir } from "node:fs/promises";
import path from "node:path";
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
import { ScheduleService } from "./service.js";
import { ScheduleStore } from "./store.js";
import type { ScheduleRun, StoredSchedule } from "@getpaseo/protocol/schedule/types";

let root: string;
let agentStorage: AgentStorage;

function workspaceRecord(cwd: string, timestamp: string): PersistedWorkspaceRecord {
  return createPersistedWorkspaceRecord({
    workspaceId: "workspace-schedule-lane-v70g",
    projectId: "project-schedule-lane-v70g",
    cwd,
    kind: "directory",
    displayName: "schedule-lane-v70g",
    title: "Schedule lane V70g",
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

function createService(
  now: Date,
  archiveWorkspace: (workspaceId: string) => Promise<void>,
): ScheduleService {
  const logger = createTestLogger();
  const agentManager = new AgentManager({ logger });
  const createAgent = async (
    _input: CreateAgentCommandInput,
  ): Promise<CreateAgentCommandResult> => {
    throw new Error("scheduled execution is not part of this recovery fixture");
  };
  const createWorkspace = async (input: { cwd: string }): Promise<PersistedWorkspaceRecord> =>
    workspaceRecord(input.cwd, now.toISOString());
  return new ScheduleService({
    paseoHome: root,
    logger,
    agentManager,
    agentStorage,
    createAgent,
    createDirectoryWorkspace: async (input) => createWorkspace(input),
    createPaseoWorktreeWorkspace: async (input) => ({
      workspace: await createWorkspace(input),
      worktree: { branchName: "schedule-lane-v70g", worktreePath: input.cwd },
      intent: { kind: "branch-off", baseBranch: "main", branchName: "schedule-lane-v70g" },
      repoRoot: input.cwd,
      created: true,
    }),
    archiveWorkspace,
    now: () => now,
    runner: async () => ({ agentId: null, output: "unused" }),
  });
}

beforeEach(async () => {
  root = await createTempDir("schedule-service-lane-v70g-", { cleanup: "manual" });
  agentStorage = new AgentStorage(path.join(root, "agents"), createTestLogger());
  await mkdir(path.join(root, "agents"), { recursive: true });
  await agentStorage.initialize();
});

afterEach(async () => {
  await agentStorage.flush();
  await removeTempDir(root);
});

describe("schedule service lane V70g recovery cleanup", () => {
  test("records an interrupted run and continues startup when workspace cleanup fails", async () => {
    const now = new Date("2026-12-01T00:00:00.000Z");
    const first = createService(now, async () => undefined);
    const created = await first.create({
      prompt: "Recover interrupted schedule",
      cadence: { type: "every", everyMs: 60_000 },
      target: {
        type: "new-agent",
        config: { provider: "codex", cwd: root, archiveOnFinish: true },
      },
      runOnCreate: false,
    });
    const runningRun: ScheduleRun = {
      id: "run-schedule-lane-v70g",
      scheduledFor: "2026-12-01T00:00:00.000Z",
      startedAt: "2026-12-01T00:00:00.000Z",
      endedAt: null,
      status: "running",
      agentId: null,
      workspaceId: "workspace-interrupted-lane-v70g",
      output: null,
      error: null,
    };
    const store = new ScheduleStore(path.join(root, "schedules"), createTestLogger());
    await store.update(created.id, (schedule) => ({
      ...schedule,
      runs: [runningRun],
      nextRunAt: "2026-12-01T00:01:00.000Z",
    }));

    const cleanupAttempts: string[] = [];
    const recovered = createService(now, async (workspaceId) => {
      cleanupAttempts.push(workspaceId);
      throw new Error("workspace cleanup unavailable");
    });
    await recovered.start();
    await recovered.stop();

    const inspected = await recovered.inspect(created.id);
    expect(inspected.runs).toEqual([
      {
        ...runningRun,
        status: "failed",
        endedAt: "2026-12-01T00:00:00.000Z",
        error: "Daemon restarted before the scheduled run completed",
      },
    ]);
    expect(inspected.nextRunAt).toBe("2026-12-01T00:01:00.000Z");
    expect(cleanupAttempts).toEqual(["workspace-interrupted-lane-v70g"]);
  });

  test("keeps persisted schedule state unchanged when stopping before a timer is installed", async () => {
    const now = new Date("2026-12-01T00:00:00.000Z");
    const service = createService(now, async () => undefined);
    const created = await service.create({
      prompt: "Stop before start",
      cadence: { type: "every", everyMs: 60_000 },
      target: {
        type: "new-agent",
        config: { provider: "codex", cwd: root },
      },
      runOnCreate: false,
    });

    await service.stop();
    const inspected: StoredSchedule = await service.inspect(created.id);
    expect(inspected).toEqual(created);
  });
});
