import { describe, expect, it } from "vitest";
import {
  assertGitLabAutoMergeEnableReady,
  createGitLabService,
  GlabCommandError,
  type GlabCommandResult,
  type GlabCommandRunner,
} from "./gitlab-service.js";
import type { PullRequestCommandStatus } from "./forge-service.js";

function json(value: unknown): GlabCommandResult {
  return { stdout: JSON.stringify(value), stderr: "" };
}

function status(overrides: Record<string, unknown>): PullRequestCommandStatus {
  return {
    forgeSpecific: {
      forge: "gitlab",
      detailedMergeStatus: "ci_still_running",
      mergeStatus: "can_be_merged",
      hasConflicts: false,
      blockingDiscussionsResolved: true,
      approvalsRequired: 0,
      approvalsGiven: 0,
      pipelineStatus: "running",
      pipelineId: 306,
      pipelineUrl: null,
      mergeWhenPipelineSucceeds: false,
      ...overrides,
    },
  };
}

describe("GitLab service lane F70h", () => {
  it("loads pipeline drill-down and executes direct and auto merge strategies", async () => {
    const calls: string[][] = [];
    const runner: GlabCommandRunner = async (args) => {
      calls.push(args);
      if (args[0] === "mr" && args[1] === "view")
        return json({
          iid: 14,
          title: "Feature",
          web_url: "https://gitlab.test/group/repo/-/merge_requests/14",
          state: "opened",
          source_branch: "feature",
          target_branch: "main",
          references: { full: "group/repo!14" },
          head_pipeline: { id: 306, status: "failed", ref: "feature", sha: "sha" },
        });
      if (args[0] === "api" && args[1].includes("/pipelines/306/jobs"))
        return json([
          {
            id: 1,
            name: "unit",
            stage: "test",
            status: "failed",
            allow_failure: false,
            web_url: "https://gitlab.test/jobs/1",
            duration: 12,
          },
        ]);
      if (args[0] === "api" && args[1].includes("/pipelines/306"))
        return json({
          id: 306,
          status: "failed",
          ref: "feature",
          sha: "sha",
          web_url: "https://gitlab.test/pipelines/306",
          jobs: [
            {
              id: 1,
              name: "unit",
              stage: "test",
              status: "failed",
              allow_failure: false,
              web_url: "https://gitlab.test/jobs/1",
              duration: 12,
            },
          ],
        });
      if (args[0] === "api" && args[1].startsWith("projects/"))
        return json({
          id: 306,
          status: "failed",
          ref: "feature",
          sha: "sha",
          web_url: "https://gitlab.test/pipelines/306",
          jobs: [
            {
              id: 1,
              name: "unit",
              stage: "test",
              status: "failed",
              allow_failure: false,
              web_url: "https://gitlab.test/jobs/1",
              duration: 12,
            },
          ],
        });
      if (args[0] === "ci" && args[1] === "get")
        return json({
          id: 306,
          status: "failed",
          ref: "feature",
          sha: "sha",
          web_url: "https://gitlab.test/pipelines/306",
          jobs: [
            {
              id: 1,
              name: "unit",
              stage: "test",
              status: "failed",
              allow_failure: false,
              web_url: "https://gitlab.test/jobs/1",
              duration: 12,
            },
          ],
        });
      return { stdout: "", stderr: "" };
    };
    const service = createGitLabService({
      runner,
      resolveGlabPath: async () => "/usr/bin/glab",
      resolveRemoteUrl: async () => "git@gitlab.test:group/repo.git",
    });
    await expect(
      service.getCheckDetails({ cwd: "/repo", changeRequestNumber: 14 }),
    ).resolves.toMatchObject({
      checkRunId: 306,
      name: "Pipeline (feature)",
      pipeline: {
        status: "failed",
        stages: [{ name: "test", status: "failed", jobs: [{ id: 1, status: "failed" }] }],
      },
    });
    await expect(
      service.mergePullRequest({
        cwd: "/repo",
        prNumber: 14,
        mergeMethod: "squash",
        status: status({ detailedMergeStatus: "mergeable" }),
      }),
    ).resolves.toEqual({ success: true });
    await expect(
      service.enablePullRequestAutoMerge({
        cwd: "/repo",
        prNumber: 14,
        mergeMethod: "rebase",
        status: status({}),
      }),
    ).resolves.toEqual({ success: true });
    await expect(
      service.disablePullRequestAutoMerge({ cwd: "/repo", prNumber: 14 }),
    ).resolves.toEqual({ success: true });
    expect(calls).toEqual([
      ["mr", "view", "14", "-F", "json"],
      ["api", "projects/group%2Frepo/pipelines/306"],
      ["api", "projects/group%2Frepo/pipelines/306/jobs?per_page=100&page=1"],
      ["mr", "merge", "14", "--auto-merge=false", "--yes", "--squash"],
      ["mr", "merge", "14", "--auto-merge", "--yes", "--rebase"],
      [
        "api",
        "--method",
        "POST",
        "projects/:fullpath/merge_requests/14/cancel_merge_when_pipeline_succeeds",
      ],
    ]);
  });

  it("classifies optional pipeline failures as empty checks and preserves auto-merge guard errors", async () => {
    const service = createGitLabService({
      runner: async (args) => {
        if (args[0] === "mr" && args[1] === "list")
          return json([
            {
              iid: 14,
              title: "Feature",
              web_url: "https://gitlab.test/group/repo/-/merge_requests/14",
              state: "opened",
              source_branch: "feature",
              target_branch: "main",
              head_pipeline: { id: 306, status: "running" },
              references: { full: "group/repo!14" },
            },
          ]);
        if (args[0] === "mr" && args[1] === "view")
          return json({
            iid: 14,
            title: "Feature",
            web_url: "https://gitlab.test/group/repo/-/merge_requests/14",
            state: "opened",
            source_branch: "feature",
            target_branch: "main",
            head_pipeline: { id: 306, status: "running" },
            references: { full: "group/repo!14" },
          });
        if (args[0] === "api" && args[1].endsWith("/approvals"))
          return json({ approvals_required: 0, approvals_left: 0 });
        if (args[0] === "ci" && args[1] === "get")
          throw new GlabCommandError({
            args,
            cwd: "/repo",
            exitCode: 1,
            stderr: "pipeline unavailable",
          });
        throw new Error(`unexpected glab call: ${args.join(" ")}`);
      },
      resolveGlabPath: async () => "/usr/bin/glab",
      resolveRemoteUrl: async () => "git@gitlab.test:group/repo.git",
    });
    await expect(
      service.getCurrentPullRequestStatus({ cwd: "/repo", headRef: "feature" }),
    ).resolves.toMatchObject({ checks: [], checksStatus: "pending" });
    expect(() =>
      assertGitLabAutoMergeEnableReady({ status: status({ pipelineStatus: null }) }),
    ).toThrow("requires an in-progress pipeline");
  });
});
