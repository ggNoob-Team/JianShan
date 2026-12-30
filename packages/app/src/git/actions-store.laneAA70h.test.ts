import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";

const runtime = vi.hoisted(() => {
  const sessions: Record<
    string,
    {
      client: object;
      serverInfo?: { features?: Record<string, boolean> };
    }
  > = {};
  const queryClient = {};
  const invalidateCheckoutGitQueriesForClient = vi.fn(async () => undefined);
  return { sessions, queryClient, invalidateCheckoutGitQueriesForClient };
});

vi.mock("@/stores/session-store", () => ({
  useSessionStore: {
    getState: () => ({ sessions: runtime.sessions }),
  },
}));
vi.mock("@/data/query-client", () => ({ queryClient: runtime.queryClient }));
vi.mock("@/git/query-keys", () => ({
  invalidateCheckoutGitQueriesForClient: runtime.invalidateCheckoutGitQueriesForClient,
}));
vi.mock("@/i18n/i18next", () => ({
  i18n: { t: (key: string) => key },
}));

import {
  __resetCheckoutGitActionsStoreForTests,
  useCheckoutGitActionsStore,
} from "@/git/actions-store";

type CheckoutClientMethods = Pick<
  DaemonClient,
  | "checkoutCommit"
  | "checkoutRefresh"
  | "checkoutDiscardChanges"
  | "checkoutMerge"
  | "checkoutMergeFromBase"
  | "checkoutPrCreate"
  | "checkoutPrMerge"
>;
type OfflineClient = Partial<CheckoutClientMethods>;

function installClient(serverId: string, client: OfflineClient): void {
  runtime.sessions[serverId] = { client };
}

function status(
  serverId: string,
  cwd: string,
  actionId:
    | "commit"
    | "refresh"
    | "discard-changes"
    | "merge-branch"
    | "merge-from-base"
    | "create-pr"
    | "merge-pr-rebase",
) {
  return useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId });
}

describe("checkout git actions store lane AA", () => {
  const serverId = "offline-host";
  const cwd = "/offline/project";

  beforeEach(() => {
    vi.useFakeTimers();
    runtime.invalidateCheckoutGitQueriesForClient.mockReset();
    for (const key of Object.keys(runtime.sessions)) {
      delete runtime.sessions[key];
    }
    __resetCheckoutGitActionsStoreForTests();
  });

  afterEach(() => {
    __resetCheckoutGitActionsStoreForTests();
    for (const key of Object.keys(runtime.sessions)) {
      delete runtime.sessions[key];
    }
    vi.useRealTimers();
  });

  it("rejects without a selected daemon client and leaves the action idle", async () => {
    await expect(useCheckoutGitActionsStore.getState().commit({ serverId, cwd })).rejects.toThrow(
      "common.errors.daemonClientUnavailable",
    );

    expect(status(serverId, cwd, "commit")).toBe("idle");
    expect(runtime.invalidateCheckoutGitQueriesForClient).not.toHaveBeenCalled();
  });

  it("keeps pending and success state isolated by checkout selection", async () => {
    let releaseFirst!: () => void;
    const firstCommit = new Promise<{
      cwd: string;
      success: boolean;
      error: null;
      requestId: string;
    }>((resolve) => {
      releaseFirst = () => resolve({ cwd, success: true, error: null, requestId: "commit-1" });
    });
    const checkoutCommit = vi.fn(async (selectedCwd: string, input: { addAll?: boolean }) => {
      expect(input).toEqual({ addAll: true });
      return selectedCwd === cwd
        ? firstCommit
        : { cwd: selectedCwd, success: true, error: null, requestId: "commit-2" };
    });
    installClient(serverId, { checkoutCommit });

    const first = useCheckoutGitActionsStore.getState().commit({ serverId, cwd });
    const secondCwd = "/offline/other-project";
    const second = useCheckoutGitActionsStore.getState().commit({ serverId, cwd: secondCwd });
    await second;

    expect(status(serverId, cwd, "commit")).toBe("pending");
    expect(status(serverId, secondCwd, "commit")).toBe("success");
    expect(checkoutCommit).toHaveBeenCalledTimes(2);

    releaseFirst();
    await first;
    expect(status(serverId, cwd, "commit")).toBe("success");
    expect(runtime.invalidateCheckoutGitQueriesForClient).toHaveBeenCalledTimes(2);
    expect(runtime.invalidateCheckoutGitQueriesForClient).toHaveBeenNthCalledWith(
      1,
      runtime.queryClient,
      { serverId, cwd: secondCwd },
    );
    expect(runtime.invalidateCheckoutGitQueriesForClient).toHaveBeenNthCalledWith(
      2,
      runtime.queryClient,
      { serverId, cwd },
    );

    vi.advanceTimersByTime(1000);
    expect(status(serverId, cwd, "commit")).toBe("idle");
    expect(status(serverId, secondCwd, "commit")).toBe("idle");
  });

  it("returns to idle on refresh failure and retries the same selection successfully", async () => {
    const checkoutRefresh = vi
      .fn<CheckoutClientMethods["checkoutRefresh"]>()
      .mockResolvedValueOnce({
        cwd,
        success: false,
        error: { code: "UNKNOWN", message: "offline repository" },
        requestId: "refresh-1",
      })
      .mockResolvedValueOnce({ cwd, success: true, error: null, requestId: "refresh-2" });
    installClient(serverId, { checkoutRefresh });

    await expect(useCheckoutGitActionsStore.getState().refresh({ serverId, cwd })).rejects.toThrow(
      "offline repository",
    );
    expect(status(serverId, cwd, "refresh")).toBe("idle");

    await useCheckoutGitActionsStore.getState().refresh({ serverId, cwd });
    expect(checkoutRefresh).toHaveBeenCalledTimes(2);
    expect(checkoutRefresh).toHaveBeenNthCalledWith(1, cwd);
    expect(checkoutRefresh).toHaveBeenNthCalledWith(2, cwd);
    expect(status(serverId, cwd, "refresh")).toBe("success");
    expect(runtime.invalidateCheckoutGitQueriesForClient).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1000);
    expect(status(serverId, cwd, "refresh")).toBe("idle");
  });

  it("passes the selected paths, clears failure state, and retries discard successfully", async () => {
    const selectedPaths = ["src/renamed.ts", "src/original.ts"];
    const checkoutDiscardChanges = vi
      .fn<CheckoutClientMethods["checkoutDiscardChanges"]>()
      .mockResolvedValueOnce({
        cwd,
        success: false,
        error: { code: "UNKNOWN", message: "working tree changed" },
        requestId: "discard-1",
      })
      .mockResolvedValueOnce({ cwd, success: true, error: null, requestId: "discard-2" });
    installClient(serverId, { checkoutDiscardChanges });

    await expect(
      useCheckoutGitActionsStore.getState().discardChanges({ serverId, cwd, paths: selectedPaths }),
    ).rejects.toThrow("working tree changed");
    expect(status(serverId, cwd, "discard-changes")).toBe("idle");

    await useCheckoutGitActionsStore
      .getState()
      .discardChanges({ serverId, cwd, paths: selectedPaths });
    expect(checkoutDiscardChanges).toHaveBeenCalledTimes(2);
    expect(checkoutDiscardChanges).toHaveBeenNthCalledWith(1, cwd, { paths: selectedPaths });
    expect(checkoutDiscardChanges).toHaveBeenNthCalledWith(2, cwd, { paths: selectedPaths });
    expect(status(serverId, cwd, "discard-changes")).toBe("success");

    vi.advanceTimersByTime(1000);
    expect(status(serverId, cwd, "discard-changes")).toBe("idle");
  });

  it("sends merge and pull-request selections through their distinct action transitions", async () => {
    const checkoutMerge = vi.fn<CheckoutClientMethods["checkoutMerge"]>().mockResolvedValue({
      cwd,
      success: true,
      error: null,
      requestId: "merge-1",
    });
    const checkoutMergeFromBase = vi
      .fn<CheckoutClientMethods["checkoutMergeFromBase"]>()
      .mockResolvedValue({ cwd, success: true, error: null, requestId: "merge-base-1" });
    const checkoutPrCreate = vi.fn<CheckoutClientMethods["checkoutPrCreate"]>().mockResolvedValue({
      cwd,
      url: "offline://pr/1",
      number: 1,
      error: null,
      requestId: "pr-create-1",
    });
    const checkoutPrMerge = vi.fn<CheckoutClientMethods["checkoutPrMerge"]>().mockResolvedValue({
      cwd,
      success: true,
      error: null,
      requestId: "pr-merge-1",
    });
    installClient(serverId, {
      checkoutMerge,
      checkoutMergeFromBase,
      checkoutPrCreate,
      checkoutPrMerge,
    });

    await useCheckoutGitActionsStore.getState().mergeBranch({
      serverId,
      cwd,
      baseRef: "main",
    });
    await useCheckoutGitActionsStore.getState().mergeFromBase({
      serverId,
      cwd,
      baseRef: "release/1.2",
    });
    await useCheckoutGitActionsStore.getState().createPr({ serverId, cwd });
    await useCheckoutGitActionsStore.getState().mergePr({
      serverId,
      cwd,
      method: "rebase",
    });

    expect(checkoutMerge).toHaveBeenCalledWith(cwd, {
      baseRef: "main",
      strategy: "merge",
      requireCleanTarget: true,
    });
    expect(checkoutMergeFromBase).toHaveBeenCalledWith(cwd, {
      baseRef: "release/1.2",
      requireCleanTarget: true,
    });
    expect(checkoutPrCreate).toHaveBeenCalledWith(cwd, {});
    expect(checkoutPrMerge).toHaveBeenCalledWith(cwd, { method: "rebase" });
    expect(status(serverId, cwd, "merge-branch")).toBe("success");
    expect(status(serverId, cwd, "merge-from-base")).toBe("success");
    expect(status(serverId, cwd, "create-pr")).toBe("success");
    expect(status(serverId, cwd, "merge-pr-rebase")).toBe("success");

    vi.advanceTimersByTime(1000);
    expect(status(serverId, cwd, "merge-branch")).toBe("idle");
    expect(status(serverId, cwd, "merge-from-base")).toBe("idle");
    expect(status(serverId, cwd, "create-pr")).toBe("idle");
    expect(status(serverId, cwd, "merge-pr-rebase")).toBe("idle");
  });
});
