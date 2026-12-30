import { describe, expect, it } from "vitest";
import {
  createGitHubService,
  parseStatusCheckRollup,
  type GitHubCommandResult,
  type GitHubCommandRunner,
} from "./github-service.js";

interface RunnerFixture {
  calls: string[][];
  runner: GitHubCommandRunner;
}

function createRunner(responder: (args: string[]) => GitHubCommandResult): RunnerFixture {
  const calls: string[][] = [];
  return {
    calls,
    runner: async (args) => {
      calls.push(args);
      return responder(args);
    },
  };
}

function json(value: unknown): GitHubCommandResult {
  return { stdout: JSON.stringify(value), stderr: "" };
}

const currentPr = {
  number: 42,
  url: "https://github.com/acme/repo/pull/42",
  title: "Improve checkout",
  state: "OPEN",
  isDraft: false,
  baseRefName: "main",
  headRefName: "feature/deep",
  headRefOid: "abc123",
  mergedAt: null,
  body: "body",
  labels: [{ name: "enhancement" }],
  updatedAt: "2026-12-28T00:00:00Z",
  reviewDecision: "APPROVED",
  mergeable: "MERGEABLE",
  statusCheckRollup: [
    {
      __typename: "CheckRun",
      name: "unit tests",
      workflowName: "CI",
      status: "COMPLETED",
      conclusion: "SUCCESS",
      detailsUrl: "https://github.com/acme/repo/actions/runs/42",
      startedAt: "2026-12-28T00:00:00Z",
      completedAt: "2026-12-28T00:01:00Z",
    },
    {
      __typename: "StatusContext",
      context: "review/required",
      state: "PENDING",
      targetUrl: "https://example.test/review",
    },
  ],
};

describe("GitHub service deep coverage", () => {
  it("maps mixed rollup nodes, durations, and unknown states deterministically", () => {
    expect(
      parseStatusCheckRollup(
        [
          {
            __typename: "CheckRun",
            name: "build",
            workflowName: "CI",
            status: "COMPLETED",
            conclusion: "FAILURE",
            detailsUrl: "https://example.test/build",
            startedAt: "2026-12-28T00:00:00Z",
            completedAt: "2026-12-28T00:02:05Z",
          },
          {
            __typename: "StatusContext",
            context: "deploy",
            state: "ERROR",
            targetUrl: "https://example.test/deploy",
          },
          {
            __typename: "StatusContext",
            context: "ignored",
            state: "EXPECTED",
            targetUrl: null,
          },
        ],
        0,
      ),
    ).toEqual([
      {
        name: "build",
        status: "failure",
        url: "https://example.test/build",
        workflow: "CI",
        duration: "2m 5s",
      },
      {
        name: "deploy",
        status: "failure",
        url: "https://example.test/deploy",
      },
      {
        name: "ignored",
        status: "pending",
        url: null,
      },
    ]);
  });

  it("loads list, view, current status, and checkout target through injected gh responses", async () => {
    const runner = createRunner((args) => {
      if (args[0] === "pr" && args[1] === "list") {
        return json([
          {
            number: 42,
            title: "Improve checkout",
            url: currentPr.url,
            state: "OPEN",
            body: "body",
            baseRefName: "main",
            headRefName: "feature/deep",
            labels: [{ name: "enhancement" }],
            updatedAt: "2026-12-28T00:00:00Z",
          },
        ]);
      }
      if (args[0] === "pr" && args[1] === "view") return json(currentPr);
      if (args[0] === "repo" && args[1] === "view")
        return json({ owner: { login: "acme" }, name: "repo", parent: null });
      if (args[0] === "api" && args[1] === "graphql") {
        if (args[3]?.includes("headRepository")) {
          return json({
            data: {
              repository: {
                pullRequest: {
                  number: 42,
                  baseRefName: "main",
                  headRefName: "feature/deep",
                  isCrossRepository: true,
                  headRepositoryOwner: { login: "forker" },
                  headRepository: {
                    sshUrl: "git@github.com:forker/repo.git",
                    url: "https://github.com/forker/repo",
                  },
                },
              },
            },
          });
        }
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
                viewerCanEnableAutoMerge: true,
                viewerCanDisableAutoMerge: false,
                viewerCanMergeAsAdmin: false,
                viewerCanUpdateBranch: true,
                isMergeQueueEnabled: false,
                isInMergeQueue: false,
              },
            },
          },
        });
      }
      throw new Error(`unexpected gh call: ${args.join(" ")}`);
    });
    const service = createGitHubService({
      runner: runner.runner,
      resolveGhPath: async () => "/usr/bin/gh",
      resolveRepoHost: async () => null,
    });

    await expect(
      service.listPullRequests({ cwd: "/repo", query: "checkout", limit: 5 }),
    ).resolves.toEqual([
      expect.objectContaining({ number: 42, labels: ["enhancement"], state: "OPEN" }),
    ]);
    await expect(service.getPullRequest({ cwd: "/repo", number: 42 })).resolves.toMatchObject({
      number: 42,
      state: "OPEN",
      body: "body",
    });
    await expect(
      service.getCurrentPullRequestStatus({ cwd: "/repo", headRef: "feature/deep" }),
    ).resolves.toMatchObject({
      number: 42,
      checksStatus: "pending",
      reviewDecision: "approved",
    });
    await expect(
      service.getPullRequestCheckoutTarget({ cwd: "/repo", number: 42 }),
    ).resolves.toMatchObject({
      isCrossRepository: true,
      headOwnerLogin: "forker",
      headRepositorySshUrl: "git@github.com:forker/repo.git",
    });
    expect(runner.calls.length).toBe(6);
  });

  it("parses repository, issue, and PR search results and routes calls to an enterprise host", async () => {
    const runner = createRunner((args) => {
      if (args[0] === "config") return { stdout: "ssh", stderr: "" };
      if (args[0] === "repo" && args[1] === "list") {
        return json([
          {
            id: "r1",
            name: "repo",
            nameWithOwner: "acme/repo",
            description: null,
            isPrivate: true,
            updatedAt: "2026-12-28T00:00:00Z",
            sshUrl: "git@github.com:acme/repo.git",
            url: "https://github.com/acme/repo",
          },
        ]);
      }
      if (args[0] === "search" && args[1] === "repos")
        return json([
          {
            id: "r2",
            name: "other",
            fullName: "acme/other",
            description: "Other",
            isPrivate: false,
            updatedAt: "2026-12-28T00:00:00Z",
            url: "https://github.com/acme/other",
          },
        ]);
      if (args[0] === "pr" && args[1] === "list") return json([currentPr]);
      if (args[0] === "issue" && args[1] === "list")
        return json([
          {
            number: 7,
            title: "Bug",
            url: "https://github.com/acme/repo/issues/7",
            state: "OPEN",
            body: null,
            labels: [],
            updatedAt: "2026-12-28T00:00:00Z",
          },
        ]);
      if (args[0] === "search" && args[1] === "issues")
        return json([
          {
            number: 8,
            title: "Feature",
            url: "https://github.com/acme/repo/issues/8",
            state: "OPEN",
            body: "body",
            labels: [],
            updatedAt: "2026-12-28T00:00:00Z",
            pullRequest: { url: "https://github.com/acme/repo/pull/8" },
          },
        ]);
      throw new Error(`unexpected gh call: ${args.join(" ")}`);
    });
    const service = createGitHubService({
      runner: runner.runner,
      resolveGhPath: async () => "/usr/bin/gh",
      resolveRepoHost: async () => "github.acme.test",
    });

    await expect(
      service.searchRepositories({ cwd: "/repo", query: "", limit: 1 }),
    ).resolves.toEqual([
      expect.objectContaining({ id: "r1", cloneUrl: "git@github.com:acme/repo.git" }),
    ]);
    await expect(
      service.searchRepositories({ cwd: "/repo", query: "other", limit: 1 }),
    ).resolves.toEqual([expect.objectContaining({ id: "r2", nameWithOwner: "acme/other" })]);
    await expect(service.listIssues({ cwd: "/repo", query: "bug", limit: 1 })).resolves.toEqual([
      expect.objectContaining({ number: 7, state: "OPEN" }),
    ]);
    const result = await service.searchIssuesAndPrs({
      cwd: "/repo",
      query: "checkout",
      kinds: ["github-pr"],
    });
    expect(result.items).toEqual([
      expect.objectContaining({ number: 42, kind: "change_request", title: "Improve checkout" }),
    ]);
    expect(runner.calls.every((args) => args[0] !== "pr" || args[1] !== "view")).toBe(true);
  });

  it("creates and merges a PR with the direct-merge facts contract", async () => {
    const runner = createRunner((args) => {
      if (args[0] === "repo" && args[1] === "view")
        return json({ owner: { login: "acme" }, name: "repo", parent: null });
      if (args[0] === "api" && args[1] === "-X")
        return json({ html_url: "https://github.com/acme/repo/pull/9", number: 9 });
      return { stdout: "", stderr: "" };
    });
    const service = createGitHubService({
      runner: runner.runner,
      resolveGhPath: async () => "/usr/bin/gh",
      resolveRepoHost: async () => null,
    });

    await expect(
      service.createPullRequest({ cwd: "/repo", title: "New", head: "feature", base: "main" }),
    ).resolves.toEqual({ url: "https://github.com/acme/repo/pull/9", number: 9 });
    await expect(
      service.mergePullRequest({
        cwd: "/repo",
        prNumber: 9,
        mergeMethod: "squash",
        status: {
          mergeable: "MERGEABLE",
          forgeSpecific: {
            forge: "github",
            mergeStateStatus: "CLEAN",
            autoMergeRequest: null,
            viewerCanEnableAutoMerge: false,
            viewerCanDisableAutoMerge: false,
            viewerCanMergeAsAdmin: false,
            viewerCanUpdateBranch: false,
            repository: {
              autoMergeAllowed: true,
              mergeCommitAllowed: true,
              squashMergeAllowed: true,
              rebaseMergeAllowed: true,
              viewerDefaultMergeMethod: "SQUASH",
            },
            isMergeQueueEnabled: false,
            isInMergeQueue: false,
          },
        },
      }),
    ).resolves.toEqual({ success: true });
    expect(runner.calls.map((args) => args.slice(0, 3))).toEqual([
      ["repo", "view", "--json"],
      ["api", "-X", "POST"],
      ["pr", "merge", "9"],
    ]);
  });
});
