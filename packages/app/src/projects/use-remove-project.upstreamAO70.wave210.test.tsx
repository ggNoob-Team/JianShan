/** @vitest-environment jsdom */

import React from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectRemoveOutcome, ProjectRemoveReadiness } from "./project-remove";
import { useRemoveProject, type RemoveProjectOutcome } from "./use-remove-project";

const TARGET = { serverId: "synthetic-host", projectId: "synthetic-project" };

const mocks = vi.hoisted(() => ({
  confirmDialog: vi.fn<() => Promise<boolean>>(),
  errorToast: vi.fn<(message: string) => void>(),
  removeProjectFromHosts:
    vi.fn<
      (input: {
        targets: readonly (typeof TARGET)[];
        getClient: (serverId: string) => null;
      }) => Promise<ProjectRemoveOutcome>
    >(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string | number>) => {
      const text: Record<string, string> = {
        "sidebar.project.confirmations.removeTitle": "Remove project",
        "sidebar.project.confirmations.removeConfirm": "Remove",
        "sidebar.project.confirmations.cancel": "Cancel",
        "sidebar.project.confirmations.removeMessage": `Remove ${String(values?.projectName)}?`,
        "sidebar.project.toasts.removeFailed": "Unable to remove project.",
        "sidebar.project.toasts.hostDisconnected": "Host disconnected.",
        "sidebar.project.toasts.updateHostToRemove": "Update the host to remove projects.",
      };
      return text[key] ?? key;
    },
  }),
}));

vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ error: mocks.errorToast }),
}));
vi.mock("@/utils/confirm-dialog", () => ({
  confirmDialog: mocks.confirmDialog,
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ getClient: () => null }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: {
    getState: () => ({ sessions: {} }),
  },
}));
vi.mock("@/projects/project-remove", () => ({
  getCurrentProjectRemoveReadiness: (): ProjectRemoveReadiness => ({
    kind: "ready",
    targets: [TARGET],
  }),
  removeProjectFromHosts: mocks.removeProjectFromHosts,
}));
vi.mock("@/workspace/archive-impact", () => ({
  getCurrentProjectRemoveImpact: () => ({
    workspaceCount: 0,
    activeAgentCount: 0,
    runningAgentCount: 0,
  }),
}));
vi.mock("@/workspace/archive-warnings", () => ({
  describeWorkspaceArchiveWarning: () => "synthetic warning",
  inspectWorkspaceArchiveWarnings: vi.fn(async () => new Map()),
  supportsWorkspaceArchiveWarnings: () => false,
}));

beforeEach(() => {
  mocks.confirmDialog.mockReset();
  mocks.errorToast.mockReset();
  mocks.removeProjectFromHosts.mockReset();
});

afterEach(() => vi.restoreAllMocks());

function useSyntheticRemoveProject(onRemoved = vi.fn()) {
  return useRemoveProject({
    displayName: "Synthetic project",
    hosts: [TARGET],
    onRemoved,
  });
}

async function triggerRemove(result: {
  current: { removeProject: () => Promise<RemoveProjectOutcome> };
}) {
  let outcome!: RemoveProjectOutcome;
  await act(async () => {
    outcome = await result.current.removeProject();
  });
  return outcome;
}

describe("useRemoveProject upstream AO70 Wave210", () => {
  it("cancels on a declined confirmation without touching the synthetic project", async () => {
    mocks.confirmDialog.mockResolvedValue(false);
    const onRemoved = vi.fn();
    const { result } = renderHook(() => useSyntheticRemoveProject(onRemoved));

    expect(await triggerRemove(result)).toBe("canceled");
    expect(mocks.confirmDialog).toHaveBeenCalledTimes(1);
    expect(mocks.removeProjectFromHosts).not.toHaveBeenCalled();
    expect(onRemoved).not.toHaveBeenCalled();
  });

  it("removes after confirmation and reports success while clearing the busy state", async () => {
    mocks.confirmDialog.mockResolvedValue(true);
    mocks.removeProjectFromHosts.mockResolvedValue({
      kind: "removed",
      serverIds: [TARGET.serverId],
    });
    const onRemoved = vi.fn();
    const { result } = renderHook(() => useSyntheticRemoveProject(onRemoved));

    expect(await triggerRemove(result)).toBe("removed");
    const removeCall = mocks.removeProjectFromHosts.mock.calls[0]?.[0];
    expect(removeCall?.targets).toEqual([TARGET]);
    expect(typeof removeCall?.getClient).toBe("function");
    expect(onRemoved).toHaveBeenCalledTimes(1);
    expect(result.current.isRemoving).toBe(false);
  });

  it("surfaces a failed removal through the visible toast and allows a later retry", async () => {
    mocks.confirmDialog.mockResolvedValue(true);
    mocks.removeProjectFromHosts
      .mockResolvedValueOnce({
        kind: "failed",
        serverIds: [TARGET.serverId],
        error: "Synthetic removal failed",
      })
      .mockResolvedValueOnce({ kind: "removed", serverIds: [TARGET.serverId] });
    const onRemoved = vi.fn();
    const { result } = renderHook(() => useSyntheticRemoveProject(onRemoved));

    expect(await triggerRemove(result)).toBe("failed");
    expect(mocks.errorToast).toHaveBeenCalledWith("Synthetic removal failed");
    expect(onRemoved).not.toHaveBeenCalled();
    expect(result.current.isRemoving).toBe(false);

    expect(await triggerRemove(result)).toBe("removed");
    expect(mocks.removeProjectFromHosts).toHaveBeenCalledTimes(2);
    expect(onRemoved).toHaveBeenCalledTimes(1);
  });

  it("asks for force recovery after a blocked removal and cancels safely when recovery is declined", async () => {
    mocks.confirmDialog.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    mocks.removeProjectFromHosts.mockResolvedValueOnce({
      kind: "blocked",
      blockedHosts: [{ serverId: TARGET.serverId, projectId: TARGET.projectId, blocked: [] }],
      removedServerIds: [],
    });
    const onRemoved = vi.fn();
    const { result } = renderHook(() => useSyntheticRemoveProject(onRemoved));

    expect(await triggerRemove(result)).toBe("canceled");
    expect(mocks.confirmDialog).toHaveBeenCalledTimes(2);
    expect(mocks.removeProjectFromHosts).toHaveBeenCalledTimes(1);
    expect(onRemoved).not.toHaveBeenCalled();
    expect(result.current.isRemoving).toBe(false);
  });
});
