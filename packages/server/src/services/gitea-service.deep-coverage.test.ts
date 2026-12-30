import { describe, expect, it } from "vitest";
import {
  createGiteaService,
  detectGiteaFamilySoftware,
  type TeaCommandResult,
  type TeaCommandRunner,
} from "./gitea-service.js";

function ok(stdout: string): TeaCommandResult {
  return { stdout, stderr: "" };
}

function createService(responder: (args: string[]) => TeaCommandResult) {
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

const openPr = {
  index: "5",
  state: "open",
  author: "alice",
  url: "https://gitea.example.test/acme/repo/pulls/5",
  title: "Improve checkout",
  body: "body",
  mergeable: "true",
  base: "main",
  head: "feature/deep",
  created: "2026-12-28T00:00:00Z",
  updated: "2026-12-28T01:00:00Z",
  labels: "enhancement,review",
  comments: "2",
  ci: "success",
};

const pullRequestView = {
  id: 5,
  index: 5,
  title: "Improve checkout",
  state: "open",
  body: "body",
  url: openPr.url,
  base: "main",
  head: "feature/deep",
  headSha: "sha-5",
  diffUrl: `${openPr.url}.diff`,
  mergeable: true,
  hasMerged: false,
  mergedAt: null,
  closedAt: null,
  reviews: [],
  comments: [],
};

const combinedStatus = {
  state: "failure",
  sha: "sha-5",
  total_count: 2,
  statuses: [
    { id: 1, status: "success", target_url: "https://ci.test/unit", context: "unit" },
    { id: 2, status: "warning", target_url: "https://ci.test/lint", context: "lint" },
  ],
};

describe("Gitea service deep coverage", () => {
  it("lists PRs, maps current status checks, and resolves a fork checkout target", async () => {
    const { service, calls } = createService((args) => {
      if (args[0] === "pr" && args[1] === "list") return ok(JSON.stringify([openPr]));
      if (args[0] === "pr" && args[1] === "5") return ok(JSON.stringify(pullRequestView));
      if (args[0] === "api" && args[1].includes("/commits/"))
        return ok(JSON.stringify(combinedStatus));
      if (args[0] === "api" && args[1].includes("/pulls/5")) {
        return ok(
          JSON.stringify({
            head: {
              ref: "feature/deep",
              sha: "sha-5",
              repo: {
                id: 2,
                owner: { login: "alice" },
                ssh_url: "git@gitea.example.test:alice/repo.git",
                html_url: "https://gitea.example.test/alice/repo",
              },
            },
            base: { ref: "main", repo: { id: 1, owner: { login: "acme" } } },
          }),
        );
      }
      throw new Error(`unexpected tea call: ${args.join(" ")}`);
    });

    await expect(
      service.listPullRequests({ cwd: "/repo", query: "checkout", limit: 5 }),
    ).resolves.toEqual([
      expect.objectContaining({ number: 5, state: "open", labels: ["enhancement", "review"] }),
    ]);
    await expect(
      service.getCurrentPullRequestStatus({ cwd: "/repo", headRef: "feature/deep" }),
    ).resolves.toMatchObject({
      number: 5,
      checksStatus: "failure",
      checks: [
        { name: "unit", status: "success", checkRunId: 1 },
        { name: "lint", status: "failure", checkRunId: 2, traits: ["warning"] },
      ],
    });
    await expect(
      service.getPullRequestCheckoutTarget({ cwd: "/repo", number: 5 }),
    ).resolves.toMatchObject({
      isCrossRepository: true,
      headOwnerLogin: "alice",
      headRepositorySshUrl: "git@gitea.example.test:alice/repo.git",
      checkoutRefs: [
        { remoteName: "origin", remoteRef: "refs/pull/5/head" },
        { remoteName: "upstream", remoteRef: "refs/pull/5/head" },
      ],
    });
    expect(calls.some((args) => args[0] === "pr" && args[1] === "list")).toBe(true);
    expect(calls.some((args) => args[0] === "api" && args[1].includes("/commits/"))).toBe(true);
  });

  it("searches issues and PRs, creates a PR, and parses merge command status", async () => {
    const { service, calls } = createService((args) => {
      if (args[0] === "pr" && args[1] === "list") return ok(JSON.stringify([openPr]));
      if (args[0] === "issue" && args[1] === "list") {
        return ok(
          JSON.stringify([
            {
              index: "8",
              state: "open",
              author: "alice",
              url: "https://gitea.example.test/acme/repo/issues/8",
              title: "Bug",
              body: "bug body",
              labels: "bug",
              comments: "0",
              created: "2026-12-28T00:00:00Z",
              updated: "2026-12-28T01:00:00Z",
            },
          ]),
        );
      }
      if (args[0] === "pr" && args[1] === "create")
        return ok("Created #9\nhttps://gitea.example.test/acme/repo/pulls/9");
      if (args[0] === "pr" && args[1] === "merge") return ok("merged");
      throw new Error(`unexpected tea call: ${args.join(" ")}`);
    });

    const result = await service.searchIssuesAndPrs({
      cwd: "/repo",
      query: "",
      kinds: ["issue", "change_request"],
      limit: 5,
    });
    expect(result.items).toEqual([
      expect.objectContaining({ kind: "issue", number: 8, title: "Bug" }),
      expect.objectContaining({ kind: "change_request", number: 5, title: "Improve checkout" }),
    ]);
    await expect(
      service.createPullRequest({
        cwd: "/repo",
        title: "New",
        head: "feature/deep",
        base: "main",
        body: "body",
      }),
    ).resolves.toEqual({
      url: "https://gitea.example.test/acme/repo/pulls/9",
      number: 9,
    });
    await expect(
      service.mergePullRequest({
        cwd: "/repo",
        prNumber: 5,
        mergeMethod: "squash",
        status: {
          forgeSpecific: { forge: "gitea", mergeable: true, hasMerged: false, ciStatus: "success" },
        },
      }),
    ).resolves.toEqual({ success: true });
    expect(calls.some((args) => args[0] === "pr" && args[1] === "create")).toBe(true);
    expect(calls.some((args) => args[0] === "pr" && args[1] === "merge")).toBe(true);
  });

  it("detects Forgejo from an authenticated tea response and falls back to Gitea when inconclusive", async () => {
    const forgejoCalls: string[][] = [];
    await expect(
      detectGiteaFamilySoftware("forge.example.test", {
        runTea: async (args) => {
          forgejoCalls.push(args);
          if (args[0] === "login")
            return ok(JSON.stringify([{ name: "forge-login", url: "https://forge.example.test" }]));
          return { stdout: "HTTP/2 200\n", stderr: "" };
        },
      }),
    ).resolves.toBe("forgejo");
    expect(forgejoCalls).toEqual([
      ["login", "list", "-o", "json"],
      ["api", "--login", "forge-login", "-i", "/api/forgejo/v1/version"],
    ]);

    await expect(
      detectGiteaFamilySoftware("gitea.example.test", {
        runTea: async (args) => {
          if (args[0] === "login")
            return ok(JSON.stringify([{ name: "gitea-login", url: "https://gitea.example.test" }]));
          return { stdout: "HTTP/2 404\n", stderr: "" };
        },
      }),
    ).resolves.toBe("gitea");

    await expect(
      detectGiteaFamilySoftware("unknown.example.test", {
        runTea: async () => {
          throw new Error("tea unavailable");
        },
      }),
    ).resolves.toBe("gitea");
  });
});
