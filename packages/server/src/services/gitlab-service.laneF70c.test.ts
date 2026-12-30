import { describe, expect, it } from "vitest";
import {
  createGitLabService,
  GlabAuthenticationError,
  GlabCommandError,
  type GlabCommandResult,
  type GlabCommandRunner,
} from "./gitlab-service.js";
import type { PullRequestCommandStatus } from "./forge-service.js";

function result(stdout: string): GlabCommandResult {
  return { stdout, stderr: "" };
}

function json(value: unknown): GlabCommandResult {
  return result(JSON.stringify(value));
}

function makeService(responder: (args: string[]) => GlabCommandResult) {
  const calls: string[][] = [];
  const runner: GlabCommandRunner = async (args) => {
    calls.push(args);
    return responder(args);
  };
  return {
    calls,
    service: createGitLabService({
      runner,
      resolveGlabPath: async () => "/usr/bin/glab",
      resolveRemoteUrl: async () => "git@gitlab.example.test:group/project.git",
    }),
  };
}

const mergeRequest = {
  iid: 14,
  title: "Ship the pipeline",
  web_url: "https://gitlab.example.test/group/project/-/merge_requests/14",
  state: "opened",
  source_branch: "feature/pipeline",
  target_branch: "main",
  sha: "sha-14",
  source_project_id: 10,
  target_project_id: 10,
  draft: false,
  has_conflicts: false,
  blocking_discussions_resolved: true,
  merge_when_pipeline_succeeds: false,
  approvals_required: 2,
  approvals_given: 1,
  merged_at: null,
  detailed_merge_status: "mergeable",
  merge_status: "can_be_merged",
  description: "Pipeline-backed merge request",
  labels: ["release"],
  updated_at: "2026-12-28T01:00:00.000Z",
  references: { full: "group/project!14" },
  head_pipeline: {
    id: 306,
    status: "failed",
    ref: "feature/pipeline",
    sha: "sha-14",
    web_url: "https://gitlab.example.test/group/project/-/pipelines/306",
  },
};

const pipeline = {
  id: 306,
  status: "failed",
  ref: "feature/pipeline",
  sha: "sha-14",
  web_url: "https://gitlab.example.test/group/project/-/pipelines/306",
  jobs: [
    {
      id: 1,
      name: "unit",
      stage: "test",
      status: "failed",
      allow_failure: false,
      web_url: "https://gitlab.example.test/group/project/-/jobs/1",
      duration: 12.5,
    },
    {
      id: 2,
      name: "deploy",
      stage: "deploy",
      status: "manual",
      allow_failure: true,
      web_url: "https://gitlab.example.test/group/project/-/jobs/2",
      duration: null,
    },
  ],
};

function discussion(id: number, body: string, createdAt: string) {
  return {
    id: `discussion-${id}`,
    individual_note: true,
    notes: [
      {
        id,
        body,
        system: false,
        type: null,
        created_at: createdAt,
        author: {
          username: "reviewer",
          name: "Reviewer",
          web_url: "https://gitlab.example.test/reviewer",
          avatar_url: null,
        },
        position: null,
      },
    ],
  };
}

describe("GitLab service lane F70c", () => {
  it("resolves a branch MR, maps approvals and pipeline jobs, and exposes checkout refs", async () => {
    const calls: string[][] = [];
    const service = createGitLabService({
      runner: async (args) => {
        calls.push(args);
        if (args[0] === "mr" && args[1] === "list") return json([mergeRequest]);
        if (args[0] === "mr" && args[1] === "view") return json(mergeRequest);
        if (args[0] === "api" && args[1].endsWith("/approvals")) {
          return json({
            approvals_required: 2,
            approvals_left: 1,
            approved_by: [{ user: { username: "reviewer" } }],
          });
        }
        if (args[0] === "ci" && args[1] === "get") return json(pipeline);
        if (args[0] === "api" && args[1].includes("/pipelines/306/jobs"))
          return json(pipeline.jobs);
        if (args[0] === "api" && args[1].includes("/pipelines/306")) return json(pipeline);
        throw new Error(`unexpected glab call: ${args.join(" ")}`);
      },
      resolveGlabPath: async () => "/usr/bin/glab",
      resolveRemoteUrl: async () => "git@gitlab.example.test:group/project.git",
    });

    const status = await service.getCurrentPullRequestStatus({
      cwd: "/repo",
      headRef: "feature/pipeline",
      headSha: "sha-14",
    });
    expect(status).toMatchObject({
      number: 14,
      state: "open",
      title: "Ship the pipeline",
      baseRefName: "main",
      headRefName: "feature/pipeline",
      mergeable: "MERGEABLE",
      checksStatus: "failure",
      checks: [
        { name: "unit", status: "failure", workflow: "test", checkRunId: 1 },
        {
          name: "deploy",
          status: "skipped",
          workflow: "deploy",
          checkRunId: 2,
          traits: ["manual"],
        },
      ],
      forgeSpecific: {
        forge: "gitlab",
        approvalsRequired: 2,
        approvalsGiven: 1,
        pipelineId: 306,
        pipelineStatus: "failed",
      },
    });

    await expect(
      service.getPullRequestCheckoutTarget({ cwd: "/repo", number: 14 }),
    ).resolves.toEqual({
      number: 14,
      baseRefName: "main",
      headRefName: "feature/pipeline",
      checkoutRefs: [
        { remoteName: "origin", remoteRef: "refs/merge-requests/14/head" },
        { remoteName: "origin", remoteRef: "refs/heads/feature/pipeline" },
      ],
      headOwnerLogin: null,
      headRepositorySshUrl: null,
      headRepositoryUrl: null,
      isCrossRepository: false,
      headTrust: { trusted: true },
      headRefKind: "branch",
    });
    expect(calls.filter((args) => args[0] === "ci" && args[1] === "get")).toHaveLength(0);
  });

  it("detects timeline truncation with a next-page probe and maps discussion notes", async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => {
      const id = index + 1;
      const minute = String(Math.floor(id / 60)).padStart(2, "0");
      const second = String(id % 60).padStart(2, "0");
      return discussion(id, `note-${id}`, `2026-12-28T00:${minute}:${second}.000Z`);
    }).toReversed();
    const { service, calls } = makeService((args) => {
      if (args[0] === "mr" && args[1] === "view") return json(mergeRequest);
      if (args[0] === "api" && args[1].includes("discussions?per_page=100")) return json(firstPage);
      if (args[0] === "api" && args[1].includes("discussions?per_page=1&page=101"))
        return json([discussion(101, "next page", "2026-12-28T00:01:41.000Z")]);
      throw new Error(`unexpected glab call: ${args.join(" ")}`);
    });

    const timeline = await service.getPullRequestTimeline({
      cwd: "/repo",
      prNumber: 14,
      repoOwner: "group",
      repoName: "project",
    });
    expect(timeline.error).toBeNull();
    expect(timeline.truncated).toBe(true);
    expect(timeline.items).toHaveLength(100);
    expect(timeline.items[0]).toMatchObject({ kind: "comment", body: "note-1", id: "1" });
    expect(timeline.items.at(-1)).toMatchObject({ kind: "comment", body: "note-100", id: "100" });
    expect(calls).toEqual([
      ["mr", "view", "14", "-F", "json"],
      ["api", "projects/group%2Fproject/merge_requests/14/discussions?per_page=100"],
      ["api", "projects/group%2Fproject/merge_requests/14/discussions?per_page=1&page=101"],
    ]);
  });

  it("supplements numeric search matches, creates and merges, and classifies auth recovery", async () => {
    const issue = {
      iid: 14,
      title: "Issue 14",
      web_url: "https://gitlab.example.test/group/project/-/issues/14",
      state: "opened",
      description: "issue",
      labels: ["bug"],
      updated_at: "2026-12-28T02:00:00.000Z",
    };
    const { service, calls } = makeService((args) => {
      if (args[0] === "mr" && args[1] === "list") return json([mergeRequest]);
      if (args[0] === "issue" && args[1] === "list") return json([issue]);
      if (args[0] === "api" && args[1].includes("merge_requests?state=opened&iids[]=14"))
        return json([mergeRequest]);
      if (args[0] === "api" && args[1].includes("issues?state=opened&iids[]=14"))
        return json([issue]);
      if (args[0] === "mr" && args[1] === "create")
        return result("Created https://gitlab.example.test/group/project/-/merge_requests/22\n");
      if (args[0] === "mr" && args[1] === "merge") return result("merged");
      throw new Error(`unexpected glab call: ${args.join(" ")}`);
    });

    const search = await service.searchIssuesAndPrs({
      cwd: "/repo",
      query: "14",
      kinds: ["issue", "change_request"],
      limit: 3,
    });
    expect(search.items.map((item) => [item.kind, item.number])).toEqual([
      ["issue", 14],
      ["change_request", 14],
    ]);
    await expect(
      service.createPullRequest({
        cwd: "/repo",
        title: "New",
        body: "body",
        head: "feature",
        base: "main",
      }),
    ).resolves.toEqual({
      url: "https://gitlab.example.test/group/project/-/merge_requests/22",
      number: 22,
    });
    const status: PullRequestCommandStatus = {
      forgeSpecific: {
        forge: "gitlab",
        detailedMergeStatus: "mergeable",
        mergeStatus: "can_be_merged",
        hasConflicts: false,
        blockingDiscussionsResolved: true,
        approvalsRequired: 0,
        approvalsGiven: 1,
        pipelineStatus: null,
        pipelineId: null,
        pipelineUrl: null,
        mergeWhenPipelineSucceeds: false,
      },
    };
    await expect(
      service.mergePullRequest({ cwd: "/repo", prNumber: 14, mergeMethod: "rebase", status }),
    ).resolves.toEqual({ success: true });
    expect(
      calls.some(
        (args) => args[0] === "api" && args[1].includes("merge_requests?state=opened&iids[]=14"),
      ),
    ).toBe(true);

    const authService = createGitLabService({
      runner: async () => {
        throw new GlabCommandError({
          args: ["mr", "list"],
          cwd: "/repo",
          exitCode: 1,
          stderr: "401 Unauthorized",
        });
      },
      resolveGlabPath: async () => "/usr/bin/glab",
      resolveRemoteUrl: async () => "git@gitlab.example.test:group/project.git",
    });
    await expect(authService.listPullRequests({ cwd: "/repo" })).rejects.toBeInstanceOf(
      GlabAuthenticationError,
    );
  });
});
