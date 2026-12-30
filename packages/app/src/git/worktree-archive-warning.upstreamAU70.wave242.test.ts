import { describe, expect, test } from "vitest";
import type { CheckoutStatusPayload } from "@/git/checkout-status-cache";

import {
  buildWorktreeArchiveConfirmationMessage,
  buildWorktreeArchiveRiskReasons,
  createWorktreeArchiveWarningLabels,
  readWorktreeArchiveRisk,
  toWorktreeArchiveRisk,
} from "./worktree-archive-warning";

const labels = createWorktreeArchiveWarningLabels(
  (key, options) => `${key}:${JSON.stringify(options ?? {})}`,
);

describe("worktree archive warning upstream AU Wave242", () => {
  test("maps missing dirty state to diff-stat risk and ignores zero values", () => {
    expect(
      buildWorktreeArchiveRiskReasons(
        {
          isDirty: null,
          aheadOfOrigin: 0,
          diffStat: { additions: 2, deletions: 0 },
        },
        labels,
      ),
    ).toEqual([
      'workspace.git.actions.archiveWarning.uncommittedChangesWithDiff:{"diffStat":"workspace.git.actions.archiveWarning.addedLines:{\\"count\\":2}"}',
    ]);
    expect(
      buildWorktreeArchiveRiskReasons({ isDirty: false, aheadOfOrigin: 0, diffStat: null }, labels),
    ).toEqual([]);
  });

  test("combines custom warning labels in stable risk order", () => {
    const custom = {
      ...labels,
      uncommittedChanges: "dirty",
      uncommittedChangesWithDiff: (diff: string) => `dirty:${diff}`,
      addedLine: (count: number) => `+${count}`,
      deletedLine: (count: number) => `-${count}`,
      unpushedCommit: (count: number) => `ahead:${count}`,
      runningAgents: (count: number) => `running:${count}`,
    };
    expect(
      buildWorktreeArchiveConfirmationMessage(
        {
          workspaceName: "feature",
          isDirty: true,
          aheadOfOrigin: 2,
          diffStat: { additions: 1, deletions: 1 },
          runningAgentCount: 1,
        },
        custom,
      ),
    ).toBe("dirty:+1, -1\nahead:2\nrunning:1");
  });

  test("converts archive fields into risk without changing null semantics", () => {
    expect(
      toWorktreeArchiveRisk({
        archiveHasUncommittedChanges: null,
        archiveUnpushedCommitCount: null,
        diffStat: null,
      }),
    ).toEqual({
      isDirty: null,
      aheadOfOrigin: null,
      diffStat: null,
    });
  });

  test("reads a clean non-Git checkout and propagates host errors", async () => {
    const clean: CheckoutStatusPayload = {
      cwd: "/memory/worktree",
      requestId: "archive-warning-242",
      isGit: false,
      isPaseoOwnedWorktree: false,
      repoRoot: null,
      currentBranch: null,
      isDirty: null,
      baseRef: null,
      aheadBehind: null,
      aheadOfOrigin: null,
      behindOfOrigin: null,
      hasRemote: false,
      remoteUrl: null,
      error: null,
    };
    await expect(
      readWorktreeArchiveRisk({ getCheckoutStatus: async () => clean }, "/memory/worktree"),
    ).resolves.toEqual({
      isDirty: false,
      aheadOfOrigin: null,
    });
    const failed: CheckoutStatusPayload = {
      ...clean,
      error: { code: "UNKNOWN", message: "host failed" },
    };
    await expect(
      readWorktreeArchiveRisk({ getCheckoutStatus: async () => failed }, "/memory/worktree"),
    ).rejects.toThrow("host failed");
  });
});
