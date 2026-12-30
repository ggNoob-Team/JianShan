import { describe, expect, it } from "vitest";
import {
  createGiteaService,
  TeaCommandError,
  type TeaCommandResult,
  type TeaCommandRunner,
} from "./gitea-service.js";

function json(value: unknown): TeaCommandResult {
  return { stdout: JSON.stringify(value), stderr: "" };
}

const openPr = {
  index: "5",
  state: "open",
  author: "alice",
  url: "https://gitea.example.test/acme/repo/pulls/5",
  title: "Paginated PR",
  body: "body",
  mergeable: "true",
  base: "main",
  head: "feature/paginated",
  created: "2026-12-28T00:00:00Z",
  updated: "2026-12-28T01:00:00Z",
  labels: "ci,review",
  comments: "1",
  ci: "pending",
};

const view = {
  id: 5,
  index: 5,
  title: "Paginated PR",
  state: "open",
  created: "2026-12-28T00:00:00Z",
  updated: "2026-12-28T01:00:00Z",
  labels: [],
  user: "alice",
  body: "body",
  url: openPr.url,
  base: "main",
  head: "feature/paginated",
  headSha: "sha-5",
  diffUrl: `${openPr.url}.diff`,
  mergeable: true,
  hasMerged: false,
  mergedAt: null,
  closedAt: null,
  reviews: [],
  comments: [],
};

function comment(id: number) {
  return {
    id,
    body: `comment-${id}`,
    user: { login: "reviewer", html_url: "https://gitea.example.test/reviewer", avatar_url: "" },
    created_at: `2026-12-28T00:00:${String(id % 60).padStart(2, "0")}Z`,
    updated_at: null,
    html_url: `https://gitea.example.test/acme/repo/issues/5#comment-${id}`,
  };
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

describe("Gitea service lane F70c", () => {
  it("finds a current PR on the second page and maps its status checks", async () => {
    const pageOne = Array.from({ length: 50 }, (_, index) => ({
      ...openPr,
      index: String(100 + index),
      head: `other-${index}`,
      url: `https://gitea.example.test/acme/repo/pulls/${100 + index}`,
    }));
    const { service, calls } = makeService((args) => {
      if (
        args[0] === "pr" &&
        args[1] === "list" &&
        args.includes("--page") &&
        args[args.indexOf("--page") + 1] === "1"
      )
        return json(pageOne);
      if (args[0] === "pr" && args[1] === "list" && args.includes("--page")) return json([openPr]);
      if (args[0] === "pr" && args[1] === "5") return json(view);
      if (args[0] === "api" && args[1].includes("/actions/tasks"))
        return json({ workflow_runs: [], total_count: 0 });
      if (args[0] === "api" && args[1].includes("/commits/")) {
        return json({
          state: "pending",
          sha: "sha-5",
          total_count: 1,
          statuses: [
            { id: 12, status: "pending", target_url: "https://ci.test/run/12", context: "unit" },
          ],
        });
      }
      throw new Error(`unexpected tea call: ${args.join(" ")}`);
    });

    const status = await service.getCurrentPullRequestStatus({
      cwd: "/repo",
      headRef: "feature/paginated",
    });
    expect(status).toMatchObject({
      number: 5,
      state: "open",
      checksStatus: "pending",
      checks: [{ name: "unit", status: "pending", checkRunId: 12 }],
    });
    expect(calls.filter((args) => args[0] === "pr" && args[1] === "list")).toHaveLength(2);
    expect(calls[0]).toContain("--page");
    expect(calls[1]).toContain("--page");
  });

  it("fetches a second timeline comments page and keeps review and comment ordering", async () => {
    const firstComments = Array.from({ length: 50 }, (_, index) => comment(index + 1));
    const secondComments = [comment(51)];
    const { service, calls } = makeService((args) => {
      if (args[0] === "pr" && args[1] === "5") return json(view);
      if (args[0] === "api" && args[1].includes("issues/5/comments?page=1&limit=50"))
        return json(firstComments);
      if (args[0] === "api" && args[1].includes("issues/5/comments?page=2&limit=50"))
        return json(secondComments);
      if (args[0] === "api" && args[1].includes("pulls/5/reviews?page=1&limit=50")) return json([]);
      throw new Error(`unexpected tea call: ${args.join(" ")}`);
    });

    const timeline = await service.getPullRequestTimeline({
      cwd: "/repo",
      prNumber: 5,
      repoOwner: "acme",
      repoName: "repo",
    });
    expect(timeline.error).toBeNull();
    expect(timeline.truncated).toBe(false);
    expect(timeline.items).toHaveLength(51);
    expect(timeline.items[0]).toMatchObject({ kind: "comment", id: "1", body: "comment-1" });
    expect(timeline.items.at(-1)).toMatchObject({ kind: "comment", id: "51", body: "comment-51" });
    expect(calls.some((args) => args[1]?.includes("page=2"))).toBe(true);
  });

  it("classifies a forbidden timeline error and recovers on the next request", async () => {
    let shouldFail = true;
    const { service } = makeService((args) => {
      if (args[0] === "pr" && args[1] === "5") return json(view);
      if (
        args[0] === "api" &&
        (args[1].includes("issues/5/comments") || args[1].includes("pulls/5/reviews"))
      ) {
        if (shouldFail) {
          throw new TeaCommandError({ args, cwd: "/repo", exitCode: 1, stderr: "403 Forbidden" });
        }
        return args[1].includes("issues/5/comments") ? json([comment(1)]) : json([]);
      }
      throw new Error(`unexpected tea call: ${args.join(" ")}`);
    });

    const failed = await service.getPullRequestTimeline({
      cwd: "/repo",
      prNumber: 5,
      repoOwner: "acme",
      repoName: "repo",
    });
    expect(failed.error).toMatchObject({ kind: "forbidden", message: "403 Forbidden" });
    shouldFail = false;
    service.invalidate({ cwd: "/repo" });
    const recovered = await service.getPullRequestTimeline({
      cwd: "/repo",
      prNumber: 5,
      repoOwner: "acme",
      repoName: "repo",
    });
    expect(recovered.error).toBeNull();
    expect(recovered.items).toEqual([expect.objectContaining({ id: "1", body: "comment-1" })]);
  });
});
