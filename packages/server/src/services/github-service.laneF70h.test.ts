import { describe, expect, it } from "vitest";
import {
  assertPullRequestAutoMergeDisableReady,
  assertPullRequestAutoMergeEnableReady,
  createGitHubService,
  type GitHubCommandResult,
  type GitHubCommandRunner,
} from "./github-service.js";
import type { CurrentPullRequestStatus, PullRequestCommandStatus } from "./forge-service.js";

function json(value: unknown): GitHubCommandResult {
  return { stdout: JSON.stringify(value), stderr: "" };
}

function status(forgeSpecific: Record<string, unknown>): PullRequestCommandStatus {
  return { forgeSpecific: { forge: "github", ...forgeSpecific } };
}

describe("GitHub service lane F70h", () => {
  it("creates, enables, disables, and merges PR operations through injected CLI responses", async () => {
    const calls: string[][] = [];
    const runner: GitHubCommandRunner = async (args) => {
      calls.push(args);
      if (args[0] === "repo" && args[1] === "view") {
        return json({ owner: { login: "acme" }, name: "repo", parent: null });
      }
      if (args[0] === "api" && args[1] === "-X") {
        return json({ html_url: "https://github.example.test/acme/repo/pull/12", number: 12 });
      }
      return { stdout: "", stderr: "" };
    };
    const service = createGitHubService({
      runner,
      resolveGhPath: async () => "/usr/bin/gh",
      resolveRepoHost: async () => "github.example.test",
    });

    await expect(
      service.createPullRequest({
        cwd: "/repo",
        title: "Ship",
        head: "feature",
        base: "main",
        body: "details",
      }),
    ).resolves.toEqual({ url: "https://github.example.test/acme/repo/pull/12", number: 12 });
    await expect(
      service.enablePullRequestAutoMerge({
        cwd: "/repo",
        prNumber: 12,
        mergeMethod: "squash",
        status: status({
          mergeStateStatus: "BLOCKED",
          viewerCanEnableAutoMerge: true,
          repository: {
            autoMergeAllowed: true,
            mergeCommitAllowed: true,
            squashMergeAllowed: true,
            rebaseMergeAllowed: true,
            viewerDefaultMergeMethod: "SQUASH",
          },
          autoMergeRequest: null,
          isMergeQueueEnabled: false,
          isInMergeQueue: false,
        }),
      }),
    ).resolves.toEqual({ success: true });
    await expect(
      service.disablePullRequestAutoMerge({
        cwd: "/repo",
        prNumber: 12,
        status: status({
          autoMergeRequest: {
            enabledAt: "2026-12-28T00:00:00Z",
            mergeMethod: "SQUASH",
            enabledBy: "reviewer",
          },
          viewerCanDisableAutoMerge: true,
          isMergeQueueEnabled: false,
          isInMergeQueue: false,
        }),
      }),
    ).resolves.toEqual({ success: true });
    await expect(
      service.mergePullRequest({
        cwd: "/repo",
        prNumber: 12,
        mergeMethod: "rebase",
        status: status({
          mergeStateStatus: "CLEAN",
          autoMergeRequest: null,
          isMergeQueueEnabled: false,
          isInMergeQueue: false,
          repository: {
            autoMergeAllowed: true,
            mergeCommitAllowed: true,
            squashMergeAllowed: true,
            rebaseMergeAllowed: true,
            viewerDefaultMergeMethod: "SQUASH",
          },
        }),
      }),
    ).resolves.toEqual({ success: true });
    expect(calls).toEqual([
      ["repo", "view", "--json", "owner,name,parent,defaultBranchRef"],
      [
        "api",
        "-X",
        "POST",
        "repos/acme/repo/pulls",
        "-f",
        "title=Ship",
        "-f",
        "head=feature",
        "-f",
        "base=main",
        "-f",
        "body=details",
      ],
      ["pr", "merge", "12", "--auto", "--squash"],
      ["pr", "merge", "12", "--disable-auto"],
      ["pr", "merge", "12", "--rebase"],
    ]);
  });

  it("maps missing CLI search failures to an unavailable result and preserves direct guard errors", async () => {
    const service = createGitHubService({
      runner: async () => ({ stdout: "", stderr: "" }),
      resolveGhPath: async () => null,
      resolveRepoHost: async () => null,
    });
    await expect(
      service.searchIssuesAndPrs({
        cwd: "/repo",
        query: "bug",
        kinds: ["issue", "change_request"],
      }),
    ).resolves.toMatchObject({
      items: [],
      featuresEnabled: false,
      authState: "cli_missing",
    });

    expect(() =>
      assertPullRequestAutoMergeEnableReady({ mergeMethod: "merge", status: null }),
    ).toThrow("GitHub auto-merge facts are unavailable");
    expect(() =>
      assertPullRequestAutoMergeDisableReady({ status: status({ autoMergeRequest: null }) }),
    ).toThrow("Auto-merge is not enabled");
  });

  it("keeps a successful status cache entry across transient polling reads and exposes pending cadence", async () => {
    let reads = 0;
    const currentStatus: CurrentPullRequestStatus = {
      number: 12,
      repoOwner: "acme",
      repoName: "repo",
      url: "https://github.example.test/acme/repo/pull/12",
      title: "Ship",
      state: "open",
      baseRefName: "main",
      headRefName: "feature",
      isMerged: false,
      mergeable: "MERGEABLE",
      checks: [],
      checksStatus: "pending",
      reviewDecision: null,
    };
    const service = createGitHubService({
      runner: async (args) => {
        reads += 1;
        if (args[0] === "pr")
          return json({
            number: 12,
            url: currentStatus.url,
            title: currentStatus.title,
            state: "OPEN",
            baseRefName: "main",
            headRefName: "feature",
            labels: [],
            body: null,
            updatedAt: "2026-12-28T00:00:00Z",
            statusCheckRollup: [],
          });
        if (args[0] === "api")
          return json({
            data: {
              repository: {
                autoMergeAllowed: true,
                mergeCommitAllowed: true,
                squashMergeAllowed: true,
                rebaseMergeAllowed: true,
                viewerDefaultMergeMethod: "SQUASH",
                pullRequest: {
                  mergeStateStatus: "CLEAN",
                  autoMergeRequest: null,
                  viewerCanEnableAutoMerge: false,
                  viewerCanDisableAutoMerge: false,
                  viewerCanMergeAsAdmin: false,
                  viewerCanUpdateBranch: false,
                  isMergeQueueEnabled: false,
                  isInMergeQueue: false,
                },
              },
            },
          });
        throw new Error(`unexpected call ${args.join(" ")}`);
      },
      resolveGhPath: async () => "/usr/bin/gh",
      ttlMs: 60_000,
    });
    await service.getCurrentPullRequestStatus({ cwd: "/repo", headRef: "feature" });
    await service.getCurrentPullRequestStatus({ cwd: "/repo", headRef: "feature" });
    expect(reads).toBe(2);
    expect(currentStatus.checksStatus).toBe("pending");
  });
});
