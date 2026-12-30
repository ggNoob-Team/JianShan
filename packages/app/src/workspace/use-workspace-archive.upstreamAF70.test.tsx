// @vitest-environment jsdom

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceArchiveWarning } from "@getpaseo/protocol/messages";
import type { ToastShowOptions } from "@/components/toast-host";
import type { ConfirmDialogInput } from "@/utils/confirm-dialog";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { ToastProvider } from "@/contexts/toast-context";
import { i18n } from "@/i18n/i18next";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { useWorkspaceArchive } from "@/workspace/use-workspace-archive";
import type { WorkspaceArchiveTarget } from "@/workspace/workspace-archive";

const toastState = vi.hoisted(() => ({
  error: vi.fn<(message: string) => void>(),
  show: vi.fn<(content: React.ReactNode, options?: ToastShowOptions) => () => void>(),
}));

vi.mock("@/contexts/toast-context", () => ({
  ToastProvider: ({ children }: { children: React.ReactNode }) => children,
  useToast: () => ({
    show: toastState.show,
    copied: () => {},
    error: toastState.error,
  }),
}));

const SERVER_ID = "server-af-archive";
const WORKSPACE_ID = "workspace-af-archive";
const WORKSPACE_DIRECTORY = "/repo/paseo/workspace-af";

type ArchivePayload = Awaited<ReturnType<DaemonClient["archiveWorkspace"]>>;

const confirmState = vi.hoisted(() => ({
  answer: false,
  input: null as ConfirmDialogInput | null,
}));

vi.mock("@/utils/confirm-dialog", () => ({
  confirmDialog: async (input: ConfirmDialogInput) => {
    confirmState.input = input;
    return confirmState.answer;
  },
}));

const runtimeState = vi.hoisted(() => ({
  client: null as Pick<DaemonClient, "archiveWorkspace" | "inspectWorkspaceArchive"> | null,
  removeWorkspaceSnapshot: (_serverId: string, _workspaceId: string) => {},
  acceptWorkspaceSnapshots: (_serverId: string, _workspaces: WorkspaceDescriptor[]) => {},
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () => runtimeState.client,
    removeWorkspaceSnapshot: (serverId: string, workspaceId: string) =>
      runtimeState.removeWorkspaceSnapshot(serverId, workspaceId),
    acceptWorkspaceSnapshots: (serverId: string, workspaces: WorkspaceDescriptor[]) =>
      runtimeState.acceptWorkspaceSnapshots(serverId, workspaces),
  }),
}));

function makeArchiveClient(responses: ArchivePayload[], warnings: WorkspaceArchiveWarning[] = []) {
  const archiveWorkspace = vi.fn<DaemonClient["archiveWorkspace"]>(
    async (_workspaceId, _requestId, _options) =>
      responses.shift() ?? {
        requestId: "archive-af",
        workspaceId: WORKSPACE_ID,
        archivedAt: "2026-12-29T00:00:00.000Z",
        error: null,
      },
  );
  const inspectWorkspaceArchive = vi.fn<DaemonClient["inspectWorkspaceArchive"]>(
    async (workspaceIds) => ({
      requestId: "inspect-af",
      error: null,
      results: workspaceIds.map((workspaceId) => ({
        workspaceId,
        warnings,
        error: null,
      })),
    }),
  );
  return {
    client: { archiveWorkspace, inspectWorkspaceArchive },
    archiveWorkspace,
    inspectWorkspaceArchive,
  };
}

function makeWorkspace(): WorkspaceDescriptor {
  return {
    createdAt: null,
    lastUserMessageAt: null,
    id: WORKSPACE_ID,
    projectId: "project-af",
    projectDisplayName: "paseo",
    projectRootPath: "/repo/paseo",
    projectKind: "git",
    workspaceDirectory: WORKSPACE_DIRECTORY,
    workspaceKind: "worktree",
    name: "feature-af",
    status: "done",
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: { additions: 2, deletions: 1 },
    scripts: [],
  };
}

function makeWarning(message: string): WorkspaceArchiveWarning {
  return {
    code: "check_failed",
    message,
    params: {},
  };
}

function seedWorkspace(): void {
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, null);
  store.updateSessionServerInfo(SERVER_ID, {
    serverId: SERVER_ID,
    hostname: "archive-test",
    version: "0.22.0",
    features: {
      workspaceArchiveWarnings: true,
      workspaceArchiveUndo: false,
    },
  });
  store.setWorkspaces(SERVER_ID, new Map([[WORKSPACE_ID, makeWorkspace()]]));
}

function Providers({ children }: { children: ReactNode }) {
  return (
    <I18nextProvider i18n={i18n}>
      <ToastProvider>{children}</ToastProvider>
    </I18nextProvider>
  );
}

function mountArchiveHook(
  client: Pick<DaemonClient, "archiveWorkspace" | "inspectWorkspaceArchive">,
) {
  runtimeState.client = client;
  runtimeState.removeWorkspaceSnapshot = (serverId, workspaceId) => {
    const session = useSessionStore.getState().sessions[serverId];
    if (!session) return;
    const workspaces = new Map(session.workspaces);
    workspaces.delete(workspaceId);
    useSessionStore.getState().setWorkspaces(serverId, workspaces);
  };
  runtimeState.acceptWorkspaceSnapshots = (serverId, workspacesToAccept) => {
    const session = useSessionStore.getState().sessions[serverId];
    if (!session) return;
    const workspaces = new Map(session.workspaces);
    for (const workspace of workspacesToAccept) workspaces.set(workspace.id, workspace);
    useSessionStore.getState().setWorkspaces(serverId, workspaces);
  };
  seedWorkspace();

  const probe = {
    archive: null as (() => void) | null,
    isConfirming: false,
    isShowingArchiveIndicator: false,
    onArchiveStarted: vi.fn<(workspace: WorkspaceArchiveTarget) => void>(),
    onSetHiding: vi.fn<(hiding: boolean) => void>(),
  };

  function Harness() {
    const controller = useWorkspaceArchive({
      serverId: SERVER_ID,
      workspaceId: WORKSPACE_ID,
      workspaceKind: "worktree",
      workspaceDirectory: WORKSPACE_DIRECTORY,
      name: "feature-af",
      diffStat: { additions: 2, deletions: 1 },
      onArchiveStarted: probe.onArchiveStarted,
      onSetHiding: probe.onSetHiding,
    });
    probe.archive = controller.archive;
    probe.isConfirming = controller.isConfirming;
    probe.isShowingArchiveIndicator = controller.isShowingArchiveIndicator;
    return null;
  }

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <Providers>
        <Harness />
      </Providers>,
    );
  });

  return {
    probe,
    root,
    container,
    isListed: () =>
      useSessionStore.getState().sessions[SERVER_ID]?.workspaces.has(WORKSPACE_ID) === true,
  };
}

const mounted: Array<{ root: Root; container: HTMLDivElement }> = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  runtimeState.client = null;
  runtimeState.removeWorkspaceSnapshot = () => {};
  runtimeState.acceptWorkspaceSnapshots = () => {};
  useSessionStore.getState().clearSession(SERVER_ID);
  toastState.error.mockReset();
  toastState.show.mockReset();
  confirmState.answer = false;
  confirmState.input = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("useWorkspaceArchive upstream AF70", () => {
  it("archives only after confirmation and leaves the workspace listed when rejected", async () => {
    const warning = makeWarning("A generated file will be removed");
    const client = makeArchiveClient(
      [
        {
          requestId: "archive-1",
          workspaceId: WORKSPACE_ID,
          archivedAt: "2026-12-29T00:00:00.000Z",
          error: null,
        },
      ],
      [warning],
    );
    confirmState.answer = false;
    const mountedHook = mountArchiveHook(client.client);
    mounted.push(mountedHook);

    await act(async () => {
      mountedHook.probe.archive?.();
      await Promise.resolve();
    });

    expect(confirmState.input?.message).toContain("A generated file will be removed");
    expect(client.archiveWorkspace).not.toHaveBeenCalled();
    expect(mountedHook.isListed()).toBe(true);
    expect(mountedHook.probe.onArchiveStarted).not.toHaveBeenCalled();
  });

  it("shows a visible error, restores the row, and succeeds on a later retry", async () => {
    const client = makeArchiveClient([
      {
        requestId: "archive-1",
        workspaceId: WORKSPACE_ID,
        archivedAt: null,
        error: "archive RPC failed",
      },
      {
        requestId: "archive-2",
        workspaceId: WORKSPACE_ID,
        archivedAt: "2026-12-29T00:00:00.000Z",
        error: null,
      },
    ]);
    const mountedHook = mountArchiveHook(client.client);
    mounted.push(mountedHook);

    await act(async () => {
      mountedHook.probe.archive?.();
      await Promise.resolve();
    });

    expect(client.archiveWorkspace).toHaveBeenCalledTimes(1);
    expect(mountedHook.isListed()).toBe(true);
    expect(mountedHook.probe.onSetHiding).toHaveBeenNthCalledWith(1, true);
    expect(mountedHook.probe.onSetHiding).toHaveBeenLastCalledWith(false);
    expect(toastState.error).toHaveBeenCalledWith("archive RPC failed");

    await act(async () => {
      mountedHook.probe.archive?.();
      await Promise.resolve();
    });

    expect(client.archiveWorkspace).toHaveBeenCalledTimes(2);
    expect(mountedHook.probe.onArchiveStarted).toHaveBeenCalledTimes(2);
    expect(mountedHook.isListed()).toBe(false);
  });

  it("reconfirms a changed host warning and retries with force after the first attempt is blocked", async () => {
    const warning = makeWarning("The worktree changed while it was being archived");
    const client = makeArchiveClient([
      {
        requestId: "archive-1",
        workspaceId: WORKSPACE_ID,
        archivedAt: null,
        error: "changed",
        warnings: [warning],
      },
      {
        requestId: "archive-2",
        workspaceId: WORKSPACE_ID,
        archivedAt: "2026-12-29T00:00:00.000Z",
        error: null,
      },
    ]);
    confirmState.answer = true;
    const mountedHook = mountArchiveHook(client.client);
    mounted.push(mountedHook);

    await act(async () => {
      mountedHook.probe.archive?.();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(confirmState.input?.message).toContain(
      "The worktree changed while it was being archived",
    );
    expect(client.archiveWorkspace.mock.calls).toEqual([
      [WORKSPACE_ID],
      [WORKSPACE_ID, undefined, { force: true }],
    ]);
    expect(mountedHook.isListed()).toBe(false);
  });

  it("reports partial success when the host archives the workspace but leaves its directory behind", async () => {
    const client = makeArchiveClient([
      {
        requestId: "archive-1",
        workspaceId: WORKSPACE_ID,
        archivedAt: "2026-12-29T00:00:00.000Z",
        error: null,
        directoryLeftBehind: { path: WORKSPACE_DIRECTORY, reason: "directory-not-empty" },
      },
    ]);
    const mountedHook = mountArchiveHook(client.client);
    mounted.push(mountedHook);

    await act(async () => {
      mountedHook.probe.archive?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(client.archiveWorkspace).toHaveBeenCalledWith(WORKSPACE_ID);
    expect(mountedHook.isListed()).toBe(false);
    await vi.waitFor(() =>
      expect(toastState.show).toHaveBeenCalledWith(
        expect.stringContaining(
          `Workspace archived. Its folder is still on disk: ${WORKSPACE_DIRECTORY}`,
        ),
        expect.objectContaining({ variant: "warning" }),
      ),
    );
  });
});
