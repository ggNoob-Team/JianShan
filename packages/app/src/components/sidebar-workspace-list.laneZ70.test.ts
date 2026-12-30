import { describe, expect, it } from "vitest";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import type { PendingCreateAttempt } from "@/stores/create-flow-store";
import {
  buildSidebarWorkspaceEntries,
  createSidebarWorkspaceEntry,
  deriveProjectStatusBucket,
  type SidebarWorkspacePlacement,
} from "@/hooks/sidebar-workspaces-view-model";

function workspace(
  input: Partial<WorkspaceDescriptor> & Pick<WorkspaceDescriptor, "id">,
): WorkspaceDescriptor {
  return {
    createdAt: null,
    lastUserMessageAt: null,
    id: input.id,
    projectId: input.projectId ?? "project",
    projectDisplayName: input.projectDisplayName ?? "Project",
    projectRootPath: input.projectRootPath ?? "/repo/project",
    workspaceDirectory: input.workspaceDirectory ?? `/repo/project/${input.id}`,
    projectKind: input.projectKind ?? "git",
    workspaceKind: input.workspaceKind ?? "worktree",
    name: input.name ?? input.id,
    title: input.title ?? null,
    pinnedAt: input.pinnedAt ?? null,
    labels: input.labels ?? [],
    background: input.background ?? false,
    status: input.status ?? "done",
    statusEnteredAt: input.statusEnteredAt ?? null,
    archivingAt: input.archivingAt ?? null,
    diffStat: input.diffStat ?? null,
    scripts: input.scripts ?? [],
    gitRuntime: input.gitRuntime,
    githubRuntime: input.githubRuntime,
    forge: input.forge,
    activityAt: input.activityAt ?? null,
    projectCustomName: input.projectCustomName ?? null,
    projectCustomIconRevision: null,
    project: undefined,
  };
}

function placement(workspaceId: string, projectViewKey = "project"): SidebarWorkspacePlacement {
  return {
    workspaceKey: `host:${workspaceId}`,
    serverId: "host",
    workspaceId,
    projectViewKey,
    projectName: projectViewKey,
    projectRootPath: `/repo/${projectViewKey}`,
    workspaceDirectory: `/repo/${projectViewKey}/${workspaceId}`,
    projectKind: "git",
    workspaceKind: "worktree",
    name: workspaceId,
  };
}

function pending(
  input: Partial<PendingCreateAttempt> & Pick<PendingCreateAttempt, "timestamp">,
): PendingCreateAttempt {
  return {
    draftId: input.draftId ?? `draft-${input.timestamp}`,
    serverId: input.serverId ?? "host",
    workspaceId: input.workspaceId ?? "workspace",
    agentId: input.agentId ?? null,
    clientMessageId: input.clientMessageId ?? "message",
    text: input.text ?? "start",
    timestamp: input.timestamp,
    lifecycle: input.lifecycle ?? "active",
  };
}

describe("sidebar workspace rows", () => {
  it("normalizes detached branches and promotes a done row for the newest active create", () => {
    const descriptor = workspace({
      id: "workspace",
      gitRuntime: { currentBranch: "HEAD", isDirty: true, aheadOfOrigin: 2 },
      scripts: [
        {
          scriptName: "web",
          type: "service",
          hostname: "web.local",
          port: 3000,
          proxyUrl: "http://web.local:6767",
          lifecycle: "running",
          health: null,
          exitCode: null,
          terminalId: null,
        },
      ],
    });
    const startedAt = Date.parse("2026-12-28T03:00:00.000Z");
    const entry = createSidebarWorkspaceEntry({
      serverId: "host",
      workspace: descriptor,
      pendingCreateAttempts: {
        old: pending({ timestamp: startedAt - 1000, workspaceId: "workspace" }),
        abandoned: pending({
          timestamp: startedAt + 5000,
          workspaceId: "workspace",
          lifecycle: "abandoned",
        }),
        newest: pending({ timestamp: startedAt, workspaceId: "workspace" }),
        other: pending({ timestamp: startedAt + 10000, workspaceId: "other" }),
      },
    });

    expect(entry).toMatchObject({
      currentBranch: null,
      statusBucket: "running",
      hasRunningScripts: true,
      archiveHasUncommittedChanges: true,
      archiveUnpushedCommitCount: 2,
    });
    expect(entry.statusEnteredAt).toEqual(new Date(startedAt));
  });

  it("keeps the previous entry map on retained-sidebar recovery when descriptors are unchanged", () => {
    const first = workspace({ id: "one", title: "One" });
    const placements = [placement("one"), placement("two")];
    const sessions = [
      {
        serverId: "host",
        workspaces: new Map([
          [first.id, first],
          ["two", workspace({ id: "two", title: "Two" })],
        ]),
        workspaceAgentActivity: new Map(),
      },
    ];

    const initial = buildSidebarWorkspaceEntries({ placements, sessions });
    const recovered = buildSidebarWorkspaceEntries({
      placements,
      sessions,
      previousEntries: initial,
    });

    expect(recovered).toBe(initial);
    expect(recovered.get("host:one")).toBe(initial.get("host:one"));
    expect(recovered.get("host:two")).toBe(initial.get("host:two"));
  });

  it("replaces only the changed row and omits placements whose session has not hydrated", () => {
    const initialWorkspace = workspace({ id: "one", title: "One" });
    const placements = [placement("one"), placement("missing")];
    const initial = buildSidebarWorkspaceEntries({
      placements: [placement("one")],
      sessions: [
        {
          serverId: "host",
          workspaces: new Map([["one", initialWorkspace]]),
          workspaceAgentActivity: new Map(),
        },
      ],
    });
    const changedWorkspace = workspace({ id: "one", title: "Renamed" });
    const next = buildSidebarWorkspaceEntries({
      placements,
      previousEntries: initial,
      sessions: [
        {
          serverId: "host",
          workspaces: new Map([["one", changedWorkspace]]),
          workspaceAgentActivity: new Map(),
        },
      ],
    });

    expect([...next.keys()]).toEqual(["host:one"]);
    expect(next.get("host:one")).not.toBe(initial.get("host:one"));
    expect(next.get("host:one")?.title).toBe("Renamed");
  });
});

describe("sidebar project status aggregation", () => {
  it("surfaces a pending initial create for a done workspace in the collapsed project row", () => {
    const startedAt = Date.parse("2026-12-28T04:00:00.000Z");
    const workspaceDescriptor = workspace({ id: "one" });
    const result = deriveProjectStatusBucket({
      workspaces: [placement("one")],
      sessions: {
        host: {
          workspaces: new Map([["one", workspaceDescriptor]]),
          workspaceAgentActivity: new Map(),
        },
      },
      pendingCreateAttempts: {
        stale: pending({ timestamp: startedAt - 1000, workspaceId: "other" }),
        abandoned: pending({
          timestamp: startedAt + 1000,
          workspaceId: "one",
          lifecycle: "abandoned",
        }),
        active: pending({ timestamp: startedAt, workspaceId: "one" }),
      },
    });

    expect(result).toBe("running");
  });

  it("does not let an unhydrated workspace turn a known failed project into done", () => {
    const result = deriveProjectStatusBucket({
      workspaces: [placement("known"), placement("not-hydrated")],
      sessions: {
        host: {
          workspaces: new Map([["known", workspace({ id: "known", status: "failed" })]]),
          workspaceAgentActivity: new Map(),
        },
      },
    });

    expect(result).toBe("failed");
  });
});
