import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import type { CheckoutDiffSnapshotPayload } from "./checkout-diff-manager.js";
import type { WorkspaceGitRuntimeSnapshot } from "./workspace-git-service.js";
import { Session, type SessionOptions } from "./session.js";
import type { SessionOutboundMessage } from "./messages.js";
import { join } from "node:path";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import { ProjectIconStore } from "../utils/project-custom-icon.js";
import { AgentStorage } from "./agent/agent-storage.js";
import { FileObserver } from "./file-explorer/observer.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { createStub } from "./test-utils/class-mocks.js";
import { FileBackedProjectRegistry, FileBackedWorkspaceRegistry } from "./workspace-registry.js";

const sessions: Session[] = [];

function createOfflineWorkspaceSnapshot(cwd: string): WorkspaceGitRuntimeSnapshot {
  return {
    cwd,
    git: {
      isGit: false,
      repoRoot: null,
      mainRepoRoot: null,
      worktreeRelativeCwd: null,
      currentBranch: null,
      remoteUrl: null,
      isPaseoOwnedWorktree: false,
      isDirty: null,
      baseRef: null,
      defaultBaseRef: null,
      baseRefBranch: null,
      aheadBehind: null,
      upstreamRef: null,
      aheadOfOrigin: null,
      behindOfOrigin: null,
      upstreamState: "none",
      hasRemote: false,
      pullRemote: null,
      pushRemote: null,
      firstPushRemote: null,
      diffStat: null,
    },
    forge: {
      featuresEnabled: false,
      authState: "no_remote",
      pullRequest: null,
      error: null,
    },
  };
}

function createDiffFile(path: string, additions: number, deletions: number) {
  return {
    path,
    isNew: false,
    isDeleted: false,
    additions,
    deletions,
    hunks: [],
  };
}

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.cleanup()));
});

const initialDiff: CheckoutDiffSnapshotPayload = {
  cwd: "/tmp/lane-e-checkout",
  files: [],
  error: null,
};

interface DiffFixture {
  listener: ((snapshot: CheckoutDiffSnapshotPayload) => void) | undefined;
  signal?: AbortSignal;
  subscribeCalls: number;
  unsubscribeCalls: number;
  refreshCwds: string[];
  failSubscribe: boolean;
}

function createSessionFixture(
  options: {
    diff?: DiffFixture;
    getSnapshot?: (cwd: string) => Promise<WorkspaceGitRuntimeSnapshot>;
    sourceRouting?: boolean;
  } = {},
) {
  const messages: SessionOutboundMessage[] = [];
  const targeted: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const diff: DiffFixture = options.diff ?? {
    listener: undefined,
    subscribeCalls: 0,
    unsubscribeCalls: 0,
    refreshCwds: [],
    failSubscribe: false,
  };
  const getSnapshot =
    options.getSnapshot ?? (async (cwd: string) => createOfflineWorkspaceSnapshot(cwd));
  const checkoutDiffManager = createStub<SessionOptions["checkoutDiffManager"]>({
    subscribe: async (params, listener) => {
      diff.signal = params.signal;
      diff.subscribeCalls += 1;
      if (diff.failSubscribe) throw new Error("diff subscription unavailable");
      diff.listener = listener;
      listener({
        ...initialDiff,
        files: [createDiffFile("before-ready.ts", 1, 0)],
      });
      return {
        initial: initialDiff,
        unsubscribe: () => {
          diff.unsubscribeCalls += 1;
        },
      };
    },
    scheduleRefreshForCwd: async (cwd) => {
      diff.refreshCwds.push(cwd);
    },
  } satisfies Pick<SessionOptions["checkoutDiffManager"], "subscribe" | "scheduleRefreshForCwd">);
  const paseoHome = createTempDirSync("session-e70f-");
  const logger = pino({ level: "silent" });
  const session = new Session({
    clientId: "lane-e70f-session",
    clientName: "Lane E70f",
    clientType: "browser",
    permissions: OWNER_PERMISSIONS,
    onMessage: (message) => messages.push(message),
    ...(options.sourceRouting
      ? {
          onMessageToSource: (source: object, message: SessionOutboundMessage) => {
            targeted.push({ source, message });
          },
        }
      : {}),
    logger,
    paseoHome,
    downloadTokenStore: createStub<SessionOptions["downloadTokenStore"]>({}),
    pushNotifications: createStub<SessionOptions["pushNotifications"]>({}),
    agentManager: createStub<SessionOptions["agentManager"]>({}),
    agentStorage: new AgentStorage(join(paseoHome, "agents"), logger),
    messageReceipts: createStub<SessionOptions["messageReceipts"]>({}),
    agentMessages: createStub<SessionOptions["agentMessages"]>({
      onChange: () => () => {},
    } satisfies Pick<SessionOptions["agentMessages"], "onChange">),
    creationService: createStub<SessionOptions["creationService"]>({}),
    projectRegistry: new FileBackedProjectRegistry(join(paseoHome, "projects.json"), logger),
    workspaceRegistry: new FileBackedWorkspaceRegistry(
      join(paseoHome, "workspaces.v2.json"),
      logger,
    ),
    projectConfigStore: createTestProjectConfigStore(),
    projectIconStore: new ProjectIconStore({ paseoHome }),
    workspaceFileObserver: new FileObserver(),
    workspaceRuntimeStore: createWorkspaceRuntimeStore(),
    scheduleService: createStub<SessionOptions["scheduleService"]>({}),
    checkoutDiffManager,
    workspaceGitService: createStub<SessionOptions["workspaceGitService"]>({
      resolveForge: async () => null,
      getSnapshot,
    } satisfies Pick<SessionOptions["workspaceGitService"], "resolveForge" | "getSnapshot">),
    workspaceAutoName: createStub<SessionOptions["workspaceAutoName"]>({}),
    daemonConfigStore: createStub<SessionOptions["daemonConfigStore"]>({}),
    providerSnapshotManager: createStub<SessionOptions["providerSnapshotManager"]>({}),
    stt: null,
    tts: null,
    terminalManager: null,
  });
  sessions.push(session);
  return { diff, messages, session, targeted };
}

describe("Session lane E70f checkout message chains", () => {
  test("bootstraps, refreshes, and releases a checkout diff subscription through Session", async () => {
    const fixture = createSessionFixture({ sourceRouting: true });
    const source = {};
    fixture.session.updateClientCapabilities({ [CLIENT_CAPS.ownedSubscriptions]: true }, source);

    await fixture.session.handleMessage(
      {
        type: "subscribe_checkout_diff_request",
        cwd: "/tmp/lane-e-checkout",
        compare: { mode: "uncommitted" },
        requestId: "diff-subscribe",
      },
      source,
    );

    expect(fixture.messages).toEqual([]);
    expect(fixture.targeted).toHaveLength(2);
    expect(fixture.targeted[0]).toMatchObject({
      source,
      message: {
        type: "subscribe_checkout_diff_response",
        payload: {
          requestId: "diff-subscribe",
          cwd: "/tmp/lane-e-checkout",
          files: [],
          error: null,
          subscriptionId: expect.any(String),
        },
      },
    });
    expect(fixture.targeted[1]).toMatchObject({
      source,
      message: {
        type: "checkout_diff_update",
        payload: {
          files: [createDiffFile("before-ready.ts", 1, 0)],
          subscriptionId: expect.any(String),
        },
      },
    });
    if (fixture.targeted[0].message.type !== "subscribe_checkout_diff_response")
      throw new Error("Missing checkout diff response");
    const subscriptionId = fixture.targeted[0].message.payload.subscriptionId;
    if (!subscriptionId) throw new Error("Checkout diff response did not return a subscription ID");

    expect(fixture.diff.signal?.aborted).toBe(false);
    if (!fixture.diff.listener) throw new Error("Checkout listener was not registered");
    fixture.targeted.length = 0;
    fixture.diff.listener({
      ...initialDiff,
      files: [createDiffFile("after-ready.ts", 2, 1)],
    });
    expect(fixture.targeted).toEqual([
      {
        source,
        message: {
          type: "checkout_diff_update",
          payload: {
            ...initialDiff,
            files: [createDiffFile("after-ready.ts", 2, 1)],
            subscriptionId,
          },
        },
      },
    ]);

    await fixture.session.handleMessage(
      {
        type: "unsubscribe_checkout_diff_request",
        subscriptionId,
      },
      source,
    );
    expect(fixture.diff.unsubscribeCalls).toBe(1);
    expect(fixture.diff.signal?.aborted).toBe(true);
    expect(fixture.session.delivery.sourceRegistrationCount(source)).toBe(0);

    fixture.targeted.length = 0;
    fixture.diff.listener({
      ...initialDiff,
      files: [createDiffFile("after-release.ts", 3, 0)],
    });
    expect(fixture.targeted).toEqual([]);
  });

  test("turns a checkout diff bootstrap failure into a correlated RPC error and activity log", async () => {
    const fixture = createSessionFixture({
      diff: {
        listener: undefined,
        subscribeCalls: 0,
        unsubscribeCalls: 0,
        refreshCwds: [],
        failSubscribe: true,
      },
    });

    await fixture.session.handleMessage({
      type: "subscribe_checkout_diff_request",
      cwd: "/tmp/lane-e-checkout",
      compare: { mode: "uncommitted" },
      requestId: "diff-failure",
    });

    expect(fixture.messages).toHaveLength(2);
    expect(fixture.messages[0]).toEqual({
      type: "rpc_error",
      payload: {
        requestId: "diff-failure",
        requestType: "subscribe_checkout_diff_request",
        error: "Request failed: diff subscription unavailable",
        code: "handler_error",
      },
    });
    expect(fixture.messages[1]).toMatchObject({
      type: "activity_log",
      payload: { type: "error", content: "Error: diff subscription unavailable" },
    });
    expect(fixture.diff.subscribeCalls).toBe(1);
    expect(fixture.diff.signal?.aborted).toBe(true);
    expect(fixture.session.delivery.registrationCount).toBe(0);
  });

  test("refreshes checkout state through the Session handler and reports git failures", async () => {
    const fixture = createSessionFixture();

    await fixture.session.handleMessage({
      type: "checkout.refresh.request",
      cwd: "/tmp/lane-e-checkout",
      requestId: "refresh-success",
    });
    expect(fixture.messages[0]).toEqual({
      type: "checkout.refresh.response",
      payload: {
        cwd: "/tmp/lane-e-checkout",
        success: true,
        error: null,
        requestId: "refresh-success",
      },
    });
    expect(fixture.diff.refreshCwds).toEqual(["/tmp/lane-e-checkout"]);

    const failure = createSessionFixture({
      getSnapshot: async () => {
        throw new Error("git snapshot unavailable");
      },
    });
    await failure.session.handleMessage({
      type: "checkout.refresh.request",
      cwd: "/tmp/lane-e-checkout",
      requestId: "refresh-failure",
    });
    expect(failure.messages).toEqual([
      {
        type: "checkout.refresh.response",
        payload: {
          cwd: "/tmp/lane-e-checkout",
          success: false,
          error: { code: "UNKNOWN", message: "git snapshot unavailable" },
          requestId: "refresh-failure",
        },
      },
    ]);
    expect(failure.diff.refreshCwds).toEqual([]);
  });
});
