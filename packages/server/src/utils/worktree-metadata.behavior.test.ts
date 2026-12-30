import { mkdir, readFile, writeFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { createTempDir } from "../test-utils/temp-dir.js";
import { describe, expect, test } from "vitest";

import {
  branchNameFromRef,
  findPaseoWorktreeRootForCwd,
  getGitCommonDirForWorktreeRoot,
  getPaseoWorktreeMetadataPath,
  hasPaseoWorktreeMetadata,
  isMainCheckoutRoot,
  markPaseoWorktreeFirstAgentBranchAutoNameAttempted,
  pinPaseoWorktreeBranchIdentityIfMissing,
  rebindPaseoWorktreeChangeRequestHint,
  requirePaseoWorktreeBaseRefName,
  setPaseoWorktreeBaseRef,
  setPaseoWorktreeUntrustedSource,
  writePaseoWorktreeFirstAgentBranchAutoNameMetadata,
  type PaseoWorktreeUntrustedSource,
  getPaseoWorktreeChangeRequestHintForBranch,
  normalizeBaseRefName,
  readPaseoWorktreeMetadata,
  readPaseoWorktreeRuntimePort,
  writePaseoWorktreeMetadata,
  writePaseoWorktreeRuntimeMetadata,
} from "./worktree-metadata.js";

describe("Paseo worktree metadata", () => {
  test("normalizes qualified refs without losing branch names", () => {
    expect(branchNameFromRef("refs/heads/feature/one")).toBe("feature/one");
    expect(branchNameFromRef("refs/remotes/upstream/release/v2")).toBe("release/v2");
    expect(branchNameFromRef("origin/main")).toBe("main");
    expect(normalizeBaseRefName(" refs/remotes/upstream/main ")).toBe("main");
  });

  test("persists base and runtime metadata atomically and reads the runtime port", async () => {
    const root = await createTempDir("paseo-worktree-metadata-");
    await mkdir(join(root, ".git"));
    await writeFile(join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
    await expect(readPaseoWorktreeMetadata(root)).resolves.toBeNull();
    await expect(writePaseoWorktreeRuntimeMetadata(root, { worktreePort: 43123 })).rejects.toThrow(
      "Cannot persist worktree runtime metadata: missing base metadata",
    );
    await writePaseoWorktreeMetadata(root, {
      baseRefName: "refs/remotes/upstream/main",
      baseRef: "refs/remotes/upstream/main",
    });
    const base = { version: 1, baseRefName: "main", baseRef: "refs/remotes/upstream/main" };
    await expect(readPaseoWorktreeMetadata(root)).resolves.toEqual(base);
    await expect(writePaseoWorktreeRuntimeMetadata(root, { worktreePort: 0 })).rejects.toThrow(
      "Invalid worktree runtime port: 0",
    );
    await expect(readPaseoWorktreeMetadata(root)).resolves.toEqual(base);
    await writePaseoWorktreeRuntimeMetadata(root, { worktreePort: 43123 });

    await expect(readPaseoWorktreeMetadata(root)).resolves.toEqual({
      version: 2,
      baseRefName: "main",
      baseRef: "refs/remotes/upstream/main",
      runtime: { worktreePort: 43123 },
    });
    await expect(readPaseoWorktreeRuntimePort(root)).resolves.toBe(43123);
  });

  test("matches a change-request hint only for its bound local branch", () => {
    const target = {
      headRef: "feature/one",
      headRepositoryOwner: "Acme",
      changeRequestNumber: 17,
      localBranchName: "review-17",
    };
    const metadata = {
      version: 1 as const,
      baseRefName: "main",
      changeRequestLookupTarget: target,
    };

    expect(getPaseoWorktreeChangeRequestHintForBranch(metadata, "review-17")).toEqual(target);
    expect(getPaseoWorktreeChangeRequestHintForBranch(metadata, "feature/one")).toBeNull();
  });
});

async function linkedFixture() {
  const root = await createTempDir("metadata-layout-");
  const common = join(root, ".git");
  const admin = join(common, "worktrees", "review");
  const linked = join(root, "linked");
  await mkdir(admin, { recursive: true });
  await mkdir(linked);
  await writeFile(join(admin, "commondir"), "../..\n");
  await writeFile(join(linked, ".git"), "gitdir: ../.git/worktrees/review\n");
  return { root, common, admin, linked };
}

const provenance: PaseoWorktreeUntrustedSource = {
  kind: "change_request",
  forge: "gitea",
  number: 21,
  headRepository: "fork/repo",
};

describe("worktree identity across approval and automatic naming", () => {
  test("stores concurrent changes in the linked admin directory without changing parent ownership", async () => {
    const { root, common, admin, linked } = await linkedFixture();
    expect(await getGitCommonDirForWorktreeRoot(linked)).toBe(common);
    expect(await isMainCheckoutRoot(root)).toBe(true);
    expect(await isMainCheckoutRoot(linked)).toBe(false);
    expect(await getPaseoWorktreeMetadataPath(linked)).toBe(join(admin, "paseo", "worktree.json"));
    expect(await readPaseoWorktreeRuntimePort(linked)).toBeNull();
    await expect(requirePaseoWorktreeBaseRefName(linked)).rejects.toThrow(
      `Missing Paseo worktree base metadata: ${join(admin, "paseo", "worktree.json")}`,
    );
    await writePaseoWorktreeMetadata(linked, {
      baseRefName: "main",
      worktreeManagerPluginId: "custom",
    });
    await Promise.all([
      writePaseoWorktreeRuntimeMetadata(linked, { worktreePort: 43210 }),
      writePaseoWorktreeFirstAgentBranchAutoNameMetadata(linked, {
        placeholderBranchName: "  placeholder  ",
      }),
      setPaseoWorktreeUntrustedSource(linked, provenance),
      setPaseoWorktreeBaseRef({ worktreeRoot: linked, baseRef: "refs/remotes/mirror/release" }),
    ]);
    const expected = {
      version: 2,
      baseRefName: "release",
      baseRef: "refs/remotes/mirror/release",
      worktreeManagerPluginId: "custom",
      runtime: { worktreePort: 43210 },
    };
    expect(await readPaseoWorktreeMetadata(linked)).toEqual({
      ...expected,
      untrustedSource: provenance,
      firstAgentBranchAutoName: { status: "pending", placeholderBranchName: "placeholder" },
    });
    expect(await requirePaseoWorktreeBaseRefName(linked)).toBe("release");
    const attemptedAt = "2026-12-29T00:00:00.000Z";
    const attempted = {
      ...expected,
      firstAgentBranchAutoName: {
        status: "attempted",
        placeholderBranchName: "placeholder",
        attemptedAt,
      },
    };
    expect(
      await markPaseoWorktreeFirstAgentBranchAutoNameAttempted(linked, { attemptedAt }),
    ).toEqual({ ...attempted, untrustedSource: provenance });
    expect(await setPaseoWorktreeUntrustedSource(linked, null)).toBe(true);
    expect(await setPaseoWorktreeUntrustedSource(linked, null)).toBe(false);
    expect(
      await markPaseoWorktreeFirstAgentBranchAutoNameAttempted(linked, {
        attemptedAt: "2026-12-30T00:00:00.000Z",
      }),
    ).toEqual(attempted);
    expect(await readPaseoWorktreeMetadata(linked)).toEqual(attempted);
    expect(await readPaseoWorktreeMetadata(root)).toBeNull();
    expect(await readdir(join(admin, "paseo"))).toEqual(["worktree.json"]);
  });

  test("pins a branch once, follows local renames but preserves a fork's actual head and request number", async () => {
    const { linked } = await linkedFixture();
    expect(await pinPaseoWorktreeBranchIdentityIfMissing(linked, "draft")).toBe(false);
    await writePaseoWorktreeMetadata(linked, { baseRefName: "main" });
    expect(await pinPaseoWorktreeBranchIdentityIfMissing(linked, "draft")).toBe(true);
    expect(await pinPaseoWorktreeBranchIdentityIfMissing(linked, "wrong")).toBe(false);
    expect(await rebindPaseoWorktreeChangeRequestHint(linked, "wrong", "other")).toBe(false);
    expect(await rebindPaseoWorktreeChangeRequestHint(linked, "draft", "feature/a")).toBe(true);
    expect((await readPaseoWorktreeMetadata(linked))?.changeRequestLookupTarget).toEqual({
      headRef: "feature/a",
      localBranchName: "feature/a",
    });
    const hint = { headRepositoryOwner: "Acme", headRef: "fix", changeRequestNumber: 21 };
    await writePaseoWorktreeMetadata(linked, {
      baseRefName: "main",
      changeRequestLookupTarget: hint,
      untrustedSource: provenance,
    });
    const original = await readPaseoWorktreeMetadata(linked);
    expect(getPaseoWorktreeChangeRequestHintForBranch(original, "fix")).toBeNull();
    expect(getPaseoWorktreeChangeRequestHintForBranch(original, "Acme/fix")).toEqual(hint);
    expect(await rebindPaseoWorktreeChangeRequestHint(linked, "acme/fix", "my-review")).toBe(true);
    expect(await readPaseoWorktreeMetadata(linked)).toEqual({
      version: 1,
      baseRefName: "main",
      changeRequestLookupTarget: { ...hint, localBranchName: "my-review" },
      untrustedSource: provenance,
    });
  });

  test("does not recreate missing metadata on approval and stops discovery at a broken nested checkout", async () => {
    const { root, linked } = await linkedFixture();
    const absent = join(root, "absent");
    expect(await setPaseoWorktreeUntrustedSource(absent, provenance)).toBe(false);
    expect(await setPaseoWorktreeUntrustedSource(linked, provenance)).toBe(false);
    expect(await markPaseoWorktreeFirstAgentBranchAutoNameAttempted(linked)).toBeNull();
    await expect(
      writePaseoWorktreeFirstAgentBranchAutoNameMetadata(linked, { placeholderBranchName: " " }),
    ).rejects.toThrow("Placeholder branch name is required");
    await expect(
      writePaseoWorktreeFirstAgentBranchAutoNameMetadata(linked, {
        placeholderBranchName: "draft",
      }),
    ).rejects.toThrow(
      "Cannot persist first-agent branch auto-name metadata: missing base metadata",
    );
    await writePaseoWorktreeMetadata(linked, { baseRefName: "main" });
    const nested = join(linked, "nested");
    await mkdir(nested);
    expect(await findPaseoWorktreeRootForCwd(nested)).toBe(linked);
    await writeFile(join(nested, ".git"), "invalid pointer\n");
    expect(await getGitCommonDirForWorktreeRoot(nested)).toBeNull();
    expect(await findPaseoWorktreeRootForCwd(nested)).toBeNull();
    await expect(setPaseoWorktreeUntrustedSource(nested, null)).rejects.toThrow(
      `Not a git repository: ${nested}`,
    );
  });

  test("rejects malformed or oversized replacements without losing a valid marker and recovers after disk corruption", async () => {
    const { linked } = await linkedFixture();
    await writePaseoWorktreeMetadata(linked, { baseRefName: "main" });
    const path = await getPaseoWorktreeMetadataPath(linked);
    const saved = await readFile(path, "utf8");
    for (const [baseRefName, reason] of [
      [" ", "Base branch is required"],
      ["HEAD", "Base branch cannot be HEAD"],
      ["main..topic", "Invalid base branch: main..topic"],
      ["topic@{1}", "Invalid base branch: topic@{1}"],
    ]) {
      await expect(writePaseoWorktreeMetadata(linked, { baseRefName })).rejects.toThrow(reason);
    }
    const oversized = "x".repeat(65537);
    await expect(writePaseoWorktreeMetadata(linked, { baseRefName: oversized })).rejects.toThrow(
      `Invalid Paseo worktree metadata file: ${path}`,
    );
    expect(await readFile(path, "utf8")).toBe(saved);
    await writeFile(path, oversized);
    expect(await hasPaseoWorktreeMetadata(linked)).toBe(false);
    await expect(readPaseoWorktreeMetadata(linked)).rejects.toThrow(
      `Invalid Paseo worktree metadata file: ${path}`,
    );
    await writePaseoWorktreeMetadata(linked, { baseRefName: "release" });
    expect(await requirePaseoWorktreeBaseRefName(linked)).toBe("release");
  });
});
