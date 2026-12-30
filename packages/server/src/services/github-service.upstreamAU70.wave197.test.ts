import { describe, expect, test } from "vitest";

import {
  createGitHubService,
  GitHubCommandError,
  type GitHubCommandResult,
  type GitHubCommandRunner,
} from "./github-service.js";

function json(value: unknown): GitHubCommandResult {
  return { stdout: JSON.stringify(value), stderr: "" };
}

function makeService(
  responder: (args: string[]) => GitHubCommandResult | Promise<GitHubCommandResult>,
  options?: {
    resolveRepoHost?: (cwd: string) => Promise<string | null>;
    resolveRepoSlug?: (cwd: string) => Promise<string | null>;
  },
) {
  const calls: string[][] = [];
  const runner: GitHubCommandRunner = async (args) => {
    calls.push(args);
    return responder(args);
  };
  return {
    calls,
    service: createGitHubService({
      runner,
      resolveGhPath: async () => "/offline/gh",
      resolveRepoHost: options?.resolveRepoHost ?? (async () => null),
      resolveRepoSlug: options?.resolveRepoSlug ?? (async () => "acme/repo"),
    }),
  };
}

const pullRequest = {
  number: 42,
  title: "Improve checkout",
  url: "https://github.com/acme/repo/pull/42",
  state: "OPEN",
  body: "body",
  baseRefName: "main",
  headRefName: "feature/deep",
  labels: [{ name: "enhancement" }],
  updatedAt: "2026-12-30T00:00:00Z",
};

const currentPullRequest = {
  number: 42,
  url: pullRequest.url,
  title: pullRequest.title,
  state: "OPEN",
  isDraft: false,
  baseRefName: "main",
  headRefName: "feature/deep",
  headRefOid: "abc123",
  mergedAt: null,
  body: "body",
  labels: [{ name: "enhancement" }],
  updatedAt: pullRequest.updatedAt,
  reviewDecision: "APPROVED",
  mergeable: "MERGEABLE",
  statusCheckRollup: [
    {
      __typename: "CheckRun",
      name: "unit",
      status: "COMPLETED",
      conclusion: "SUCCESS",
      detailsUrl: "https://github.com/acme/repo/actions/runs/42",
    },
  ],
};

function graphqlTimeline() {
  return json({
    data: {
      repository: {
        pullRequest: {
          number: 42,
          reviews: {
            nodes: [
              {
                id: "review-1",
                state: "APPROVED",
                body: "Looks good",
                bodyHTML: "<p>Looks good</p>",
                url: "https://github.com/acme/repo/pull/42#review-1",
                submittedAt: "2026-12-30T00:01:00Z",
                author: { login: "reviewer", url: "https://github.com/reviewer", avatarUrl: null },
              },
            ],
            pageInfo: { hasNextPage: false },
          },
          comments: {
            nodes: [
              {
                id: "comment-1",
                body: "Please update docs",
                bodyHTML: "<p>Please update docs</p>",
                url: "https://github.com/acme/repo/pull/42#issuecomment-1",
                createdAt: "2026-12-30T00:02:00Z",
                author: { login: "reviewer", url: null, avatarUrl: null },
              },
            ],
            pageInfo: { hasNextPage: false },
          },
          reviewThreads: {
            nodes: [
              {
                id: "thread-1",
                path: "src/app.ts",
                line: 12,
                startLine: null,
                isResolved: false,
                isOutdated: false,
                comments: {
                  nodes: [
                    {
                      id: "thread-comment-1",
                      body: "Please rename this",
                      bodyHTML: "<p>Please rename this</p>",
                      url: "https://github.com/acme/repo/pull/42#discussion_r1",
                      createdAt: "2026-12-30T00:03:00Z",
                      author: { login: "reviewer", url: null, avatarUrl: null },
                      pullRequestReview: { id: "review-1" },
                    },
                  ],
                  pageInfo: { hasNextPage: false },
                },
              },
            ],
            pageInfo: { hasNextPage: false },
          },
        },
      },
    },
  });
}

describe("GitHub service upstream AU Wave197", () => {
  test("merges private repository search results and honors the configured SSH clone protocol", async () => {
    const { service } = makeService((args) => {
      if (args[0] === "config") return { stdout: "ssh\n", stderr: "" };
      if (args[0] === "search" && args.includes("--visibility=private")) {
        return json([
          {
            id: "private-1",
            name: "private",
            fullName: "acme/private",
            description: "private repo",
            isPrivate: true,
            updatedAt: "2026-12-30T02:00:00Z",
            url: "https://github.com/acme/private",
          },
          {
            id: "private-2",
            name: "hidden",
            fullName: "acme/hidden",
            description: null,
            isPrivate: true,
            updatedAt: "2026-12-30T01:00:00Z",
            url: "https://github.com/acme/hidden",
          },
        ]);
      }
      if (args[0] === "search" && args[1] === "repos") {
        return json([
          {
            id: "private-1",
            name: "private",
            fullName: "acme/private",
            description: "private repo",
            isPrivate: true,
            updatedAt: "2026-12-30T02:00:00Z",
            url: "https://github.com/acme/private",
          },
          {
            id: "public-1",
            name: "public",
            fullName: "acme/public",
            description: "public repo",
            isPrivate: false,
            updatedAt: "2026-12-30T00:00:00Z",
            url: "https://github.com/acme/public",
          },
        ]);
      }
      throw new Error(`unexpected gh call: ${args.join(" ")}`);
    });

    await expect(
      service.searchRepositories({ cwd: "/offline/repo", query: "tools", limit: 3 }),
    ).resolves.toEqual([
      {
        id: "private-1",
        name: "private",
        nameWithOwner: "acme/private",
        description: "private repo",
        visibility: "private",
        updatedAt: "2026-12-30T02:00:00Z",
        cloneUrl: "git@github.com:acme/private.git",
      },
      {
        id: "private-2",
        name: "hidden",
        nameWithOwner: "acme/hidden",
        description: null,
        visibility: "private",
        updatedAt: "2026-12-30T01:00:00Z",
        cloneUrl: "git@github.com:acme/hidden.git",
      },
      {
        id: "public-1",
        name: "public",
        nameWithOwner: "acme/public",
        description: "public repo",
        visibility: "public",
        updatedAt: "2026-12-30T00:00:00Z",
        cloneUrl: "git@github.com:acme/public.git",
      },
    ]);
  });

  test("does not cache a failed PR list read and retries with the recovered response", async () => {
    let failed = true;
    const { service, calls } = makeService((args) => {
      if (args[0] === "pr" && args[1] === "list") {
        if (failed) {
          failed = false;
          throw new GitHubCommandError({
            args,
            cwd: "/offline/repo",
            exitCode: 1,
            stderr: "temporary GitHub API failure",
          });
        }
        return json([pullRequest]);
      }
      throw new Error(`unexpected gh call: ${args.join(" ")}`);
    });

    await expect(
      service.listPullRequests({ cwd: "/offline/repo", query: "checkout", limit: 10 }),
    ).rejects.toBeInstanceOf(GitHubCommandError);
    await expect(
      service.listPullRequests({ cwd: "/offline/repo", query: "checkout", limit: 10 }),
    ).resolves.toEqual([
      {
        number: 42,
        title: "Improve checkout",
        url: pullRequest.url,
        state: "OPEN",
        body: "body",
        baseRefName: "main",
        headRefName: "feature/deep",
        labels: ["enhancement"],
        updatedAt: pullRequest.updatedAt,
      },
    ]);
    expect(calls.filter((args) => args[0] === "pr" && args[1] === "list")).toHaveLength(2);
  });

  test("retries a mixed issue and PR search after a transient issue failure", async () => {
    let issueFailed = true;
    const { service } = makeService(
      (args) => {
        if (args[0] === "issue" && args[1] === "list") {
          if (issueFailed) {
            issueFailed = false;
            throw new GitHubCommandError({
              args,
              cwd: "/offline/repo",
              exitCode: 1,
              stderr: "temporary issue search failure",
            });
          }
          return json([
            {
              number: 7,
              title: "Bug",
              url: "https://github.com/acme/repo/issues/7",
              state: "OPEN",
              body: "body",
              labels: [{ name: "bug" }],
              updatedAt: "2026-12-30T00:00:00Z",
            },
          ]);
        }
        if (args[0] === "pr" && args[1] === "list") return json([pullRequest]);
        throw new Error(`unexpected gh call: ${args.join(" ")}`);
      },
      { resolveRepoHost: async () => "github.com" },
    );

    await expect(
      service.searchIssuesAndPrs({
        cwd: "/offline/repo",
        query: "bug",
        kinds: ["issue", "change_request"],
      }),
    ).resolves.toMatchObject({
      featuresEnabled: true,
      authState: "authenticated",
      items: [{ kind: "change_request", number: 42, title: "Improve checkout" }],
    });

    await expect(
      service.searchIssuesAndPrs({
        cwd: "/offline/repo",
        query: "bug",
        kinds: ["issue", "change_request"],
      }),
    ).resolves.toMatchObject({
      featuresEnabled: true,
      authState: "authenticated",
      items: [
        { kind: "issue", number: 7, title: "Bug" },
        { kind: "change_request", number: 42, title: "Improve checkout" },
      ],
    });
  });

  test("aggregates reviews, issue comments, and inline review threads into timeline activity", async () => {
    const { service } = makeService((args) => {
      if (args[0] === "api" && args[1] === "graphql") return graphqlTimeline();
      throw new Error(`unexpected gh call: ${args.join(" ")}`);
    });

    await expect(
      service.getPullRequestTimeline({
        cwd: "/offline/repo",
        prNumber: 42,
        repoOwner: "acme",
        repoName: "repo",
      }),
    ).resolves.toMatchObject({
      prNumber: 42,
      error: null,
      truncated: false,
      items: [
        { kind: "review", id: "review-1", reviewState: "approved" },
        { kind: "comment", id: "comment-1" },
        {
          kind: "comment",
          id: "thread-comment-1",
          reviewId: "review-1",
          location: { path: "src/app.ts", line: 12, threadId: "thread-1" },
        },
      ],
    });
  });

  test("falls back to the base PR status query after a permission error on check rollup", async () => {
    let statusCommandAttempts = 0;
    const fallbackPullRequest = { ...currentPullRequest };
    delete (fallbackPullRequest as { statusCheckRollup?: unknown }).statusCheckRollup;
    const { service, calls } = makeService(
      (args) => {
        if (args[0] === "pr" && args[1] === "view") {
          statusCommandAttempts += 1;
          if (statusCommandAttempts === 1) {
            throw new GitHubCommandError({
              args,
              cwd: "/offline/repo",
              exitCode: 1,
              stderr: "statusCheckRollup is not accessible by integration",
            });
          }
          return json(fallbackPullRequest);
        }
        if (args[0] === "api" && args[1] === "graphql") {
          throw new GitHubCommandError({
            args,
            cwd: "/offline/repo",
            exitCode: 1,
            stderr: "facts unavailable",
          });
        }
        throw new Error(`unexpected gh call: ${args.join(" ")}`);
      },
      { resolveRepoHost: async () => "github.com" },
    );

    await expect(
      service.getCurrentPullRequestStatus({ cwd: "/offline/repo", headRef: "feature/deep" }),
    ).resolves.toMatchObject({
      number: 42,
      state: "open",
      reviewDecision: "approved",
      checks: [],
    });
    expect(calls.filter((args) => args[0] === "pr" && args[1] === "view")).toHaveLength(2);
    expect(calls[1]?.[3]).toContain("baseRefName");
    expect(calls[1]?.[3]).not.toContain("statusCheckRollup");
  });

  test("rethrows a permission error when its message does not identify statusCheckRollup", async () => {
    const { service } = makeService(
      (args) => {
        throw new GitHubCommandError({
          args,
          cwd: "/offline/repo",
          exitCode: 1,
          stderr: "Resource not accessible by integration",
        });
      },
      { resolveRepoHost: async () => "github.com" },
    );

    await expect(
      service.getCurrentPullRequestStatus({ cwd: "/offline/repo", headRef: "feature/deep" }),
    ).rejects.toMatchObject({
      name: "GitHubCommandError",
      stderr: "Resource not accessible by integration",
    });
  });

  test("caps failed check annotations and failed job logs while preserving truncation", async () => {
    const annotations = Array.from({ length: 20 }, (_, index) => ({
      path: `src/file-${index}.ts`,
      start_line: index + 1,
      end_line: index + 1,
      annotation_level: "failure",
      message: `failure-${index}`,
    }));
    const jobs = Array.from({ length: 6 }, (_, index) => ({
      id: index + 1,
      name: `job-${index + 1}`,
      status: "completed",
      conclusion: "failure",
      html_url: `https://github.com/acme/repo/actions/jobs/${index + 1}`,
      completed_at: "2026-12-30T00:00:00Z",
    }));
    const { service, calls } = makeService((args) => {
      if (args[0] === "api" && args[1] === "repos/acme/repo/check-runs/7") {
        return json({
          id: 7,
          name: "unit",
          status: "completed",
          conclusion: "failure",
          html_url: "https://github.com/acme/repo/checks/7",
          check_suite: { workflow_run: { id: 77 } },
        });
      }
      if (args[0] === "api" && args[1].includes("/annotations")) return json(annotations);
      if (args[0] === "api" && args[1].includes("/actions/runs/77/jobs")) return json({ jobs });
      if (args[0] === "api" && args[1].includes("/actions/jobs/") && args[1].endsWith("/logs")) {
        return { stdout: "line one\nline two\n", stderr: "" };
      }
      throw new Error(`unexpected gh call: ${args.join(" ")}`);
    });

    const details = await service.getCheckDetails({
      cwd: "/offline/repo",
      repoOwner: "acme",
      repoName: "repo",
      checkRunId: 7,
    });
    expect(details).toMatchObject({
      checkRunId: 7,
      workflowRunId: 77,
      name: "unit",
      conclusion: "failure",
      truncated: true,
    });
    expect(details.annotations).toHaveLength(20);
    expect(details.failedJobs).toHaveLength(5);
    expect(details.failedJobs[0]).toMatchObject({ jobId: 1, logTail: "line one\nline two" });
    expect(calls.filter((args) => args[1]?.endsWith("/logs"))).toHaveLength(5);
  });
});
