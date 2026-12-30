import { describe, expect, test } from "vitest";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import type { HostProjectListItem } from "./host-project-model";
import {
  hostProjectFromRoute,
  hostProjectFromWorkspace,
  resolveInitialWorktreeProject,
  resolveInitialWorkspaceProject,
} from "./host-project-model";

function project(overrides: Partial<HostProjectListItem> = {}): HostProjectListItem {
  return {
    viewKey: JSON.stringify(["host-a", "project-a"]),
    projectKey: "remote:github.com/acme/app",
    projectName: "App",
    projectKind: "git",
    iconWorkingDir: "/repo/app",
    hosts: [
      {
        serverId: "host-a",
        projectId: "project-a",
        iconWorkingDir: "/repo/app",
        worktreeSupport: "supported",
      },
    ],
    workspaceKeys: ["host-a:workspace-a"],
    ...overrides,
  };
}

function workspace(overrides: Partial<WorkspaceDescriptor> = {}): WorkspaceDescriptor {
  return {
    id: "workspace-a",
    createdAt: null,
    lastUserMessageAt: null,
    projectId: "project-a",
    projectDisplayName: "App",
    projectRootPath: "/repo/app",
    workspaceDirectory: "/repo/app",
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: "main",
    archivingAt: null,
    status: "done",
    statusEnteredAt: null,
    activityAt: null,
    diffStat: null,
    scripts: [],
    ...overrides,
  };
}

describe("host project model workflow recovery", () => {
  test("normalizes a routed project and falls back to its normalized id for a blank name", () => {
    expect(
      hostProjectFromRoute({
        serverId: "host-a",
        projectId: "  project-a  ",
        displayName: "   ",
        sourceDirectory: "  /repo/app  ",
      }),
    ).toEqual({
      viewKey: JSON.stringify(["host-a", "project-a"]),
      projectKey: null,
      projectName: "project-a",
      projectKind: "unknown",
      iconWorkingDir: "/repo/app",
      hosts: [
        {
          serverId: "host-a",
          projectId: "project-a",
          iconWorkingDir: "/repo/app",
          worktreeSupport: "unknown",
        },
      ],
      workspaceKeys: [],
    });
  });

  test("rejects routed projects without both a usable id and source directory", () => {
    expect(
      hostProjectFromRoute({
        serverId: "host-a",
        projectId: "   ",
        sourceDirectory: "/repo/app",
      }),
    ).toBeNull();
    expect(
      hostProjectFromRoute({
        serverId: "host-a",
        projectId: "project-a",
        sourceDirectory: "   ",
      }),
    ).toBeNull();
    expect(
      hostProjectFromRoute({
        serverId: "host-a",
        projectId: "project-a",
      }),
    ).toBeNull();
  });

  test("builds a workspace project from normalized root data and preserves host recovery metadata", () => {
    expect(
      hostProjectFromWorkspace({
        serverId: "host-a",
        workspace: workspace({
          projectDisplayName: "Folder project",
          projectRootPath: "  /repo/folder  ",
          projectKind: "directory",
          projectCustomIconRevision: "icon-revision-7",
          workspaceDirectory: "/repo/folder/workspace",
        }),
      }),
    ).toEqual({
      viewKey: JSON.stringify(["host-a", "project-a"]),
      projectKey: null,
      projectName: "Folder project",
      projectKind: "directory",
      iconWorkingDir: "/repo/folder",
      hosts: [
        {
          serverId: "host-a",
          projectId: "project-a",
          iconWorkingDir: "/repo/folder",
          worktreeSupport: "unsupported",
          customIconRevision: "icon-revision-7",
        },
      ],
      workspaceKeys: ["host-a:workspace-a"],
    });
  });

  test("does not create a workspace project from an absent or incomplete workspace descriptor", () => {
    expect(hostProjectFromWorkspace({ serverId: "host-a", workspace: null })).toBeNull();
    expect(
      hostProjectFromWorkspace({
        serverId: "host-a",
        workspace: workspace({ projectId: "   " }),
      }),
    ).toBeNull();
    expect(
      hostProjectFromWorkspace({
        serverId: "host-a",
        workspace: workspace({ projectRootPath: "   " }),
      }),
    ).toBeNull();
  });

  test("hydrates a routed placeholder from live projects before restoring the last active project", () => {
    const hydratedRouteProject = project();
    const routeProject = hostProjectFromRoute({
      serverId: "host-a",
      projectId: "project-a",
      sourceDirectory: "/repo/app",
    });
    const lastActiveProject = project({
      viewKey: JSON.stringify(["host-a", "project-last"]),
      projectKey: "remote:github.com/acme/last",
      projectName: "Last",
      hosts: [
        {
          serverId: "host-a",
          projectId: "project-last",
          iconWorkingDir: "/repo/last",
          worktreeSupport: "supported",
        },
      ],
      workspaceKeys: ["host-a:workspace-last"],
    });

    expect(
      resolveInitialWorkspaceProject({
        routeProject,
        lastActiveProject,
        projects: [hydratedRouteProject, lastActiveProject],
        serverId: "host-a",
        allowAllProjects: false,
      }),
    ).toBe(hydratedRouteProject);
  });

  test("skips an unsupported route recovery and restores a supported last-active project", () => {
    const unsupportedRouteProject = project({
      viewKey: JSON.stringify(["host-a", "project-unsupported"]),
      projectKey: null,
      projectName: "Unsupported",
      hosts: [
        {
          serverId: "host-a",
          projectId: "project-unsupported",
          iconWorkingDir: "/repo/unsupported",
          worktreeSupport: "unsupported",
        },
      ],
    });
    const supportedLastActiveProject = project({
      viewKey: JSON.stringify(["host-a", "project-last"]),
      projectKey: null,
      projectName: "Last",
      hosts: [
        {
          serverId: "host-a",
          projectId: "project-last",
          iconWorkingDir: "/repo/last",
          worktreeSupport: "supported",
        },
      ],
    });

    expect(
      resolveInitialWorkspaceProject({
        routeProject: unsupportedRouteProject,
        lastActiveProject: supportedLastActiveProject,
        projects: [unsupportedRouteProject, supportedLastActiveProject],
        serverId: "host-a",
        allowAllProjects: false,
      }),
    ).toBe(supportedLastActiveProject);
  });

  test("falls back to the first live project when remembered candidates are unavailable", () => {
    const firstProject = project({ projectName: "First" });
    const secondProject = project({
      viewKey: JSON.stringify(["host-a", "project-second"]),
      projectName: "Second",
      hosts: [
        {
          serverId: "host-a",
          projectId: "project-second",
          iconWorkingDir: "/repo/second",
          worktreeSupport: "supported",
        },
      ],
    });

    expect(
      resolveInitialWorkspaceProject({
        routeProject: null,
        lastActiveProject: null,
        projects: [firstProject, secondProject],
        serverId: "host-a",
        allowAllProjects: false,
      }),
    ).toBe(firstProject);
  });

  test("uses the first worktree-capable recovery candidate and reports none when no project supports worktrees", () => {
    const unsupported = project({
      projectName: "Unsupported",
      hosts: [
        {
          serverId: "host-a",
          projectId: "project-a",
          iconWorkingDir: "/repo/app",
          worktreeSupport: "unsupported",
        },
      ],
    });
    const supportedLastActive = project({
      viewKey: JSON.stringify(["host-a", "project-last"]),
      projectName: "Last",
      hosts: [
        {
          serverId: "host-a",
          projectId: "project-last",
          iconWorkingDir: "/repo/last",
          worktreeSupport: "supported",
        },
      ],
    });

    expect(
      resolveInitialWorktreeProject({
        routeProject: unsupported,
        lastActiveProject: supportedLastActive,
        projects: [unsupported, supportedLastActive],
      }),
    ).toBe(supportedLastActive);
    expect(
      resolveInitialWorktreeProject({
        routeProject: unsupported,
        lastActiveProject: null,
        projects: [unsupported],
      }),
    ).toBeNull();
  });
});
