import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createTempDirSync, removeTempDirSync } from "../../../test-utils/temp-dir.js";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { createGitHubService } from "../../../services/github-service.js";
import type { SessionOutboundMessage } from "../../messages.js";
import type { CheckoutDiffSubscriber } from "./checkout-session.js";
import { CheckoutSession, type CheckoutSessionHost } from "./checkout-session.js";
import type { GitMutationService } from "../git-mutation/git-mutation-service.js";
import type { GitMetadataGenerator } from "./git-metadata-generator.js";
import { WorkspaceGitServiceImpl } from "../../workspace-git-service.js";

const temporaryDirectories: string[] = [];

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function createRepository(): string {
  const root = createTempDirSync("paseo-checkout-lane-b70c-", { cleanup: "manual" });
  temporaryDirectories.push(root);
  git(root, ["init", "--initial-branch=main"]);
  writeFileSync(path.join(root, "base.txt"), "base\n");
  git(root, ["add", "base.txt"]);
  git(root, [
    "-c",
    "user.name=Checkout Lane",
    "-c",
    "user.email=checkout-lane@example.invalid",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-m",
    "base",
  ]);
  git(root, ["switch", "-c", "feature"]);
  writeFileSync(path.join(root, "feature.txt"), "feature\n");
  git(root, ["add", "feature.txt"]);
  git(root, [
    "-c",
    "user.name=Checkout Lane",
    "-c",
    "user.email=checkout-lane@example.invalid",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-m",
    "feature",
  ]);
  return root;
}

function createCheckoutSession(workspaceGitService: WorkspaceGitServiceImpl, paseoHome: string) {
  const emitted: SessionOutboundMessage[] = [];
  const mutations: Array<{ cwd: string; reason: string }> = [];
  const refreshed: string[] = [];
  const host: CheckoutSessionHost = {
    emit: (message) => emitted.push(message),
    emitWorkspaceUpdateForCwd: async () => {},
    handleWorkspaceGitBranchSnapshot: () => {},
    renameCurrentBranch: async (_cwd, branch) => ({
      previousBranch: "feature",
      currentBranch: branch,
    }),
    isWorkspaceObserved: () => true,
    noteWorkspaceDemand: async () => {},
    retainWorkspaceDemand: () => () => {},
  };
  const gitMutation: Pick<GitMutationService, "checkoutExistingBranch" | "notifyGitMutation"> = {
    checkoutExistingBranch: async () => ({ source: "local" }),
    notifyGitMutation: async (cwd, reason) => {
      mutations.push({ cwd, reason });
    },
  };
  const diff: CheckoutDiffSubscriber = {
    readCommitFile: async () => ({
      path: "feature.txt",
      isNew: true,
      isDeleted: false,
      additions: 1,
      deletions: 0,
      hunks: [],
    }),
    read: async ({ cwd }) => ({ cwd, files: [], error: null }),
    subscribe: async ({ cwd }) => ({
      initial: { cwd, files: [], error: null },
      unsubscribe: () => {},
    }),
    scheduleRefreshForCwd: async (cwd) => {
      refreshed.push(cwd);
    },
  };
  const metadata: GitMetadataGenerator = {
    generateCommitMessage: async () => "",
    generatePullRequestText: async () => ({ title: "", body: "" }),
  };
  const checkout = new CheckoutSession({
    host,
    gitMutation,
    workspaceGitService,
    github: createGitHubService(),
    checkoutDiffManager: diff,
    gitMetadataGenerator: metadata,
    paseoHome,
    worktreesRoot: undefined,
    logger: pino({ level: "silent" }),
  });
  return { checkout, emitted, mutations, refreshed };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    removeTempDirSync(directory);
  }
});

describe("CheckoutSession lane B70c", () => {
  test("serves real status, commit history, file diff, and branch validation", async () => {
    const repository = createRepository();
    const service = new WorkspaceGitServiceImpl({
      logger: pino({ level: "silent" }),
      paseoHome: path.join(repository, ".paseo-home"),
    });
    const { checkout, emitted } = createCheckoutSession(
      service,
      path.join(repository, ".paseo-home"),
    );
    const featureSha = git(repository, ["rev-parse", "HEAD"]).trim();

    try {
      await checkout.handleStatusRequest({
        type: "checkout_status_request",
        cwd: repository,
        requestId: "status-1",
      });
      await checkout.handleCommitsListRequest({
        type: "checkout.commits.list.request",
        cwd: repository,
        requestId: "commits-1",
      });
      await checkout.handleCommitFileDiffRequest(
        {
          type: "checkout.commits.file_diff.request",
          cwd: repository,
          sha: featureSha,
          path: "feature.txt",
          requestId: "file-diff-1",
        },
        new AbortController().signal,
      );
      await checkout.handleValidateBranchRequest({
        type: "validate_branch_request",
        cwd: repository,
        branchName: "feature",
        requestId: "branch-1",
      });

      expect(emitted).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "checkout_status_response",
            payload: expect.objectContaining({
              cwd: repository,
              isGit: true,
              currentBranch: "feature",
              requestId: "status-1",
            }),
          }),
          expect.objectContaining({
            type: "checkout.commits.list.response",
            payload: expect.objectContaining({
              cwd: repository,
              baseRef: "main",
              error: null,
              requestId: "commits-1",
            }),
          }),
          expect.objectContaining({
            type: "checkout.commits.file_diff.response",
            payload: expect.objectContaining({
              cwd: repository,
              sha: featureSha,
              path: "feature.txt",
              file: expect.objectContaining({ path: "feature.txt" }),
              error: null,
              requestId: "file-diff-1",
            }),
          }),
          {
            type: "validate_branch_response",
            payload: {
              exists: true,
              resolvedRef: "feature",
              isRemote: false,
              error: null,
              requestId: "branch-1",
            },
          },
        ]),
      );
    } finally {
      await service.dispose();
    }
  });

  test("commits through checkout, refreshes diffs, and maps unsafe file paths to errors", async () => {
    const repository = createRepository();
    const service = new WorkspaceGitServiceImpl({
      logger: pino({ level: "silent" }),
      paseoHome: path.join(repository, ".paseo-home"),
    });
    const { checkout, emitted, mutations, refreshed } = createCheckoutSession(
      service,
      path.join(repository, ".paseo-home"),
    );
    writeFileSync(path.join(repository, "feature.txt"), "feature changed\n");

    try {
      await checkout.handleCheckoutCommitRequest({
        type: "checkout_commit_request",
        cwd: repository,
        message: "  save feature  ",
        addAll: true,
        requestId: "commit-1",
      });
      await checkout.handleCommitFileDiffRequest(
        {
          type: "checkout.commits.file_diff.request",
          cwd: repository,
          sha: "HEAD",
          path: "../outside.txt",
          requestId: "file-diff-error",
        },
        new AbortController().signal,
      );

      expect(git(repository, ["log", "-1", "--format=%s"]).trim()).toBe("save feature");
      expect(mutations).toEqual([{ cwd: repository, reason: "commit-changes" }]);
      expect(refreshed).toEqual([repository]);
      expect(emitted).toEqual(
        expect.arrayContaining([
          {
            type: "checkout_commit_response",
            payload: { cwd: repository, success: true, error: null, requestId: "commit-1" },
          },
          expect.objectContaining({
            type: "checkout.commits.file_diff.response",
            payload: expect.objectContaining({
              cwd: repository,
              path: "../outside.txt",
              file: null,
              error: { code: "UNKNOWN", message: "Invalid path: ../outside.txt" },
              requestId: "file-diff-error",
            }),
          }),
        ]),
      );
    } finally {
      await service.dispose();
    }
  });
});
