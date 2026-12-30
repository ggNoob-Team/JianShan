import { afterEach, describe, expect, it } from "vitest";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { useSessionStore } from "@/stores/session-store";
import { AgentDirectoryReplica } from "./agent-replica";

function payload(
  id: string,
  title: string,
  status: "idle" | "running" = "idle",
): AgentSnapshotPayload {
  return {
    id,
    provider: "codex",
    cwd: "/repo",
    model: null,
    createdAt: "2026-12-28T00:00:00.000Z",
    updatedAt: "2026-12-28T00:01:00.000Z",
    lastUserMessageAt: null,
    status,
    activeTurn: status === "running" ? { turnId: "turn-1", startedAt: null } : null,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title,
    labels: {},
  };
}

afterEach(() => {
  useSessionStore.getState().clearSession("agent-replica-lane-h");
});

describe("agent directory replica lane D70h", () => {
  it("merges live lifecycle deltas, reports stopped turns, and persists the final projection", () => {
    const serverId = "agent-replica-lane-h";
    useSessionStore.getState().initializeSession(serverId, null);
    const persisted: string[][] = [];
    const stopped: string[] = [];
    const replica = new AgentDirectoryReplica(
      serverId,
      (mutations) => persisted.push(mutations.map((mutation) => `${mutation.type}:${mutation.id}`)),
      (agentIds) => stopped.push(...agentIds),
    );
    const initial = payload("agent-1", "initial", "idle");
    const token = replica.captureTimeline("agent-1");
    expect(replica.submitTimelineAgent(token, initial)).toBe(true);
    replica.applyTurnLiveness("agent-1", {
      type: "stream_open",
      turn: { turnId: "turn-1", startedAt: null },
    });
    replica.applyTurnLiveness("agent-1", { type: "stream_close", turnId: "turn-1" });

    replica.applyDelta({
      kind: "upsert",
      agent: { ...payload("agent-1", "finished", "idle"), archivedAt: null },
    });

    expect(replica.snapshot().get("agent-1")?.title).toBe("finished");
    expect(replica.snapshot().get("agent-1")?.turn.phase).toBe("idle");
    expect(stopped).toEqual(["agent-1", "agent-1"]);
    expect(persisted).toEqual([
      ["upsert:agent-1"],
      ["upsert:agent-1"],
      ["upsert:agent-1"],
      ["upsert:agent-1"],
    ]);
  });

  it("rejects an expired timeline token and removes a member without resurrecting it", () => {
    const serverId = "agent-replica-lane-h";
    useSessionStore.getState().initializeSession(serverId, null);
    const persisted: string[][] = [];
    const replica = new AgentDirectoryReplica(
      serverId,
      (mutations) => persisted.push(mutations.map((mutation) => `${mutation.type}:${mutation.id}`)),
      () => undefined,
    );
    replica.commitSnapshot(
      [
        {
          agent: payload("agent-1", "directory"),
          project: {
            projectKey: "/repo",
            projectName: "repo",
            checkout: {
              cwd: "/repo",
              isGit: false,
              currentBranch: null,
              remoteUrl: null,
              worktreeRoot: null,
              isPaseoOwnedWorktree: false,
              mainRepoRoot: null,
            },
          },
        },
      ],
      [],
    );
    const stale = replica.captureTimeline("agent-1");
    replica.applyDelta({ kind: "remove", agentId: "agent-1" });

    expect(replica.submitTimelineAgent(stale, payload("agent-1", "late"))).toBe(false);
    expect(replica.snapshot().has("agent-1")).toBe(false);
    expect(persisted.at(-1)).toEqual(["delete:agent-1"]);
  });
});
