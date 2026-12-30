import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BranchAlreadyCheckedOutError,
  createWorktree,
  deletePaseoWorktree,
  type DeletePaseoWorktreeOptions,
  getPaseoWorktreesRoot,
  getGitCommonDir,
  isPaseoOwnedWorktreeCwd,
  listPaseoWorktrees,
  readWorktreeRegistration,
  resolveGitRefUntrustedSource,
  rollbackCreatedPaseoWorktree,
  setBranchUntrustedSource,
  setRemoteUntrustedSource,
  type WorktreeSource,
  listGitWorktrees,
  readWorktreeHead,
  readWorktreeHeadReference,
  resolveDefaultWorktreePath,
  runPluginWorktreeManagerCheckout,
  UnknownBranchError,
  InvalidGitBranchNameError,
} from "./worktree.js";
import { createIsolatedGitEnv, isolateTestGitEnv } from "./git-test-env.js";
import { createTempDirSync } from "../test-utils/temp-dir.js";

import { CheckoutReadSession } from "./checkout-read-session.js";
import {
  readPaseoWorktreeMetadata,
  type PaseoWorktreeUntrustedSource,
} from "./worktree-metadata.js";
import type { PluginWorktreeManagerRuntime } from "../server/plugins/runtime.js";

interface RepositoryFixture {
  root: string;
  repo: string;
  worktreesRoot: string;
  head: string;
}

beforeEach(() => {
  const restore = isolateTestGitEnv();
  vi.stubEnv("GIT_ALLOW_PROTOCOL", "");
  vi.stubEnv("GIT_TERMINAL_PROMPT", "0");
  vi.stubEnv("DBUS_SESSION_BUS_ADDRESS", "unix:path=/dev/null");
  vi.stubEnv("LC_ALL", "C");
  return restore;
});
afterEach(() => {
  vi.unstubAllEnvs();
});

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-c", "commit.gpgSign=false", ...args], {
    cwd,
    env: createIsolatedGitEnv(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function createRepository(): RepositoryFixture {
  const root = createTempDirSync("worktree-upstream-f70-");
  vi.stubEnv("HOME", root);
  vi.stubEnv("XDG_CONFIG_HOME", root);
  vi.stubEnv("PASEO_HOME", join(root, "home"));
  const repo = join(root, "repo");
  const worktreesRoot = join(root, "managed-worktrees");
  mkdirSync(repo);
  git(repo, ["init", "-b", "main"]);
  git(repo, ["config", "--local", "protocol.allow", "never"]);
  git(repo, ["config", "--local", "user.name", "Upstream F70"]);
  git(repo, ["config", "--local", "user.email", "upstream-f70@example.test"]);
  writeFileSync(join(repo, "README.md"), "base\n");
  git(repo, ["add", "README.md"]);
  git(repo, ["commit", "-m", "base"]);
  return { root, repo, worktreesRoot, head: git(repo, ["rev-parse", "HEAD"]).trim() };
}

describe("worktree upstream F70", () => {
  it("creates a branch-off worktree, reuses the branch with a unique path, and lists both worktrees", async () => {
    const fixture = createRepository();
    const first = await createWorktree({
      cwd: fixture.repo,
      worktreeSlug: "feature",
      source: { kind: "branch-off", baseBranch: "main", branchName: "feature" },
      worktreesRoot: fixture.worktreesRoot,
    });
    writeFileSync(join(first.worktreePath, "README.md"), "feature work\n");
    git(first.worktreePath, ["commit", "-am", "advance feature"]);
    const tip = git(first.worktreePath, ["rev-parse", "HEAD"]).trim();
    const nextPath = await resolveDefaultWorktreePath({
      cwd: fixture.repo,
      worktreeSlug: "feature",
      worktreesRoot: fixture.worktreesRoot,
    });
    expect(nextPath).toBe(
      join(
        await getPaseoWorktreesRoot(fixture.repo, undefined, fixture.worktreesRoot),
        "feature-1",
      ),
    );

    const second = await createWorktree({
      cwd: fixture.repo,
      worktreeSlug: "feature",
      source: { kind: "branch-off", baseBranch: "main", branchName: "feature" },
      worktreesRoot: fixture.worktreesRoot,
    });
    expect(first).toMatchObject({ branchName: "feature" });
    expect(second).toMatchObject({ branchName: "feature-1" });
    expect(second.worktreePath).toBe(nextPath);
    expect(git(second.worktreePath, ["branch", "--show-current"]).trim()).toBe("feature-1");
    expect(readFileSync(join(fixture.repo, "README.md"), "utf8")).toBe("base\n");
    expect(readFileSync(join(second.worktreePath, "README.md"), "utf8")).toBe("feature work\n");

    const worktrees = await listGitWorktrees({ cwd: second.worktreePath });
    expect(worktrees).toHaveLength(3);
    expect(worktrees[0]).toMatchObject({
      path: fixture.repo,
      branchName: "main",
      head: fixture.head,
      containsCwd: false,
    });
    expect(worktrees).toContainEqual(
      expect.objectContaining({
        path: first.worktreePath,
        branchName: "feature",
        head: tip,
        containsCwd: false,
      }),
    );
    expect(worktrees).toContainEqual(
      expect.objectContaining({
        path: second.worktreePath,
        branchName: "feature-1",
        head: tip,
        containsCwd: true,
      }),
    );
  });

  it("creates a checkout-branch copy, refuses dirty archive, then removes it forcibly", async () => {
    const fixture = createRepository();
    const created = await createWorktree({
      cwd: fixture.repo,
      worktreeSlug: "main-copy",
      source: { kind: "checkout-branch", branchName: "main" },
      worktreesRoot: fixture.worktreesRoot,
    });
    expect(created.branchName).toBe("main-1");
    expect(await readWorktreeHead(created.worktreePath)).toBe(fixture.head);
    expect(await readWorktreeHeadReference(created.worktreePath)).toBe("refs/heads/main-1");

    writeFileSync(join(created.worktreePath, "dirty.txt"), "uncommitted\n");
    await expect(
      deletePaseoWorktree({
        cwd: fixture.repo,
        worktreePath: created.worktreePath,
        worktreesBaseRoot: fixture.worktreesRoot,
        force: false,
        teardownCwds: [],
      }),
    ).rejects.toThrow("The worktree has uncommitted changes.");
    expect(existsSync(created.worktreePath)).toBe(true);
    expect(readFileSync(join(created.worktreePath, "dirty.txt"), "utf8")).toBe("uncommitted\n");

    await deletePaseoWorktree({
      cwd: fixture.repo,
      worktreePath: created.worktreePath,
      worktreesBaseRoot: fixture.worktreesRoot,
      force: true,
      teardownCwds: [],
    });
    expect(existsSync(created.worktreePath)).toBe(false);
    expect(await readWorktreeHead(created.worktreePath)).toBeNull();
    expect(await readWorktreeHeadReference(created.worktreePath)).toBeNull();
    expect(git(fixture.repo, ["rev-parse", `refs/paseo/kept-commits/${fixture.head}`]).trim()).toBe(
      fixture.head,
    );
    expect((await listGitWorktrees({ cwd: fixture.repo })).map((entry) => entry.path)).toEqual([
      fixture.repo,
    ]);
  });

  it("restores a detached commit and cleans it without creating a local branch", async () => {
    const fixture = createRepository();
    const created = await createWorktree({
      cwd: fixture.repo,
      worktreeSlug: "detached",
      source: { kind: "restore-commit", commit: fixture.head, baseRef: "main" },
      worktreesRoot: fixture.worktreesRoot,
    });
    expect(created.branchName).toBeNull();
    expect(await readWorktreeHead(created.worktreePath)).toBe(fixture.head);
    expect(await readWorktreeHeadReference(created.worktreePath)).toBe(fixture.head);
    expect(git(created.worktreePath, ["branch", "--show-current"]).trim()).toBe("");

    await deletePaseoWorktree({
      cwd: fixture.repo,
      worktreePath: created.worktreePath,
      worktreesBaseRoot: fixture.worktreesRoot,
      force: false,
      teardownCwds: [],
    });
    expect(existsSync(created.worktreePath)).toBe(false);
    expect(git(fixture.repo, ["for-each-ref", "--format=%(refname)", "refs/heads"]).trim()).toBe(
      "refs/heads/main",
    );
  });

  it("recovers after invalid and conflicting creation requests without leaving managed worktrees", async () => {
    const fixture = createRepository();
    await expect(
      createWorktree({
        cwd: fixture.repo,
        worktreeSlug: "invalid",
        source: { kind: "branch-off", baseBranch: "main", branchName: "bad..branch" },
        worktreesRoot: fixture.worktreesRoot,
      }),
    ).rejects.toBeInstanceOf(InvalidGitBranchNameError);
    await expect(
      createWorktree({
        cwd: fixture.repo,
        worktreeSlug: "missing",
        source: { kind: "checkout-branch", branchName: "missing/branch" },
        worktreesRoot: fixture.worktreesRoot,
      }),
    ).rejects.toBeInstanceOf(UnknownBranchError);
    await expect(
      createWorktree({
        cwd: fixture.repo,
        worktreeSlug: "restore-main",
        source: { kind: "restore", branchName: "main", baseRef: "main" },
        worktreesRoot: fixture.worktreesRoot,
      }),
    ).rejects.toBeInstanceOf(BranchAlreadyCheckedOutError);

    expect((await listGitWorktrees({ cwd: fixture.repo })).map((entry) => entry.path)).toEqual([
      fixture.repo,
    ]);
    const recovered = await createWorktree({
      cwd: fixture.repo,
      worktreeSlug: "recovered",
      source: { kind: "branch-off", baseBranch: "main", branchName: "feature/recovered" },
      worktreesRoot: fixture.worktreesRoot,
    });
    expect(recovered.branchName).toBe("feature/recovered");
    expect(existsSync(recovered.worktreePath)).toBe(true);
    writeFileSync(join(recovered.worktreePath, "saved.txt"), "preserve this tip\n");
    git(recovered.worktreePath, ["add", "saved.txt"]);
    git(recovered.worktreePath, ["commit", "-m", "save before archive"]);
    const saved = git(recovered.worktreePath, ["rev-parse", "HEAD"]).trim();
    const restore = () =>
      createWorktree({
        cwd: fixture.repo,
        worktreeSlug: "recovered",
        source: { kind: "restore", branchName: "feature/recovered", baseRef: "main" },
        worktreesRoot: fixture.worktreesRoot,
      });
    await expect(restore()).rejects.toMatchObject({
      code: "branch_already_checked_out",
      branchName: "feature/recovered",
    });
    expect(await readWorktreeHead(recovered.worktreePath)).toBe(saved);
    await deletePaseoWorktree({
      cwd: fixture.repo,
      worktreePath: recovered.worktreePath,
      worktreesBaseRoot: fixture.worktreesRoot,
      force: false,
      teardownCwds: [],
    });
    expect(existsSync(recovered.worktreePath)).toBe(false);
    const restored = await restore();
    expect(restored.worktreePath).toBe(recovered.worktreePath);
    expect(restored.branchName).toBe("feature/recovered");
    expect(await readWorktreeHead(restored.worktreePath)).toBe(saved);
    expect(readFileSync(join(restored.worktreePath, "saved.txt"), "utf8")).toBe(
      "preserve this tip\n",
    );
  });

  it("rolls back a newly tracked branch on a path collision and can retry without losing the source ref", async () => {
    const { repo, root, worktreesRoot, head } = createRepository();
    // Only the cached tracking ref is available; all Git transports are disabled.
    git(repo, ["remote", "add", "mirror", join(root, "offline-mirror")]);
    git(repo, ["update-ref", "refs/remotes/mirror/review", head]);
    const path = join(root, "review");
    mkdirSync(path);
    const blocker = join(path, "existing.txt");
    writeFileSync(blocker, "user file\n");
    const checkout = () =>
      createWorktree({
        cwd: repo,
        worktreePath: path,
        worktreeSlug: "review",
        worktreesRoot,
        source: { kind: "checkout-branch", branchName: "review" },
      });
    await expect(checkout()).rejects.toThrow("already exists");
    expect(readFileSync(blocker, "utf8")).toBe("user file\n");
    expect(git(repo, ["branch", "--list", "review"])).toBe("");
    expect(git(repo, ["rev-parse", "refs/remotes/mirror/review"]).trim()).toBe(head);
    unlinkSync(blocker);
    expect(await checkout()).toMatchObject({ worktreePath: path, branchName: "review" });
    expect(git(path, ["rev-parse", "--symbolic-full-name", "@{upstream}"]).trim()).toBe(
      "refs/remotes/mirror/review",
    );
    expect(await readWorktreeHead(path)).toBe(head);
  });

  it("rolls back the manager's wrong detached checkout, adopts a retry, and protects it from reuse", async () => {
    const { repo, root, head, worktreesRoot } = createRepository();
    git(repo, ["commit", "--allow-empty", "-m", "newer commit"]);
    const newer = git(repo, ["rev-parse", "HEAD"]).trim();
    const path = join(root, "manager-checkout");
    const pluginId = "fixture";
    const removeWorktree = vi.fn(async () => null);
    const worktreeManagers = { hasWorktreeManager: () => true, removeWorktree };
    const restore = (commit: string | null) =>
      runPluginWorktreeManagerCheckout({
        cwd: repo,
        operation: "restore",
        untrusted: false,
        paseoHome: join(root, "home"),
        worktreesBaseRoot: worktreesRoot,
        worktreeManagers,
        source: { kind: "restore-commit", commit: head, baseRef: "refs/heads/main" },
        run: async () => {
          if (commit !== null) git(repo, ["worktree", "add", "--detach", path, commit]);
          return { path, pluginId };
        },
      });
    await expect(restore(newer)).rejects.toThrow(
      `Plugin fixture did not restore the expected detached commit ${head}`,
    );
    expect(removeWorktree).toHaveBeenCalledExactlyOnceWith(
      { path, repoRoot: repo, branch: null, reason: "rollback", force: true, untrusted: false },
      expect.objectContaining({ preferredPluginId: pluginId }),
    );
    expect(existsSync(path)).toBe(false);
    expect((await listGitWorktrees({ cwd: repo })).map((entry) => entry.path)).toEqual([repo]);
    expect(await restore(head)).toEqual({
      branchName: null,
      worktreePath: path,
      comparisonBaseRef: "refs/heads/main",
      worktreeManagerPluginId: pluginId,
    });
    writeFileSync(join(path, "local.txt"), "do not remove\n");
    await expect(restore(null)).rejects.toThrow(
      `Plugin fixture returned an already-existing worktree: ${path}`,
    );
    expect(removeWorktree).toHaveBeenCalledTimes(1);
    expect(await readWorktreeHeadReference(path)).toBe(head);
    expect(readFileSync(join(path, "local.txt"), "utf8")).toBe("do not remove\n");
    await deletePaseoWorktree({
      cwd: repo,
      worktreePath: path,
      worktreesBaseRoot: worktreesRoot,
      worktreeManagers,
      teardownCwds: [],
      force: true,
    });
    expect(removeWorktree).toHaveBeenLastCalledWith(
      { path, repoRoot: repo, branch: null, reason: "archive", force: true, untrusted: false },
      expect.objectContaining({ preferredPluginId: pluginId }),
    );
    expect(existsSync(path)).toBe(false);
    expect(await readWorktreeHead(repo)).toBe(newer);
  });
});

const provenance: PaseoWorktreeUntrustedSource = {
  kind: "change_request",
  forge: "gitea",
  number: 42,
  headRepository: "alice/fork",
};

function changeRequestFixture() {
  const fixture = createRepository();
  const { root, repo } = fixture;
  vi.stubEnv("GIT_ALLOW_PROTOCOL", "file");
  git(repo, ["config", "--local", "protocol.file.allow", "always"]);
  const upstream = join(root, "upstream.git");
  const fork = join(root, "fork.git");
  git(root, ["init", "--bare", "-b", "main", upstream]);
  git(root, ["init", "--bare", "-b", "patch", fork]);
  git(repo, ["remote", "add", "-t", "main", "origin", upstream]);
  git(repo, ["push", "origin", "main"]);
  git(repo, ["checkout", "-b", "fixture-source"]);
  writeFileSync(join(repo, "README.md"), "from change request\n");
  git(repo, ["commit", "-am", "fixture change"]);
  const patch = git(repo, ["rev-parse", "HEAD"]).trim();
  git(repo, ["push", upstream, "HEAD:refs/pull/42/head"]);
  git(repo, ["push", fork, "HEAD:refs/heads/patch"]);
  git(repo, ["checkout", "main"]);
  git(repo, ["branch", "-D", "fixture-source"]);
  return { ...fixture, upstream, fork, patch };
}

describe("change request worktrees over local bare repositories", () => {
  it("falls back to the second ref and binds the exact base, push destination and provenance to the fork branch", async () => {
    const { repo, worktreesRoot, head, fork, patch } = changeRequestFixture();
    const source = {
      kind: "checkout-change-request",
      forge: "gitea",
      changeRequestNumber: 42,
      headRef: "patch",
      headRepositoryOwner: "alice",
      baseRefName: "main",
      localBranchName: "review-42",
      pushRemoteUrl: fork,
      untrustedSource: provenance,
      checkoutRefs: [
        { remoteRef: "refs/merge-requests/42/head" },
        { remoteRef: "refs/pull/42/head" },
      ],
    } satisfies WorktreeSource;
    const created = await createWorktree({
      cwd: repo,
      worktreesRoot,
      worktreeSlug: "review",
      source,
    });
    expect(created).toMatchObject({
      branchName: "review-42",
      comparisonBaseRef: "refs/remotes/origin/main",
    });
    expect(await readWorktreeHead(created.worktreePath)).toBe(patch);
    expect(readFileSync(join(created.worktreePath, "README.md"), "utf8")).toBe(
      "from change request\n",
    );
    expect(await readPaseoWorktreeMetadata(created.worktreePath)).toMatchObject({
      baseRefName: "main",
      baseRef: "refs/remotes/origin/main",
      changeRequestLookupTarget: {
        headRef: "patch",
        headRepositoryOwner: "alice",
        changeRequestNumber: 42,
        localBranchName: "review-42",
      },
    });
    const remote = git(repo, ["config", "--get", "branch.review-42.pushRemote"]).trim();
    expect(remote).toMatch(/^paseo-pr-42-[a-f0-9]{64}$/);
    expect(git(repo, ["remote", "get-url", remote]).trim()).toBe(fork);
    expect(git(repo, ["config", "--get", `remote.${remote}.push`]).trim()).toBe(
      "HEAD:refs/heads/patch",
    );
    expect(git(repo, ["config", "--get", `remote.${remote}.fetch`]).trim()).toBe(
      `+refs/heads/patch:refs/remotes/${remote}/patch`,
    );
    expect(git(created.worktreePath, ["rev-parse", "--symbolic-full-name", "@{u}"]).trim()).toBe(
      `refs/remotes/${remote}/patch`,
    );
    for (const ref of ["review-42", `refs/remotes/${remote}/patch`, `${remote}/patch`]) {
      expect(await resolveGitRefUntrustedSource({ cwd: repo, ref })).toEqual(provenance);
    }
    git(repo, ["branch", "--track", "derived", "review-42"]);
    expect(await resolveGitRefUntrustedSource({ cwd: repo, ref: "refs/heads/derived" })).toEqual(
      provenance,
    );
    expect(await readWorktreeHead(repo)).toBe(head);
    await deletePaseoWorktree({
      cwd: repo,
      worktreePath: created.worktreePath,
      worktreesBaseRoot: worktreesRoot,
      force: false,
      teardownCwds: [],
    });
    expect(await resolveGitRefUntrustedSource({ cwd: repo, ref: "derived" })).toEqual(provenance);
    expect(git(repo, ["rev-parse", "refs/heads/review-42"]).trim()).toBe(patch);
  });

  it("reports exhausted ref candidates then widens a narrow fetch config once when a same-repo head becomes available", async () => {
    const { repo, worktreesRoot, upstream, patch } = changeRequestFixture();
    const checkout = () =>
      createWorktree({
        cwd: repo,
        worktreesRoot,
        worktreeSlug: "topic",
        source: {
          kind: "checkout-github-pr",
          githubPrNumber: 55,
          headRef: "topic",
          localBranchName: "review-55",
          baseRefName: "main",
          trackOriginHead: true,
          checkoutRefs: [
            { remoteRef: "refs/pull/55/head" },
            { remoteName: "origin", remoteRef: "refs/heads/topic" },
          ],
        },
      });
    await expect(checkout()).rejects.toThrow(
      "Unable to fetch change request refs into refs/heads/review-55: origin refs/pull/55/head, origin refs/heads/topic",
    );
    expect(git(repo, ["branch", "--list", "review-55"])).toBe("");
    expect(await listPaseoWorktrees({ cwd: repo, worktreesRoot })).toEqual([]);
    git(upstream, ["update-ref", "refs/heads/topic", patch]);
    const first = await checkout();
    const second = await checkout();
    expect([first.branchName, second.branchName]).toEqual(["review-55", "review-55-1"]);
    expect(git(repo, ["config", "--get-all", "remote.origin.fetch"]).trim().split("\n")).toEqual([
      "+refs/heads/main:refs/remotes/origin/main",
      "+refs/heads/topic:refs/remotes/origin/topic",
    ]);
    for (const created of [first, second]) {
      expect(await readWorktreeHead(created.worktreePath)).toBe(patch);
      expect(git(created.worktreePath, ["rev-parse", "--symbolic-full-name", "@{u}"]).trim()).toBe(
        "refs/remotes/origin/topic",
      );
      const remote = git(repo, [
        "config",
        "--get",
        `branch.${created.branchName}.pushRemote`,
      ]).trim();
      expect(git(repo, ["remote", "get-url", remote]).trim()).toBe(upstream);
      expect(git(repo, ["config", "--get", `remote.${remote}.push`]).trim()).toBe(
        "HEAD:refs/heads/topic",
      );
      expect(
        await resolveGitRefUntrustedSource({ cwd: repo, ref: created.branchName }),
      ).toBeUndefined();
    }
  });

  it("validates the manager checkout against the fetched change-request SHA and rolls back a mismatched branch before retry", async () => {
    const { repo, root, head, patch, worktreesRoot } = changeRequestFixture();
    const candidate = join(root, "plugin-review");
    const removeWorktree = vi
      .fn<PluginWorktreeManagerRuntime["removeWorktree"]>()
      .mockResolvedValue(null);
    const observed: string[] = [];
    const checkout = (branch: string, tip: string) =>
      runPluginWorktreeManagerCheckout({
        cwd: repo,
        operation: "create",
        untrusted: true,
        worktreesBaseRoot: worktreesRoot,
        paseoHome: join(root, "home"),
        worktreeManagers: { hasWorktreeManager: () => true, removeWorktree },
        source: {
          kind: "checkout-change-request",
          forge: "gitea",
          changeRequestNumber: 42,
          headRef: "patch",
          baseRefName: "main",
        },
        run: async ({ changeRequestHeadSha }) => {
          if (!changeRequestHeadSha) throw new Error("No resolved change-request head");
          observed.push(changeRequestHeadSha);
          git(repo, ["worktree", "add", "-b", branch, candidate, tip]);
          return { pluginId: "reviewer", path: candidate };
        },
      });
    await expect(checkout("wrong", head)).rejects.toThrow(
      `Plugin reviewer checked out ${head}, expected change request head ${patch}`,
    );
    expect(existsSync(candidate)).toBe(false);
    expect(removeWorktree).toHaveBeenCalledExactlyOnceWith(
      {
        repoRoot: repo,
        path: candidate,
        branch: "wrong",
        reason: "rollback",
        force: true,
        untrusted: true,
      },
      expect.objectContaining({ preferredPluginId: "reviewer" }),
    );
    expect(git(repo, ["rev-parse", "refs/paseo/change-requests/42"]).trim()).toBe(patch);
    expect(await checkout("right", patch)).toEqual({
      branchName: "right",
      worktreePath: candidate,
      comparisonBaseRef: "refs/remotes/origin/main",
      worktreeManagerPluginId: "reviewer",
    });
    expect(observed).toEqual([patch, patch]);
    expect(await readPaseoWorktreeMetadata(candidate)).toMatchObject({
      worktreeManagerPluginId: "reviewer",
      changeRequestLookupTarget: {
        headRef: "patch",
        changeRequestNumber: 42,
        localBranchName: "right",
      },
    });
  });

  it("follows local tracking chains without looping and rejects corrupt provenance until it is replaced", async () => {
    const { repo, root, head } = createRepository();
    git(repo, ["branch", "--track", "indirect", "main"]);
    git(repo, ["branch", "--track", "leaf", "indirect"]);
    git(repo, ["branch", "--set-upstream-to=leaf", "main"]);
    expect(await resolveGitRefUntrustedSource({ cwd: repo, ref: "leaf" })).toBeUndefined();
    git(repo, ["config", "--local", "branch.main.paseoUntrustedSource", "invalid"]);
    await expect(resolveGitRefUntrustedSource({ cwd: repo, ref: "leaf" })).rejects.toThrow(
      "Invalid untrusted source provenance in git config key branch.main.paseoUntrustedSource",
    );
    await setBranchUntrustedSource({ cwd: repo, branchName: "main", untrustedSource: provenance });
    expect(await resolveGitRefUntrustedSource({ cwd: repo, ref: "leaf" })).toEqual(provenance);
    git(repo, ["remote", "add", "paseo-pr-77", join(root, "archive", "old.git")]);
    git(repo, ["update-ref", "refs/remotes/paseo-pr-77/topic", head]);
    expect(await resolveGitRefUntrustedSource({ cwd: repo, ref: "paseo-pr-77/topic" })).toEqual({
      kind: "change_request",
      forge: "github",
      number: 77,
      headRepository: "archive/old",
    });
    await setRemoteUntrustedSource({
      cwd: repo,
      remoteName: "paseo-pr-77",
      untrustedSource: provenance,
    });
    expect(
      await resolveGitRefUntrustedSource({ cwd: repo, ref: "refs/remotes/paseo-pr-77/topic" }),
    ).toEqual(provenance);
    expect(
      await resolveGitRefUntrustedSource({ cwd: repo, ref: "paseo-pr-77/absent" }),
    ).toBeUndefined();
    expect(
      await resolveGitRefUntrustedSource({ cwd: repo, ref: "refs/tags/main" }),
    ).toBeUndefined();
  });
});

describe("recoverable worktree cleanup", () => {
  it("keeps a locked checkout registered on failed rollback, then restores the retained commit after unlocking", async () => {
    const { repo, head, worktreesRoot } = createRepository();
    const { worktreePath } = await createWorktree({
      cwd: repo,
      worktreesRoot,
      worktreeSlug: "locked",
      source: { kind: "restore-from-base", branchName: "main", baseRef: "refs/heads/main" },
    });
    expect(await readWorktreeHeadReference(worktreePath)).toBe("refs/heads/main-1");
    writeFileSync(join(worktreePath, "README.md"), "retained work\n");
    git(worktreePath, ["commit", "-am", "unique tip"]);
    const tip = git(worktreePath, ["rev-parse", "HEAD"]).trim();
    git(repo, ["worktree", "lock", "--reason", "offline storage", worktreePath]);
    const options: DeletePaseoWorktreeOptions = {
      cwd: repo,
      worktreePath,
      worktreesBaseRoot: worktreesRoot,
      force: false,
      teardownCwds: [],
    };
    const cause = new Error("setup refused");
    await expect(rollbackCreatedPaseoWorktree(options, cause)).rejects.toMatchObject({
      cause,
      message: expect.stringContaining(
        "setup refused; rollback also failed: Git command failed: git worktree remove",
      ),
      cleanupError: expect.objectContaining({ message: expect.stringContaining("locked") }),
    });
    expect(await readWorktreeHead(worktreePath)).toBe(tip);
    expect((await listGitWorktrees({ cwd: repo })).map((w) => w.path)).toEqual([
      repo,
      worktreePath,
    ]);
    git(repo, ["worktree", "unlock", worktreePath]);
    await deletePaseoWorktree(options);
    expect(existsSync(worktreePath)).toBe(false);
    git(repo, ["branch", "-D", "main-1"]);
    expect(git(repo, ["rev-parse", `refs/paseo/kept-commits/${tip}`]).trim()).toBe(tip);
    const restored = await createWorktree({
      cwd: repo,
      worktreesRoot,
      worktreeSlug: "locked",
      source: { kind: "restore-commit", commit: tip, baseRef: "main" },
    });
    expect(restored.worktreePath).toBe(worktreePath);
    expect(await readWorktreeHeadReference(worktreePath)).toBe(tip);
    expect(readFileSync(join(worktreePath, "README.md"), "utf8")).toBe("retained work\n");
    expect(await readWorktreeHead(repo)).toBe(head);
  });

  it("blocks plugin removal around nested linked checkouts and verifies actual removal before accepting a retry", async () => {
    const { root, repo, worktreesRoot, head } = createRepository();
    const worktreePath = join(root, "placed-by-plugin");
    const pluginId = "local-manager";
    const removeWorktree = vi
      .fn<PluginWorktreeManagerRuntime["removeWorktree"]>()
      .mockResolvedValueOnce({ pluginId })
      .mockImplementationOnce(async ({ path }) => {
        git(repo, ["worktree", "remove", path]);
        return { pluginId };
      });
    const worktreeManagers = { hasWorktreeManager: () => true, removeWorktree };
    const adopted = await runPluginWorktreeManagerCheckout({
      cwd: repo,
      operation: "restore",
      source: { kind: "restore-from-base", baseRef: "refs/heads/main", branchName: "managed" },
      untrusted: false,
      worktreesBaseRoot: worktreesRoot,
      paseoHome: join(root, "home"),
      worktreeManagers,
      run: async () => {
        git(repo, ["worktree", "add", "-b", "managed", worktreePath, head]);
        return { pluginId, path: worktreePath };
      },
    });
    expect(adopted).toEqual({
      worktreePath,
      branchName: "managed",
      comparisonBaseRef: "refs/heads/main",
      worktreeManagerPluginId: pluginId,
    });
    const nested = join(worktreePath, "nested");
    git(repo, ["worktree", "add", "--detach", nested, head]);
    writeFileSync(join(nested, "local.txt"), "must survive\n");
    const remove = () =>
      deletePaseoWorktree({
        cwd: repo,
        worktreePath,
        worktreesBaseRoot: worktreesRoot,
        worktreeManagers,
        force: true,
        teardownCwds: [],
      });
    await expect(remove()).rejects.toThrow(
      `Refusing to delete worktree ${worktreePath}: contains nested Git worktree ${nested}`,
    );
    expect(removeWorktree).not.toHaveBeenCalled();
    expect(readFileSync(join(nested, "local.txt"), "utf8")).toBe("must survive\n");
    unlinkSync(join(nested, "local.txt"));
    git(repo, ["worktree", "remove", nested]);
    await expect(remove()).rejects.toThrow(
      `Plugin ${pluginId} worktree.remove reported removed, but the directory still exists: ${worktreePath}`,
    );
    expect(await readWorktreeHead(worktreePath)).toBe(head);
    await remove();
    expect(removeWorktree).toHaveBeenCalledTimes(2);
    expect(removeWorktree).toHaveBeenLastCalledWith(
      {
        repoRoot: repo,
        path: worktreePath,
        branch: "managed",
        reason: "archive",
        force: true,
        untrusted: false,
      },
      expect.objectContaining({ preferredPluginId: pluginId }),
    );
    expect(existsSync(worktreePath)).toBe(false);
    expect((await listGitWorktrees({ cwd: repo })).map((w) => w.path)).toEqual([repo]);
  });

  it("scopes ownership to the repository and refreshes exact external registration after cleanup", async () => {
    const { root, repo, worktreesRoot, head } = createRepository();
    const other = join(root, "other");
    git(root, ["init", "-b", "main", other]);
    const candidate = join(root, "external checkout");
    const { worktreePath } = await createWorktree({
      cwd: repo,
      worktreesRoot,
      worktreeSlug: "external",
      worktreePath: candidate,
      source: { kind: "branch-off", baseBranch: "main", branchName: "external" },
    });
    const common = await getGitCommonDir(repo);
    const readSession = new CheckoutReadSession();
    const registration = await readWorktreeRegistration(repo, common, readSession);
    expect(await readWorktreeRegistration(worktreePath, common, readSession)).toBe(registration);
    expect(await registration.contains(worktreePath)).toBe(true);
    const subdir = join(worktreePath, "sub");
    mkdirSync(subdir);
    expect(await registration.contains(subdir)).toBe(false);
    expect(
      await isPaseoOwnedWorktreeCwd(subdir, {
        worktreesRoot,
        knownGitCommonDir: common,
        readSession,
      }),
    ).toMatchObject({ allowed: true, repoRoot: repo, worktreePath, worktreeRoot: root });
    const options: DeletePaseoWorktreeOptions = {
      cwd: repo,
      worktreePath,
      worktreesBaseRoot: worktreesRoot,
      force: true,
      teardownCwds: [],
    };
    await expect(
      deletePaseoWorktree({ ...options, cwd: other, registryProven: true }),
    ).rejects.toThrow("Refusing to delete non-Paseo worktree");
    expect(await readWorktreeHead(worktreePath)).toBe(head);
    await deletePaseoWorktree(options);
    const refreshed = await readWorktreeRegistration(repo, common, new CheckoutReadSession());
    expect(await refreshed.contains(worktreePath)).toBe(false);
    expect(await refreshed.contains(repo)).toBe(true);
    expect(await isPaseoOwnedWorktreeCwd(worktreePath, { worktreesRoot })).toMatchObject({
      allowed: false,
      worktreePath,
    });
  });

  it("refuses to archive a dirty initialized submodule and removes it after the nested file is restored", async () => {
    const { root, repo, worktreesRoot } = createRepository();
    vi.stubEnv("GIT_ALLOW_PROTOCOL", "file");
    git(repo, ["config", "--local", "protocol.file.allow", "always"]);
    const library = join(root, "library.git");
    git(root, ["clone", "--bare", "--no-local", repo, library]);
    git(repo, ["submodule", "add", library, "lib"]);
    git(repo, ["commit", "-m", "add local submodule"]);
    const { worktreePath } = await createWorktree({
      cwd: repo,
      worktreesRoot,
      worktreeSlug: "with-library",
      source: { kind: "branch-off", baseBranch: "main", branchName: "with-library" },
    });
    git(worktreePath, ["submodule", "update", "--init", "lib"]);
    const file = join(worktreePath, "lib", "README.md");
    writeFileSync(file, "unsaved\n");
    const options: DeletePaseoWorktreeOptions = {
      cwd: repo,
      worktreePath,
      worktreesBaseRoot: worktreesRoot,
      force: false,
      teardownCwds: [],
    };
    await expect(deletePaseoWorktree(options)).rejects.toThrow(
      "The worktree has uncommitted changes.",
    );
    expect(readFileSync(file, "utf8")).toBe("unsaved\n");
    git(join(worktreePath, "lib"), ["restore", "README.md"]);
    await deletePaseoWorktree(options);
    expect(existsSync(worktreePath)).toBe(false);
    expect(readFileSync(join(repo, "lib", "README.md"), "utf8")).toBe("base\n");
    expect(git(repo, ["status", "--porcelain"])).toBe("");
  });
});
