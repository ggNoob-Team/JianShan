import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";

import type { CheckoutIdentity } from "../utils/checkout-git.js";
import type { FileObserver, FileObserverDiagnostics } from "./file-observer/index.js";
import {
  computeBackgroundGitFetchDelayMs,
  getWorkspaceGitObservationReensurePhaseMs,
  getWorkspaceGitSelfHealPhaseMs,
  snapshotHasForgeLookup,
  snapshotHasLoadedForge,
  WorkspaceGitServiceImpl,
  type WorkspaceGitRuntimeSnapshot,
} from "./workspace-git-service.js";

const CWD = "/offline/workspace-wave201";

const emptyDiagnostics: FileObserverDiagnostics = {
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

function createMemoryFileObserver(): FileObserver {
  return {
    subscribe: async () => ({
      updateIgnore: async () => {},
      unsubscribe: async () => {},
    }),
    getDiagnostics: () => emptyDiagnostics,
    close: async () => {},
  };
}

type ServiceDeps = NonNullable<ConstructorParameters<typeof WorkspaceGitServiceImpl>[0]["deps"]>;

function createService(overrides: Partial<ServiceDeps> = {}): WorkspaceGitServiceImpl {
  return new WorkspaceGitServiceImpl({
    logger: pino({ level: "silent" }),
    paseoHome: "/offline/paseo-home",
    releaseGraceMs: 0,
    fileObserver: createMemoryFileObserver(),
    deps: {
      getCheckoutSnapshotFacts: async () => ({ isGit: false }),
      getCheckoutStatus: async () => ({ isGit: false }),
      getCheckoutIdentity: async (): Promise<CheckoutIdentity> => ({ isGit: false }),
      workspaceFolderExists: async () => true,
      now: () => new Date("2026-12-30T00:00:00.000Z"),
      monotonicNow: () => 0,
      ...overrides,
    },
  });
}

function snapshot(
  overrides: {
    isGit?: boolean;
    remoteUrl?: string | null;
    authState?: WorkspaceGitRuntimeSnapshot["forge"]["authState"];
    forgeError?: { message: string } | null;
  } = {},
): WorkspaceGitRuntimeSnapshot {
  const isGit = overrides.isGit ?? true;
  return {
    cwd: CWD,
    git: {
      isGit,
      repoRoot: isGit ? CWD : null,
      mainRepoRoot: null,
      worktreeRelativeCwd: null,
      currentBranch: isGit ? "main" : null,
      remoteUrl: overrides.remoteUrl ?? (isGit ? "https://github.com/acme/repo.git" : null),
      isPaseoOwnedWorktree: false,
      isDirty: isGit ? false : null,
      baseRef: isGit ? "main" : null,
      defaultBaseRef: isGit ? "main" : null,
      baseRefBranch: null,
      aheadBehind: isGit ? { ahead: 0, behind: 0 } : null,
      upstreamRef: null,
      aheadOfOrigin: null,
      behindOfOrigin: null,
      upstreamState: "none",
      hasRemote: isGit && overrides.remoteUrl !== null,
      pullRemote: null,
      pushRemote: null,
      firstPushRemote: null,
      diffStat: null,
    },
    forge: {
      featuresEnabled: isGit,
      authState: overrides.authState ?? (isGit ? "authenticated" : "no_remote"),
      pullRequest: null,
      error: overrides.forgeError ?? null,
    },
  };
}

describe("WorkspaceGitServiceImpl upstream AU Wave201", () => {
  const services: WorkspaceGitServiceImpl[] = [];

  afterEach(async () => {
    await Promise.all(services.splice(0).map((service) => service.dispose()));
  });

  test("uses the bounded exponential fetch backoff for negative, normal, and capped failures", () => {
    expect(computeBackgroundGitFetchDelayMs(-1)).toBe(180_000);
    expect(computeBackgroundGitFetchDelayMs(0)).toBe(180_000);
    expect(computeBackgroundGitFetchDelayMs(1)).toBe(360_000);
    expect(computeBackgroundGitFetchDelayMs(5)).toBe(3_600_000);
    expect(computeBackgroundGitFetchDelayMs(20)).toBe(3_600_000);
  });

  test("keeps observation self-heal phases deterministic and within one interval", () => {
    const first = getWorkspaceGitObservationReensurePhaseMs(CWD);
    const second = getWorkspaceGitObservationReensurePhaseMs(CWD);

    expect(first).toBe(second);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThan(60_000);
    expect(getWorkspaceGitSelfHealPhaseMs(CWD)).toBe(first);
  });

  test("classifies forge lookup requirements and loaded states independently", () => {
    expect(snapshotHasForgeLookup(snapshot())).toBe(true);
    expect(snapshotHasForgeLookup(snapshot({ isGit: false }))).toBe(false);
    expect(snapshotHasForgeLookup(snapshot({ remoteUrl: "file:///offline/repo" }))).toBe(false);

    expect(snapshotHasLoadedForge(snapshot())).toBe(true);
    expect(snapshotHasLoadedForge(snapshot({ forgeError: { message: "temporary" } }))).toBe(false);
    expect(snapshotHasLoadedForge(snapshot({ authState: "error" }))).toBe(false);
    expect(snapshotHasLoadedForge(snapshot({ authState: "no_remote" }))).toBe(false);
  });

  test("projects a non-Git checkout without touching a repository boundary", async () => {
    const identityCalls: string[] = [];
    const service = createService({
      getCheckoutIdentity: async (cwd) => {
        identityCalls.push(cwd);
        return { isGit: false };
      },
    });
    services.push(service);

    await expect(service.getCheckout(CWD)).resolves.toEqual({
      cwd: CWD,
      isGit: false,
      currentBranch: null,
      remoteUrl: null,
      worktreeRoot: null,
      isPaseoOwnedWorktree: false,
      mainRepoRoot: null,
    });
    expect(identityCalls).toEqual([CWD]);
  });

  test("projects a Paseo-owned checkout with its main repository identity", async () => {
    const service = createService({
      getCheckoutIdentity: async (): Promise<CheckoutIdentity> => ({
        isGit: true,
        gitCommonDir: "/offline/main/.git",
        repoRoot: "/offline/main/worktrees/feature",
        mainRepoRoot: "/offline/main",
        currentBranch: "feature/wave201",
        remoteUrl: "https://github.com/acme/repo.git",
        isPaseoOwnedWorktree: true,
      }),
    });
    services.push(service);

    await expect(service.getCheckout(CWD, { priority: "background" })).resolves.toEqual({
      cwd: CWD,
      isGit: true,
      currentBranch: "feature/wave201",
      remoteUrl: "https://github.com/acme/repo.git",
      worktreeRoot: "/offline/main/worktrees/feature",
      isPaseoOwnedWorktree: true,
      mainRepoRoot: "/offline/main",
    });
  });

  test("normalizes uncommitted diff options and reuses the completed diff cache", async () => {
    const reads: Array<{
      mode: string;
      baseRef?: string;
      ignoreWhitespace?: boolean;
      includeStructured?: boolean;
    }> = [];
    const service = createService({
      getCheckoutDiff: async (_cwd, options) => {
        reads.push(options);
        return { diff: "cached diff", structured: [] };
      },
    });
    services.push(service);

    await expect(
      service.getCheckoutDiff(CWD, {
        mode: "uncommitted",
        baseRef: "ignored-base",
        ignoreWhitespace: true,
        includeStructured: true,
      }),
    ).resolves.toEqual({ diff: "cached diff", structured: [] });
    await expect(
      service.getCheckoutDiff(CWD, {
        mode: "uncommitted",
        baseRef: "different-base",
        ignoreWhitespace: true,
        includeStructured: true,
      }),
    ).resolves.toEqual({ diff: "cached diff", structured: [] });

    expect(reads).toEqual([
      { mode: "uncommitted", ignoreWhitespace: true, includeStructured: true },
    ]);
  });

  test("does not cache a failed diff read and recovers on the next public request", async () => {
    let attempts = 0;
    const service = createService({
      getCheckoutDiff: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("temporary diff failure");
        return { diff: "recovered diff" };
      },
    });
    services.push(service);

    await expect(service.getCheckoutDiff(CWD, { mode: "base", baseRef: "main" })).rejects.toThrow(
      "temporary diff failure",
    );
    await expect(service.getCheckoutDiff(CWD, { mode: "base", baseRef: "main" })).resolves.toEqual({
      diff: "recovered diff",
    });
    expect(attempts).toBe(2);
  });
});
