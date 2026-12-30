import { describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import { createArchivedWorkspaceSource, type ArchiveScope } from "./source";
import type { ArchiveListingHost } from "./host-search";

function activeWorkspace(id: string): WorkspaceDescriptor {
  return {
    id,
    projectId: "project",
    projectDisplayName: "Project",
    projectRootPath: "/repo/project",
    workspaceDirectory: `/repo/project/${id}`,
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: id,
    status: "done",
    statusEnteredAt: null,
    createdAt: null,
    lastUserMessageAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
  };
}

function payload(workspaceId: string, name: string, archivedAt: string) {
  return {
    workspaceId,
    projectId: "project",
    projectName: "Project",
    name,
    branch: "main",
    archivedAt,
    agents: [{ id: `${workspaceId}-agent`, title: name, provider: "codex" }],
  };
}

function host(serverId: string, workspaces: ReturnType<typeof payload>[]): ArchiveListingHost {
  const listArchivedWorkspaces: DaemonClient["listArchivedWorkspaces"] = vi.fn(async () => ({
    requestId: `${serverId}-request`,
    workspaces,
    hasMore: false,
  }));
  return { serverId, head: null, client: { listArchivedWorkspaces } };
}

async function collect(
  source: ReturnType<typeof createArchivedWorkspaceSource>,
  query: string,
  scope: ArchiveScope,
) {
  const result = source.search(query, scope, new AbortController().signal);
  const rows = [...result.now];
  if (result.later) {
    for await (const page of result.later) rows.push(...page);
  }
  return rows;
}

describe("archived workspace source host isolation", () => {
  it("searches each host independently and keeps server-qualified workspace keys", async () => {
    const source = createArchivedWorkspaceSource({
      hosts: [
        host("host-a", [payload("same", "billing retry", "2026-12-30T10:00:00.000Z")]),
        host("host-b", [payload("same", "billing deploy", "2026-12-30T09:00:00.000Z")]),
      ],
    });

    const rows = await collect(source, "billing", { includeBackground: true });

    expect(rows.map((row) => row.value.workspace.key)).toEqual(["host-a:same", "host-b:same"]);
    expect(rows.map((row) => row.value.workspace.name)).toEqual([
      "billing retry",
      "billing deploy",
    ]);
  });

  it("passes background scope through to each host and filters active workspaces from results", async () => {
    const first = host("host-a", [
      payload("archived", "old workspace", "2026-12-30T10:00:00.000Z"),
    ]);
    const active = host("host-b", [
      payload("active", "active workspace", "2026-12-30T09:00:00.000Z"),
    ]);
    const source = createArchivedWorkspaceSource({ hosts: [first, active] });

    const activeSession = await import("@/stores/session-store");
    activeSession.useSessionStore.getState().initializeSession("host-b", null);
    activeSession.useSessionStore
      .getState()
      .setWorkspaces("host-b", new Map([["active", activeWorkspace("active")]]));

    const rows = await collect(source, "workspace", { includeBackground: false });
    const calls = [
      ...(first.client.listArchivedWorkspaces as ReturnType<typeof vi.fn>).mock.calls,
      ...(active.client.listArchivedWorkspaces as ReturnType<typeof vi.fn>).mock.calls,
    ];
    expect(rows.map((row) => row.value.workspace.key)).toEqual(["host-a:archived"]);
    expect(calls.every(([request]) => request.includeBackground === true)).toBe(true);
    activeSession.useSessionStore.getState().clearSession("host-b");
  });
});
