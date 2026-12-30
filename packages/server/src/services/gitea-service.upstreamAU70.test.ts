import { describe, expect, test } from "vitest";

import {
  createGiteaService,
  TeaAuthenticationError,
  type TeaCommandResult,
  type TeaCommandRunner,
} from "./gitea-service.js";

function json(value: unknown): TeaCommandResult {
  return { stdout: JSON.stringify(value), stderr: "" };
}

const prView = {
  id: 5,
  index: 5,
  title: "Feature work",
  state: "open",
  body: "body",
  url: "https://gitea.example.test/acme/repo/pulls/5",
  base: "main",
  head: "feature/au",
  headSha: "sha-au-5",
  mergeable: true,
  hasMerged: false,
  labels: [],
};

const listItem = {
  index: "5",
  state: "open",
  url: prView.url,
  title: prView.title,
  body: prView.body,
  base: prView.base,
  head: prView.head,
  mergeable: "true",
  labels: "review,ci",
  ci: "pending",
};

function makeService(
  responder: (args: string[]) => TeaCommandResult | Promise<TeaCommandResult>,
  options?: { now?: () => number },
) {
  const calls: string[][] = [];
  const runner: TeaCommandRunner = async (args) => {
    calls.push(args);
    return responder(args);
  };
  return {
    calls,
    service: createGiteaService({
      runner,
      now: options?.now,
      resolveTeaPath: async () => "/offline/tea",
      resolveRemoteUrl: async () => "https://gitea.example.test/acme/repo.git",
    }),
  };
}

function hasArg(args: string[], fragment: string): boolean {
  return args.some((arg) => arg.includes(fragment));
}

function timelineComment(id: number) {
  return {
    id,
    body: `comment-${id}`,
    user: { login: "reviewer" },
    created_at: `2026-12-30T00:00:${String(id % 60).padStart(2, "0")}Z`,
    html_url: `https://gitea.example.test/acme/repo/issues/5#comment-${id}`,
  };
}

describe("Gitea service upstream AU", () => {
  test("resolves a same-repository change request with branch and pull-ref checkout sources", async () => {
    const { service } = makeService((args) => {
      if (args[0] === "pr" && args[1] === "5") return json(prView);
      if (args[0] === "api" && args[1].includes("/pulls/5")) {
        return json({
          head: {
            ref: "feature/au",
            repo: { id: 7, owner: { login: "acme" }, ssh_url: null, html_url: null },
          },
          base: { repo: { id: 7, owner: { login: "acme" } } },
        });
      }
      throw new Error(`unexpected tea call: ${args.join(" ")}`);
    });

    await expect(
      service.getPullRequestCheckoutTarget({ cwd: "/offline/repo", number: 5 }),
    ).resolves.toEqual({
      number: 5,
      baseRefName: "main",
      headRefName: "feature/au",
      checkoutRefs: [
        { remoteName: "origin", remoteRef: "refs/pull/5/head" },
        { remoteName: "origin", remoteRef: "refs/heads/feature/au" },
        { remoteName: "upstream", remoteRef: "refs/pull/5/head" },
      ],
      headOwnerLogin: null,
      headRepositorySshUrl: null,
      headRepositoryUrl: null,
      isCrossRepository: false,
      headRefKind: "branch",
      headTrust: { trusted: true },
    });
  });

  test("merges discussion pages and preserves review-location thread identity", async () => {
    const firstPage = Array.from({ length: 50 }, (_, index) => timelineComment(index + 1));
    const secondPage = [timelineComment(51)];
    const reviewComment = {
      id: 501,
      body: "inline reply",
      user: { login: "reviewer" },
      pull_request_review_id: 77,
      path: "src/app.ts",
      position: 12,
      resolver: { login: "maintainer" },
      created_at: "2026-12-30T00:02:00Z",
    };
    const { service, calls } = makeService((args) => {
      if (args[0] === "pr" && args[1] === "5") return json(prView);
      if (args[0] === "api" && args[1].includes("issues/5/comments?page=1")) return json(firstPage);
      if (args[0] === "api" && args[1].includes("issues/5/comments?page=2"))
        return json(secondPage);
      if (args[0] === "api" && args[1].includes("pulls/5/reviews?page=1")) {
        return json([
          {
            id: 77,
            state: "APPROVED",
            body: "approved",
            comments_count: 1,
            submitted_at: "2026-12-30T00:01:00Z",
          },
        ]);
      }
      if (args[0] === "api" && args[1].includes("reviews/77/comments?page=1")) {
        return json([reviewComment]);
      }
      throw new Error(`unexpected tea call: ${args.join(" ")}`);
    });

    const timeline = await service.getPullRequestTimeline({
      cwd: "/offline/repo",
      prNumber: 5,
      repoOwner: "acme",
      repoName: "repo",
    });

    expect(timeline.error).toBeNull();
    expect(timeline.truncated).toBe(false);
    expect(timeline.items).toHaveLength(53);
    expect(timeline.items.at(-1)).toMatchObject({ id: "501", kind: "comment" });
    expect(timeline.items.at(-1)).toMatchObject({
      location: {
        path: "src/app.ts",
        line: 12,
        threadId: "src/app.ts#pos-12",
        isResolved: true,
      },
    });
    expect(calls.some((args) => args[1]?.includes("comments?page=2&limit=50"))).toBe(true);
  });

  test("combines commit statuses and Actions tasks into one change-request status", async () => {
    const { service } = makeService((args) => {
      if (args[0] === "pr" && args[1] === "list") return json([listItem]);
      if (args[0] === "pr" && args[1] === "5") return json(prView);
      if (args[0] === "api" && args[1].includes("/commits/sha-au-5/status")) {
        return json({
          state: "success",
          sha: "sha-au-5",
          total_count: 1,
          statuses: [
            { id: 11, status: "success", context: "unit", target_url: "https://ci.test/unit" },
          ],
        });
      }
      if (args[0] === "api" && args[1].includes("/actions/tasks")) {
        return json({
          workflow_runs: [
            {
              id: 21,
              name: "deploy",
              status: "failure",
              head_sha: "sha-au-5",
              workflow_id: "deploy.yml",
              url: "https://gitea.example.test/acme/repo/actions/runs/21",
            },
          ],
          total_count: 1,
        });
      }
      throw new Error(`unexpected tea call: ${args.join(" ")}`);
    });

    await expect(
      service.getCurrentPullRequestStatus({ cwd: "/offline/repo", headRef: "feature/au" }),
    ).resolves.toMatchObject({
      number: 5,
      headSha: "sha-au-5",
      checksStatus: "failure",
      checks: [
        { name: "unit", status: "success", checkRunId: 11 },
        { name: "deploy", status: "failure" },
      ],
    });
  });

  test("returns successful PR search results when only the issue search is unauthenticated", async () => {
    const { service } = makeService((args) => {
      if (args[0] === "issue") {
        throw new TeaAuthenticationError({ stderr: "401 Unauthorized" });
      }
      if (args[0] === "pr" && args[1] === "list") return json([listItem]);
      throw new Error(`unexpected tea call: ${args.join(" ")}`);
    });

    await expect(
      service.searchIssuesAndPrs({
        cwd: "/offline/repo",
        query: "feature",
        kinds: ["issue", "change_request"],
      }),
    ).resolves.toEqual({
      items: [
        {
          kind: "change_request",
          number: 5,
          title: "Feature work",
          url: prView.url,
          state: "open",
          body: "body",
          labels: ["review", "ci"],
          projectPath: "acme/repo",
          baseRefName: "main",
          headRefName: "feature/au",
          updatedAt: "",
        },
      ],
      featuresEnabled: true,
      authState: "authenticated",
      githubFeaturesEnabled: true,
    });
  });

  test("pauses a rate-limited host and retries after the reset without stale response reuse", async () => {
    let now = 0;
    let rateLimited = true;
    const currentApiPr = {
      number: 5,
      html_url: prView.url,
      title: prView.title,
      state: "open",
      head: { ref: "feature/au", sha: "sha-au-5", repo: { id: 7, owner: { login: "acme" } } },
      base: { ref: "main", repo: { id: 7, owner: { login: "acme" } } },
    };
    const { service, calls } = makeService(
      (args) => {
        if (args[0] === "api" && hasArg(args, "pulls?state=open")) {
          if (rateLimited) {
            return {
              stdout: "HTTP/1.1 429 Too Many Requests\nRetry-After: 1\n\n{}",
              stderr: "",
            };
          }
          return json([currentApiPr]);
        }
        if (args[0] === "api" && hasArg(args, "/commits/sha-au-5/status")) {
          return json({ state: "", sha: "sha-au-5", total_count: 0, statuses: [] });
        }
        if (args[0] === "api" && hasArg(args, "/actions/tasks")) {
          return json({ workflow_runs: [], total_count: 0 });
        }
        throw new Error(`unexpected tea call: ${args.join(" ")}`);
      },
      { now: () => now },
    );

    await expect(
      service.getCurrentPullRequestStatus({
        cwd: "/offline/repo",
        headRef: "feature/au",
        remoteUrl: "https://gitea.example.test/acme/repo.git",
      }),
    ).rejects.toThrow(/rate-limited/i);
    const callsAfterLimit = calls.length;
    await expect(
      service.getCurrentPullRequestStatus({
        cwd: "/offline/repo",
        headRef: "feature/au",
        remoteUrl: "https://gitea.example.test/acme/repo.git",
      }),
    ).rejects.toThrow(/rate-limited/i);
    expect(calls).toHaveLength(callsAfterLimit);

    now = 1_001;
    rateLimited = false;
    await expect(
      service.getCurrentPullRequestStatus({
        cwd: "/offline/repo",
        headRef: "feature/au",
        remoteUrl: "https://gitea.example.test/acme/repo.git",
      }),
    ).resolves.toMatchObject({ number: 5, headRefName: "feature/au", checksStatus: "none" });
    expect(calls.length).toBeGreaterThan(callsAfterLimit);
  });

  test("retries check details after a malformed PR view and reports the recovered status", async () => {
    let malformed = true;
    const { service } = makeService((args) => {
      if (args[0] === "pr" && args[1] === "5") {
        if (malformed) return json({ ...prView, headSha: undefined });
        return json(prView);
      }
      if (args[0] === "api" && args[1].includes("/commits/sha-au-5/status")) {
        return json({
          state: "failure",
          statuses: [
            {
              id: 31,
              status: "failure",
              context: "unit",
              description: "recovered failure",
              target_url: "https://ci.test/unit",
            },
          ],
        });
      }
      throw new Error(`unexpected tea call: ${args.join(" ")}`);
    });

    await expect(
      service.getCheckDetails({
        cwd: "/offline/repo",
        repoOwner: "acme",
        repoName: "repo",
        checkRunId: 31,
        changeRequestNumber: 5,
      }),
    ).rejects.toThrow("did not include a head SHA");

    malformed = false;
    await expect(
      service.getCheckDetails({
        cwd: "/offline/repo",
        repoOwner: "acme",
        repoName: "repo",
        checkRunId: 31,
        changeRequestNumber: 5,
      }),
    ).resolves.toMatchObject({
      checkRunId: 31,
      name: "unit",
      conclusion: "failure",
      output: { summary: "recovered failure" },
    });
  });
});
