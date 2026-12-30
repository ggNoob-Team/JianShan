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
import type { PersistedWorkspaceRecord } from "../workspace-registry.js";
import { ScheduleService } from "./service.js";
import type { ScheduleExecutionResult, StoredSchedule } from "@getpaseo/protocol/schedule/types";

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function workspaceRecord(cwd: string): PersistedWorkspaceRecord {
  return {
    workspaceId: "workspace-wave193",
    projectId: "project-wave193",
    cwd,
    kind: "directory",
    displayName: "wave193",
    title: "wave193",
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
  };
}

async function createService(
  home: string,
  runner: (schedule: StoredSchedule, runId: string) => Promise<ScheduleExecutionResult>,
  archived: string[],
): Promise<{ service: ScheduleService; storage: AgentStorage }> {
  const logger = createTestLogger();
  const storage = new AgentStorage(`${home}/agents`, logger);
  await mkdir(`${home}/agents`, { recursive: true });
  await storage.initialize();
  const manager = new AgentManager({ logger });
  const createAgent = async (
    _input: CreateAgentCommandInput,
  ): Promise<CreateAgentCommandResult> => {
    throw new Error("agent creation is outside this injected runner test");
  };
  const createWorkspace = async (workspaceInput: {
    cwd: string;
  }): Promise<PersistedWorkspaceRecord> => workspaceRecord(workspaceInput.cwd);
  return {
    storage,
    service: new ScheduleService({
      paseoHome: home,
      logger,
      agentManager: manager,
      agentStorage: storage,
      createAgent,
      createDirectoryWorkspace: async (workspaceInput) => createWorkspace(workspaceInput),
      createPaseoWorktreeWorkspace: async (workspaceInput) => ({
        workspace: await createWorkspace(workspaceInput),
        worktree: { branchName: "wave193", worktreePath: workspaceInput.cwd },
        intent: { kind: "branch-off", baseBranch: "main", branchName: "wave193" },
        repoRoot: workspaceInput.cwd,
        created: true,
      }),
      archiveWorkspace: async (workspaceId) => {
        archived.push(workspaceId);
      },
      now: () => new Date("2026-12-30T00:00:00.000Z"),
      runner,
    }),
  };
}

function input(home: string, overrides: Partial<Parameters<ScheduleService["create"]>[0]> = {}) {
  return {
    prompt: "run wave193",
    cadence: { type: "every" as const, everyMs: 60_000 },
    target: { type: "new-agent" as const, config: { provider: "codex", cwd: home } },
    runOnCreate: true,
    ...overrides,
  };
}

describe("schedule service upstream wave193", () => {
  test("rejects a second manual run while the first run owns the schedule", async () => {
    const home = await createTempDir("schedule-wave193-");
    const gate = deferred();
    const archived: string[] = [];
    const { service, storage } = await createService(
      home,
      async () => {
        await gate.promise;
        return { agentId: null, output: "done" };
      },
      archived,
    );
    try {
      const schedule = await service.create(input(home, { runOnCreate: false }));
      await service.start();
      const first = service.runOnce(schedule.id);
      await expect(service.runOnce(schedule.id)).rejects.toThrow("already running");
      gate.resolve();
      await first;
      expect((await service.inspect(schedule.id)).runs).toHaveLength(1);
      await service.stop();
    } finally {
      await storage.flush();
      await removeTempDir(home);
    }
  });

  test("releases a failed scheduled run so the next due tick can execute", async () => {
    const home = await createTempDir("schedule-wave193-");
    let attempts = 0;
    const archived: string[] = [];
    const { service, storage } = await createService(
      home,
      async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("transient failure");
        return { agentId: null, output: "recovered" };
      },
      archived,
    );
    try {
      const schedule = await service.create(input(home, { runOnCreate: false }));
      await service.start();
      await service.runOnce(schedule.id);
      expect((await service.inspect(schedule.id)).runs[0]?.status).toBe("failed");
      const second = await service.runOnce(schedule.id);
      await service.stop();
      expect(second.runs.at(-1)?.status).toBe("succeeded");
      expect(attempts).toBe(2);
    } finally {
      await storage.flush();
      await removeTempDir(home);
    }
  });

  test("createOrReplace preserves archive-on-finish when the replacement omits it", async () => {
    const home = await createTempDir("schedule-wave193-");
    const archived: string[] = [];
    const { service, storage } = await createService(
      home,
      async () => ({ agentId: null, output: "unused" }),
      archived,
    );
    try {
      const original = await service.createOrReplace(
        input(home, {
          name: "named",
          target: {
            type: "new-agent",
            config: { provider: "codex", cwd: home, archiveOnFinish: false },
          },
        }),
      );
      const replaced = await service.createOrReplace(input(home, { name: " named " }));
      expect(replaced.id).toBe(original.id);
      expect(replaced.target).toEqual({
        type: "new-agent",
        config: { provider: "codex", cwd: home, archiveOnFinish: false },
      });
      expect(await service.list()).toHaveLength(1);
    } finally {
      await storage.flush();
      await removeTempDir(home);
    }
  });

  test("pause and resume clear and recompute the dispatch cursor", async () => {
    const home = await createTempDir("schedule-wave193-");
    const archived: string[] = [];
    const { service, storage } = await createService(
      home,
      async () => ({ agentId: null, output: "unused" }),
      archived,
    );
    try {
      const schedule = await service.create(input(home, { runOnCreate: false }));
      const paused = await service.pause(schedule.id);
      expect(paused.status).toBe("paused");
      expect(paused.nextRunAt).toBeNull();
      const resumed = await service.resume(schedule.id);
      expect(resumed.status).toBe("active");
      expect(resumed.nextRunAt).toBe("2026-12-30T00:01:00.000Z");
    } finally {
      await storage.flush();
      await removeTempDir(home);
    }
  });

  test("stop releases recovery and dispatch resources without changing persisted records", async () => {
    const home = await createTempDir("schedule-wave193-");
    const archived: string[] = [];
    const { service, storage } = await createService(
      home,
      async () => ({ agentId: null, output: "unused" }),
      archived,
    );
    try {
      const schedule = await service.create(input(home, { runOnCreate: false }));
      await service.stop();
      expect(await service.inspect(schedule.id)).toEqual(schedule);
      expect(archived).toEqual([]);
    } finally {
      await storage.flush();
      await removeTempDir(home);
    }
  });
});
