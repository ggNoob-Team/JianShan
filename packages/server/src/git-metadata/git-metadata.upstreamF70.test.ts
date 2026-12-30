import { afterEach, describe, expect, it } from "vitest";
import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { createGitMetadataReader, resolveGitDirsFromWorktreeRoot } from "./index.js";
import { runGitCommand } from "../utils/run-git-command.js";
import { createGitHubService } from "../services/github-service.js";
import type { GitMetadataReader } from "./index.js";
import type { GitHubCommandRunner } from "../services/github-service.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) removeTempDirSync(dir);
  }
});

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function createRepository(): string {
  const root = createTempDirSync("paseo-git-metadata-upstream-");
  tempDirs.push(root);
  const repo = join(root, "repo");
  git(root, ["init", "-b", "main", repo]);
  git(repo, ["config", "user.name", "Upstream F70"]);
  git(repo, ["config", "user.email", "upstream-f70@example.test"]);
  git(repo, ["remote", "add", "origin", "https://github.com/acme/repo.git"]);
  execFileSync("git", ["-C", repo, "config", "paseo.test", "value"]);
  return repo;
}

describe("git metadata upstream F70", () => {
  it("caches topology and config, then drops all repository snapshots on invalidation", async () => {
    const repo = createRepository();
    const reader = createGitMetadataReader();
    let gitCalls = 0;
    const countedRunGit = async (
      ...args: Parameters<typeof runGitCommand>
    ): Promise<Awaited<ReturnType<typeof runGitCommand>>> => {
      gitCalls += 1;
      return runGitCommand(...args);
    };

    const firstTopology = await reader.readTopology(repo, { runGit: countedRunGit });
    const secondTopology = await reader.readTopology(repo, { runGit: countedRunGit });
    expect(firstTopology).toEqual(secondTopology);
    expect(firstTopology?.commonDir).toBe(join(repo, ".git"));
    const callsAfterTopologyCache = gitCalls;
    expect(callsAfterTopologyCache).toBeGreaterThan(0);
    await reader.readTopology(repo, { runGit: countedRunGit });
    expect(gitCalls).toBe(callsAfterTopologyCache);

    reader.invalidateWorktree(repo, { commonDir: join(repo, ".git") });
    const afterDrop = await reader.readTopology(repo, { runGit: countedRunGit });
    expect(afterDrop).toEqual(firstTopology);
    expect(gitCalls).toBeGreaterThan(callsAfterTopologyCache);

    reader.clear();
    const afterClear = await reader.readTopology(repo, { runGit: countedRunGit });
    expect(afterClear).toEqual(firstTopology);
    expect(gitCalls).toBeGreaterThan(callsAfterTopologyCache);
  });

  it("reads real local config, refs, and head metadata without a network boundary", async () => {
    const repo = createRepository();
    const reader = createGitMetadataReader();
    const dirs = await reader.readTopology(repo, { runGit: runGitCommand });
    if (!dirs) throw new Error("metadata topology was not resolved");
    const config = await reader.readConfig(repo, dirs, { runGit: runGitCommand });
    const head = await reader.readHead(repo, dirs, { runGit: runGitCommand });
    const refs = await reader.readRefsSnapshot(repo, dirs, { runGit: runGitCommand, config });

    expect(config?.get("remote.origin.url")).toBe("https://github.com/acme/repo.git");
    expect(config?.get("paseo.test")).toBe("value");
    expect(head).toMatchObject({ kind: "unborn", branch: "main", headOid: null });
    expect(refs?.remotes).toEqual(["origin"]);
    expect(await resolveGitDirsFromWorktreeRoot(repo)).toMatchObject({
      gitDir: join(repo, ".git"),
    });
  });

  it("lets the forge service use the metadata reader to resolve origin setup automatically", async () => {
    const repo = createRepository();
    const calls: string[][] = [];
    const runner: GitHubCommandRunner = async (args) => {
      calls.push(args);
      return {
        stdout: JSON.stringify({ html_url: "https://github.com/acme/repo/pull/7", number: 7 }),
        stderr: "",
      };
    };
    const metadataReader: GitMetadataReader = createGitMetadataReader();
    const service = createGitHubService({
      runner,
      metadataReader,
      resolveGhPath: async () => "/usr/bin/gh",
      resolveRepoHost: async () => null,
    });

    await expect(
      service.createPullRequest({ cwd: repo, title: "Offline", head: "feature", base: "main" }),
    ).resolves.toEqual({
      url: "https://github.com/acme/repo/pull/7",
      number: 7,
    });
    expect(calls).toEqual([
      ["repo", "set-default", "--view"],
      [
        "api",
        "-X",
        "POST",
        "repos/acme/repo/pulls",
        "-f",
        "title=Offline",
        "-f",
        "head=feature",
        "-f",
        "base=main",
      ],
    ]);
  });
});
