import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTempDirSync } from "../../../test-utils/temp-dir.js";
import { resolveManagedWorkspaceDirectory } from "../../../utils/managed-workspace.js";
import { runGitCommand } from "../../../utils/run-git-command.js";
import {
  deletePaseoWorktree,
  isPaseoOwnedWorktreeCwd,
  runWorktreeTeardownCommands,
  WorktreeTeardownError,
} from "../../../utils/worktree.js";
import {
  readPaseoWorktreeMetadata,
  setPaseoWorktreeUntrustedSource,
} from "../../../utils/worktree-metadata.js";
import type { ActiveWorkspaceRef, ArchiveDependencies } from "../../workspace-archive-service.js";
import {
  WorkspaceAutomationBlockedError,
  type UntrustedWorkspaceSource,
} from "../../workspace-automation-gate.js";
import { createWorkspaceArchive } from "../index.js";
import {
  backingKeyForPath,
  createBackingFromDescriptor,
  isBackingUnreferenced,
  resolveBackingDescriptorByPath,
  resolveKnownWorkspaceBackingPath,
  resolveWorkspaceBackingDescriptor,
  type WorkspaceBackingPrepareDisposalOptions,
} from "./backing.js";

// Only checkout I/O is simulated. Managed directory removal, ownership checks,
// realpath comparisons and the archive coordinator use their production implementations.
vi.mock("../../../utils/run-git-command.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/run-git-command.js")>()),
  runGitCommand: vi.fn(),
}));
vi.mock("../../../utils/worktree.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/worktree.js")>()),
  deletePaseoWorktree: vi.fn(),
  isPaseoOwnedWorktreeCwd: vi.fn(),
  runWorktreeTeardownCommands: vi.fn(),
}));
vi.mock("../../../utils/worktree-metadata.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/worktree-metadata.js")>()),
  readPaseoWorktreeMetadata: vi.fn(),
  setPaseoWorktreeUntrustedSource: vi.fn(),
}));

const foreign: UntrustedWorkspaceSource = {
  kind: "change_request",
  forge: "gitlab",
  number: 23,
  headRepository: "other/project",
};
const managedId = "wks_1234567890abcdef";
const directory = (workspaceId: string, cwd: string): ActiveWorkspaceRef => ({
  workspaceId,
  cwd,
  kind: "directory",
  worktreeRoot: null,
  mainRepoRoot: null,
  isPaseoOwnedWorktree: false,
});
const signal = () => new AbortController().signal;
async function noExternalCall(): Promise<never> {
  throw new Error("Unexpected provider operation");
}

function fixture() {
  const root = createTempDirSync("archive-backing-");
  const paseoHome = join(root, "home");
  const managed = resolveManagedWorkspaceDirectory(paseoHome, managedId);
  const repo = join(root, "main");
  const checkout = join(root, "linked");
  const first = join(checkout, "first");
  const second = join(checkout, "second");
  for (const path of [managed, repo, first, second]) mkdirSync(path, { recursive: true });
  const owned: ActiveWorkspaceRef = {
    workspaceId: "a",
    kind: "worktree",
    cwd: first,
    worktreeRoot: checkout,
    mainRepoRoot: repo,
    isPaseoOwnedWorktree: true,
    worktreeManagerPluginId: "manager",
  };
  const active: ActiveWorkspaceRef[] = [owned];
  const invalidate = vi.fn();
  const invalidateWorktrees = vi.fn();
  const scheduleRefreshForCwd = vi.fn();
  const archiveWorkspaceRecord = vi.fn<ArchiveDependencies["archiveWorkspaceRecord"]>(
    async (id) => {
      const index = active.findIndex((entry) => entry.workspaceId === id);
      if (index !== -1) active.splice(index, 1);
    },
  );
  const deps = {
    paseoHome,
    paseoWorktreesBaseRoot: join(root, "worktrees"),
    lifecycle: null,
    github: {
      listPullRequests: noExternalCall,
      listIssues: noExternalCall,
      getPullRequest: noExternalCall,
      getPullRequestHeadRef: noExternalCall,
      getPullRequestCheckoutTarget: noExternalCall,
      getCurrentPullRequestStatus: noExternalCall,
      getPullRequestTimeline: noExternalCall,
      getCheckDetails: noExternalCall,
      searchIssuesAndPrs: noExternalCall,
      createPullRequest: noExternalCall,
      mergePullRequest: noExternalCall,
      enablePullRequestAutoMerge: noExternalCall,
      disablePullRequestAutoMerge: noExternalCall,
      isAuthenticated: noExternalCall,
      invalidate,
    },
    workspaceGitService: { invalidateWorktrees, scheduleRefreshForCwd },
    projectConfigStore: { read: async () => ({ ok: true, config: null }) },
    agentManager: {
      listAgents: () => [],
      getAgent: () => null,
      archiveAgent: noExternalCall,
      archiveSnapshot: noExternalCall,
    },
    agentStorage: { listByWorkspace: async () => [] },
    findWorkspaceIdForCwd: async () => null,
    listActiveWorkspaces: async () => [...active],
    archiveWorkspaceRecord,
    emitWorkspaceUpdatesForWorkspaceIds: async () => {},
    markWorkspaceArchiving: vi.fn(),
    clearWorkspaceArchiving: vi.fn(),
    killTerminalsForWorkspace: vi
      .fn<ArchiveDependencies["killTerminalsForWorkspace"]>()
      .mockResolvedValue(undefined),
    assertWorkspaceAutomationAllowed: vi
      .fn<ArchiveDependencies["assertWorkspaceAutomationAllowed"]>()
      .mockResolvedValue(undefined),
    isCheckoutUntrusted: vi
      .fn<ArchiveDependencies["isCheckoutUntrusted"]>()
      .mockResolvedValue(false),
  } satisfies ArchiveDependencies;
  async function resolveBacking(workspace: ActiveWorkspaceRef) {
    const descriptor = await resolveWorkspaceBackingDescriptor(workspace, deps);
    return createBackingFromDescriptor(descriptor, deps);
  }
  const plan: WorkspaceBackingPrepareDisposalOptions = {
    teardownTargets: [{ workspaceId: "a", cwd: first }],
    checkoutWorkspaceIds: ["a"],
    requestId: "archive-1",
    checkpoint: vi.fn(),
  };
  return {
    root,
    repo,
    paseoHome,
    managed,
    checkout,
    first,
    second,
    owned,
    active,
    deps,
    resolveBacking,
    plan,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(readPaseoWorktreeMetadata).mockResolvedValue(null);
  vi.mocked(setPaseoWorktreeUntrustedSource).mockResolvedValue(true);
  vi.mocked(runWorktreeTeardownCommands).mockResolvedValue([]);
  vi.mocked(deletePaseoWorktree).mockResolvedValue(undefined);
  vi.mocked(isPaseoOwnedWorktreeCwd).mockResolvedValue({ allowed: false });
  vi.mocked(runGitCommand).mockRejectedValue(new Error("Unexpected Git read"));
});

describe("backing ownership and deletion guards", () => {
  it("treats path-only and nested placements as external, even under a managed parent or with an incorrect ownership flag", async () => {
    const { managed, root, paseoHome, plan, resolveBacking, deps } = fixture();
    const nested = join(managed, "nested");
    mkdirSync(nested);
    const outside = join(root, "outside");
    mkdirSync(outside);
    const byPath = await resolveBackingDescriptorByPath(managed, deps);
    expect(byPath).toMatchObject({
      path: managed,
      isPaseoOwnedDirectory: false,
      isPaseoOwnedWorktree: false,
      expectsPaseoOwnership: false,
      registryProven: false,
    });
    for (const path of [nested, outside]) {
      const file = join(path, "keep");
      writeFileSync(file, "user content");
      const workspace = { ...directory("wrong", path), isPaseoOwnedDirectory: true };
      expect(resolveKnownWorkspaceBackingPath(workspace, paseoHome)).toBe(path);
      const { backing, descriptor } = await resolveBacking(workspace);
      expect(descriptor.isPaseoOwnedDirectory).toBe(false);
      expect(backing.ownedByPaseo).toBe(false);
      expect(await backing.inspectDisposal({ signal: signal() })).toEqual([]);
      expect(await backing.prepareDisposal(plan)).toEqual({ status: "ready" });
      expect(await backing.dispose({ force: true, signal: signal() })).toEqual({
        status: "retained",
        reason: "External directory is not owned by Paseo.",
      });
      expect(readFileSync(file, "utf8")).toBe("user content");
    }
    expect(
      await resolveWorkspaceBackingDescriptor(directory("legacy", nested), deps),
    ).toMatchObject({ path: nested, isPaseoOwnedDirectory: false, expectsPaseoOwnership: false });
    expect(isPaseoOwnedWorktreeCwd).not.toHaveBeenCalled();
    expect(deletePaseoWorktree).not.toHaveBeenCalled();
    expect(runWorktreeTeardownCommands).not.toHaveBeenCalled();
  });

  it("distinguishes explicitly external worktrees from unproven legacy checkouts, then accepts a disk proof without upgrading it to registry proof", async () => {
    const { owned, checkout, repo, paseoHome, deps, plan, resolveBacking } = fixture();
    const external = { ...owned, isPaseoOwnedWorktree: false };
    expect(resolveKnownWorkspaceBackingPath(external, paseoHome)).toBe(checkout);
    const explicit = await resolveBacking(external);
    expect(explicit.backing.ownedByPaseo).toBe(false);
    expect(await explicit.backing.prepareDisposal(plan)).toEqual({ status: "ready" });
    expect(isPaseoOwnedWorktreeCwd).not.toHaveBeenCalled();
    const legacy = { ...owned, mainRepoRoot: null };
    expect(resolveKnownWorkspaceBackingPath(legacy, paseoHome)).toBeNull();
    const unresolved = await resolveBacking(legacy);
    expect(await unresolved.backing.prepareDisposal(plan)).toEqual({
      status: "failed",
      directoryLeftBehind: {
        path: checkout,
        reason:
          "no ownership proof (not under the Paseo worktrees root, no paseo/worktree.json marker, no registry record)",
      },
    });
    expect(await unresolved.backing.dispose({ force: true, signal: signal() })).toEqual({
      status: "retained",
      reason: "External directory is not owned by Paseo.",
    });
    expect(deletePaseoWorktree).not.toHaveBeenCalled();
    vi.mocked(isPaseoOwnedWorktreeCwd).mockResolvedValueOnce({
      allowed: true,
      worktreePath: checkout,
      repoRoot: repo,
      worktreeRoot: deps.paseoWorktreesBaseRoot,
    });
    const proven = await resolveBacking(legacy);
    expect(proven.descriptor).toEqual({
      path: checkout,
      mainRepoRoot: repo,
      paseoWorktreesRoot: deps.paseoWorktreesBaseRoot,
      isPaseoOwnedDirectory: false,
      isPaseoOwnedWorktree: true,
      expectsPaseoOwnership: true,
      registryProven: false,
      worktreeManagerPluginId: "manager",
      untrustedSource: null,
    });
    expect(await proven.backing.dispose({ force: false, signal: signal() })).toEqual({
      status: "disposed",
    });
    expect(deletePaseoWorktree).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        cwd: repo,
        worktreePath: checkout,
        registryProven: false,
        force: false,
        worktreesRoot: deps.paseoWorktreesBaseRoot,
      }),
    );
  });

  it("refuses a late write after empty inspection, reports counts and lets an explicit force remove only the managed root", async () => {
    const { managed, repo, resolveBacking, plan } = fixture();
    const { backing } = await resolveBacking({
      ...directory(managedId, managed),
      isPaseoOwnedDirectory: true,
    });
    expect(backing.ownedByPaseo).toBe(true);
    expect(backing.key).toBe(backingKeyForPath(join(managed, "x", "..")));
    expect(await backing.inspectDisposal({ signal: signal() })).toEqual([]);
    expect(await backing.prepareDisposal(plan)).toEqual({ status: "ready" });
    const file = join(managed, "new.txt");
    writeFileSync(file, "late content");
    expect(await backing.dispose({ force: false, signal: signal() })).toEqual({
      status: "retained",
      reason: "The workspace folder is not empty.",
    });
    expect(readFileSync(file, "utf8")).toBe("late content");
    expect(await backing.inspectDisposal({ signal: signal() })).toEqual([
      {
        code: "directory.not_empty",
        params: { entries: 1 },
        message: "This workspace's folder contains 1 item that will be permanently deleted.",
      },
    ]);
    mkdirSync(join(managed, "more"));
    expect(await backing.inspectDisposal({ signal: signal() })).toEqual([
      {
        code: "directory.not_empty",
        params: { entries: 2 },
        message: "This workspace's folder contains 2 items that will be permanently deleted.",
      },
    ]);
    expect(await backing.dispose({ force: true, signal: signal() })).toEqual({
      status: "disposed",
    });
    expect(existsSync(managed)).toBe(false);
    expect(existsSync(repo)).toBe(true);
    expect(await backing.inspectDisposal({ signal: signal() })).toEqual([]);
    expect(await backing.dispose({ force: false, signal: signal() })).toEqual({
      status: "disposed",
    });
    expect(runWorktreeTeardownCommands).not.toHaveBeenCalled();
    expect(setPaseoWorktreeUntrustedSource).not.toHaveBeenCalled();
  });

  it("rechecks ownership at removal and refuses a managed folder replaced by a symlink", async () => {
    const { managed, repo, resolveBacking } = fixture();
    const { backing } = await resolveBacking({
      ...directory(managedId, managed),
      isPaseoOwnedDirectory: true,
    });
    expect(backing.ownedByPaseo).toBe(true);
    renameSync(managed, `${managed}.saved`);
    writeFileSync(join(repo, "keep"), "must survive");
    symlinkSync(repo, managed, "junction");
    expect(await backing.dispose({ force: true, signal: signal() })).toEqual({
      status: "retained",
      reason: "Not a Paseo managed workspace directory.",
    });
    expect(readFileSync(join(managed, "keep"), "utf8")).toBe("must survive");
    expect(readFileSync(join(repo, "keep"), "utf8")).toBe("must survive");
  });

  it("preserves a backing for direct, nested and aliased references, not siblings with a common prefix", async () => {
    const { owned, root, checkout, first, second, deps } = fixture();
    const alias = join(root, "alias");
    symlinkSync(second, alias, "junction");
    const excluded = new Set([owned.workspaceId]);
    const sibling = directory("sibling", `${checkout}-sibling`);
    const shared = { ...owned, workspaceId: "b", cwd: second };
    expect(await isBackingUnreferenced([owned, shared], checkout, excluded, deps)).toBe(false);
    expect(
      await isBackingUnreferenced([directory("nested", first)], checkout, excluded, deps),
    ).toBe(false);
    expect(
      await isBackingUnreferenced([directory("linked", alias)], checkout, excluded, deps),
    ).toBe(false);
    expect(
      await isBackingUnreferenced([{ ...shared, worktreeRoot: root }], checkout, excluded, deps),
    ).toBe(false);
    expect(
      await isBackingUnreferenced([owned, shared, sibling], checkout, new Set(["a", "b"]), deps),
    ).toBe(true);
  });
});

function gitOutput(stdout: string) {
  return { stdout, stderr: "", truncated: false, exitCode: 0, signal: null };
}

describe("worktree archive gates", () => {
  it("inspects a shared checkout once for the last references and blocks the destructive operation before mutating records", async () => {
    const { deps, checkout, owned, active, second } = fixture();
    active.push({ ...owned, workspaceId: "b", cwd: second });
    writeFileSync(join(checkout, ".git"), "fixture");
    writeFileSync(join(checkout, "new.txt"), "first\r\nsecond");
    writeFileSync(join(checkout, "binary"), Buffer.from([1, 0, 2]));
    const archive = createWorkspaceArchive(deps);
    expect(await archive.inspect(["a"])).toEqual([{ workspaceId: "a", warnings: [], error: null }]);
    expect(runGitCommand).not.toHaveBeenCalled();
    const status = "R  renamed.txt\0original.txt\0?? new.txt\0?? binary\0";
    vi.mocked(runGitCommand)
      .mockResolvedValueOnce(gitOutput(status))
      .mockResolvedValueOnce(gitOutput(" 1 file changed, 3 insertions(+), 1 deletion(-)"));
    const warnings = [
      {
        code: "worktree.uncommitted_changes",
        params: { files: 3, additions: 5, deletions: 1 },
        message: "3 files have uncommitted changes that will be deleted.",
      },
    ];
    expect(await archive.inspect(["a", "b"])).toEqual([
      { workspaceId: "a", warnings, error: null },
      { workspaceId: "b", warnings, error: null },
    ]);
    expect(
      vi.mocked(runGitCommand).mock.calls.map(([args, options]) => [args, options.cwd]),
    ).toEqual([
      [
        ["status", "--porcelain", "-z", "--untracked-files=all", "--ignore-submodules=none"],
        checkout,
      ],
      [["diff", "--shortstat", "HEAD"], checkout],
    ]);
    active.pop();
    const request = {
      scope: { kind: "workspace", workspaceId: "a" },
      requestId: "check-again",
    } satisfies Parameters<typeof archive.archive>[0];
    expect(await archive.archive(request)).toEqual({
      status: "blocked",
      warnings: [
        {
          code: "check_failed",
          message: "Git could not check the worktree for uncommitted changes.",
        },
      ],
    });
    expect(deps.markWorkspaceArchiving).not.toHaveBeenCalled();
    expect(deps.archiveWorkspaceRecord).not.toHaveBeenCalled();
    expect(deps.killTerminalsForWorkspace).not.toHaveBeenCalled();
    expect(deletePaseoWorktree).not.toHaveBeenCalled();
    expect(active).toEqual([owned]);
  });

  it("rechecks live references after teardown and retains a checkout when a nested workspace arrived during archive", async () => {
    const { active, first, second, deps, checkout } = fixture();
    const nested = directory("new", second);
    vi.mocked(runWorktreeTeardownCommands).mockImplementationOnce(async () => {
      active.push(nested);
      return [];
    });
    const archive = createWorkspaceArchive(deps);
    const outcome = await archive.archive({
      scope: { kind: "workspace", workspaceId: "a" },
      requestId: "race",
      force: true,
    });
    expect(outcome).toEqual({
      status: "archived",
      archivedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      archivedWorkspaceIds: ["a"],
      archivedAgentIds: [],
      removedDirectory: false,
    });
    expect(deps.archiveWorkspaceRecord).toHaveBeenCalledExactlyOnceWith("a", expect.any(String));
    expect(runWorktreeTeardownCommands).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ worktreePath: checkout, teardownCwd: first }),
    );
    expect(active).toEqual([nested]);
    expect(deletePaseoWorktree).not.toHaveBeenCalled();
    expect(deps.github.invalidate).not.toHaveBeenCalled();
  });

  it("checks every owner before teardown, deduplicates aliased targets and propagates cancellation between commands", async () => {
    const { owned, deps, first, second, root, plan, resolveBacking } = fixture();
    const alias = join(root, "first-link");
    symlinkSync(first, alias, "junction");
    const { backing } = await resolveBacking(owned);
    const operations: string[] = [];
    deps.assertWorkspaceAutomationAllowed.mockImplementation(async (id) => {
      operations.push(`check:${id}`);
    });
    vi.mocked(runWorktreeTeardownCommands).mockImplementation(async (input) => {
      operations.push(`run:${input.teardownCwd}`);
      return [];
    });
    const cancel = new Error("Undo");
    const checkpoint = vi.fn(() => {
      operations.push("checkpoint");
    });
    checkpoint
      .mockImplementationOnce(() => {
        operations.push("checkpoint");
      })
      .mockImplementationOnce(() => {
        throw cancel;
      });
    const targets = {
      ...plan,
      teardownTargets: [
        { workspaceId: "a", cwd: first },
        { workspaceId: "alias", cwd: alias },
        { workspaceId: "b", cwd: second },
      ],
      checkoutWorkspaceIds: ["a", "peer", "b"],
      checkpoint,
    };
    await expect(backing.prepareDisposal(targets)).rejects.toBe(cancel);
    expect(operations).toEqual([
      "check:a",
      "check:alias",
      "check:b",
      "check:peer",
      "checkpoint",
      `run:${first}`,
    ]);
    expect(deletePaseoWorktree).not.toHaveBeenCalled();
    operations.length = 0;
    expect(await backing.prepareDisposal(targets)).toEqual({ status: "ready" });
    expect(operations).toEqual([
      "check:a",
      "check:alias",
      "check:b",
      "check:peer",
      "checkpoint",
      `run:${first}`,
      "checkpoint",
      `run:${second}`,
    ]);
  });

  it("blocks all teardown on a sibling trust failure and carries the decision into the final removal", async () => {
    const { owned, deps, checkout, plan, resolveBacking } = fixture();
    const { backing } = await resolveBacking(owned);
    deps.assertWorkspaceAutomationAllowed
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new WorkspaceAutomationBlockedError(foreign));
    vi.mocked(setPaseoWorktreeUntrustedSource).mockRejectedValueOnce(
      new Error("read-only metadata"),
    );
    expect(
      await backing.prepareDisposal({ ...plan, checkoutWorkspaceIds: ["a", "blocked", "later"] }),
    ).toEqual({ status: "ready" });
    expect(deps.assertWorkspaceAutomationAllowed.mock.calls).toEqual([["a"], ["blocked"]]);
    expect(setPaseoWorktreeUntrustedSource).toHaveBeenCalledExactlyOnceWith(checkout, foreign);
    expect(runWorktreeTeardownCommands).not.toHaveBeenCalled();
    expect(plan.checkpoint).not.toHaveBeenCalled();
    expect(await backing.dispose({ force: false, signal: signal() })).toEqual({
      status: "disposed",
    });
    expect(deletePaseoWorktree).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        untrusted: true,
        worktreePath: checkout,
        teardownCwds: [],
        force: false,
      }),
    );
  });

  it("preserves an existing untrusted marker and does not run checkout automation or rewrite metadata", async () => {
    const { checkout, owned, deps, plan, resolveBacking } = fixture();
    vi.mocked(readPaseoWorktreeMetadata).mockResolvedValue({
      version: 1,
      baseRefName: "main",
      untrustedSource: foreign,
    });
    const { backing } = await resolveBacking(owned);
    expect(await backing.prepareDisposal(plan)).toEqual({ status: "ready" });
    expect(readPaseoWorktreeMetadata).toHaveBeenCalledExactlyOnceWith(checkout);
    expect(deps.assertWorkspaceAutomationAllowed).not.toHaveBeenCalled();
    expect(setPaseoWorktreeUntrustedSource).not.toHaveBeenCalled();
    expect(runWorktreeTeardownCommands).not.toHaveBeenCalled();
    await backing.dispose({ force: true, signal: signal() });
    expect(deletePaseoWorktree).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ untrusted: true, registryProven: true }),
    );
  });

  it("propagates an unexpected gate error, but reports known teardown failures as retained after archiving the record", async () => {
    const { deps, checkout, owned, plan, resolveBacking } = fixture();
    const { backing } = await resolveBacking(owned);
    const failure = new Error("workspace registry unavailable");
    deps.assertWorkspaceAutomationAllowed.mockRejectedValueOnce(failure);
    await expect(backing.prepareDisposal(plan)).rejects.toBe(failure);
    expect(runWorktreeTeardownCommands).not.toHaveBeenCalled();
    vi.mocked(runWorktreeTeardownCommands).mockRejectedValueOnce(
      new WorktreeTeardownError("cleanup command refused", []),
    );
    const outcome = await createWorkspaceArchive(deps).archive({
      scope: { kind: "workspace", workspaceId: "a" },
      requestId: "cleanup",
      force: true,
    });
    expect(outcome).toMatchObject({
      status: "archived",
      archivedWorkspaceIds: ["a"],
      removedDirectory: false,
      directoryLeftBehind: { path: checkout, reason: "cleanup command refused" },
    });
    expect(deps.clearWorkspaceArchiving).toHaveBeenCalledExactlyOnceWith(["a"]);
    expect(deletePaseoWorktree).not.toHaveBeenCalled();
    expect(deps.workspaceGitService.invalidateWorktrees).not.toHaveBeenCalled();
  });

  it("retains the backing on removal refusal, then invalidates only after a successful retry without forwarding a late Undo", async () => {
    const { deps, owned, checkout, repo, paseoHome, plan, resolveBacking } = fixture();
    const { backing, descriptor } = await resolveBacking(owned);
    expect(descriptor).toMatchObject({
      path: checkout,
      registryProven: true,
      mainRepoRoot: repo,
      worktreeManagerPluginId: "manager",
    });
    expect(resolveKnownWorkspaceBackingPath(owned, paseoHome)).toBe(checkout);
    deps.isCheckoutUntrusted.mockResolvedValue(true);
    expect(await backing.prepareDisposal({ ...plan, teardownTargets: [] })).toEqual({
      status: "ready",
    });
    expect(deps.isCheckoutUntrusted).toHaveBeenCalledExactlyOnceWith(checkout);
    vi.mocked(deletePaseoWorktree).mockRejectedValueOnce(new Error("worktree locked"));
    expect(await backing.dispose({ force: false, signal: signal() })).toEqual({
      status: "retained",
      reason: "worktree locked",
    });
    expect(deps.workspaceGitService.invalidateWorktrees).not.toHaveBeenCalled();
    expect(deps.workspaceGitService.scheduleRefreshForCwd).not.toHaveBeenCalled();
    expect(deps.github.invalidate).not.toHaveBeenCalled();
    const abort = new AbortController();
    vi.mocked(deletePaseoWorktree).mockImplementationOnce(async () => {
      abort.abort();
    });
    expect(await backing.dispose({ force: true, signal: abort.signal })).toEqual({
      status: "disposed",
    });
    expect(vi.mocked(deletePaseoWorktree).mock.calls[1][0]).toStrictEqual({
      cwd: repo,
      worktreePath: checkout,
      teardownCwds: [],
      worktreesRoot: undefined,
      paseoHome,
      worktreesBaseRoot: deps.paseoWorktreesBaseRoot,
      registryProven: true,
      worktreeManagers: undefined,
      worktreeManagerPluginId: "manager",
      removeReason: "archive",
      force: true,
      untrusted: true,
      projectConfigStore: deps.projectConfigStore,
    });
    expect(deps.workspaceGitService.invalidateWorktrees).toHaveBeenCalledTimes(1);
    expect(deps.workspaceGitService.scheduleRefreshForCwd).toHaveBeenCalledExactlyOnceWith(repo);
    expect(deps.github.invalidate).toHaveBeenCalledExactlyOnceWith({ cwd: checkout });
  });
});
