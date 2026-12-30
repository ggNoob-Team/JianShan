import { describe, expect, it } from "vitest";
import {
  createGitHubService,
  GitHubCommandError,
  type GitHubCommandResult,
} from "./github-service.js";

function json(value: unknown): GitHubCommandResult {
  return { stdout: JSON.stringify(value), stderr: "" };
}

const currentPr = {
  number: 9,
  url: "https://github.com/parent/repo/pull/9",
  title: "Forked change",
  state: "OPEN",
  isDraft: false,
  baseRefName: "main",
  headRefName: "feature/shared",
  headRefOid: "sha-target",
  headRepositoryOwner: { login: "fork" },
  mergedAt: null,
  reviewDecision: "APPROVED",
  mergeable: "MERGEABLE",
  body: "body",
  labels: [{ name: "enhancement" }],
  updatedAt: "2026-12-28T01:00:00Z",
  statusCheckRollup: [
    {
      __typename: "CheckRun",
      name: "unit",
      workflowName: "CI",
      status: "COMPLETED",
      conclusion: "SUCCESS",
      detailsUrl: "https://github.com/parent/repo/actions/runs/9",
    },
  ],
};

function factsResponse() {
  return {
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
          viewerCanUpdateBranch: true,
          isMergeQueueEnabled: false,
          isInMergeQueue: false,
        },
      },
    },
  };
}

function timelineResponse(hasNextPage: boolean) {
  return {
    data: {
      repository: {
        pullRequest: {
          number: 9,
          reviews: { nodes: [], pageInfo: { hasNextPage: false } },
          comments: {
            nodes: [
              {
                id: "comment-1",
                body: "Please update the docs",
                bodyHTML: "<p>Please update the docs</p>",
                url: "https://github.com/parent/repo/pull/9#issuecomment-1",
                createdAt: "2026-12-28T00:01:00Z",
                author: { login: "reviewer", url: "https://github.com/reviewer", avatarUrl: null },
              },
            ],
            pageInfo: { hasNextPage },
          },
          reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } },
        },
      },
    },
  };
}

describe("GitHub service lane F70c", () => {
  it("resolves a fork PR by repository and head SHA when the direct branch view misses", async () => {
    const calls: string[][] = [];
    const service = createGitHubService({
      runner: async (args) => {
        calls.push(args);
        if (args[0] === "pr" && args[1] === "view" && args[2] === "9") return json(currentPr);
        if (args[0] === "pr" && args[1] === "view") {
          throw new GitHubCommandError({
            args,
            cwd: "/repo",
            exitCode: 1,
            stderr: "no pull requests found for branch",
          });
        }
        if (args[0] === "repo" && args[1] === "view") {
          return json({
            owner: { login: "fork" },
            name: "repo",
            parent: { owner: { login: "parent" }, name: "repo" },
          });
        }
        if (args[0] === "api" && args[1]?.startsWith("repos/parent/repo/pulls?")) {
          return json([
            { number: 10, head: { ref: "feature/shared", sha: "sha-old" } },
            { number: 9, head: { ref: "feature/shared", sha: "sha-target" } },
          ]);
        }
        if (args[0] === "api" && args[1] === "graphql") return json(factsResponse());
        throw new Error(`unexpected gh call: ${args.join(" ")}`);
      },
      resolveGhPath: async () => "/usr/bin/gh",
      resolveRepoHost: async () => null,
    });

    const status = await service.getCurrentPullRequestStatus({
      cwd: "/repo",
      headRef: "feature/shared",
      headSha: "sha-target",
    });
    expect(status).toMatchObject({
      number: 9,
      repoOwner: "parent",
      repoName: "repo",
      headRefName: "feature/shared",
      checksStatus: "success",
      reviewDecision: "approved",
      forgeSpecific: { forge: "github", mergeStateStatus: "CLEAN" },
    });
    expect(
      calls.some((args) => args[0] === "api" && args[1]?.startsWith("repos/parent/repo/pulls?")),
    ).toBe(true);
    expect(calls.some((args) => args[0] === "pr" && args[1] === "view" && args[2] === "9")).toBe(
      true,
    );
  });

  it("returns timeline truncation and recovers a classified permission error after invalidation", async () => {
    let mode: "timeline" | "error" = "timeline";
    const service = createGitHubService({
      runner: async (args) => {
        if (args[0] === "api" && args[1] === "graphql") {
          if (mode === "error") {
            throw new GitHubCommandError({
              args,
              cwd: "/repo",
              exitCode: 1,
              stderr: "403 Resource not accessible",
            });
          }
          return json(timelineResponse(true));
        }
        throw new Error(`unexpected gh call: ${args.join(" ")}`);
      },
      resolveGhPath: async () => "/usr/bin/gh",
    });

    const timeline = await service.getPullRequestTimeline({
      cwd: "/repo",
      prNumber: 9,
      repoOwner: "parent",
      repoName: "repo",
    });
    expect(timeline).toMatchObject({ truncated: true, error: null, prNumber: 9 });
    expect(timeline.items).toEqual([expect.objectContaining({ kind: "comment", id: "comment-1" })]);

    mode = "error";
    service.invalidate({ cwd: "/repo" });
    const failed = await service.getPullRequestTimeline({
      cwd: "/repo",
      prNumber: 9,
      repoOwner: "parent",
      repoName: "repo",
    });
    expect(failed.error).toEqual({ kind: "forbidden", message: "403 Resource not accessible" });
    mode = "timeline";
    service.invalidate({ cwd: "/repo" });
    const recovered = await service.getPullRequestTimeline({
      cwd: "/repo",
      prNumber: 9,
      repoOwner: "parent",
      repoName: "repo",
    });
    expect(recovered.error).toBeNull();
    expect(recovered.truncated).toBe(true);
  });

  it("loads failed check annotations and action job log tails through the injected REST boundary", async () => {
    const service = createGitHubService({
      runner: async (args) => {
        if (args[0] === "api" && args[1]?.endsWith("/check-runs/77")) {
          return json({
            id: 77,
            name: "server-tests",
            status: "completed",
            conclusion: "failure",
            html_url: "https://github.com/parent/repo/actions/runs/77/job/88",
            details_url: "https://github.com/parent/repo/actions/runs/77/job/88",
            output: { title: "Failure", summary: "one failed job", text: "assertion" },
            check_suite: { workflow_run: { id: 77 } },
          });
        }
        if (args[0] === "api" && args[1]?.includes("/annotations")) {
          return json([
            {
              path: "src/app.ts",
              start_line: 4,
              end_line: 4,
              annotation_level: "failure",
              message: "bad",
              title: "test",
            },
          ]);
        }
        if (args[0] === "api" && args[1]?.includes("/jobs") && !args[1]?.includes("/logs")) {
          return json({
            jobs: [
              {
                id: 88,
                name: "test",
                status: "completed",
                conclusion: "failure",
                html_url: "https://github.com/parent/repo/actions/runs/77/job/88",
                completed_at: "2026-12-28T00:01:00Z",
              },
              {
                id: 89,
                name: "lint",
                status: "completed",
                conclusion: "success",
                html_url: "https://github.com/parent/repo/actions/runs/77/job/89",
                completed_at: "2026-12-28T00:01:00Z",
              },
            ],
          });
        }
        if (args[0] === "api" && args[1]?.includes("/logs"))
          return { stdout: "line one\nline two", stderr: "" };
        throw new Error(`unexpected gh call: ${args.join(" ")}`);
      },
      resolveGhPath: async () => "/usr/bin/gh",
    });

    const details = await service.getCheckDetails({
      cwd: "/repo",
      repoOwner: "parent",
      repoName: "repo",
      checkRunId: 77,
    });
    expect(details).toMatchObject({
      checkRunId: 77,
      workflowRunId: 77,
      name: "server-tests",
      conclusion: "failure",
      truncated: false,
    });
    expect(details.annotations).toEqual([
      expect.objectContaining({ path: "src/app.ts", annotationLevel: "failure" }),
    ]);
    expect(details.failedJobs).toEqual([
      expect.objectContaining({
        jobId: 88,
        name: "test",
        logTail: "line one\nline two",
        logTruncated: false,
      }),
    ]);
  });
});
