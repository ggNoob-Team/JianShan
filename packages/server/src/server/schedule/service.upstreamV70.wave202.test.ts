import { mkdir } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import { AgentManager } from "../agent/agent-manager.js";
import { AgentStorage } from "../agent/agent-storage.js";
import type {
  CreateAgentCommandInput,
  CreateAgentCommandResult,
} from "../agent/create-agent/create.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { ScheduleService } from "./service.js";
import type { ScheduleExecutionResult, StoredSchedule } from "@getpaseo/protocol/schedule/types";

async function makeService(
  home: string,
  runner: (schedule: StoredSchedule, runId: string) => Promise<ScheduleExecutionResult>,
): Promise<{ service: ScheduleService; storage: AgentStorage }> {
  const logger = createTestLogger();
  const storage = new AgentStorage(`${home}/agents`, logger);
  await mkdir(`${home}/agents`, { recursive: true });
  await storage.initialize();
  const manager = new AgentManager({ logger });
  const createAgent = async (
    _input: CreateAgentCommandInput,
  ): Promise<CreateAgentCommandResult> => {
    throw new Error("agent creation is outside this injected runner");
  };
  const createWorkspace = async (input: { cwd: string }) => ({
    workspaceId: "workspace-wave202",
    projectId: "project-wave202",
    cwd: input.cwd,
    kind: "directory" as const,
    displayName: "wave202",
    title: "wave202",
    branch: null,
    worktreeRoot: null,
    baseBranch: null,
    isPaseoOwnedWorktree: false,
    isPaseoOwnedDirectory: false,
    mainRepoRoot: null,
    createdAt: "2026-12-30T00:00:00.000Z",
    updatedAt: "2026-12-30T00:00:00.000Z",
    archivedAt: null,
    autoArchivedChangeRequestUrl: null,
    pinnedAt: null,
    metadata: {},
    background: false,
  });
  return {
    storage,
    service: new ScheduleService({
      paseoHome: home,
      logger,
      agentManager: manager,
      agentStorage: storage,
      createAgent,
      createDirectoryWorkspace: async (input) => createWorkspace(input),
      createPaseoWorktreeWorkspace: async (input) => ({
        workspace: await createWorkspace(input),
        worktree: { branchName: "wave202", worktreePath: input.cwd },
        intent: { kind: "branch-off", baseBranch: "main", branchName: "wave202" },
        repoRoot: input.cwd,
        created: true,
      }),
      archiveWorkspace: async () => undefined,
      now: () => new Date("2026-12-30T00:00:00.000Z"),
      runner,
    }),
  };
}

const every = { type: "every" as const, everyMs: 60_000 };
const target = { type: "new-agent" as const, config: { provider: "codex", cwd: "/repo" } };

describe("schedule service upstream wave202", () => {
  test("pause and resume reject completed schedules without changing terminal state", async () => {
    const home = await createTempDir("schedule-wave202-");
    const { service, storage } = await makeService(home, async () => ({
      agentId: null,
      output: "ok",
    }));
    try {
      const created = await service.create({
        prompt: "terminal",
        cadence: every,
        target,
        maxRuns: 1,
      });
      await service.tick();
      await expect(service.pause(created.id)).rejects.toThrow("already completed");
      await expect(service.resume(created.id)).rejects.toThrow("already completed");
      expect((await service.inspect(created.id)).status).toBe("completed");
    } finally {
      await storage.flush();
      await removeTempDir(home);
    }
  });

  test("rejects new-agent config edits on agent-target schedules and preserves the target", async () => {
    const home = await createTempDir("schedule-wave202-");
    const { service, storage } = await makeService(home, async () => ({
      agentId: null,
      output: "ok",
    }));
    try {
      const created = await service.create({
        prompt: "agent target",
        cadence: every,
        target: { type: "agent", agentId: "00000000-0000-4000-8000-000000000202" },
        runOnCreate: false,
      });
      await expect(
        service.update({ id: created.id, newAgentConfig: { cwd: "/other" } }),
      ).rejects.toThrow("only valid for new-agent target schedules");
      expect((await service.inspect(created.id)).target).toEqual(created.target);
    } finally {
      await storage.flush();
      await removeTempDir(home);
    }
  });

  test("startup sweep completes an agent-target schedule whose persisted agent is absent", async () => {
    const home = await createTempDir("schedule-wave202-");
    const { service, storage } = await makeService(home, async () => ({
      agentId: null,
      output: "unused",
    }));
    try {
      const created = await service.create({
        prompt: "orphaned target",
        cadence: every,
        target: { type: "agent", agentId: "00000000-0000-4000-8000-000000000203" },
        runOnCreate: false,
      });
      await service.start();
      await service.stop();
      const inspected = await service.inspect(created.id);
      expect(inspected.status).toBe("completed");
      expect(inspected.nextRunAt).toBeNull();
    } finally {
      await storage.flush();
      await removeTempDir(home);
    }
  });

  test("anonymous create-or-replace calls remain distinct schedules", async () => {
    const home = await createTempDir("schedule-wave202-");
    const { service, storage } = await makeService(home, async () => ({
      agentId: null,
      output: "unused",
    }));
    try {
      await service.createOrReplace({ prompt: "one", cadence: every, target });
      await service.createOrReplace({ prompt: "two", cadence: every, target });
      const schedules = await service.list();
      expect(schedules.map((schedule) => schedule.prompt)).toEqual(["one", "two"]);
      expect(new Set(schedules.map((schedule) => schedule.id)).size).toBe(2);
    } finally {
      await storage.flush();
      await removeTempDir(home);
    }
  });
});
