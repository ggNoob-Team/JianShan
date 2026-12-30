// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { createRef, useImperativeHandle, type Ref } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionRegistryProvider, createActionRegistry, createActionScopeStore } from "@/actions";
import { ToastViewport, useToastHost, type ToastApi } from "@/components/toast-host";
import { clearWorkspaceArchivePending } from "@/contexts/session-workspace-upserts";
import { createKeybindingRegistry, KeybindingRegistryProvider } from "@/keyboard";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { seedRuntimeWorkspaces, seedSessionHosts } from "@/test/seed-session";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import { workspaceRef } from "@/workspace/ref";
import { WorkspaceArchiveBlockedError } from "@/workspace/workspace-archive";
import {
  archiveWorkspaceWithUndo,
  archiveWorkspacesWithUndo,
  hasUndoableWorkspaceArchive,
  undoLatestWorkspaceArchive,
  type UndoableWorkspaceArchiveClient,
} from "./undo-window";
import { WorkspaceArchiveUndoShortcutHost } from "./undo-shortcut-host";
import {
  useWorkspaceArchiveUndoRestoringAgent,
  useWorkspaceArchiveUndoRunning,
} from "./use-workspace-archive-undo-running";

vi.mock("@/attachments/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/attachments/service")>()),
  garbageCollectAttachments: vi.fn(async () => undefined),
}));

const serverId = "archive-window-host";
const undoAction = "paseo/workspace.archive.undo";
const ids = ["alpha", "beta", "gamma"];
type ArchiveResult = Awaited<ReturnType<UndoableWorkspaceArchiveClient["archiveWorkspace"]>>;

function row(id: string): WorkspaceDescriptor {
  return {
    id,
    name: id,
    createdAt: null,
    lastUserMessageAt: null,
    projectId: "project",
    projectDisplayName: "Project",
    projectRootPath: "/repo/project",
    workspaceDirectory: `/repo/project/${id}`,
    projectKind: "git",
    workspaceKind: "worktree",
    status: "done",
    archivingAt: null,
    statusEnteredAt: null,
    diffStat: null,
    scripts: [],
  };
}

function agent(id: string, workspaceId: string) {
  return normalizeAgentSnapshot(
    {
      id,
      workspaceId,
      provider: "codex",
      model: "small",
      currentModeId: "read",
      thinkingOptionId: "high",
      cwd: `/repo/project/${workspaceId}`,
      status: "idle",
      createdAt: "2026-03-01T00:00:00Z",
      updatedAt: "2026-03-01T00:00:00Z",
      lastUserMessageAt: null,
      capabilities: {
        supportsStreaming: true,
        supportsSessionPersistence: true,
        supportsDynamicModes: false,
        supportsMcpServers: false,
        supportsReasoningStream: false,
        supportsToolInvocations: true,
      },
      availableModes: [],
      pendingPermissions: [],
      persistence: null,
      title: id,
      labels: {},
    },
    serverId,
  );
}

function listed() {
  return [...useSessionStore.getState().sessions[serverId]!.workspaces.keys()].sort();
}

function entry(workspaceId: string) {
  return {
    workspace: { serverId, workspaceId },
    client: {
      archiveWorkspace: vi
        .fn<UndoableWorkspaceArchiveClient["archiveWorkspace"]>()
        .mockResolvedValue({ error: null }),
      undoWorkspaceArchive: vi
        .fn<UndoableWorkspaceArchiveClient["undoWorkspaceArchive"]>()
        .mockResolvedValue(undefined),
    },
    onArchiveCommitted: vi.fn<() => void>(),
  };
}

function Host({ apiRef, visible }: { apiRef: Ref<ToastApi>; visible: boolean }) {
  const { api, toast, dismiss } = useToastHost();
  useImperativeHandle(apiRef, () => api, [api]);
  return visible ? <ToastViewport toast={toast} onDismiss={dismiss} placement="sidebar" /> : null;
}

function mountHosts() {
  const scopes = createActionScopeStore();
  const actions = createActionRegistry({ scopes });
  const keybindings = createKeybindingRegistry({ actions, scopes });
  const first = createRef<ToastApi>();
  const second = createRef<ToastApi>();
  function tree(visible: boolean) {
    return (
      <ActionRegistryProvider actions={actions} scopes={scopes}>
        <KeybindingRegistryProvider keybindings={keybindings}>
          {visible && <WorkspaceArchiveUndoShortcutHost />}
          <Host apiRef={first} visible={visible} />
          <Host apiRef={second} visible={visible} />
        </KeybindingRegistryProvider>
      </ActionRegistryProvider>
    );
  }
  const view = render(tree(true));
  if (!first.current || !second.current) throw new Error("Toast hosts did not mount");
  return {
    toast: first.current,
    other: second.current,
    actions,
    setVisible: (visible: boolean) => view.rerender(tree(visible)),
  };
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  seedSessionHosts([serverId]);
  useSessionStore.getState().initializeSession(serverId, null);
  seedRuntimeWorkspaces(serverId, new Map(ids.map((id) => [id, row(id)])));
});

afterEach(async () => {
  await act(async () => {
    while (hasUndoableWorkspaceArchive()) undoLatestWorkspaceArchive();
  });
  cleanup();
  for (const workspaceId of ids) clearWorkspaceArchivePending({ serverId, workspaceId });
  seedSessionHosts([]);
  useSessionStore.getState().clearSession(serverId);
  vi.useRealTimers();
});

describe("workspace archive undo on mounted toast hosts", () => {
  it("expires at six seconds despite in-place updates and repeats only the folder warning that had under five seconds to read", async () => {
    const { toast, actions } = mountHosts();
    const alpha = entry("alpha");
    const beta = entry("beta");
    const early = Promise.withResolvers<ArchiveResult>();
    const late = Promise.withResolvers<ArchiveResult>();
    alpha.client.archiveWorkspace.mockReturnValueOnce(early.promise);
    beta.client.archiveWorkspace.mockReturnValueOnce(late.promise);
    const { pending } = await act(async () => ({
      pending: archiveWorkspacesWithUndo({ entries: [alpha, beta], toast }),
    }));
    expect(screen.getByRole("alert").textContent).toContain("2 workspaces archived");
    expect(listed()).toEqual(["gamma"]);
    await advance(1000);
    await act(async () => {
      early.resolve({ error: null, directoryLeftBehind: { path: "/repo/alpha", reason: "busy" } });
    });
    expect(screen.getByRole("alert").textContent).toContain(
      "Its folder is still on disk: /repo/alpha",
    );
    await advance(1);
    const batch = await act(async () => {
      late.resolve({ error: null, directoryLeftBehind: { path: "/repo/beta", reason: "busy" } });
      return pending;
    });
    expect(screen.getByRole("alert").textContent).toContain(
      "/repo/alpha\nWorkspace archived. Its folder is still on disk: /repo/beta",
    );
    await advance(4998);
    expect(actions.canDispatch(undoAction)).toBe(true);
    expect(alpha.onArchiveCommitted).not.toHaveBeenCalled();
    expect(beta.onArchiveCommitted).not.toHaveBeenCalled();
    await advance(1);
    expect(actions.dispatch(undoAction)).toBe(false);
    expect(batch.showPartialFailure("stale")).toBe(false);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe(
      "Workspace archived. Its folder is still on disk: /repo/beta",
    );
    await advance(4999);
    expect(screen.getByRole("alert").textContent).toContain("/repo/beta");
    await advance(1);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(alpha.onArchiveCommitted).toHaveBeenCalledTimes(1);
    expect(beta.onArchiveCommitted).toHaveBeenCalledTimes(1);
  });

  it("keeps a batch joinable across empty selections and refreshes the deadline only when a new workspace joins", async () => {
    const { toast, actions } = mountHosts();
    const alpha = entry("alpha");
    const beta = entry("beta");
    const empty = await archiveWorkspacesWithUndo({ entries: [], toast });
    expect(empty.showPartialFailure("empty")).toBe(false);
    expect(actions.canDispatch(undoAction)).toBe(false);
    const batch = await act(() => empty.archiveMore([alpha]));
    expect(screen.getByRole("alert").textContent).toContain("Workspace archived");
    await advance(5900);
    const skipped = await batch.archiveMore([]);
    const joined = await act(() => skipped.archiveMore([beta]));
    expect(screen.getByRole("alert").textContent).toContain("2 workspaces archived");
    await advance(5999);
    expect(listed()).toEqual(["gamma"]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    expect(joined.showPartialFailure("late")).toBe(false);
    expect(actions.dispatch(undoAction)).toBe(false);
    expect(listed()).toEqual(ids);
    expect(alpha.client.undoWorkspaceArchive.mock.calls).toEqual([["alpha"]]);
    expect(beta.client.undoWorkspaceArchive.mock.calls).toEqual([["beta"]]);
    await advance(6000);
    expect(alpha.onArchiveCommitted).not.toHaveBeenCalled();
    expect(beta.onArchiveCommitted).not.toHaveBeenCalled();
  });

  it("retries a blocked member with force while keeping the successful member undoable exactly once", async () => {
    const { toast } = mountHosts();
    const alpha = entry("alpha");
    const beta = entry("beta");
    const warnings = [{ code: "agents.running", params: { count: 1 }, message: "1 agent." }];
    beta.client.archiveWorkspace.mockResolvedValueOnce({ error: "Still running", warnings });
    const batch = await act(() => archiveWorkspacesWithUndo({ entries: [alpha, beta], toast }));
    expect(batch.failures).toEqual([
      {
        workspace: beta.workspace,
        error: new WorkspaceArchiveBlockedError(warnings, "Still running"),
      },
    ]);
    expect(listed()).toEqual(["beta", "gamma"]);
    act(() => {
      expect(batch.showPartialFailure("Beta has a running agent")).toBe(true);
    });
    expect(screen.getByRole("alert").textContent).toContain("Beta has a running agent");
    await advance(5800);
    const retried = await act(() => batch.archiveMore([{ ...beta, force: true }]));
    expect(retried.failures).toEqual([]);
    expect(beta.client.archiveWorkspace.mock.calls).toEqual([
      ["beta"],
      ["beta", undefined, { force: true }],
    ]);
    expect(listed()).toEqual(["gamma"]);
    await advance(200);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    expect(alpha.client.undoWorkspaceArchive.mock.calls).toEqual([["alpha"]]);
    expect(beta.client.undoWorkspaceArchive.mock.calls).toEqual([["beta"]]);
    expect(listed()).toEqual(ids);
    expect(beta.onArchiveCommitted).not.toHaveBeenCalled();
  });

  it("routes undo to the latest live host, removes the shortcut and expiry timers on unmount, and resumes the older host on remount", async () => {
    const { toast, other, actions, setVisible } = mountHosts();
    const alpha = entry("alpha");
    const beta = entry("beta");
    const gamma = entry("gamma");
    await act(() => archiveWorkspaceWithUndo({ ...alpha, toast }));
    await act(() => archiveWorkspaceWithUndo({ ...beta, toast }));
    await act(() => archiveWorkspaceWithUndo({ ...gamma, toast: other }));
    expect(alpha.onArchiveCommitted).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(2);
    await act(async () => {
      expect(actions.dispatch(undoAction)).toBe(true);
    });
    expect(listed()).toEqual(["gamma"]);
    expect(gamma.client.undoWorkspaceArchive.mock.calls).toEqual([["gamma"]]);
    expect(hasUndoableWorkspaceArchive(other)).toBe(false);
    expect(actions.canDispatch(undoAction)).toBe(true);
    setVisible(false);
    expect(actions.dispatch(undoAction)).toBe(false);
    await advance(12000);
    expect(hasUndoableWorkspaceArchive(toast)).toBe(true);
    expect(beta.onArchiveCommitted).not.toHaveBeenCalled();
    expect(beta.client.undoWorkspaceArchive).not.toHaveBeenCalled();
    setVisible(true);
    expect(screen.getByRole("alert").textContent).toContain("Workspace archived");
    await act(async () => {
      expect(actions.dispatch(undoAction)).toBe(true);
    });
    expect(beta.client.undoWorkspaceArchive.mock.calls).toEqual([["beta"]]);
    expect(actions.dispatch(undoAction)).toBe(false);
    expect(listed()).toEqual(["beta", "gamma"]);
    expect(alpha.client.undoWorkspaceArchive).not.toHaveBeenCalled();
  });

  it("rolls back only the failed undo and reports the error after the rest of the batch settles", async () => {
    const { toast, actions } = mountHosts();
    const alpha = entry("alpha");
    const beta = entry("beta");
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    alpha.client.undoWorkspaceArchive.mockReturnValueOnce(first.promise);
    beta.client.undoWorkspaceArchive.mockReturnValueOnce(second.promise);
    const status = renderHook(() => [
      useWorkspaceArchiveUndoRunning(alpha.workspace),
      useWorkspaceArchiveUndoRunning(beta.workspace),
    ]);
    await act(() => archiveWorkspacesWithUndo({ entries: [alpha, beta], toast }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(status.result.current).toEqual([true, true]);
    expect(listed()).toEqual(ids);
    expect(actions.dispatch(undoAction)).toBe(false);
    await act(async () => {
      first.reject(new Error("Host rejected restore"));
    });
    expect(status.result.current).toEqual([false, true]);
    expect(listed()).toEqual(["beta", "gamma"]);
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      second.resolve();
    });
    expect(status.result.current).toEqual([false, false]);
    expect(screen.getByRole("alert").textContent).toBe("Couldn't undo the archive");
    await advance(3200);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(useSessionStore.getState().sessions[serverId]?.workspaces.get("beta")).toEqual(
      row("beta"),
    );
    expect(alpha.onArchiveCommitted).not.toHaveBeenCalled();
    expect(beta.onArchiveCommitted).not.toHaveBeenCalled();
  });

  it("does not let a superseded restore or archive clear a second restore of the same workspace", async () => {
    const { toast } = mountHosts();
    const alpha = entry("alpha");
    const workspace = workspaceRef(serverId, "alpha");
    useSessionStore.getState().setAgents(
      serverId,
      () =>
        new Map([
          ["active", agent("active", "alpha")],
          ["archived", { ...agent("archived", "alpha"), archivedAt: new Date(1) }],
          ["unrelated", agent("unrelated", "beta")],
        ]),
    );
    const status = renderHook(() => ({
      running: useWorkspaceArchiveUndoRunning(workspace),
      active: useWorkspaceArchiveUndoRestoringAgent({ workspace, agentId: "active" }),
      archived: useWorkspaceArchiveUndoRestoringAgent({ workspace, agentId: "archived" }),
      unrelated: useWorkspaceArchiveUndoRestoringAgent({ workspace, agentId: "unrelated" }),
    }));
    const originalArchive = Promise.withResolvers<ArchiveResult>();
    const originalUndo = Promise.withResolvers<void>();
    const retryUndo = Promise.withResolvers<void>();
    alpha.client.archiveWorkspace.mockReturnValueOnce(originalArchive.promise);
    alpha.client.undoWorkspaceArchive
      .mockReturnValueOnce(originalUndo.promise)
      .mockReturnValueOnce(retryUndo.promise);
    const { pending } = await act(async () => ({
      pending: archiveWorkspaceWithUndo({ ...alpha, toast }),
    }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    const restoring = { running: true, active: true, archived: false, unrelated: false };
    const idle = { running: false, active: false, archived: false, unrelated: false };
    expect(status.result.current).toEqual(restoring);
    await act(() => archiveWorkspaceWithUndo({ ...alpha, toast }));
    expect(listed()).toEqual(["beta", "gamma"]);
    expect(status.result.current).toEqual(idle);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(alpha.client.undoWorkspaceArchive.mock.calls).toEqual([["alpha"], ["alpha"]]);
    await act(async () => {
      originalUndo.resolve();
      originalArchive.reject(new Error("stale archive"));
      await pending;
    });
    expect(status.result.current).toEqual(restoring);
    expect(listed()).toEqual(ids);
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      retryUndo.resolve();
    });
    expect(status.result.current).toEqual(idle);
    expect(listed()).toEqual(ids);
    expect(alpha.onArchiveCommitted).not.toHaveBeenCalled();
  });

  it("keeps both delayed cleanup notices behind the replacing error and ignores a stale batch update", async () => {
    const { toast, actions } = mountHosts();
    const alpha = entry("alpha");
    const beta = entry("beta");
    const gamma = entry("gamma");
    const first = Promise.withResolvers<ArchiveResult>();
    const second = Promise.withResolvers<ArchiveResult>();
    alpha.client.archiveWorkspace.mockReturnValueOnce(first.promise);
    beta.client.archiveWorkspace.mockReturnValueOnce(second.promise);
    const { pending } = await act(async () => ({
      pending: archiveWorkspacesWithUndo({ entries: [alpha, beta], toast }),
    }));
    await act(() => archiveWorkspaceWithUndo({ ...gamma, toast }));
    const old = await act(async () => {
      first.resolve({
        error: null,
        directoryLeftBehind: { path: "/repo/alpha", reason: "in use" },
      });
      second.resolve({
        error: null,
        directoryLeftBehind: { path: "/repo/beta", reason: "in use" },
      });
      return pending;
    });
    expect(old.showPartialFailure("Outdated")).toBe(false);
    expect(alpha.onArchiveCommitted).toHaveBeenCalledTimes(1);
    expect(beta.onArchiveCommitted).toHaveBeenCalledTimes(1);
    expect(gamma.onArchiveCommitted).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("Workspace archivedUndo");
    act(() => toast.error("Host disconnected"));
    expect(gamma.onArchiveCommitted).toHaveBeenCalledTimes(1);
    expect(actions.dispatch(undoAction)).toBe(false);
    await advance(3199);
    expect(screen.getByRole("alert").textContent).toBe("Host disconnected");
    await advance(1);
    expect(screen.getByRole("alert").textContent).toBe(
      "Workspace archived. Its folder is still on disk: /repo/alpha\nWorkspace archived. Its folder is still on disk: /repo/beta",
    );
    await advance(5000);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("withdraws Undo after a transport failure and opens an independent retry even when the original archive is no longer joinable", async () => {
    const { toast, actions } = mountHosts();
    const alpha = entry("alpha");
    const failure = new Error("Host unavailable");
    alpha.client.archiveWorkspace.mockRejectedValueOnce(failure);
    await act(async () => {
      await expect(archiveWorkspaceWithUndo({ ...alpha, toast })).rejects.toBe(failure);
    });
    expect(listed()).toEqual(ids);
    expect(actions.canDispatch(undoAction)).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
    const batch = await act(() => archiveWorkspacesWithUndo({ entries: [alpha], toast }));
    await advance(6000);
    expect(alpha.onArchiveCommitted).toHaveBeenCalledTimes(1);
    const beta = entry("beta");
    const followup = await act(() => batch.archiveMore([beta]));
    expect(followup.failures).toEqual([]);
    expect(screen.getByRole("alert").textContent).toContain("Workspace archived");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    expect(listed()).toEqual(["beta", "gamma"]);
    expect(alpha.client.archiveWorkspace.mock.calls).toEqual([["alpha"], ["alpha"]]);
    expect(alpha.client.undoWorkspaceArchive).not.toHaveBeenCalled();
    expect(beta.client.undoWorkspaceArchive.mock.calls).toEqual([["beta"]]);
  });
});
