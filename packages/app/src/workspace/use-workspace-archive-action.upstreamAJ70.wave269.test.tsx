/** @vitest-environment jsdom */

import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

const state = vi.hoisted(() => ({
  fields: null as {
    id: string;
    workspaceKind: "directory";
    workspaceDirectory: string;
    name: string;
    archivingAt: string | null;
    diffStat: null;
  } | null,
  listed: true,
  archive: vi.fn(),
  archiveInput: null as {
    onArchiveStarted?: (workspace: { serverId: string; workspaceId: string }) => void;
  } | null,
  focused: null as { serverId: string; workspaceId: string } | null,
  sessions: {} as Record<string, { workspaces: Map<string, { id: string }> }>,
  redirect: vi.fn(),
}));

vi.mock("@/stores/session-store-hooks", () => ({ useWorkspaceFields: () => state.fields }));
vi.mock("@/workspace/use-workspace-archive", () => ({
  useWorkspaceArchive: (input: {
    onArchiveStarted?: (workspace: { serverId: string; workspaceId: string }) => void;
  }) => {
    state.archiveInput = input;
    return { archive: state.archive };
  },
}));
vi.mock("@/workspace/workspace-archive", () => ({ isWorkspaceListed: () => state.listed }));
vi.mock("@/navigation/workspace-route-navigation", () => ({
  getFocusedWorkspaceSelection: () => state.focused,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: { getState: () => ({ sessions: state.sessions }) },
}));
vi.mock("@/utils/workspace-identity", () => ({
  resolveWorkspaceMapKeyByIdentity: () => "descriptor-key",
}));
vi.mock("@/utils/sidebar-workspace-archive-redirect", () => ({
  redirectIfArchivingActiveWorkspace: state.redirect,
}));

import { useWorkspaceArchiveAction } from "./use-workspace-archive-action";

const target = { serverId: "server-a", workspaceId: "workspace-a" };

function fields(archivingAt: string | null = null) {
  return {
    id: "workspace-a",
    workspaceKind: "directory" as const,
    workspaceDirectory: "/repo/a",
    name: "A",
    archivingAt,
    diffStat: null,
  };
}

afterEach(() => {
  state.fields = null;
  state.listed = true;
  state.archive.mockReset();
  state.archiveInput = null;
  state.focused = null;
  state.sessions = {};
  state.redirect.mockReset();
});

describe("useWorkspaceArchiveAction upstream behavior", () => {
  test("does not archive with no target or missing workspace fields", () => {
    const { result, rerender } = renderHook(
      ({ workspace }) => useWorkspaceArchiveAction(workspace),
      { initialProps: { workspace: null as typeof target | null } },
    );
    expect(result.current.canArchive).toBe(false);
    expect(result.current.archive()).toBe(false);
    state.fields = fields();
    rerender({ workspace: target });
    expect(result.current.archive()).toBe(true);
    expect(state.archive).toHaveBeenCalledTimes(1);
  });

  test("blocks an already archiving workspace and resumes after the store clears its marker", () => {
    state.fields = fields("2026-12-30T00:00:00.000Z");
    const { result, rerender } = renderHook(() => useWorkspaceArchiveAction(target));
    expect(result.current.canArchive).toBe(false);
    expect(result.current.archive()).toBe(false);
    state.fields = fields();
    rerender();
    expect(result.current.canArchive).toBe(true);
    expect(result.current.archive()).toBe(true);
    expect(state.archive).toHaveBeenCalledTimes(1);

    state.focused = { serverId: "server-a", workspaceId: "route-alias" };
    state.sessions = {
      "server-a": { workspaces: new Map([["descriptor-key", { id: "workspace-a" }]]) },
    };
    state.archiveInput?.onArchiveStarted?.({ serverId: "server-a", workspaceId: "workspace-a" });
    expect(state.redirect).toHaveBeenCalledWith({
      serverId: "server-a",
      workspaceId: "workspace-a",
      activeWorkspaceSelection: { serverId: "server-a", workspaceId: "workspace-a" },
    });

    state.redirect.mockReset();
    state.focused = { serverId: "other-host", workspaceId: "workspace-a" };
    state.archiveInput?.onArchiveStarted?.({ serverId: "server-a", workspaceId: "workspace-a" });
    expect(state.redirect).toHaveBeenCalledWith(
      expect.objectContaining({ activeWorkspaceSelection: null }),
    );
  });

  test("refuses a workspace removed from the session list, then recovers when it returns", () => {
    state.fields = fields();
    state.listed = false;
    const { result, rerender } = renderHook(() => useWorkspaceArchiveAction(target));
    expect(result.current.canArchive).toBe(true);
    expect(result.current.archive()).toBe(false);
    expect(state.archive).not.toHaveBeenCalled();
    state.listed = true;
    rerender();
    expect(result.current.archive()).toBe(true);
    expect(state.archive).toHaveBeenCalledTimes(1);
  });
});
