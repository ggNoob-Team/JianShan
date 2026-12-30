import { describe, expect, it } from "vitest";
import type { PendingCreateAttempt } from "@/stores/create-flow-store";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import {
  buildSidebarProjectsFromHostProjects,
  buildSidebarWorkspaceEntries,
  buildSidebarWorkspacePlacementModel,
  createSidebarWorkspaceEntry,
  deriveProjectStatusBucket,
  type SidebarWorkspacePlacement,
} from "./sidebar-workspaces-view-model";

function fallbackValue<T>(value: T | undefined, fallback: T): T {
  return value ?? fallback;
}

function workspace(
  input: Partial<WorkspaceDescriptor> & Pick<WorkspaceDescriptor, "id">,
): WorkspaceDescriptor {
  return {
    id: input.id,
    createdAt: fallbackValue(input.createdAt, null),
    lastUserMessageAt: fallbackValue(input.lastUserMessageAt, null),
    projectId: fallbackValue(input.projectId, "project"),
    projectDisplayName: fallbackValue(input.projectDisplayName, "Project"),
    projectCustomName: fallbackValue(input.projectCustomName, null),
    projectRootPath: fallbackValue(input.projectRootPath, "/repo/project"),
    workspaceDirectory: fallbackValue(input.workspaceDirectory, `/repo/project/${input.id}`),
    projectKind: fallbackValue(input.projectKind, "git"),
    workspaceKind: fallbackValue(input.workspaceKind, "worktree"),
    name: fallbackValue(input.name, input.id),
    title: fallbackValue(input.title, null),
    pinnedAt: fallbackValue(input.pinnedAt, null),
    labels: fallbackValue(input.labels, []),
    background: fallbackValue(input.background, false),
    status: fallbackValue(input.status, "done"),
    statusEnteredAt: fallbackValue(input.statusEnteredAt, null),
    activityAt: fallbackValue(input.activityAt, null),
    archivingAt: fallbackValue(input.archivingAt, null),
    diffStat: fallbackValue(input.diffStat, null),
    scripts: input.scripts ?? [],
    gitRuntime: input.gitRuntime,
    githubRuntime: input.githubRuntime,
    forge: input.forge,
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
  timestamp: number,
  lifecycle: PendingCreateAttempt["lifecycle"],
): PendingCreateAttempt {
  return {
    draftId: `draft-${timestamp}`,
    serverId: "host",
    workspaceId: "workspace",
    agentId: null,
    clientMessageId: `message-${timestamp}`,
    text: "start",
    timestamp,
    lifecycle,
  };
}

describe("sidebar workspace model recovery edges", () => {
  it("uses custom project naming and keeps detached or blank branch values out of rows", () => {
    const entry = createSidebarWorkspaceEntry({
      serverId: "host",
      workspace: workspace({
        id: "workspace",
        projectDisplayName: "Daemon project",
        projectCustomName: "  Custom project  ",
        gitRuntime: { currentBranch: "  ", isDirty: false, aheadOfOrigin: 0 },
      }),
    });

    expect(entry.projectName).toBe("  Custom project  ");
    expect(entry.currentBranch).toBeNull();
  });

  it("treats a sent create attempt as running until the daemon reports its first status", () => {
    const startedAt = Date.parse("2026-12-28T08:00:00.000Z");
    const entry = createSidebarWorkspaceEntry({
      serverId: "host",
      workspace: workspace({ id: "workspace" }),
      pendingCreateAttempts: {
        abandoned: pending(startedAt + 10_000, "abandoned"),
        sent: pending(startedAt, "sent"),
      },
    });

    expect(entry.statusBucket).toBe("running");
    expect(entry.statusEnteredAt).toEqual(new Date(startedAt));
  });

  it("canonicalizes a bare workspace key against the first known host", () => {
    const model = buildSidebarWorkspacePlacementModel({
      projects: [
        {
          viewKey: "project",
          projectKey: "project",
          projectName: "Project",
          projectKind: "git",
          iconWorkingDir: "/repo/project",
          hosts: [
            {
              serverId: "host",
              projectId: "project",
              iconWorkingDir: "/repo/project",
              worktreeSupport: "supported",
            },
          ],
          workspaceKeys: ["main"],
        },
      ],
      serverIds: ["host"],
      unownedWorkspaceKeys: [],
    });

    expect(model.workspaces).toEqual([
      expect.objectContaining({ workspaceKey: "host:main", serverId: "host", workspaceId: "main" }),
    ]);
  });

  it("retains a row when a fresh daemon snapshot recreates an equivalent pull-request hint", () => {
    const pullRequest = {
      url: "https://github.com/acme/project/pull/7",
      title: "Change",
      state: "open" as const,
      baseRefName: "main",
      headRefName: "feature",
      isMerged: false,
    };
    const first = workspace({
      id: "workspace",
      githubRuntime: {
        featuresEnabled: true,
        pullRequest,
        error: null,
      },
    });
    const firstEntries = buildSidebarWorkspaceEntries({
      placements: [placement("workspace")],
      sessions: [
        {
          serverId: "host",
          workspaces: new Map([[first.id, first]]),
          workspaceAgentActivity: new Map(),
        },
      ],
    });
    const second = workspace({
      ...first,
      githubRuntime: {
        featuresEnabled: true,
        pullRequest: { ...pullRequest },
        error: null,
      },
    });
    const recovered = buildSidebarWorkspaceEntries({
      placements: [placement("workspace")],
      previousEntries: firstEntries,
      sessions: [
        {
          serverId: "host",
          workspaces: new Map([[second.id, second]]),
          workspaceAgentActivity: new Map(),
        },
      ],
    });

    expect(recovered).toBe(firstEntries);
    expect(recovered.get("host:workspace")).toBe(firstEntries.get("host:workspace"));
  });

  it("aggregates a sent create attempt across the project placement instead of showing done", () => {
    const startedAt = Date.parse("2026-12-28T09:00:00.000Z");
    expect(
      deriveProjectStatusBucket({
        workspaces: [placement("workspace")],
        sessions: {
          host: {
            workspaces: new Map([["workspace", workspace({ id: "workspace" })]]),
            workspaceAgentActivity: new Map(),
          },
        },
        pendingCreateAttempts: { sent: pending(startedAt, "sent") },
      }),
    ).toBe("running");
  });
});

describe("sidebar project source aggregation", () => {
  it("preserves host project order and includes projects with no workspace rows", () => {
    const projects = buildSidebarProjectsFromHostProjects({
      projects: [
        {
          viewKey: "empty",
          projectKey: "empty",
          projectName: "Empty project",
          projectKind: "git",
          iconWorkingDir: "/repo/empty",
          hosts: [],
          workspaceKeys: [],
        },
        {
          viewKey: "full",
          projectKey: "full",
          projectName: "Full project",
          projectKind: "git",
          iconWorkingDir: "/repo/full",
          hosts: [],
          workspaceKeys: ["host:one"],
        },
      ],
    });

    expect(projects.map((project) => project.viewKey)).toEqual(["empty", "full"]);
    expect(projects[0]?.workspaces).toEqual([]);
    expect(projects[1]?.workspaces[0]).toMatchObject({
      workspaceKey: "host:one",
      serverId: "host",
      workspaceId: "one",
    });
  });
});
