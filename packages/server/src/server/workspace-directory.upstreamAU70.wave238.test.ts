import { describe, expect, test } from "vitest";

import { createPersistedWorkspaceRecord } from "./workspace-registry.js";
import {
  compareWorkspaceObservationPriority,
  extractMetadataSearchFields,
  latestWorkspaceActivityMs,
  matchesWorkspaceFilterFields,
  maxValidIsoTimestamp,
  resolveWorkspaceRecencyMs,
  summarizeFetchWorkspacesEntries,
  workspaceIdsForProjects,
  workspaceIdsOnCheckout,
} from "./workspace-directory.js";

const NOW = "2026-12-30T00:00:00.000Z";

function workspace(workspaceId: string, cwd: string, projectId: string | null = "project-1") {
  return createPersistedWorkspaceRecord({
    workspaceId,
    projectId,
    cwd,
    kind: "local_checkout",
    displayName: workspaceId,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
  });
}

describe("workspace-directory upstream AU Wave238", () => {
  test("extracts searchable metadata in priority order and respects nesting limits", () => {
    expect(
      extractMetadataSearchFields({
        issues: [" login ", { nested: ["oauth", 17] }],
        owner: "acme",
        empty: "   ",
        deep: { level: { ignored: "too-deep" } },
      }),
    ).toEqual(["login", "acme", "too-deep"]);
    expect(extractMetadataSearchFields(undefined)).toEqual([]);
  });

  test("resolves recency from user message, update, and creation timestamps", () => {
    expect(
      resolveWorkspaceRecencyMs(
        { createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-02-01T00:00:00Z" },
        "2026-03-01T00:00:00Z",
      ),
    ).toBe(Date.parse("2026-03-01T00:00:00Z"));
    expect(resolveWorkspaceRecencyMs({ createdAt: "invalid", updatedAt: undefined }, null)).toBe(0);
  });

  test("matches query, project, cwd, and background filters with explicit match classes", () => {
    const fields = () => ["Fix login timeout", "oauth", "metadata-tag"];
    expect(
      matchesWorkspaceFilterFields({
        id: "workspace-1",
        projectId: "project-1",
        cwd: "/memory/project/packages/app",
        background: false,
        searchFields: fields,
        filter: { query: "login" },
      }),
    ).toEqual({ matched: true, matchClass: "word" });
    expect(
      matchesWorkspaceFilterFields({
        id: "workspace-1",
        projectId: "other",
        cwd: "/memory/project/packages/app",
        background: false,
        searchFields: fields,
        filter: { projectId: "project-1" },
      }),
    ).toEqual({ matched: false, matchClass: null });
    expect(
      matchesWorkspaceFilterFields({
        id: "workspace-1",
        projectId: "project-1",
        cwd: "/memory/project/packages/app",
        background: false,
        searchFields: fields,
        filter: { cwd: "/memory/project" },
      }),
    ).toEqual({ matched: true, matchClass: null });
    expect(
      matchesWorkspaceFilterFields({
        id: "background-1",
        projectId: null,
        cwd: "/memory/background",
        background: true,
        searchFields: fields,
        filter: { query: "login" },
      }),
    ).toEqual({ matched: false, matchClass: null });
  });

  test("fans checkout changes out only to active workspaces and deduplicates project ids", () => {
    const active = workspace("workspace-active", "/memory/repo");
    const sibling = workspace("workspace-sibling", "/memory/repo");
    const archived = createPersistedWorkspaceRecord({
      ...workspace("workspace-archived", "/memory/repo"),
      archivedAt: NOW,
    });
    const otherProject = workspace("workspace-other", "/memory/other", "project-2");

    expect(workspaceIdsOnCheckout([active, sibling, archived], "/memory/repo")).toEqual([
      "workspace-active",
      "workspace-sibling",
    ]);
    expect(
      workspaceIdsForProjects([active, sibling, otherProject], new Set(["project-1"])),
    ).toEqual(["workspace-active", "workspace-sibling"]);
  });

  test("selects the newest valid ISO timestamp and ignores invalid values", () => {
    expect(maxValidIsoTimestamp(null, "2026-01-01T00:00:00Z")).toBe("2026-01-01T00:00:00Z");
    expect(maxValidIsoTimestamp("2026-03-01T00:00:00Z", "2026-02-01T00:00:00Z")).toBe(
      "2026-03-01T00:00:00Z",
    );
    expect(maxValidIsoTimestamp("not-a-date", "2026-02-01T00:00:00Z")).toBe("2026-02-01T00:00:00Z");
    expect(maxValidIsoTimestamp("not-a-date", "also-not-a-date")).toBe("also-not-a-date");
  });

  test("prioritizes foreground, pinned, active, and recent observation targets", () => {
    const foreground = {
      background: false,
      pinnedAt: null,
      status: "done" as const,
      updatedAt: NOW,
    };
    const background = {
      background: true,
      pinnedAt: NOW,
      status: "running" as const,
      updatedAt: NOW,
    };
    const pinned = { background: false, pinnedAt: NOW, status: "done" as const, updatedAt: NOW };
    const running = {
      background: false,
      pinnedAt: null,
      status: "running" as const,
      updatedAt: NOW,
    };

    expect(compareWorkspaceObservationPriority(foreground, background)).toBeLessThan(0);
    expect(compareWorkspaceObservationPriority(pinned, foreground)).toBeLessThan(0);
    expect(compareWorkspaceObservationPriority(running, foreground)).toBeLessThan(0);
    expect(latestWorkspaceActivityMs({ createdAt: "2026-01-01T00:00:00Z", updatedAt: NOW })).toBe(
      Date.parse(NOW),
    );
  });

  test("summarizes fetched entries without losing status or project counts", () => {
    const entries = [
      {
        id: "workspace-1",
        projectId: "project-1",
        projectDisplayName: "Project",
        projectRootPath: "/memory/project",
        workspaceDirectory: "/memory/project",
        projectKind: "git" as const,
        workspaceKind: "local_checkout" as const,
        name: "main",
        title: null,
        branch: "main",
        baseBranch: "main",
        background: false,
        archivingAt: null,
        status: "running" as const,
        statusEnteredAt: NOW,
        activityAt: NOW,
        scripts: [],
        gitRuntime: null,
        githubRuntime: null,
      },
      {
        id: "workspace-2",
        projectId: null,
        projectDisplayName: null,
        projectRootPath: null,
        workspaceDirectory: "/memory/background",
        projectKind: "directory" as const,
        workspaceKind: "directory" as const,
        name: "background",
        title: null,
        branch: null,
        baseBranch: null,
        background: true,
        archivingAt: null,
        status: "done" as const,
        statusEnteredAt: null,
        activityAt: null,
        scripts: [],
        gitRuntime: null,
        githubRuntime: null,
      },
    ];

    expect(summarizeFetchWorkspacesEntries(entries)).toEqual({
      count: 2,
      projectIds: ["project-1"],
      statusCounts: { running: 1, done: 1 },
      workspaces: [
        {
          id: "workspace-1",
          projectId: "project-1",
          projectDisplayName: "Project",
          name: "main",
          status: "running",
          workspaceKind: "local_checkout",
          activityAt: NOW,
        },
        {
          id: "workspace-2",
          projectId: null,
          projectDisplayName: null,
          name: "background",
          status: "done",
          workspaceKind: "directory",
          activityAt: null,
        },
      ],
    });
  });
});
