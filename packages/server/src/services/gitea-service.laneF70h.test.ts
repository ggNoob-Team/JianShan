import { describe, expect, it } from "vitest";
import {
  createGiteaService,
  TeaAuthenticationError,
  TeaCommandError,
  type TeaCommandResult,
  type TeaCommandRunner,
} from "./gitea-service.js";

function json(value: unknown): TeaCommandResult {
  return { stdout: JSON.stringify(value), stderr: "" };
}

function makeService(responder: (args: string[]) => TeaCommandResult) {
  const calls: string[][] = [];
  const runner: TeaCommandRunner = async (args) => {
    calls.push(args);
    return responder(args);
  };
  return {
    calls,
    service: createGiteaService({
      runner,
      resolveTeaPath: async () => "/usr/bin/tea",
      resolveRemoteUrl: async () => "https://gitea.example.test/acme/repo.git",
    }),
  };
}

const prView = {
  id: 5,
  index: 5,
  title: "Feature",
  state: "open",
  created: "2026-12-28T00:00:00Z",
  updated: "2026-12-28T00:00:00Z",
  labels: [],
  user: "alice",
  body: "body",
  url: "https://gitea.example.test/acme/repo/pulls/5",
  base: "main",
  head: "feature",
  headSha: "sha-5",
  diffUrl: "https://gitea.example.test/acme/repo/pulls/5.diff",
  mergeable: true,
  hasMerged: false,
  mergedAt: null,
  closedAt: null,
  reviews: [],
  comments: [],
};

describe("Gitea service lane F70h", () => {
  it("returns REST check details and action-task details through the injected API", async () => {
    const { service, calls } = makeService((args) => {
      if (args[0] === "pr" && args[1] === "5") return json(prView);
      if (args[0] === "api" && args[1].includes("/commits/sha-5/status")) {
        return json({
          state: "failure",
          sha: "sha-5",
          total_count: 1,
          statuses: [
            {
              id: 31,
              status: "failure",
              target_url: "https://ci.test/31",
              url: "https://ci.test/details/31",
              context: "unit",
              description: "one failure",
            },
          ],
        });
      }
      if (args[0] === "api" && args[1].includes("/actions/tasks")) {
        return json({
          workflow_runs: [
            {
              id: 77,
              name: "deploy",
              status: "success",
              head_sha: "sha-5",
              workflow_id: "deploy.yml",
              url: "https://ci.test/runs/77",
              display_title: "Deploy",
            },
          ],
          total_count: 1,
        });
      }
      throw new Error(`unexpected tea call: ${args.join(" ")}`);
    });

    await expect(
      service.getCheckDetails({
        cwd: "/repo",
        repoOwner: "acme",
        repoName: "repo",
        checkRunId: 31,
        changeRequestNumber: 5,
      }),
    ).resolves.toMatchObject({
      checkRunId: 31,
      name: "unit",
      status: "failure",
      conclusion: "failure",
      output: { summary: "one failure" },
    });
    await expect(
      service.getCheckDetails({
        cwd: "/repo",
        repoOwner: "acme",
        repoName: "repo",
        workflowRunId: 77,
        changeRequestNumber: 5,
      }),
    ).resolves.toMatchObject({
      checkRunId: 77,
      workflowRunId: 77,
      name: "deploy",
      conclusion: "success",
    });
    expect(calls.filter((args) => args[0] === "pr" && args[1] === "5")).toHaveLength(1);
  });

  it("maps auth search failures and rejects unsupported auto-merge explicitly", async () => {
    const authService = createGiteaService({
      runner: async () => {
        throw new TeaAuthenticationError({ stderr: "401 unauthorized" });
      },
      resolveTeaPath: async () => "/usr/bin/tea",
      resolveRemoteUrl: async () => "https://gitea.example.test/acme/repo.git",
    });
    await expect(
      authService.searchIssuesAndPrs({
        cwd: "/repo",
        query: "bug",
        kinds: ["issue", "change_request"],
      }),
    ).resolves.toMatchObject({
      items: [],
      featuresEnabled: false,
      authState: "unauthenticated",
    });
    expect(() =>
      authService.enablePullRequestAutoMerge({ cwd: "/repo", prNumber: 5, mergeMethod: "merge" }),
    ).toThrow("enablePullRequestAutoMerge is not supported on Gitea yet");
  });

  it("surfaces non-auth timeline command errors as unknown instead of swallowing them", async () => {
    const { service } = makeService((args) => {
      if (args[0] === "pr" && args[1] === "5") return json(prView);
      if (
        args[0] === "api" &&
        (args[1].includes("issues/5/comments") || args[1].includes("pulls/5/reviews"))
      ) {
        throw new TeaCommandError({
          args,
          cwd: "/repo",
          exitCode: 2,
          stderr: "server unavailable",
        });
      }
      throw new Error(`unexpected tea call: ${args.join(" ")}`);
    });
    const timeline = await service.getPullRequestTimeline({
      cwd: "/repo",
      prNumber: 5,
      repoOwner: "acme",
      repoName: "repo",
    });
    expect(timeline).toMatchObject({
      items: [],
      truncated: false,
      error: { kind: "unknown", message: "server unavailable" },
    });
  });
});
