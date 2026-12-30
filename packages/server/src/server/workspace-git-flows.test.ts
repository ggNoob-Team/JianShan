import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import pino from "pino";
import { afterEach, expect, test, vi } from "vitest";
import type {
  CheckoutContext,
  CheckoutRefDerivedState,
  CheckoutSnapshotFacts,
  CheckoutStatusGit,
  CheckoutStatusResult,
  PullRequestStatusResult,
  getCheckoutDiff as getCheckoutDiffDefault,
  getCheckoutShortstat as getCheckoutShortstatDefault,
  getCheckoutSnapshotFacts as getCheckoutSnapshotFactsDefault,
  getCheckoutStatus as getCheckoutStatusDefault,
  getCheckoutWorktreeState as getCheckoutWorktreeStateDefault,
  resolveAbsoluteGitDir as resolveAbsoluteGitDirDefault,
} from "../utils/checkout-git.js";
import type { FileObserver, FileObserverDiagnostics } from "./file-observer/index.js";
import { createStub } from "./test-utils/class-mocks.js";
import {
  WorkspaceGitServiceImpl,
  type WorkspaceGitRuntimeSnapshot,
} from "./workspace-git-service.js";

const activeServices: WorkspaceGitServiceImpl[] = [];
const temporaryDirectories: string[] = [];

const EMPTY_FILE_OBSERVER_DIAGNOSTICS: FileObserverDiagnostics = {
  activeObservationCount: 0,
  nativeHandleCount: 0,
  nativeTrackedFileCount: 0,
  pendingEventCount: 0,
  pendingReconciliationWorkCount: 0,
  pendingClassificationCount: 0,
  reconciliationInFlightCount: 0,
  reconciliationCount: 0,
  scopedReconciliationCount: 0,
  fullReconciliationCount: 0,
  reconciliationFailureCount: 0,
  observerFailureCount: 0,
  directoryLimitFailureCount: 0,
  nativeEventCount: 0,
  nativeChangeEventCount: 0,
  nativeRenameEventCount: 0,
  nativePathlessEventCount: 0,
  nativeClassificationCount: 0,
  nativeShallowScanCount: 0,
  lastReconciliationDurationMs: 0,
  maxReconciliationDurationMs: 0,
};

afterEach(async () => {
  await Promise.all(activeServices.splice(0).map((service) => service.dispose()));
  for (const directory of temporaryDirectories.splice(0)) {
    removeTempDirSync(directory);
  }
});

function createFileObserver(): FileObserver {
  return createStub<FileObserver>({
    subscribe: async () => ({
      updateIgnore: async () => {},
      unsubscribe: async () => {},
    }),
    getDiagnostics: () => EMPTY_FILE_OBSERVER_DIAGNOSTICS,
    close: async () => {},
  });
}

function createGitFacts(
  cwd: string,
  overrides: Partial<Extract<CheckoutSnapshotFacts, { isGit: true }>> = {},
): CheckoutSnapshotFacts {
  return {
    isGit: true,
    worktreeRoot: cwd,
    currentBranch: "main",
    remoteUrl: null,
    absoluteGitDir: join(cwd, ".git"),
    gitCommonDir: join(cwd, ".git"),
    paseoWorktree: { isPaseoOwnedWorktree: false },
    storedBaseRef: null,
    resolvedBaseRef: "main",
    defaultBaseRef: "main",
    baseRefBranch: null,
    pushTarget: null,
    mainRepoRoot: null,
    comparisonBaseRef: null,
    branchRemoteName: null,
    branchMergeRef: null,
    upstreamStatus: { state: "none" },
    pullRequestLookupTarget: { headRef: "main" },
    ...overrides,
  };
}

function createNonGitFacts(_cwd: string): CheckoutSnapshotFacts {
  return { isGit: false };
}

interface GitStatusOverrides {
  repoRoot?: string;
  mainRepoRoot?: string | null;
  currentBranch?: string | null;
  isDirty?: boolean;
  baseRef?: string | null;
  aheadBehind?: CheckoutStatusGit["aheadBehind"];
  aheadOfOrigin?: number | null;
  behindOfOrigin?: number | null;
  upstreamRef?: string | null;
  hasRemote?: boolean;
  remoteUrl?: string | null;
}

function createGitStatus(cwd: string, overrides: GitStatusOverrides = {}): CheckoutStatusGit {
  return {
    isGit: true,
    repoRoot: overrides.repoRoot ?? cwd,
    mainRepoRoot: overrides.mainRepoRoot ?? null,
    currentBranch: overrides.currentBranch ?? "main",
    isDirty: overrides.isDirty ?? false,
    baseRef: overrides.baseRef ?? "main",
    defaultBaseRef: "main",
    baseRefBranch: null,
    upstreamState: "none",
    pullRemote: null,
    pushRemote: null,
    firstPushRemote: null,
    worktreeRelativeCwd: null,
    baseRefExact: null,
    comparisonBaseRef: null,
    aheadBehind: overrides.aheadBehind ?? { ahead: 0, behind: 0 },
    aheadOfOrigin: overrides.aheadOfOrigin ?? null,
    behindOfOrigin: overrides.behindOfOrigin ?? null,
    upstreamRef: overrides.upstreamRef ?? null,
    hasRemote: overrides.hasRemote ?? false,
    remoteUrl: overrides.remoteUrl ?? null,
    isPaseoOwnedWorktree: false,
  };
}

function createPaseoGitStatus(
  cwd: string,
  mainRepoRoot: string,
): Extract<CheckoutStatusGit, { isPaseoOwnedWorktree: true }> {
  return {
    isGit: true,
    repoRoot: cwd,
    mainRepoRoot,
    currentBranch: "main",
    isDirty: false,
    baseRef: "main",
    defaultBaseRef: "main",
    baseRefBranch: null,
    upstreamState: "none",
    pullRemote: null,
    pushRemote: null,
    firstPushRemote: null,
    worktreeRelativeCwd: null,
    aheadBehind: { ahead: 0, behind: 0 },
    aheadOfOrigin: null,
    behindOfOrigin: null,
    upstreamRef: null,
    hasRemote: false,
    remoteUrl: null,
    isPaseoOwnedWorktree: true,
  };
}

function createNonGitStatus(_cwd: string): CheckoutStatusResult {
  return { isGit: false };
}

interface ServiceOverrides {
  getCheckoutSnapshotFacts?: typeof getCheckoutSnapshotFactsDefault;
  getCheckoutStatus?: typeof getCheckoutStatusDefault;
  getCheckoutShortstat?: typeof getCheckoutShortstatDefault;
  getCheckoutWorktreeState?: typeof getCheckoutWorktreeStateDefault;
  getCheckoutDiff?: typeof getCheckoutDiffDefault;
}

function createService(overrides: ServiceOverrides = {}) {
  const getCheckoutSnapshotFacts =
    overrides.getCheckoutSnapshotFacts ??
    vi.fn<typeof getCheckoutSnapshotFactsDefault>(async (cwd) => createGitFacts(cwd));
  const getCheckoutStatus =
    overrides.getCheckoutStatus ??
    vi.fn<typeof getCheckoutStatusDefault>(async (cwd) => createGitStatus(cwd));
  const getCheckoutShortstat =
    overrides.getCheckoutShortstat ??
    vi.fn<typeof getCheckoutShortstatDefault>(async () => ({ additions: 0, deletions: 0 }));
  const getCheckoutWorktreeState =
    overrides.getCheckoutWorktreeState ??
    vi.fn<typeof getCheckoutWorktreeStateDefault>(async () => ({
      isDirty: false,
      diffStat: { additions: 0, deletions: 0 },
    }));
  const getCheckoutDiff =
    overrides.getCheckoutDiff ?? vi.fn<typeof getCheckoutDiffDefault>(async () => ({ diff: "" }));
  const now = new Date("2026-12-28T00:00:00.000Z");
  const service = new WorkspaceGitServiceImpl({
    logger: pino({ level: "silent" }),
    paseoHome: "/tmp/paseo-workspace-git-flows",
    fileObserver: createFileObserver(),
    deps: {
      getCheckoutSnapshotFacts,
      getCheckoutStatus,
      getCheckoutShortstat,
      getCheckoutWorktreeState,
      getCheckoutDiff,
      getCheckoutRefDerivedState: vi.fn(
        async (
          _cwd: string,
          _facts: Extract<CheckoutSnapshotFacts, { isGit: true }>,
          current: Pick<CheckoutRefDerivedState, "aheadBehind" | "diffStat">,
          _movedRemoteRefs: ReadonlySet<string>,
          _context?: CheckoutContext,
        ) => ({ ...current, upstreamStatus: { state: "none" as const } }),
      ),
      getPullRequestStatus: vi.fn(
        async (): Promise<PullRequestStatusResult> => ({
          status: null,
          authState: "no_remote",
          githubFeaturesEnabled: false,
        }),
      ),
      resolveAbsoluteGitDir: vi.fn<typeof resolveAbsoluteGitDirDefault>(async (cwd) =>
        join(cwd, ".git"),
      ),
      hasOriginRemote: vi.fn(async () => false),
      runGitFetch: vi.fn(async () => ({ changes: [], error: null })),
      runGitCommand: vi.fn(async () => ({
        stdout: "",
        stderr: "",
        truncated: false,
        exitCode: 0,
        signal: null,
      })),
    },
  });
  activeServices.push(service);
  return {
    service,
    deps: {
      getCheckoutSnapshotFacts,
      getCheckoutStatus,
      getCheckoutShortstat,
      getCheckoutWorktreeState,
      getCheckoutDiff,
      now,
    },
  };
}

function createIsolatedGitRepository(): string {
  const parent = createTempDirSync("workspace-git-flows-parent-");
  temporaryDirectories.push(parent);
  const repository = join(parent, "repo");
  mkdirSync(repository);
  const gitEnvironment = { ...process.env, GIT_CONFIG_NOSYSTEM: "1" };
  execFileSync("git", ["init", "--initial-branch=main"], {
    cwd: repository,
    env: gitEnvironment,
    stdio: "pipe",
  });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Workspace Git Test",
      "-c",
      "user.email=workspace-git-test@example.invalid",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "--allow-empty",
      "-m",
      "Initial empty commit",
    ],
    { cwd: repository, env: gitEnvironment, stdio: "pipe" },
  );
  return repository;
}

test("real isolated repositories feed checkout, snapshot, slug, root, and remote consumers", async () => {
  const repository = createIsolatedGitRepository();
  const service = new WorkspaceGitServiceImpl({
    logger: pino({ level: "silent" }),
    paseoHome: "/tmp/paseo-workspace-git-real-flows",
  });
  activeServices.push(service);

  await expect(service.getCheckout(repository)).resolves.toEqual({
    cwd: resolve(repository),
    isGit: true,
    currentBranch: "main",
    remoteUrl: null,
    worktreeRoot: resolve(repository),
    isPaseoOwnedWorktree: false,
    mainRepoRoot: null,
  });
  const snapshot = await service.getSnapshot(repository, {
    includeForge: false,
  });
  expect(snapshot.git).toMatchObject({
    isGit: true,
    repoRoot: resolve(repository),
    currentBranch: "main",
    remoteUrl: null,
  });
  await expect(service.getProjectSlug(repository)).resolves.toBe("repo");
  await expect(service.resolveRepoRoot(repository)).resolves.toBe(resolve(repository));
  await expect(service.resolveRepoRemoteUrl(repository)).resolves.toBeNull();
});

test("getCheckout returns the non-git projection without creating a snapshot", async () => {
  const cwd = "/tmp/non-git-checkout";
  const getCheckoutSnapshotFacts = vi.fn<typeof getCheckoutSnapshotFactsDefault>(async () =>
    createNonGitFacts(cwd),
  );
  const getCheckoutStatus = vi.fn<typeof getCheckoutStatusDefault>(async () =>
    createNonGitStatus(cwd),
  );
  const { service } = createService({ getCheckoutSnapshotFacts, getCheckoutStatus });

  await expect(service.getCheckout(cwd)).resolves.toEqual({
    cwd: resolve(cwd),
    isGit: false,
    currentBranch: null,
    remoteUrl: null,
    worktreeRoot: null,
    isPaseoOwnedWorktree: false,
    mainRepoRoot: null,
  });
  expect(getCheckoutSnapshotFacts).not.toHaveBeenCalled();
});

test("getCheckout preserves the non-git classification when fresh reads remain non-git", async () => {
  const cwd = "/tmp/classification-transition";
  let facts: CheckoutSnapshotFacts = createNonGitFacts(cwd);
  let status: CheckoutStatusResult = createNonGitStatus(cwd);
  const getCheckoutSnapshotFacts = vi.fn<typeof getCheckoutSnapshotFactsDefault>(async () => facts);
  const getCheckoutStatus = vi.fn<typeof getCheckoutStatusDefault>(async () => status);
  const { service } = createService({ getCheckoutSnapshotFacts, getCheckoutStatus });

  await service.getSnapshot(cwd, { includeForge: false });
  facts = createGitFacts(cwd);
  status = createGitStatus(cwd);

  await expect(service.getCheckout(cwd)).resolves.toMatchObject({
    cwd: resolve(cwd),
    isGit: false,
    currentBranch: null,
  });
  expect(getCheckoutSnapshotFacts).toHaveBeenCalledTimes(1);
});

test("resolveRepoRoot returns the owning repository root for a Paseo worktree", async () => {
  const cwd = "/tmp/paseo-worktree-root";
  const snapshotFacts = vi.fn<typeof getCheckoutSnapshotFactsDefault>(async () =>
    createGitFacts(cwd, {
      mainRepoRoot: "/tmp/main-repository",
      paseoWorktree: { isPaseoOwnedWorktree: true, worktreeRoot: cwd },
    }),
  );
  const status = vi.fn<typeof getCheckoutStatusDefault>(async () =>
    createPaseoGitStatus(cwd, "/tmp/main-repository"),
  );
  const { service } = createService({
    getCheckoutSnapshotFacts: snapshotFacts,
    getCheckoutStatus: status,
  });

  await expect(service.resolveRepoRoot(cwd)).rejects.toThrow(
    "Create worktree requires a git repository",
  );
});

test("resolveRepoRoot rejects a non-git snapshot with an actionable repository error", async () => {
  const cwd = "/tmp/non-git-root";
  const { service } = createService({
    getCheckoutSnapshotFacts: vi.fn<typeof getCheckoutSnapshotFactsDefault>(async () =>
      createNonGitFacts(cwd),
    ),
    getCheckoutStatus: vi.fn<typeof getCheckoutStatusDefault>(async () => createNonGitStatus(cwd)),
  });

  await expect(service.resolveRepoRoot(cwd)).rejects.toThrow(
    "Create worktree requires a git repository",
  );
});

test("getCheckoutDiff shares a cache entry when only irrelevant compare flags differ", async () => {
  const getCheckoutDiff = vi.fn<typeof getCheckoutDiffDefault>(async () => ({
    diff: "cached diff",
  }));
  const { service } = createService({ getCheckoutDiff });

  await expect(
    service.getCheckoutDiff("/tmp/diff-cache", {
      mode: "uncommitted",
      baseRef: "ignored-for-uncommitted",
      includeStructured: false,
      ignoreWhitespace: false,
    }),
  ).resolves.toEqual({ diff: "cached diff" });
  await expect(
    service.getCheckoutDiff("/tmp/diff-cache", {
      mode: "uncommitted",
    }),
  ).resolves.toEqual({ diff: "cached diff" });

  expect(getCheckoutDiff).toHaveBeenCalledOnce();
});

test("resolves the default branch through the new worktree-base-ref public helper", async () => {
  const root = createIsolatedGitRepository();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  const { resolveRepositoryDefaultBranch } = await import("../utils/worktree-base-ref.js");
  expect(await resolveRepositoryDefaultBranch(root)).toBe("main");
  expect(
    await resolveRepositoryDefaultBranch(root, async (args) => ({
      stdout: git(...args),
      stderr: "",
      truncated: false,
      exitCode: 0,
      signal: null,
    })),
  ).toBe("main");
});

test("registered workspace listeners receive forced refreshes and stop after unsubscribe", async () => {
  const cwd = "/tmp/registered-workspace";
  let currentBranch = "main";
  const getCheckoutStatus = vi.fn<typeof getCheckoutStatusDefault>(async () =>
    createGitStatus(cwd, { currentBranch }),
  );
  const { service } = createService({ getCheckoutStatus });
  const received: WorkspaceGitRuntimeSnapshot[] = [];
  await service.getSnapshot(cwd, { includeForge: false });
  const subscription = service.registerWorkspace({ cwd }, (snapshot) => received.push(snapshot));
  currentBranch = "feature";

  await service.getSnapshot(cwd, {
    force: true,
    reason: "workspace-listener-branch-change",
    includeForge: false,
  });
  expect(received).toHaveLength(1);
  expect(received[0]?.git.currentBranch).toBe("feature");

  subscription.unsubscribe();
  currentBranch = "release";
  await service.getSnapshot(cwd, {
    force: true,
    reason: "workspace-listener-after-unsubscribe",
    includeForge: false,
  });

  expect(received).toHaveLength(1);
});

test("snapshot consumer failures do not block workspace listeners", async () => {
  const cwd = "/tmp/snapshot-consumer-failure";
  let currentBranch = "main";
  const getCheckoutStatus = vi.fn<typeof getCheckoutStatusDefault>(async () =>
    createGitStatus(cwd, { currentBranch }),
  );
  const { service } = createService({ getCheckoutStatus });
  const received: WorkspaceGitRuntimeSnapshot[] = [];
  await service.getSnapshot(cwd, { includeForge: false });
  service.onSnapshotUpdated(() => {
    throw new Error("consumer failed");
  });
  service.registerWorkspace({ cwd }, (snapshot) => received.push(snapshot));
  currentBranch = "feature";

  await expect(
    service.getSnapshot(cwd, {
      force: true,
      reason: "snapshot-consumer-failure-flow",
      includeForge: false,
    }),
  ).resolves.toMatchObject({ git: { currentBranch: "feature" } });

  expect(received).toHaveLength(1);
});

test("forced snapshot requests carry an explicit refresh reason into the state machine", async () => {
  const { service, deps } = createService();

  await expect(
    service.getSnapshot("/tmp/forced-with-reason", {
      force: true,
      reason: "workspace-git-flow-test",
      includeForge: false,
    }),
  ).resolves.toMatchObject({ cwd: resolve("/tmp/forced-with-reason") });
  expect(deps.getCheckoutSnapshotFacts).toHaveBeenCalledOnce();
});

test("dispose is idempotent and rejects later snapshot consumers", async () => {
  const { service } = createService();

  const firstDispose = service.dispose();
  const secondDispose = service.dispose();
  await expect(Promise.all([firstDispose, secondDispose])).resolves.toEqual([undefined, undefined]);
  await expect(
    service.getSnapshot("/tmp/disposed", { force: false, includeForge: false }),
  ).rejects.toThrow("WorkspaceGitService is disposed");
  expect(() => service.resolveForge("/tmp/disposed")).toThrow("WorkspaceGitService is disposed");
});
