import path from "node:path";
import { createTempDir } from "../../test-utils/temp-dir.js";
import pino from "pino";
import { describe, expect, test } from "vitest";
import { AgentManager } from "../agent/agent-manager.js";
import { AgentStorage, type StoredAgentRecord } from "../agent/agent-storage.js";
import type { BoundCreateAgentCommand } from "../agent/create-agent/create.js";
import type { CreatePaseoWorktreeWorkflowResult } from "../worktree-session.js";
import { DaemonExecutions } from "./daemon-executions.js";

const daemonId = "daemon-lanex70g";

function storedAgent(executionId: string, ownerDaemonId = daemonId): StoredAgentRecord {
  return {
    id: `agent-${executionId}`,
    provider: "codex",
    cwd: "/tmp/lane-x70g",
    workspaceId: `workspace-${executionId}`,
    createdAt: "2026-12-28T00:00:00.000Z",
    updatedAt: "2026-12-28T00:00:00.000Z",
    labels: {},
    metadata: {},
    lastStatus: "closed",
    config: null,
    persistence: null,
    owner: { kind: "daemon", daemonId: ownerDaemonId, executionId },
  };
}

async function createExecutions(options: {
  storage: AgentStorage;
  createAgent?: BoundCreateAgentCommand;
  interruptAgent?: (agentId: string) => Promise<unknown>;
  archiveWorkspace?: (workspaceId: string, requestId: string) => Promise<unknown>;
  cleanupFailedCreate?: (input: {
    createdWorktree: CreatePaseoWorktreeWorkflowResult | null;
    createdAgentId: string | null;
  }) => Promise<void>;
}): Promise<DaemonExecutions> {
  const manager = new AgentManager({ logger: pino({ level: "silent" }) });
  return new DaemonExecutions({
    daemonId,
    agentManager: manager,
    agentStorage: options.storage,
    createAgent:
      options.createAgent ??
      (async () => {
        throw new Error("createAgent was not expected");
      }),
    interruptAgent: options.interruptAgent ?? (async () => undefined),
    archiveWorkspace: options.archiveWorkspace ?? (async () => undefined),
    cleanupFailedCreate: options.cleanupFailedCreate,
  });
}

describe("daemon-owned Hub executions", () => {
  test("resolves an existing owned execution, serializes archive control, and rejects foreign ownership", async () => {
    const home = await createTempDir("paseo-daemon-executions-lanex70g-");
    const storage = new AgentStorage(path.join(home, "agents"), pino({ level: "silent" }));
    await storage.initialize();
    await storage.upsert(storedAgent("existing"));

    const archiveCalls: Array<{ workspaceId: string; requestId: string }> = [];
    const executions = await createExecutions({
      storage,
      archiveWorkspace: async (workspaceId, requestId) => {
        archiveCalls.push({ workspaceId, requestId });
      },
    });

    const resolved = await executions.create({
      executionId: "existing",
      provider: "codex",
      cwd: "/tmp/lane-x70g",
      prompt: "ignored because the durable execution exists",
    });
    expect(resolved.executionId).toBe("existing");
    expect(resolved.agent).toMatchObject({
      id: "agent-existing",
      workspaceId: "workspace-existing",
      status: "closed",
      cwd: "/tmp/lane-x70g",
    });

    const first = executions.control({
      requestId: "archive-1",
      executionId: "existing",
      action: "archive",
    });
    const duplicate = executions.control({
      requestId: "archive-2",
      executionId: "existing",
      action: "archive",
    });
    expect(duplicate).toBe(first);
    await Promise.all([first, duplicate]);
    expect(archiveCalls).toEqual([{ workspaceId: "workspace-existing", requestId: "archive-1" }]);

    await storage.upsert(storedAgent("foreign", "other-daemon"));
    await expect(
      executions.create({
        executionId: "foreign",
        provider: "codex",
        cwd: "/tmp/lane-x70g",
        prompt: "must not resolve another daemon's record",
      }),
    ).rejects.toThrow("createAgent was not expected");
  });

  test("cleans a failed create and fences every later operation after authority invalidation", async () => {
    const home = await createTempDir("paseo-daemon-executions-lanex70g-failure-");
    const storage = new AgentStorage(path.join(home, "agents"), pino({ level: "silent" }));
    await storage.initialize();
    const cleanupCalls: Array<{
      createdWorktree: CreatePaseoWorktreeWorkflowResult | null;
      createdAgentId: string | null;
    }> = [];
    const createAgent: BoundCreateAgentCommand = async (input) => {
      if (input.kind === "mcp") {
        input.onCreated?.({ agentId: "failed-agent", createdWorktree: null });
      }
      throw new Error("provider-independent create failure");
    };
    const executions = await createExecutions({
      storage,
      createAgent,
      cleanupFailedCreate: async (input) => {
        cleanupCalls.push(input);
      },
    });

    await expect(
      executions.create({
        executionId: "failed",
        provider: "codex",
        cwd: "/tmp/lane-x70g",
        prompt: "fail without a provider",
      }),
    ).rejects.toThrow("provider-independent create failure");
    expect(cleanupCalls).toEqual([{ createdWorktree: null, createdAgentId: null }]);
    expect(await storage.get("failed-agent")).toBeNull();

    await executions.invalidateAuthority();
    await expect(
      executions.create({
        executionId: "after-invalidation",
        provider: "codex",
        cwd: "/tmp/lane-x70g",
        prompt: "must be fenced",
      }),
    ).rejects.toThrow("Hub relationship authority is no longer active");
    await expect(
      executions.control({
        requestId: "after-invalidation",
        executionId: "existing",
        action: "interrupt",
      }),
    ).rejects.toThrow("Hub relationship authority is no longer active");
  });
});
