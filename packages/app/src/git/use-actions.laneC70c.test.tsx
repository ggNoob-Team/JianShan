/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import type { CheckoutStatusPayload } from "@/git/use-status-query";
import type { CheckoutPrStatusPayload } from "@/git/use-pr-status-query";
import type { CheckoutGitActionStatus } from "@/git/actions-store";
import { useGitActionRunner, useGitActions } from "./use-actions";

const serverId = "server-1";
const cwd = "/repo/worktree";

const toastState = vi.hoisted(() => ({
  show: vi.fn(),
  error: vi.fn(),
}));
const queryState = vi.hoisted(() => ({
  status: null as CheckoutStatusPayload | null,
  prStatus: null as CheckoutPrStatusPayload["status"] | null,
}));
const sessionState = vi.hoisted(() => ({
  sessions: {
    ["server-1"]: {
      serverInfo: {
        features: {
          checkoutForgeSetAutoMerge: true,
          checkoutRefresh: true,
        },
      },
      workspaces: new Map(),
    },
  },
}));
const actionState = vi.hoisted(() => ({
  statuses: new Map<string, CheckoutGitActionStatus>(),
  commit: vi.fn<() => Promise<void>>(),
  pull: vi.fn<() => Promise<void>>(),
  push: vi.fn<() => Promise<void>>(),
  pullAndPush: vi.fn<() => Promise<void>>(),
  createPr: vi.fn<() => Promise<void>>(),
  mergePr: vi.fn<() => Promise<void>>(),
  enablePrAutoMerge: vi.fn<() => Promise<void>>(),
  disablePrAutoMerge: vi.fn<() => Promise<void>>(),
  mergeBranch: vi.fn<() => Promise<void>>(),
  mergeFromBase: vi.fn<() => Promise<void>>(),
  refresh: vi.fn<() => Promise<void>>(),
  getStatus: vi.fn(() => "idle" as CheckoutGitActionStatus),
}));

vi.mock("@/contexts/toast-context", () => ({ useToast: () => toastState }));
vi.mock("@/git/use-status-query", () => ({
  useCheckoutStatusQuery: () => ({ status: queryState.status, isLoading: false }),
}));
vi.mock("@/git/use-pr-status-query", () => ({
  useCheckoutPrStatusQuery: () => ({
    status: queryState.prStatus,
    githubFeaturesEnabled: true,
    forge: "github",
  }),
}));
vi.mock("@/git/actions-store", () => ({
  useCheckoutGitActionsStore: <T,>(selector: (state: typeof actionState) => T): T =>
    selector(actionState),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: <T,>(selector: (state: typeof sessionState) => T): T => selector(sessionState),
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useActiveWorkspaceSelection: () => null,
}));
vi.mock("@/workspace/use-workspace-archive", () => ({
  useWorkspaceArchive: () => ({ archive: vi.fn() }),
}));
vi.mock("@/git/forge-icon", () => ({
  ForgeBrandIcon: () => null,
  getForgeBrandColorMapping: () => null,
}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn() }));
vi.mock("@/utils/sidebar-workspace-archive-redirect", () => ({
  redirectIfArchivingActiveWorkspace: vi.fn(),
}));
vi.mock("@/storage/validated-storage", () => ({
  readValidatedString: vi.fn(async () => null),
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { setItem: vi.fn(async () => undefined) },
}));

void testI18n;

beforeEach(() => {
  queryState.status = null;
  queryState.prStatus = null;
  actionState.statuses.clear();
  actionState.getStatus.mockReset();
  actionState.getStatus.mockReturnValue("idle");
  for (const action of [
    actionState.commit,
    actionState.pull,
    actionState.push,
    actionState.pullAndPush,
    actionState.createPr,
    actionState.mergePr,
    actionState.enablePrAutoMerge,
    actionState.disablePrAutoMerge,
    actionState.mergeBranch,
    actionState.mergeFromBase,
    actionState.refresh,
  ]) {
    action.mockReset();
    action.mockResolvedValue(undefined);
  }
  toastState.show.mockReset();
  toastState.error.mockReset();
  vi.stubGlobal("React", React);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function gitStatus(): CheckoutStatusPayload {
  return {
    cwd,
    error: null,
    requestId: "status-1",
    isGit: true,
    isPaseoOwnedWorktree: false,
    repoRoot: "/repo",
    mainRepoRoot: "/repo",
    currentBranch: "feature",
    isDirty: true,
    baseRef: "origin/main",
    aheadBehind: { ahead: 0, behind: 0 },
    aheadOfOrigin: 0,
    behindOfOrigin: 0,
    hasRemote: true,
    remoteUrl: "https://github.com/acme/repo.git",
  };
}

function hookResult() {
  return renderHook(() =>
    useGitActions({
      serverId,
      workspaceId: "workspace-1",
      cwd,
      icons: {
        commit: <span />,
        pull: <span />,
        push: <span />,
        pullAndPush: <span />,
        merge: <span />,
        mergeFromBase: <span />,
        archive: <span />,
      },
    }),
  );
}

describe("git action runner and action handlers", () => {
  it("ignores disabled actions, surfaces unavailable actions, and runs usable actions", () => {
    const handler = vi.fn();
    const { result } = renderHook(() => useGitActionRunner());

    act(() =>
      result.current({
        id: "commit",
        label: "Commit",
        pendingLabel: "Committing",
        successLabel: "Committed",
        disabled: true,
        status: "idle",
        startsGroup: false,
        handler,
      }),
    );
    expect(handler).not.toHaveBeenCalled();

    act(() =>
      result.current({
        id: "pull",
        label: "Pull",
        pendingLabel: "Pulling",
        successLabel: "Pulled",
        disabled: false,
        status: "idle",
        startsGroup: false,
        unavailableMessage: "Sign in to pull",
        handler,
      }),
    );
    expect(toastState.show).toHaveBeenCalledWith(
      "Sign in to pull",
      expect.objectContaining({ durationMs: 3200 }),
    );
    expect(handler).not.toHaveBeenCalled();

    act(() =>
      result.current({
        id: "push",
        label: "Push",
        pendingLabel: "Pushing",
        successLabel: "Pushed",
        disabled: false,
        status: "idle",
        startsGroup: false,
        handler,
      }),
    );
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("reports a successful commit through the returned action handler", async () => {
    queryState.status = gitStatus();
    actionState.commit.mockResolvedValue(undefined);
    const { result } = hookResult();
    const commit = [
      result.current.gitActions.primary,
      ...result.current.gitActions.secondary,
      ...result.current.gitActions.menu,
    ].find((action) => action?.id === "commit");
    if (!commit) throw new Error("Expected a commit action");

    await act(async () => {
      commit.handler();
      await Promise.resolve();
    });

    expect(actionState.commit).toHaveBeenCalledWith({ serverId, cwd });
    expect(toastState.show).toHaveBeenCalledWith(
      "Committed",
      expect.objectContaining({ variant: "success" }),
    );
    expect(toastState.error).not.toHaveBeenCalled();
  });

  it("keeps a failed commit actionable by reporting the provider error", async () => {
    queryState.status = gitStatus();
    actionState.commit.mockRejectedValue(new Error("hook rejected the commit"));
    const { result } = hookResult();
    const commit = [
      result.current.gitActions.primary,
      ...result.current.gitActions.secondary,
      ...result.current.gitActions.menu,
    ].find((action) => action?.id === "commit");
    if (!commit) throw new Error("Expected a commit action");

    await act(async () => {
      commit.handler();
      await Promise.resolve();
    });

    expect(toastState.error).toHaveBeenCalledWith("hook rejected the commit");
    expect(toastState.show).not.toHaveBeenCalledWith(
      "Committed",
      expect.objectContaining({ variant: "success" }),
    );
  });
});
