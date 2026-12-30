import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { createGiteaService, type TeaCommandRunner } from "./gitea-service.js";
import { createGitHubService, type GitHubCommandRunner } from "./github-service.js";
import { createGitLabService, type GlabCommandRunner } from "./gitlab-service.js";
import {
  computeChecksStatus,
  createUnavailableSearchResult,
  normalizeForgeSearchKinds,
} from "./forge-service.js";

interface ForgeRepositoryFixture {
  tempDir: string;
  repoDir: string;
}

interface RecordedCall {
  args: string[];
  cwd: string;
  envOverlay?: Record<string, string>;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function configureRepository(cwd: string): void {
  git(cwd, ["config", "--local", "user.name", "Forge Flow Test"]);
  git(cwd, ["config", "--local", "user.email", "forge-flow@example.test"]);
  git(cwd, ["config", "--local", "commit.gpgSign", "false"]);
  git(cwd, ["config", "--local", "core.autocrlf", "false"]);
}

function createRepository(remoteUrl: string): ForgeRepositoryFixture {
  const tempDir = createTempDirSync("forge-git-flows-");
  const repoDir = join(tempDir, "repo");
  try {
    git(tempDir, ["init", "-b", "main", repoDir]);
    configureRepository(repoDir);
    git(repoDir, ["commit", "--allow-empty", "-m", "initial"]);
    git(repoDir, ["remote", "add", "origin", remoteUrl]);
    return { tempDir, repoDir };
  } catch (error) {
    removeTempDirSync(tempDir);
    throw error;
  }
}

function recordCall(
  calls: RecordedCall[],
  args: string[],
  options: { cwd: string; envOverlay?: Record<string, string> },
): void {
  calls.push({
    args: [...args],
    cwd: options.cwd,
    ...(options.envOverlay ? { envOverlay: { ...options.envOverlay } } : {}),
  });
}

describe("forge operations against isolated git checkouts", () => {
  let fixture: ForgeRepositoryFixture;

  beforeEach(() => {
    fixture = createRepository("https://github.com/acme/checkout-flow.git");
  });

  afterEach(() => {
    if (fixture) {
      removeTempDirSync(fixture.tempDir);
    }
  });

  it("creates a GitHub pull request from an origin slug and emits the expected API command", async () => {
    const calls: RecordedCall[] = [];
    const runner: GitHubCommandRunner = async (args, options) => {
      recordCall(calls, args, options);
      return {
        stdout: JSON.stringify({
          html_url: "https://github.com/acme/checkout-flow/pull/41",
          number: 41,
        }),
        stderr: "",
      };
    };
    const service = createGitHubService({
      runner,
      resolveGhPath: async () => "/usr/bin/gh",
      resolveRepoHost: async () => null,
    });

    await expect(
      service.createPullRequest({
        cwd: fixture.repoDir,
        title: "Add checkout flow",
        body: "Exercises the local forge boundary.",
        head: "feature/flow",
        base: "main",
      }),
    ).resolves.toEqual({ url: "https://github.com/acme/checkout-flow/pull/41", number: 41 });

    expect(calls).toEqual([
      {
        cwd: fixture.repoDir,
        args: ["repo", "set-default", "--view"],
      },
      {
        cwd: fixture.repoDir,
        args: [
          "api",
          "-X",
          "POST",
          "repos/acme/checkout-flow/pulls",
          "-f",
          "title=Add checkout flow",
          "-f",
          "head=feature/flow",
          "-f",
          "base=main",
          "-f",
          "body=Exercises the local forge boundary.",
        ],
      },
    ]);
  });

  it("creates a GitLab merge request and parses its iid from local fixture output", async () => {
    git(fixture.repoDir, [
      "remote",
      "set-url",
      "origin",
      "https://gitlab.example/acme/checkout-flow.git",
    ]);
    const calls: RecordedCall[] = [];
    const runner: GlabCommandRunner = async (args, options) => {
      recordCall(calls, args, options);
      return {
        stdout:
          "Merge request created: https://gitlab.example/acme/checkout-flow/-/merge_requests/19\n",
        stderr: "",
      };
    };
    const service = createGitLabService({
      runner,
      resolveGlabPath: async () => "/usr/bin/glab",
    });

    await expect(
      service.createPullRequest({
        cwd: fixture.repoDir,
        title: "Add GitLab flow",
        body: "Local output only.",
        head: "feature/glab",
        base: "main",
      }),
    ).resolves.toEqual({
      url: "https://gitlab.example/acme/checkout-flow/-/merge_requests/19",
      number: 19,
    });

    expect(calls).toEqual([
      {
        cwd: fixture.repoDir,
        args: [
          "mr",
          "create",
          "--title",
          "Add GitLab flow",
          "--description",
          "Local output only.",
          "--source-branch",
          "feature/glab",
          "--target-branch",
          "main",
          "--yes",
        ],
      },
    ]);
  });

  it("creates a Gitea pull request and parses its index from local fixture output", async () => {
    git(fixture.repoDir, [
      "remote",
      "set-url",
      "origin",
      "https://gitea.example/acme/checkout-flow.git",
    ]);
    const calls: RecordedCall[] = [];
    const runner: TeaCommandRunner = async (args, options) => {
      recordCall(calls, args, options);
      return {
        stdout: "Pull request created: https://gitea.example/acme/checkout-flow/pulls/7\n",
        stderr: "",
      };
    };
    const service = createGiteaService({
      runner,
      resolveTeaPath: async () => "/usr/bin/tea",
    });

    await expect(
      service.createPullRequest({
        cwd: fixture.repoDir,
        title: "Add Gitea flow",
        body: "Local output only.",
        head: "feature/tea",
        base: "main",
      }),
    ).resolves.toEqual({
      url: "https://gitea.example/acme/checkout-flow/pulls/7",
      number: 7,
    });

    expect(calls).toEqual([
      {
        cwd: fixture.repoDir,
        args: [
          "pr",
          "create",
          "--title",
          "Add Gitea flow",
          "--description",
          "Local output only.",
          "--head",
          "feature/tea",
          "--base",
          "main",
        ],
      },
    ]);
  });

  it("rejects malformed GitLab merge-request output after the command succeeds", async () => {
    git(fixture.repoDir, [
      "remote",
      "set-url",
      "origin",
      "https://gitlab.example/acme/checkout-flow.git",
    ]);
    const service = createGitLabService({
      runner: async () => ({ stdout: "created without a URL", stderr: "" }),
      resolveGlabPath: async () => "/usr/bin/glab",
    });

    await expect(
      service.createPullRequest({
        cwd: fixture.repoDir,
        title: "Malformed output",
        head: "feature/glab",
        base: "main",
      }),
    ).rejects.toThrow("no URL was returned by glab");
  });

  it("maps a GitLab fork merge request to checkout refs", async () => {
    git(fixture.repoDir, [
      "remote",
      "set-url",
      "origin",
      "https://gitlab.example/acme/checkout-flow.git",
    ]);
    const calls: RecordedCall[] = [];
    const runner: GlabCommandRunner = async (args, options) => {
      recordCall(calls, args, options);
      return {
        stdout: JSON.stringify({
          iid: 23,
          title: "Fork change",
          web_url: "https://gitlab.example/acme/checkout-flow/-/merge_requests/23",
          state: "opened",
          source_branch: "fork-feature",
          target_branch: "main",
          source_project_id: 200,
          target_project_id: 100,
        }),
        stderr: "",
      };
    };
    const service = createGitLabService({
      runner,
      resolveGlabPath: async () => "/usr/bin/glab",
    });

    await expect(
      service.getPullRequestCheckoutTarget({
        cwd: fixture.repoDir,
        number: 23,
        force: true,
        reason: "test",
      }),
    ).resolves.toEqual({
      number: 23,
      baseRefName: "main",
      headRefName: "fork-feature",
      checkoutRefs: [
        { remoteName: "origin", remoteRef: "refs/merge-requests/23/head" },
        { remoteName: "origin", remoteRef: "refs/heads/fork-feature" },
      ],
      headOwnerLogin: null,
      headRepositorySshUrl: null,
      headRepositoryUrl: null,
      headTrust: { trusted: false, headRepository: "unknown repository" },
      isCrossRepository: true,
      headRefKind: "branch",
    });
    expect(calls[0]?.args).toEqual(["mr", "view", "23", "-F", "json"]);
  });

  it("maps a Gitea fork pull request to checkout refs and owner metadata", async () => {
    git(fixture.repoDir, [
      "remote",
      "set-url",
      "origin",
      "https://gitea.example/acme/checkout-flow.git",
    ]);
    const calls: RecordedCall[] = [];
    const runner: TeaCommandRunner = async (args, options) => {
      recordCall(calls, args, options);
      if (args[0] === "pr") {
        return {
          stdout: JSON.stringify({
            index: 9,
            url: "https://gitea.example/acme/checkout-flow/pulls/9",
            title: "Fork change",
            state: "open",
            base: "main",
            head: "forker:feature",
          }),
          stderr: "",
        };
      }
      return {
        stdout: JSON.stringify({
          head: {
            ref: "feature",
            repo: {
              id: 200,
              ssh_url: "ssh://git@gitea.example/forker/checkout-flow.git",
              html_url: "https://gitea.example/forker/checkout-flow",
              owner: { login: "forker" },
            },
          },
          base: { repo: { id: 100, owner: { login: "acme" } } },
        }),
        stderr: "",
      };
    };
    const service = createGiteaService({
      runner,
      resolveTeaPath: async () => "/usr/bin/tea",
    });

    await expect(
      service.getPullRequestCheckoutTarget({
        cwd: fixture.repoDir,
        number: 9,
        force: true,
        reason: "test",
      }),
    ).resolves.toEqual({
      number: 9,
      baseRefName: "main",
      headRefName: "feature",
      checkoutRefs: [
        { remoteName: "origin", remoteRef: "refs/pull/9/head" },
        { remoteName: "upstream", remoteRef: "refs/pull/9/head" },
      ],
      headOwnerLogin: "forker",
      headRepositorySshUrl: "ssh://git@gitea.example/forker/checkout-flow.git",
      headRepositoryUrl: "https://gitea.example/forker/checkout-flow",
      headTrust: { trusted: false, headRepository: "forker/checkout-flow" },
      isCrossRepository: true,
      headRefKind: "branch",
    });
    expect(calls.map((call) => call.args)).toEqual([
      ["pr", "9", "-o", "json"],
      ["api", "repos/{owner}/{repo}/pulls/9"],
    ]);
  });

  it("preserves a Gitea pull-ref-only head in checkout targets", async () => {
    git(fixture.repoDir, [
      "remote",
      "set-url",
      "origin",
      "https://gitea.example/acme/checkout-flow.git",
    ]);
    const runner: TeaCommandRunner = async (args) => {
      if (args[0] === "pr") {
        return {
          stdout: JSON.stringify({
            index: 11,
            url: "https://gitea.example/acme/checkout-flow/pulls/11",
            title: "Detached change",
            state: "open",
            base: "main",
            head: "refs/pull/11/head",
          }),
          stderr: "",
        };
      }
      return {
        stdout: JSON.stringify({
          flow: 1,
          head: { ref: "refs/pull/11/head", repo: { id: 100 } },
          base: { repo: { id: 100 } },
        }),
        stderr: "",
      };
    };
    const service = createGiteaService({
      runner,
      resolveTeaPath: async () => "/usr/bin/tea",
    });

    const target = await service.getPullRequestCheckoutTarget({
      cwd: fixture.repoDir,
      number: 11,
      force: true,
      reason: "test",
    });
    expect(target.headRefName).toBe("refs/pull/11/head");
    expect(target.headRefKind).toBe("pull-ref");
    expect(target.isCrossRepository).toBe(false);
  });

  it("normalizes neutral forge search kinds and check-status precedence", () => {
    expect(normalizeForgeSearchKinds(["github-issue", "github-pr", "pr", "issue"])).toEqual([
      "issue",
      "change_request",
      "change_request",
      "issue",
    ]);
    expect(computeChecksStatus([])).toBe("none");
    expect(computeChecksStatus([{ name: "unit", status: "pending", url: null }])).toBe("pending");
    expect(
      computeChecksStatus([
        { name: "unit", status: "success", url: null },
        { name: "lint", status: "failure", url: null },
      ]),
    ).toBe("failure");
  });

  it("returns precise unavailable search state for a missing forge CLI", () => {
    expect(createUnavailableSearchResult("cli_missing")).toEqual({
      items: [],
      featuresEnabled: false,
      authState: "cli_missing",
      githubFeaturesEnabled: false,
    });
  });
});
