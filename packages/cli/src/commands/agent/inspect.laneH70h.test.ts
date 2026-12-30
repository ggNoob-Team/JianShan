import { Command } from "commander";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { runInspectCommand } from "./inspect.js";

const mocks = vi.hoisted(() => ({ connectToDaemon: vi.fn() }));
vi.mock("../../utils/client.js", () => ({ connectToDaemon: mocks.connectToDaemon }));

const daemonTarget = { kind: "endpoint" as const, host: "agent.test:6767" };
const agentId = "11111111-1111-4111-8111-111111111111";

function makeAgent(overrides: Partial<AgentSnapshotPayload> = {}): AgentSnapshotPayload {
  return {
    id: agentId,
    provider: "codex",
    cwd: "/repo",
    workspaceId: "workspace-1",
    model: "gpt-5",
    title: "Inspect me",
    createdAt: "2026-12-28T00:00:00.000Z",
    updatedAt: "2026-12-28T00:00:01.000Z",
    lastUserMessageAt: null,
    status: "idle",
    archivedAt: "2026-12-27T00:00:00.000Z",
    labels: { "paseo.worktree": "feature-cli", "paseo.parent-agent-id": "parent-1" },
    currentModeId: "plan",
    effectiveThinkingOptionId: "high",
    availableModes: [
      { id: "plan", label: "Plan" },
      { id: "full", label: "Full" },
    ],
    pendingPermissions: [{ id: "perm-1", name: "shell", provider: "codex", kind: "tool" }],
    lastUsage: { inputTokens: 100, outputTokens: 20, cachedInputTokens: 5, totalCostUsd: 0.0042 },
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: false,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
    },
    persistence: null,
    ...overrides,
  };
}

describe("agent inspect and fork visible behavior", () => {
  beforeEach(() => vi.clearAllMocks());

  it("renders complete inspect rows and preserves structured values", async () => {
    const client = {
      fetchAgent: vi.fn(async () => ({ agent: makeAgent() })),
      close: vi.fn(async () => undefined),
    };
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runInspectCommand(agentId, { daemonTarget }, new Command("test"));

    expect(result.type).toBe("list");
    expect(result.data).toEqual([
      { key: "Id", value: agentId, isId: true },
      { key: "Name", value: "Inspect me" },
      { key: "Provider", value: "codex" },
      { key: "Model", value: "gpt-5" },
      { key: "Thinking", value: "high" },
      { key: "Status", value: "idle" },
      { key: "Archived", value: "true" },
      { key: "ArchivedAt", value: "2026-12-27T00:00:00.000Z" },
      { key: "Mode", value: "plan" },
      { key: "Cwd", value: "/repo" },
      { key: "CreatedAt", value: "2026-12-28T00:00:00.000Z" },
      { key: "UpdatedAt", value: "2026-12-28T00:00:01.000Z" },
      {
        key: "LastUsage",
        value: "InputTokens: 100, OutputTokens: 20, CachedTokens: 5, CostUsd: $0.0042",
      },
      {
        key: "Capabilities",
        value: "Streaming: true, Persistence: false, DynamicModes: true, McpServers: true",
      },
      { key: "AvailableModes", value: "plan (Plan), full (Full)" },
      { key: "PendingPermissions", value: "perm-1 (shell)" },
      { key: "Worktree", value: "feature-cli" },
      { key: "ParentAgentId", value: "parent-1" },
    ]);
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("returns a stable not-found error and releases the inspect client", async () => {
    const client = {
      fetchAgent: vi.fn(async () => null),
      close: vi.fn(async () => undefined),
    };
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(
      runInspectCommand("missing", { daemonTarget }, new Command("test")),
    ).rejects.toMatchObject({
      code: "AGENT_NOT_FOUND",
      message: "Agent not found: missing",
    });
    expect(client.close).toHaveBeenCalledOnce();
  });
});
