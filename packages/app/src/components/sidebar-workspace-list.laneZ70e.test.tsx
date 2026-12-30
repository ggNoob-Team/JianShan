import { describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import {
  buildSidebarProjection,
  collectVisibleKeys,
} from "./sidebar/workspaces/internal/projection";
import type {
  SidebarProjectEntry,
  SidebarWorkspaceEntry,
  SidebarWorkspacePlacement,
} from "@/hooks/use-sidebar-workspaces-list";
import type { ProjectionInput } from "./sidebar/workspaces/internal/types";

function row(id: string, statusBucket: SidebarWorkspaceEntry["statusBucket"] = "done") {
  const placement: SidebarWorkspacePlacement = {
    workspaceKey: `host:${id}`,
    serverId: "host",
    workspaceId: id,
    projectViewKey: "project",
    projectName: "Project",
    projectRootPath: "/repo/project",
    workspaceDirectory: `/repo/project/${id}`,
    projectKind: "git",
    workspaceKind: "worktree",
    name: id,
  };
  const entry: SidebarWorkspaceEntry = {
    ...placement,
    workspaceDirectory: `/repo/project/${id}`,
    workspaceDirectoryLabel: id,
    title: null,
    labels: [],
    currentBranch: null,
    statusBucket,
    statusEnteredAt: null,
    activityAt: null,
    pinnedAt: null,
    archivingAt: null,
    diffStat: null,
    prHint: null,
    archiveHasUncommittedChanges: null,
    archiveUnpushedCommitCount: null,
    scripts: [],
    hasRunningScripts: false,
    createdByName: null,
    createdByVirtual: false,
    waitingOn: 0,
    heartbeatCount: 0,
    createdAt: null,
    lastUserMessageAt: null,
  };
  return { placement, entry };
}

function input(overrides: Partial<ProjectionInput> = {}): ProjectionInput {
  const one = row("one", "running");
  const project: SidebarProjectEntry = {
    viewKey: "project",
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
    workspaces: [one.placement],
  };
  return {
    projects: [project],
    unownedWorkspaces: [],
    pinnedKeys: { pinnedWorkspaceKeys: [], pinnedAtByKey: {} },
    pinnedWorkspaceOrder: [],
    workspaceEntriesByKey: new Map([[one.entry.workspaceKey, one.entry]]),
    projectNamesByViewKey: new Map([["project", "Project"]]),
    groupMode: "project",
    hosts: [],
    hostOrder: [],
    projectOrder: [],
    workspaceSort: "manual",
    workspaceSortSupported: true,
    pinnedCollapsed: false,
    workspacesCollapsed: false,
    collapsedProjectKeys: new Set(),
    collapsedWorkspaceGroupKeys: new Set(),
    t: i18n.t.bind(i18n),
    expanded: new Set(),
    badges: new Map(),
    icons: new Map(),
    pinning: new Set(),
    connected: new Set(["host"]),
    capabilities: new Map(),
    hasActiveFilter: false,
    sidebarFilterEmpty: false,
    isInitialLoad: false,
    ...overrides,
  };
}

describe("unified sidebar workspace list projection", () => {
  it("renders pinned rows and project rows in visible order", () => {
    const base = input({
      pinnedKeys: { pinnedWorkspaceKeys: ["host:one"], pinnedAtByKey: { "host:one": "now" } },
    });
    const projection = buildSidebarProjection(base);
    expect(collectVisibleKeys(projection.sections, null)).toEqual(["host:one"]);
    expect(projection.sections[0]?.key).toBe("section:pinned");
    const visibleRows = collectVisibleKeys(projection.sections, null);
    expect(visibleRows[0]).toBe("host:one");
    expect(projection.sections[1]?.header?.title).toBe("Workspaces");
  });

  it("keeps a filter-empty workspaces section with a clear-filters block", () => {
    const projection = buildSidebarProjection(
      input({
        projects: [],
        workspaceEntriesByKey: new Map(),
        hasActiveFilter: true,
        sidebarFilterEmpty: true,
      }),
    );
    const blocks = projection.sections.flatMap((section) => section.body);
    expect(blocks).toContainEqual({ kind: "empty", view: "clearFilters" });
    expect(projection.sections[0]?.header?.title).toBe("Workspaces");
    expect(projection.scrollTestID).toBe("sidebar-project-workspace-list-scroll");
  });

  it("changes the public scroll scope when grouping mode changes", () => {
    const projectProjection = buildSidebarProjection(input({ groupMode: "project" }));
    const statusProjection = buildSidebarProjection(input({ groupMode: "status" }));
    expect(projectProjection.scrollTestID).toBe("sidebar-project-workspace-list-scroll");
    expect(statusProjection.scrollTestID).toBe("sidebar-status-list-scroll");
    expect(collectVisibleKeys(statusProjection.sections, null)).toEqual(["host:one"]);
  });
});
