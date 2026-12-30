import { expect, test } from "vitest";
import { AgentSnapshotPayloadSchema } from "@getpaseo/protocol/messages";
import type {
  AgentSnapshotPayload,
  ProjectPlacementPayload,
  SessionOutboundMessage,
} from "@getpaseo/protocol/messages";
import { LegacyWorkspaces } from "./legacy-workspaces.js";

type AgentEntry = Extract<
  SessionOutboundMessage,
  { type: "fetch_agents_response" }
>["payload"]["entries"][number];

const project = (
  cwd: string,
  overrides: Partial<ProjectPlacementPayload> = {},
): ProjectPlacementPayload => ({
  projectKey: "project-1",
  projectName: "Paseo",
  workspaceName: null,
  checkout: {
    cwd,
    isGit: true,
    currentBranch: "main",
    remoteUrl: "https://example.test/paseo.git",
    isPaseoOwnedWorktree: false,
    mainRepoRoot: cwd,
    worktreeRoot: cwd,
  },
  ...overrides,
});

const agent = (
  id: string,
  cwd: string,
  overrides: Partial<AgentSnapshotPayload> = {},
): AgentSnapshotPayload =>
  AgentSnapshotPayloadSchema.parse({
    id,
    provider: "codex",
    cwd,
    model: null,
    createdAt: "2026-12-28T00:00:00.000Z",
    updatedAt: "2026-12-28T00:01:00.000Z",
    lastUserMessageAt: null,
    status: "running",
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: false,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: false,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: null,
    labels: {},
    ...overrides,
  });

const entry = (
  id: string,
  cwd: string,
  overrides: Partial<AgentSnapshotPayload> = {},
): AgentEntry => ({
  agent: agent(id, cwd, overrides),
  project: project(cwd),
});

test("normalizes missing workspace IDs using a stable slash-normalized checkout identity", () => {
  const workspaces = new LegacyWorkspaces((value) => AgentSnapshotPayloadSchema.parse(value));
  const message: Extract<SessionOutboundMessage, { type: "agent_update" }> = {
    type: "agent_update",
    payload: {
      kind: "upsert",
      agent: agent("agent-1", "C:\\repo\\", { workspaceId: undefined }),
      project: project("C:\\repo\\"),
    },
  };

  const normalized = workspaces.normalize(message);
  if (normalized.type !== "agent_update" || normalized.payload.kind !== "upsert") {
    throw new Error("Expected an upsert agent update");
  }

  expect(normalized.payload.agent.workspaceId).toBe("C:/repo");
  if (message.payload.kind !== "upsert") throw new Error("Expected an upsert agent update");
  expect(message.payload.agent.workspaceId).toBeUndefined();
});

test("groups agent entries into workspace snapshots and keeps the highest-priority state", () => {
  const workspaces = new LegacyWorkspaces((value) => AgentSnapshotPayloadSchema.parse(value));
  const cwd = "/repo";
  const entries = [
    entry("done-agent", cwd, { status: "idle" }),
    entry("running-agent", cwd, { status: "running" }),
  ];

  const result = workspaces.read(entries, true);

  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({
    id: cwd,
    workspaceDirectory: cwd,
    name: "main",
    status: "running",
    projectId: "project-1",
    projectKind: "git",
    workspaceKind: "checkout",
  });
});

test("turns agent upserts and removals into workspace updates", () => {
  const workspaces = new LegacyWorkspaces((value) => AgentSnapshotPayloadSchema.parse(value));
  const cwd = "/repo";
  workspaces.read([entry("agent-1", cwd)], true);

  const renamedMessage: Extract<SessionOutboundMessage, { type: "agent_update" }> = {
    type: "agent_update",
    payload: {
      kind: "upsert",
      agent: agent("agent-1", cwd, { title: "New title", status: "error" }),
      project: project(cwd, { workspaceName: "review" }),
    },
  };
  const removedMessage: Extract<SessionOutboundMessage, { type: "agent_update" }> = {
    type: "agent_update",
    payload: { kind: "remove", agentId: "agent-1" },
  };
  const renamed = workspaces.update(renamedMessage);
  const removed = workspaces.update(removedMessage);

  expect(renamed).toHaveLength(1);
  expect(renamed[0]).toMatchObject({
    type: "workspace_update",
    payload: { kind: "upsert", workspace: { name: "review", status: "done" } },
  });
  expect(removed).toEqual([{ type: "workspace_update", payload: { kind: "remove", id: "/repo" } }]);
});
