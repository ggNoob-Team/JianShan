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

function project(cwd: string): ProjectPlacementPayload {
  return {
    projectKey: "project-upstream-g",
    projectName: "Upstream G",
    workspaceName: null,
    checkout: {
      cwd,
      isGit: true,
      currentBranch: "main",
      remoteUrl: null,
      isPaseoOwnedWorktree: false,
      mainRepoRoot: cwd,
      worktreeRoot: cwd,
    },
  };
}

function agent(input: Partial<AgentSnapshotPayload> = {}): AgentSnapshotPayload {
  return AgentSnapshotPayloadSchema.parse({
    id: "agent-upstream-g",
    provider: "codex",
    cwd: "/repo",
    model: null,
    createdAt: "2026-12-28T00:00:00.000Z",
    updatedAt: "2026-12-28T00:01:00.000Z",
    lastUserMessageAt: null,
    status: "idle",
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
    ...input,
  });
}

function entry(current: AgentSnapshotPayload): AgentEntry {
  return { agent: current, project: project(current.cwd) };
}

function workspaces() {
  return new LegacyWorkspaces((value) => AgentSnapshotPayloadSchema.parse(value));
}

test("legacy projection follows the upstream state bucket for read and live updates", () => {
  const projection = workspaces();
  const errorAfterSeen = agent({
    status: "error",
    requiresAttention: false,
    attentionReason: null,
  });
  const initial = projection.read([entry(errorAfterSeen)], true);
  expect(initial[0]).toMatchObject({
    id: "/repo",
    status: "done",
    statusEnteredAt: errorAfterSeen.updatedAt,
  });

  const unreadError = agent({
    status: "error",
    requiresAttention: true,
    attentionReason: "error",
    attentionTimestamp: "2026-12-28T00:02:00.000Z",
  });
  const update = projection.update({
    type: "agent_update",
    payload: { kind: "upsert", agent: unreadError, project: project("/repo") },
  });
  expect(update).toEqual([
    {
      type: "workspace_update",
      payload: {
        kind: "upsert",
        workspace: expect.objectContaining({
          status: "failed",
          statusEnteredAt: "2026-12-28T00:02:00.000Z",
        }),
      },
    },
  ]);

  const idleWithBackground = agent({
    status: "idle",
    backgroundWork: { count: 2, runningCount: 1 },
    requiresAttention: false,
    attentionReason: null,
  });
  const waiting = projection.update({
    type: "agent_update",
    payload: { kind: "upsert", agent: idleWithBackground, project: project("/repo") },
  });
  expect(waiting[0]).toMatchObject({
    type: "workspace_update",
    payload: { kind: "upsert", workspace: { status: "waiting" } },
  });
});
