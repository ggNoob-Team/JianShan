import pino from "pino";
import { expect, onTestFinished, test, vi } from "vitest";
import type { GitCommandResult, RunGitCommand } from "../../../utils/run-git-command.js";
import { createGitMutationService } from "../git-mutation/git-mutation-service.js";
import type { ForgeService, SearchResult } from "../../../services/forge-service.js";
import type {
  CheckoutDiffSnapshotPayload,
  CheckoutDiffSubscription,
} from "../../checkout-diff-manager.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";
import { createStub } from "../../test-utils/class-mocks.js";
import type {
  WorkspaceGitRuntimeSnapshot,
  WorkspaceGitService,
} from "../../workspace-git-service.js";
import { SessionDelivery } from "../owned-subscriptions/index.js";
import {
  CheckoutSession,
  type CheckoutDiffSubscriber,
  type CheckoutSessionHost,
  type CheckoutSessionOptions,
} from "./checkout-session.js";

const cwd = "/workspace/editor";
// Replace only the process boundary. No fallback to an actual executable.
const runGit = vi.hoisted(() =>
  vi.fn<RunGitCommand>(async (args) => {
    throw new Error(`Unexpected Git operation: ${args.join(" ")}`);
  }),
);
vi.mock("../../../utils/run-git-command.js", () => ({
  createRunGitCommand: () => runGit,
  runGitCommand: runGit,
}));
const compare = { mode: "base", baseRef: "refs/heads/main", ignoreWhitespace: true } as const;
const empty: CheckoutDiffSnapshotPayload = { cwd, files: [], error: null };
const file = {
  path: "src/title.ts",
  isNew: false,
  isDeleted: false,
  additions: 1,
  deletions: 1,
  hunks: [
    {
      oldStart: 1,
      oldCount: 1,
      newStart: 1,
      newCount: 1,
      lines: [
        { type: "remove", content: "const title = 'draft';" },
        { type: "add", content: "const title = 'ready';" },
      ],
    },
  ],
} satisfies CheckoutDiffSnapshotPayload["files"][number];
const changed: CheckoutDiffSnapshotPayload = { cwd, files: [file], error: null };
const unavailable: CheckoutDiffSnapshotPayload = {
  cwd,
  files: [],
  error: { code: "UNKNOWN", message: "Index is busy" },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

interface CommandPorts {
  host?: Partial<Omit<CheckoutSessionHost, "emit" | "retainWorkspaceDemand">>;
  generator?: Partial<CheckoutSessionOptions["gitMetadataGenerator"]>;
  github?: Partial<ForgeService>;
}

function setup(
  diff: Partial<CheckoutDiffSubscriber> = {},
  git: Partial<WorkspaceGitService> = {},
  ports: CommandPorts = {},
) {
  const frames: Array<{ source: object | null; message: SessionOutboundMessage }> = [];
  const retained = new Map<string, string>();
  const released: string[] = [];
  const delivery = new SessionDelivery((source, message) => {
    frames.push({ source, message });
  });
  const host = createStub<CheckoutSessionHost>({
    emit(message) {
      if (!delivery.reply(message)) frames.push({ source: null, message });
    },
    retainWorkspaceDemand(key, path) {
      if (retained.has(key)) throw new Error(`Duplicate demand ${key}`);
      retained.set(key, path);
      return () => {
        released.push(key);
        retained.delete(key);
      };
    },
    noteWorkspaceDemand: () => {},
    ...ports.host,
  } satisfies Partial<CheckoutSessionHost>);
  const logger = pino({ level: "silent" });
  const paseoHome = "/virtual/paseo";
  const workspaceGitService = createStub<WorkspaceGitService>(git);
  const checkout = new CheckoutSession({
    host,
    workspaceGitService,
    checkoutDiffManager: createStub<CheckoutDiffSubscriber>(diff),
    gitMutation: createGitMutationService({ workspaceGitService, logger, paseoHome }),
    gitMetadataGenerator: createStub<CheckoutSessionOptions["gitMetadataGenerator"]>(
      ports.generator ?? {},
    ),
    github: createStub<ForgeService>(ports.github ?? {}),
    paseoHome,
    worktreesRoot: undefined,
    logger,
  });
  onTestFinished(async () => {
    await delivery.close();
    checkout.cleanup();
    runGit.mockReset();
  });
  function connect(name: string) {
    const source = { name };
    delivery.attach(source, true);
    return source;
  }
  function subscribe(source: object, requestId: string) {
    const request = {
      type: "subscribe_checkout_diff_request",
      cwd,
      compare,
      requestId,
    } satisfies SessionInboundMessage;
    return delivery.request(source, request, () =>
      checkout.handleSubscribeDiffRequest(request, delivery),
    );
  }
  function unsubscribe(source: object, subscriptionId: string) {
    const request = {
      type: "unsubscribe_checkout_diff_request",
      subscriptionId,
    } satisfies SessionInboundMessage;
    return delivery.request(source, request, () =>
      checkout.handleUnsubscribeDiffRequest(request, delivery),
    );
  }
  function activeId(source: object) {
    const ids = delivery.subscriptionIds(source, "diffs");
    if (ids.length !== 1 || !ids[0]) throw new Error(`Expected one active diff, got ${ids.length}`);
    return ids[0];
  }
  return {
    checkout,
    delivery,
    connect,
    subscribe,
    unsubscribe,
    activeId,
    frames,
    retained,
    released,
  };
}

// The injected reader owns the initial snapshot. A watcher may still deliver callbacks that
// were queued before release, so don't filter those callbacks at the test boundary.
function pendingDiff() {
  const gate = deferred<CheckoutDiffSubscription>();
  let publish!: Parameters<CheckoutDiffSubscriber["subscribe"]>[1];
  let signal!: AbortSignal;
  let stops = 0;
  const subscribe: CheckoutDiffSubscriber["subscribe"] = (params, listener) => {
    if (!params.signal) throw new Error("Subscription needs a cancellation signal");
    signal = params.signal;
    publish = listener;
    return gate.promise;
  };
  return {
    subscribe,
    publish: (snapshot: CheckoutDiffSnapshotPayload) => publish(snapshot),
    ready: (initial: CheckoutDiffSnapshotPayload) =>
      gate.resolve({
        initial,
        unsubscribe() {
          stops++;
        },
      }),
    fail: gate.reject,
    state: () => ({ aborted: signal.aborted, stops }),
  };
}

test("simultaneous readers share a checkout, not a diff subscription or its release", async () => {
  const first = pendingDiff();
  const second = pendingDiff();
  const streams = [first, second];
  const reads: Parameters<CheckoutDiffSubscriber["read"]>[0][] = [];
  const { connect, delivery, subscribe, unsubscribe, activeId, retained, released, frames } = setup(
    {
      subscribe(params, listener) {
        reads.push({ cwd: params.cwd, compare: params.compare });
        const next = streams.shift();
        if (!next) throw new Error("Unexpected reader");
        return next.subscribe(params, listener);
      },
    },
  );
  const left = connect("left");
  const right = connect("right");
  const pendingLeft = subscribe(left, "watch");
  const pendingRight = subscribe(right, "watch");
  const a = activeId(left);
  const b = activeId(right);
  expect(b).not.toBe(a);
  expect(reads).toEqual([
    { cwd, compare },
    { cwd, compare },
  ]);
  expect([...retained]).toEqual([
    [`checkout-diff:${a}`, cwd],
    [`checkout-diff:${b}`, cwd],
  ]);
  first.publish(unavailable);
  first.publish(changed);
  second.ready(changed);
  await pendingRight;
  second.publish(unavailable);
  expect(frames.splice(0)).toEqual([
    {
      source: right,
      message: {
        type: "subscribe_checkout_diff_response",
        payload: { ...changed, requestId: "watch", subscriptionId: b },
      },
    },
    {
      source: right,
      message: { type: "checkout_diff_update", payload: { ...unavailable, subscriptionId: b } },
    },
  ]);
  first.ready(empty);
  await pendingLeft;
  await unsubscribe(right, a);
  first.publish(empty);
  expect(frames.splice(0)).toEqual([
    {
      source: left,
      message: {
        type: "subscribe_checkout_diff_response",
        payload: { ...empty, requestId: "watch", subscriptionId: a },
      },
    },
    {
      source: left,
      message: { type: "checkout_diff_update", payload: { ...changed, subscriptionId: a } },
    },
    {
      source: left,
      message: { type: "checkout_diff_update", payload: { ...empty, subscriptionId: a } },
    },
  ]);
  await delivery.detach(left);
  first.publish(changed);
  second.publish(changed);
  expect(first.state()).toEqual({ aborted: true, stops: 1 });
  expect(second.state()).toEqual({ aborted: false, stops: 0 });
  expect([...retained]).toEqual([[`checkout-diff:${b}`, cwd]]);
  expect(frames).toEqual([
    {
      source: right,
      message: { type: "checkout_diff_update", payload: { ...changed, subscriptionId: b } },
    },
  ]);
  await unsubscribe(right, b);
  await unsubscribe(right, b);
  expect(second.state()).toEqual({ aborted: true, stops: 1 });
  expect(released).toEqual([`checkout-diff:${a}`, `checkout-diff:${b}`]);
  expect(retained.size).toBe(0);
  expect(delivery.registrationCount).toBe(0);
});

test("bootstrap rejection loses its buffered update and demand; a retry with the same request ID gets a new stream", async () => {
  const failed = pendingDiff();
  const retry = pendingDiff();
  const streams = [failed, retry];
  const { connect, delivery, subscribe, activeId, retained, released, frames } = setup({
    subscribe(params, listener) {
      const next = streams.shift();
      if (!next) throw new Error("Unexpected subscription");
      return next.subscribe(params, listener);
    },
  });
  const source = connect("editor");
  const pending = subscribe(source, "open");
  const previous = activeId(source);
  failed.publish(changed);
  failed.fail(new Error("Diff index unavailable"));
  await expect(pending).rejects.toThrow("Diff index unavailable");
  expect(failed.state()).toEqual({ aborted: true, stops: 0 });
  expect(released).toEqual([`checkout-diff:${previous}`]);
  expect(retained.size).toBe(0);
  expect(delivery.registrationCount).toBe(0);
  const reconnect = subscribe(source, "open");
  const subscriptionId = activeId(source);
  expect(subscriptionId).not.toBe(previous);
  retry.ready(unavailable);
  await reconnect;
  failed.publish(empty);
  retry.publish(changed);
  await delivery.close();
  retry.publish(empty);
  expect(frames).toEqual([
    {
      source,
      message: {
        type: "subscribe_checkout_diff_response",
        payload: { ...unavailable, requestId: "open", subscriptionId },
      },
    },
    { source, message: { type: "checkout_diff_update", payload: { ...changed, subscriptionId } } },
  ]);
  expect(retry.state()).toEqual({ aborted: true, stops: 1 });
  expect(released).toEqual([`checkout-diff:${previous}`, `checkout-diff:${subscriptionId}`]);
  expect(retained.size).toBe(0);
});

test("disconnect during bootstrap drops demand immediately and fences a late snapshot and callback", async () => {
  const gate = deferred<CheckoutDiffSubscription>();
  const live = new Set<string>();
  let push!: Parameters<CheckoutDiffSubscriber["subscribe"]>[1];
  let cancellation!: AbortSignal;
  const { connect, delivery, subscribe, activeId, frames, retained, released } = setup({
    subscribe(params, listener) {
      if (!params.signal) throw new Error("Missing abort signal");
      cancellation = params.signal;
      push = listener;
      return gate.promise;
    },
  });
  const source = connect("closing-window");
  const pending = subscribe(source, "open");
  const id = activeId(source);
  push(changed);
  const detached = delivery.detach(source);
  expect(cancellation.aborted).toBe(true);
  expect(released).toEqual([`checkout-diff:${id}`]);
  expect(retained.size).toBe(0);
  push(unavailable);
  // The stream was acquired just before the cancellation reached the reader. Its
  // idempotent disposer must free it even though the peer never saw the initial state.
  live.add(id);
  gate.resolve({
    initial: empty,
    unsubscribe() {
      live.delete(id);
    },
  });
  await Promise.all([pending, detached]);
  push(changed);
  expect([...live]).toEqual([]);
  expect(frames).toEqual([]);
  expect(delivery.registrationCount).toBe(0);
});

test("one-shot diff reads finish out of order, preserve comparison options and can recover without retaining watchers", async () => {
  const first = deferred<CheckoutDiffSnapshotPayload>();
  const reads: Parameters<CheckoutDiffSubscriber["read"]>[0][] = [];
  const oversized = { ...empty, diffTooLarge: true };
  const { checkout, delivery, connect, frames, retained } = setup({
    async read(input) {
      reads.push(input);
      if (reads.length === 1) return first.promise;
      if (input.compare.mode === "all") return oversized;
      return changed;
    },
  });
  const left = connect("worktree");
  const right = connect("review");
  const request = {
    type: "checkout.diff.get.request",
    requestId: "load",
    cwd,
    compare,
  } satisfies SessionInboundMessage;
  const all = { ...request, compare: { mode: "all" } } satisfies SessionInboundMessage;
  const pending = delivery.request(left, request, () => checkout.handleReadDiffRequest(request));
  await delivery.request(right, all, () => checkout.handleReadDiffRequest(all));
  first.resolve(unavailable);
  await pending;
  await delivery.request(left, request, () => checkout.handleReadDiffRequest(request));
  expect(reads).toEqual([
    { cwd, compare },
    { cwd, compare: { mode: "all" } },
    { cwd, compare },
  ]);
  expect(frames).toEqual([
    {
      source: right,
      message: { type: "checkout.diff.get.response", payload: { ...oversized, requestId: "load" } },
    },
    {
      source: left,
      message: {
        type: "checkout.diff.get.response",
        payload: { ...unavailable, requestId: "load" },
      },
    },
    {
      source: left,
      message: { type: "checkout.diff.get.response", payload: { ...changed, requestId: "load" } },
    },
  ]);
  expect(retained.size).toBe(0);
  expect(delivery.registrationCount).toBe(0);
});

test("commit file reads forward the source signal and never send the cancelled reader's error to a reconnecting peer", async () => {
  const gate = deferred<typeof file>();
  const reads: Parameters<CheckoutDiffSubscriber["readCommitFile"]>[0][] = [];
  const { checkout, delivery, connect, frames } = setup({
    async readCommitFile(input) {
      reads.push(input);
      if (reads.length === 1) return gate.promise;
      if (reads.length === 2) throw new Error("Commit body unavailable");
      return file;
    },
  });
  const request = {
    type: "checkout.commits.file_diff.request",
    requestId: "file",
    cwd,
    sha: "e1a9d37",
    path: file.path,
  } satisfies SessionInboundMessage;
  function load(source: object) {
    return delivery.request(source, request, () =>
      checkout.handleCommitFileDiffRequest(request, delivery.requestSignal),
    );
  }
  const old = connect("old");
  const pending = load(old);
  await delivery.detach(old);
  const current = connect("current");
  await load(current);
  gate.reject(new Error("Cancelled while reading"));
  await pending;
  await load(current);
  expect(reads.map(({ signal, ...input }) => ({ ...input, aborted: signal?.aborted }))).toEqual([
    { cwd, sha: request.sha, path: file.path, aborted: true },
    { cwd, sha: request.sha, path: file.path, aborted: false },
    { cwd, sha: request.sha, path: file.path, aborted: false },
  ]);
  const payload = { cwd, sha: request.sha, path: file.path, requestId: "file" };
  expect(frames).toEqual([
    {
      source: current,
      message: {
        type: "checkout.commits.file_diff.response",
        payload: {
          ...payload,
          file: null,
          error: { code: "UNKNOWN", message: "Commit body unavailable" },
        },
      },
    },
    {
      source: current,
      message: {
        type: "checkout.commits.file_diff.response",
        payload: { ...payload, file, error: null },
      },
    },
  ]);
  await delivery.detach(current);
  expect(reads.map((read) => read.signal?.aborted)).toEqual([true, true, true]);
});

function localSnapshot(): WorkspaceGitRuntimeSnapshot {
  return {
    cwd,
    git: {
      isGit: true,
      repoRoot: cwd,
      mainRepoRoot: cwd,
      worktreeRelativeCwd: null,
      currentBranch: "main",
      remoteUrl: null,
      isPaseoOwnedWorktree: false,
      isDirty: false,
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
    forge: { featuresEnabled: false, authState: "no_remote", pullRequest: null, error: null },
  };
}

test("a failed diff refresh can be retried; success waits for the watcher and follows the live update", async () => {
  const stream = pendingDiff();
  const scheduled = deferred<string>();
  const finished = deferred<void>();
  const reads: Parameters<WorkspaceGitService["getSnapshot"]>[] = [];
  let attempts = 0;
  const { checkout, frames, retained, delivery, connect, subscribe, activeId } = setup(
    {
      subscribe: stream.subscribe,
      async scheduleRefreshForCwd(path) {
        attempts++;
        if (attempts === 1) throw new Error("Watcher is restarting");
        scheduled.resolve(path);
        await finished.promise;
      },
    },
    {
      resolveForge: async () => null,
      async getSnapshot(...args) {
        reads.push(args);
        return localSnapshot();
      },
    },
  );
  const observer = connect("diff");
  const caller = connect("toolbar");
  const opening = subscribe(observer, "open");
  stream.ready(empty);
  await opening;
  const subscriptionId = activeId(observer);
  function refresh(requestId: string) {
    const request = {
      type: "checkout.refresh.request",
      cwd,
      requestId,
    } satisfies SessionInboundMessage;
    return delivery.request(caller, request, () => checkout.handleRefreshRequest(request));
  }
  await refresh("first");
  const retry = refresh("retry");
  await expect(scheduled.promise).resolves.toBe(cwd);
  expect(frames.splice(0)).toEqual([
    {
      source: observer,
      message: {
        type: "subscribe_checkout_diff_response",
        payload: { ...empty, subscriptionId, requestId: "open" },
      },
    },
    {
      source: caller,
      message: {
        type: "checkout.refresh.response",
        payload: {
          cwd,
          requestId: "first",
          success: false,
          error: { code: "UNKNOWN", message: "Watcher is restarting" },
        },
      },
    },
  ]);
  expect([...retained]).toEqual([[`checkout-diff:${subscriptionId}`, cwd]]);
  stream.publish(changed);
  finished.resolve();
  await retry;
  const options = {
    force: true,
    includeForge: true,
    reason: "manual-refresh",
    afterInFlight: true,
  };
  expect(reads).toEqual([
    [cwd, options],
    [cwd, options],
  ]);
  expect(frames).toEqual([
    {
      source: observer,
      message: { type: "checkout_diff_update", payload: { ...changed, subscriptionId } },
    },
    {
      source: caller,
      message: {
        type: "checkout.refresh.response",
        payload: { cwd, requestId: "retry", success: true, error: null },
      },
    },
  ]);
  await delivery.close();
  expect(stream.state()).toEqual({ aborted: true, stops: 1 });
});

test("checkout status changes survive a bad snapshot, can be forced, and are replayable after cleanup", () => {
  const { checkout, frames } = setup();
  const main = localSnapshot();
  const dirty = { ...main, git: { ...main.git, isDirty: true } };
  checkout.emitStatusUpdate(cwd, main);
  checkout.emitStatusUpdate(cwd, { ...main, git: { ...main.git, repoRoot: null } });
  checkout.emitStatusUpdate(cwd, main);
  checkout.emitStatusUpdate(cwd, dirty);
  checkout.emitStatusUpdate(cwd, dirty, { force: true });
  checkout.cleanup();
  checkout.emitStatusUpdate(cwd, dirty);
  const requestId = `subscription:${cwd}`;
  const expected = (isDirty: boolean) => ({
    source: null,
    message: {
      type: "checkout_status_update",
      payload: {
        cwd,
        requestId,
        isGit: true,
        currentBranch: "main",
        isDirty,
        repoRoot: cwd,
        error: null,
        prStatus: {
          cwd,
          requestId,
          status: null,
          authState: "no_remote",
          githubFeaturesEnabled: false,
          error: null,
        },
      },
    },
  });
  expect(frames).toMatchObject([expected(false), expected(true), expected(true), expected(true)]);
});

test("forge search distinguishes a missing remote from a transient read failure and retries on the newly resolved adapter", async () => {
  const item = {
    kind: "issue",
    number: 27,
    title: "Editor cursor",
    url: "https://code.invalid/tools/editor/issues/27",
    state: "open",
    body: null,
    labels: ["editor"],
  } satisfies SearchResult["items"][number];
  const calls: Parameters<ForgeService["searchIssuesAndPrs"]>[0][] = [];
  const service = createStub<ForgeService>({
    async searchIssuesAndPrs(query) {
      calls.push(query);
      if (calls.length === 1) throw new Error("Search index rebuilding");
      return { items: [item], featuresEnabled: true, authState: "authenticated" };
    },
  } satisfies Pick<ForgeService, "searchIssuesAndPrs">);
  let remote = false;
  const { checkout, connect, delivery, frames } = setup(
    {},
    {
      resolveForge: async () => (remote ? { forge: "gitea", host: "code.invalid", service } : null),
    },
  );
  const source = connect("search");
  const input = { cwd, query: "cursor", limit: 5, kinds: ["issue"] } satisfies Parameters<
    ForgeService["searchIssuesAndPrs"]
  >[0];
  function search(requestId: string) {
    const request = {
      type: "forge.search.request",
      requestId,
      ...input,
    } satisfies SessionInboundMessage;
    return delivery.request(source, request, () => checkout.handleForgeSearchRequest(request));
  }
  await search("offline");
  expect(calls).toEqual([]);
  remote = true;
  await search("initial");
  await search("retry");
  expect(calls).toEqual([input, input]);
  expect(frames).toEqual([
    {
      source,
      message: {
        type: "forge.search.response",
        payload: { requestId: "offline", items: [], authState: "no_remote", error: null },
      },
    },
    {
      source,
      message: {
        type: "forge.search.response",
        payload: {
          requestId: "initial",
          items: [],
          authState: "error",
          error: "Search index rebuilding",
        },
      },
    },
    {
      source,
      message: {
        type: "forge.search.response",
        payload: {
          requestId: "retry",
          items: [{ ...item, forge: "gitea" }],
          authState: "authenticated",
          error: null,
        },
      },
    },
  ]);
});

test("check details require a concrete run, report missing remotes, and recover via a workflow-only run", async () => {
  const calls: Parameters<ForgeService["getCheckDetails"]>[0][] = [];
  const details = {
    checkRunId: 83,
    workflowRunId: 41,
    name: "Unit tests",
    status: "completed",
    conclusion: "success",
    annotations: [],
    failedJobs: [],
    truncated: false,
  };
  const service = createStub<ForgeService>({
    async getCheckDetails(params) {
      calls.push(params);
      return details;
    },
  } satisfies Pick<ForgeService, "getCheckDetails">);
  const resolved: string[] = [];
  const { checkout, frames } = setup(
    {},
    {
      async resolveForge(path) {
        resolved.push(path);
        return resolved.length === 1 ? null : { forge: "gitea", host: "code.invalid", service };
      },
    },
  );
  const request = {
    type: "checkout.forge.get_check_details.request",
    cwd,
    requestId: "select",
    changeRequestNumber: 9,
  } satisfies SessionInboundMessage;
  await checkout.handleCheckoutForgeGetCheckDetailsRequest(request);
  expect(resolved).toEqual([]);
  await checkout.handleCheckoutForgeGetCheckDetailsRequest({
    ...request,
    workflowRunId: 41,
    requestId: "offline",
  });
  await checkout.handleCheckoutForgeGetCheckDetailsRequest({
    ...request,
    workflowRunId: 41,
    requestId: "retry",
  });
  expect(resolved).toEqual([cwd, cwd]);
  expect(calls).toStrictEqual([
    {
      cwd,
      repoOwner: undefined,
      repoName: undefined,
      checkRunId: undefined,
      workflowRunId: 41,
      changeRequestNumber: 9,
    },
  ]);
  expect(frames).toEqual([
    {
      source: null,
      message: {
        type: "checkout.forge.get_check_details.response",
        payload: {
          cwd,
          requestId: "select",
          success: false,
          details: null,
          error: {
            code: "UNKNOWN",
            message: "Check details request must address a check by checkRunId or workflowRunId",
          },
        },
      },
    },
    {
      source: null,
      message: {
        type: "checkout.forge.get_check_details.response",
        payload: {
          cwd,
          requestId: "offline",
          success: false,
          details: null,
          error: { code: "UNKNOWN", message: `No supported forge remote is configured for ${cwd}` },
        },
      },
    },
    {
      source: null,
      message: {
        type: "checkout.forge.get_check_details.response",
        payload: { cwd, requestId: "retry", success: true, details, error: null },
      },
    },
  ]);
});

test("a pending branch search does not block stash reads; each retry retains its own filters and source", async () => {
  const pendingBranches =
    deferred<Awaited<ReturnType<WorkspaceGitService["suggestBranchesForCwd"]>>>();
  const branch = {
    name: "feature/editor",
    committerDate: 1730000000,
    hasLocal: true,
    hasRemote: false,
  };
  const stash = { index: 2, message: "WIP on feature/editor", branch: branch.name, isPaseo: false };
  const branchCalls: Parameters<WorkspaceGitService["suggestBranchesForCwd"]>[] = [];
  const stashCalls: Parameters<WorkspaceGitService["listStashes"]>[] = [];
  const { checkout, delivery, connect, frames } = setup(
    {},
    {
      async suggestBranchesForCwd(...args) {
        branchCalls.push(args);
        return branchCalls.length === 1 ? pendingBranches.promise : [branch];
      },
      async listStashes(...args) {
        stashCalls.push(args);
        if (stashCalls.length === 1) throw new Error("Stash list busy");
        return [stash];
      },
    },
  );
  const picker = connect("branches");
  const drawer = connect("stashes");
  const filter = { query: branch.name, refMode: "exact", limit: 1 } as const;
  const branches = {
    type: "branch_suggestions_request",
    cwd,
    ...filter,
    requestId: "load",
  } satisfies SessionInboundMessage;
  const stashes = {
    type: "stash_list_request",
    cwd,
    paseoOnly: false,
    requestId: "load",
  } satisfies SessionInboundMessage;
  const readBranches = () =>
    delivery.request(picker, branches, () => checkout.handleBranchSuggestionsRequest(branches));
  const readStashes = () =>
    delivery.request(drawer, stashes, () => checkout.handleStashListRequest(stashes));
  const pending = readBranches();
  await readStashes();
  await readStashes();
  pendingBranches.reject(new Error("Refs changed"));
  await pending;
  await readBranches();
  expect(stashCalls).toEqual([
    [cwd, { paseoOnly: false }],
    [cwd, { paseoOnly: false }],
  ]);
  expect(branchCalls).toEqual([
    [cwd, filter],
    [cwd, filter],
  ]);
  expect(frames).toEqual([
    {
      source: drawer,
      message: {
        type: "stash_list_response",
        payload: {
          cwd,
          entries: [],
          error: { code: "UNKNOWN", message: "Stash list busy" },
          requestId: "load",
        },
      },
    },
    {
      source: drawer,
      message: {
        type: "stash_list_response",
        payload: { cwd, entries: [stash], error: null, requestId: "load" },
      },
    },
    {
      source: picker,
      message: {
        type: "branch_suggestions_response",
        payload: { branches: [], branchDetails: [], error: "Refs changed", requestId: "load" },
      },
    },
    {
      source: picker,
      message: {
        type: "branch_suggestions_response",
        payload: {
          branches: [branch.name],
          branchDetails: [branch],
          error: null,
          requestId: "load",
        },
      },
    },
  ]);
});

function output(stdout = ""): GitCommandResult {
  return { stdout, stderr: "", exitCode: 0, truncated: false, signal: null };
}

function mutationReader(snapshot: WorkspaceGitRuntimeSnapshot) {
  const effects: string[] = [];
  const git = {
    async getGitSnapshot(path, options) {
      if (options?.force) effects.push(`local:${options.reason}`);
      return { ...snapshot, cwd: path };
    },
    async getSnapshot(path, options) {
      if (options.force) effects.push(`full:${options.reason}`);
      return { ...snapshot, cwd: path };
    },
    invalidateForge(path) {
      effects.push(`invalidate:${path}`);
    },
  } satisfies Partial<WorkspaceGitService>;
  return { git, effects };
}

test("a dirty checkout refuses switching, stashing unlocks a tracked branch, and only a successful pop refreshes its diff", async () => {
  const snapshot = localSnapshot();
  snapshot.git.isDirty = true;
  const { git, effects } = mutationReader(snapshot);
  let popBlocked = true;
  const stashes: string[] = [];
  runGit.mockImplementation(async (args) => {
    if (args[0] === "stash" && args[1] === "push") {
      stashes.push(args.at(-1) ?? "");
      snapshot.git.isDirty = false;
    } else if (args[0] === "checkout") {
      snapshot.git.currentBranch = args[2];
    } else if (args[0] === "stash" && args[1] === "pop") {
      if (popBlocked) throw new Error("Resolve the index first");
      stashes.pop();
      snapshot.git.isDirty = true;
    } else throw new Error(`Unexpected Git operation: ${args.join(" ")}`);
    return output();
  });
  const { checkout, delivery, frames, connect } = setup(
    {
      async scheduleRefreshForCwd() {
        effects.push(`diff:${snapshot.git.currentBranch}`);
      },
    },
    {
      ...git,
      validateBranchRef: async (_path, name) => ({
        kind: "remote-only",
        name,
        remoteRef: `origin/${name}`,
      }),
    },
    {
      host: {
        async emitWorkspaceUpdateForCwd(path) {
          effects.push(`workspace:${path}`);
        },
      },
    },
  );
  const source = connect("branch-picker");
  const change = {
    type: "checkout_switch_branch_request",
    requestId: "switch",
    cwd,
    branch: "feature/editor",
  } satisfies SessionInboundMessage;
  const save = {
    type: "stash_save_request",
    requestId: "stash",
    cwd,
    branch: " main ",
  } satisfies SessionInboundMessage;
  const pop = {
    type: "stash_pop_request",
    requestId: "pop",
    cwd,
    stashIndex: 0,
  } satisfies SessionInboundMessage;
  await delivery.request(source, change, () => checkout.handleCheckoutSwitchBranchRequest(change));
  expect(runGit.mock.calls).toEqual([]);
  expect(effects).toEqual([]);
  expect(frames.splice(0)).toEqual([
    {
      source,
      message: {
        type: "checkout_switch_branch_response",
        payload: {
          cwd,
          branch: change.branch,
          requestId: "switch",
          success: false,
          error: {
            code: "UNKNOWN",
            message:
              "Working directory has uncommitted changes. Commit or stash before switching branches.",
          },
        },
      },
    },
  ]);
  await delivery.request(source, save, () => checkout.handleStashSaveRequest(save));
  await delivery.request(source, change, () => checkout.handleCheckoutSwitchBranchRequest(change));
  await delivery.request(source, pop, () => checkout.handleStashPopRequest(pop));
  expect(stashes).toEqual(["paseo-auto-stash: main"]);
  expect(effects.splice(0)).toEqual([
    "local:stash-push",
    "diff:main",
    `invalidate:${cwd}`,
    "full:switch-branch",
    "diff:feature/editor",
    `workspace:${cwd}`,
  ]);
  popBlocked = false;
  await delivery.request(source, pop, () => checkout.handleStashPopRequest(pop));
  expect(effects).toEqual(["local:stash-pop", "diff:feature/editor"]);
  expect(stashes).toEqual([]);
  expect(runGit.mock.calls).toEqual([
    [
      ["stash", "push", "--include-untracked", "-m", "paseo-auto-stash: main"],
      { cwd, timeout: 120000 },
    ],
    [["checkout", "-b", "feature/editor", "--track", "origin/feature/editor"], { cwd }],
    [["stash", "pop", "stash@{0}"], { cwd, timeout: 120000 }],
    [["stash", "pop", "stash@{0}"], { cwd, timeout: 120000 }],
  ]);
  expect(frames).toEqual([
    {
      source,
      message: {
        type: "stash_save_response",
        payload: { cwd, requestId: "stash", success: true, error: null },
      },
    },
    {
      source,
      message: {
        type: "checkout_switch_branch_response",
        payload: {
          cwd,
          branch: change.branch,
          source: "remote",
          requestId: "switch",
          success: true,
          error: null,
        },
      },
    },
    {
      source,
      message: {
        type: "stash_pop_response",
        payload: {
          cwd,
          requestId: "pop",
          success: false,
          error: { code: "UNKNOWN", message: "Resolve the index first" },
        },
      },
    },
    {
      source,
      message: {
        type: "stash_pop_response",
        payload: { cwd, requestId: "pop", success: true, error: null },
      },
    },
  ]);
});

test("a commit finishing after a diff observer disconnects refreshes only the surviving observer before replying", async () => {
  const first = pendingDiff();
  const second = pendingDiff();
  const readers = [first, second];
  const writing = deferred<void>();
  const finish = deferred<GitCommandResult>();
  const { git, effects } = mutationReader(localSnapshot());
  const generated: string[] = [];
  let rejected = true;
  runGit.mockImplementation(async (args) => {
    if (args[0] === "rev-parse") return output(".git\n");
    if (args[0] === "add") return output();
    if (args[0] !== "commit") throw new Error("Unexpected operation");
    if (rejected) throw new Error("Commit hook declined");
    writing.resolve();
    return finish.promise;
  });
  const { checkout, delivery, connect, frames, subscribe, activeId, released } = setup(
    {
      subscribe(params, listener) {
        const reader = readers.shift();
        if (!reader) throw new Error("Extra watcher");
        return reader.subscribe(params, listener);
      },
      async scheduleRefreshForCwd(path) {
        effects.push(`diff:${path}`);
        first.publish(empty);
        second.publish(empty);
      },
    },
    git,
    {
      generator: {
        async generateCommitMessage(path) {
          generated.push(path);
          return "Update title";
        },
      },
    },
  );
  const left = connect("left"),
    right = connect("right"),
    writer = connect("commit");
  first.ready(changed);
  second.ready(changed);
  await subscribe(left, "left");
  await subscribe(right, "right");
  const a = activeId(left),
    b = activeId(right);
  expect(frames.splice(0)).toEqual([
    {
      source: left,
      message: {
        type: "subscribe_checkout_diff_response",
        payload: { ...changed, requestId: "left", subscriptionId: a },
      },
    },
    {
      source: right,
      message: {
        type: "subscribe_checkout_diff_response",
        payload: { ...changed, requestId: "right", subscriptionId: b },
      },
    },
  ]);
  const commit = {
    type: "checkout_commit_request",
    cwd,
    requestId: "first",
    message: "   ",
  } satisfies SessionInboundMessage;
  await delivery.request(writer, commit, () => checkout.handleCheckoutCommitRequest(commit));
  expect(frames.splice(0)).toEqual([
    {
      source: writer,
      message: {
        type: "checkout_commit_response",
        payload: {
          cwd,
          requestId: "first",
          success: false,
          error: { code: "UNKNOWN", message: "Commit hook declined" },
        },
      },
    },
  ]);
  expect(effects).toEqual([]);
  rejected = false;
  const retry = { ...commit, requestId: "retry", message: "  Update title  ", addAll: false };
  const pending = delivery.request(writer, retry, () =>
    checkout.handleCheckoutCommitRequest(retry),
  );
  await writing.promise;
  await delivery.detach(left);
  expect(released).toEqual([`checkout-diff:${a}`]);
  expect(frames).toEqual([]);
  finish.resolve(output());
  await pending;
  expect(generated).toEqual([cwd]);
  expect(runGit.mock.calls.map(([args]) => args)).toEqual([
    ["rev-parse", "--git-dir"],
    ["add", "-A"],
    ["commit", "-m", "Update title"],
    ["rev-parse", "--git-dir"],
    ["commit", "-m", "Update title"],
  ]);
  expect(effects).toEqual(["local:commit-changes", `diff:${cwd}`]);
  expect(frames).toEqual([
    {
      source: right,
      message: { type: "checkout_diff_update", payload: { ...empty, subscriptionId: b } },
    },
    {
      source: writer,
      message: {
        type: "checkout_commit_response",
        payload: { cwd, requestId: "retry", success: true, error: null },
      },
    },
  ]);
  await delivery.close();
  expect(first.state()).toEqual({ aborted: true, stops: 1 });
  expect(second.state()).toEqual({ aborted: true, stops: 1 });
  expect(released).toEqual([`checkout-diff:${a}`, `checkout-diff:${b}`]);
});

test("managed checkout discards keep tracked and untracked paths separate and retry only after the index becomes readable", async () => {
  const root = "/virtual/paseo/workspaces/wks_0000000000000012";
  const snapshot = localSnapshot();
  const { git, effects } = mutationReader(snapshot);
  const tracked = "docs/a [1].md",
    untracked = "draft 1.md";
  const paths = [tracked, untracked];
  let busy = true;
  runGit.mockImplementation(async (args) => {
    if (args[0] === "rev-parse") return output(`${root}\n`);
    if (args[0] !== "--literal-pathspecs") throw new Error("Expected literal paths");
    if (args[1] === "status") {
      if (busy) throw new Error("Index refresh failed");
      return output(` M ${tracked}\0?? ${untracked}\0`);
    }
    return output();
  });
  const { checkout, frames, delivery, connect } = setup(
    {
      async scheduleRefreshForCwd(path) {
        effects.push(`refresh:${path}`);
      },
    },
    git,
  );
  const source = connect("discard");
  const request = {
    type: "checkout.discard_changes.request",
    cwd: root,
    paths,
    requestId: "discard",
  } satisfies SessionInboundMessage;
  await delivery.request(source, request, () =>
    checkout.handleCheckoutDiscardChangesRequest(request),
  );
  expect(effects).toEqual([]);
  expect(runGit.mock.calls.map(([args]) => args[1])).toEqual([
    "--show-toplevel",
    "reset",
    "status",
  ]);
  busy = false;
  const retry = { ...request, requestId: "again" };
  await delivery.request(source, retry, () => checkout.handleCheckoutDiscardChangesRequest(retry));
  expect(runGit.mock.calls.slice(-2).map(([args, options]) => [args, options.cwd])).toEqual([
    [["--literal-pathspecs", "checkout", "-q", "--", tracked], root],
    [["--literal-pathspecs", "clean", "-fd", "-q", "--", untracked], root],
  ]);
  expect(effects).toEqual(["local:discard-changes", `refresh:${root}`]);
  expect(frames).toEqual([
    {
      source,
      message: {
        type: "checkout.discard_changes.response",
        payload: {
          cwd: root,
          requestId: "discard",
          success: false,
          error: { code: "UNKNOWN", message: "Index refresh failed" },
        },
      },
    },
    {
      source,
      message: {
        type: "checkout.discard_changes.response",
        payload: { cwd: root, requestId: "again", success: true, error: null },
      },
    },
  ]);
});

// Only give the command runner facts that Git would return for this two-branch checkout.
// Writes are supplied explicitly by each scenario, not handled by this reader.
function checkoutRead(args: string[]): GitCommandResult {
  const [command, option] = args;
  if (command === "rev-parse") {
    if (option === "--git-dir") return output(".git\n");
    if (option === "--show-toplevel") return output(`${cwd}\n`);
    if (option === "--abbrev-ref") return output("editor\n");
  }
  if (command === "remote") return output("origin\n");
  if (command === "for-each-ref") {
    if (option.includes("worktreepath")) return output("refs/heads/main\0\0\n");
    return output("refs/heads/editor\0\0\0\0\0\nrefs/heads/main\0\0\0\0\0\n");
  }
  if (command === "show-ref")
    return args.at(-1) === "refs/heads/main" ? output() : { ...output(), exitCode: 1 };
  if (command === "config" && option === "--get") {
    const config = new Map([
      ["remote.origin.url", "https://code.invalid/tools/editor.git"],
      ["branch.editor.remote", "origin"],
      ["branch.editor.merge", "refs/heads/feature/editor"],
    ]);
    const value = config.get(args[2]);
    return value ? output(`${value}\n`) : { ...output(), exitCode: 1 };
  }
  throw new Error(`Unexpected read: ${args.join(" ")}`);
}

test("a failed squash aborts and restores the source branch, then a clean retry refreshes only after checkout is restored", async () => {
  const snapshot = localSnapshot();
  snapshot.git.currentBranch = "editor";
  const { git, effects } = mutationReader(snapshot);
  const writes: string[][] = [];
  let conflicts = true;
  runGit.mockImplementation(async (args) => {
    switch (args[0]) {
      case "checkout":
        snapshot.git.currentBranch = args[1];
        writes.push(args);
        return output();
      case "merge":
        writes.push(args);
        if (args[1] !== "--abort" && conflicts) throw new Error("CONFLICT in title.ts");
        return output();
      case "commit":
        writes.push(args);
        return output();
      case "ls-files":
        return output();
      case "diff":
        return output("title.ts\n");
      case "status":
        return output("UU title.ts\n");
      default:
        return checkoutRead(args);
    }
  });
  const { checkout, delivery, frames, connect } = setup(
    {
      async scheduleRefreshForCwd() {
        effects.push(`diff:${snapshot.git.currentBranch}`);
      },
    },
    git,
  );
  const source = connect("squash");
  const merge = {
    type: "checkout_merge_request",
    strategy: "squash",
    baseRef: "origin/main",
    cwd,
    requestId: "merge",
    requireCleanTarget: true,
  } satisfies SessionInboundMessage;
  await delivery.request(source, merge, () => checkout.handleCheckoutMergeRequest(merge));
  expect(frames.splice(0)).toEqual([
    {
      source,
      message: {
        type: "checkout_merge_response",
        payload: {
          requestId: "merge",
          cwd,
          success: false,
          error: {
            code: "MERGE_CONFLICT",
            message: "Merge conflict while merging editor into main",
          },
        },
      },
    },
  ]);
  expect(writes.splice(0)).toEqual([
    ["checkout", "main"],
    ["merge", "--squash", "refs/heads/editor"],
    ["merge", "--abort"],
    ["checkout", "editor"],
  ]);
  expect(effects).toEqual([]);
  conflicts = false;
  const retry = { ...merge, requestId: "retry" };
  await delivery.request(source, retry, () => checkout.handleCheckoutMergeRequest(retry));
  expect(frames).toEqual([
    {
      source,
      message: {
        type: "checkout_merge_response",
        payload: { requestId: "retry", cwd, success: true, error: null },
      },
    },
  ]);
  expect(writes).toEqual([
    ["checkout", "main"],
    ["merge", "--squash", "refs/heads/editor"],
    ["commit", "-m", "Squash merge editor into main"],
    ["checkout", "editor"],
  ]);
  expect(effects).toEqual([`invalidate:${cwd}`, "full:merge-to-base", "diff:editor"]);
});

test("updating from base waits for local edits to be resolved and merges the explicit branch without switching worktrees", async () => {
  const snapshot = localSnapshot();
  snapshot.git.currentBranch = "editor";
  snapshot.git.isDirty = true;
  const { git, effects } = mutationReader(snapshot);
  runGit.mockImplementation(async (args) =>
    args[0] === "status" || args[0] === "merge" ? output() : checkoutRead(args),
  );
  const { checkout, connect, delivery, frames } = setup(
    {
      async scheduleRefreshForCwd(path) {
        effects.push(`diff:${path}`);
      },
    },
    git,
  );
  const source = connect("update");
  const request = {
    type: "checkout_merge_from_base_request",
    baseRef: "refs/heads/main",
    cwd,
    requestId: "update",
  } satisfies SessionInboundMessage;
  await delivery.request(source, request, () =>
    checkout.handleCheckoutMergeFromBaseRequest(request),
  );
  expect(runGit.mock.calls).toEqual([]);
  expect(effects).toEqual([]);
  snapshot.git.isDirty = false;
  const retry = { ...request, requestId: "retry" };
  await delivery.request(source, retry, () => checkout.handleCheckoutMergeFromBaseRequest(retry));
  expect(frames).toEqual([
    {
      source,
      message: {
        type: "checkout_merge_from_base_response",
        payload: {
          cwd,
          requestId: "update",
          success: false,
          error: { code: "UNKNOWN", message: "Working directory has uncommitted changes." },
        },
      },
    },
    {
      source,
      message: {
        type: "checkout_merge_from_base_response",
        payload: { cwd, requestId: "retry", success: true, error: null },
      },
    },
  ]);
  expect(
    runGit.mock.calls.filter(([args]) => args[0] === "merge" || args[0] === "checkout"),
  ).toEqual([[["merge", "refs/heads/main"], { cwd, timeout: 120000 }]]);
  expect(effects).toEqual([`invalidate:${cwd}`, "full:merge-from-base", `diff:${cwd}`]);
});

test("push uses the upstream branch name, preserves the failed receipt, and pull refreshes the diff after recovery", async () => {
  const snapshot = localSnapshot();
  snapshot.git.currentBranch = "editor";
  const { git, effects } = mutationReader(snapshot);
  let busy = true;
  const writes: string[][] = [];
  runGit.mockImplementation(async (args) => {
    if (args[0] !== "push" && args[0] !== "pull") return checkoutRead(args);
    writes.push(args);
    if (busy) throw new Error("Remote busy");
    return output();
  });
  const { checkout, connect, delivery, frames } = setup(
    {
      async scheduleRefreshForCwd(path) {
        effects.push(`diff:${path}`);
      },
    },
    git,
  );
  const panel = connect("publish"),
    toolbar = connect("sync");
  const push = {
    type: "checkout_push_request",
    cwd,
    requestId: "sync",
  } satisfies SessionInboundMessage;
  const pull = {
    type: "checkout_pull_request",
    cwd,
    requestId: "sync",
  } satisfies SessionInboundMessage;
  await delivery.request(panel, push, () => checkout.handleCheckoutPushRequest(push));
  await delivery.request(toolbar, pull, () => checkout.handleCheckoutPullRequest(pull));
  const failure = {
    cwd,
    requestId: "sync",
    success: false,
    error: { code: "UNKNOWN", message: "Remote busy" },
  };
  expect(frames.splice(0)).toEqual([
    { source: panel, message: { type: "checkout_push_response", payload: failure } },
    { source: toolbar, message: { type: "checkout_pull_response", payload: failure } },
  ]);
  expect(effects).toEqual([]);
  busy = false;
  await delivery.request(toolbar, pull, () => checkout.handleCheckoutPullRequest(pull));
  await delivery.request(panel, push, () => checkout.handleCheckoutPushRequest(push));
  const success = { cwd, requestId: "sync", success: true, error: null };
  expect(frames).toEqual([
    { source: toolbar, message: { type: "checkout_pull_response", payload: success } },
    { source: panel, message: { type: "checkout_push_response", payload: success } },
  ]);
  expect(effects).toEqual([
    `invalidate:${cwd}`,
    "full:pull",
    `diff:${cwd}`,
    `invalidate:${cwd}`,
    "full:push",
  ]);
  const publish = ["push", "-u", "origin", "HEAD:refs/heads/feature/editor"];
  expect(writes).toEqual([publish, ["pull"], ["pull"], publish]);
});

test("a rejected PR creation retries without overwriting the supplied title, then merges the freshly validated pull request", async () => {
  const snapshot = localSnapshot();
  snapshot.git.currentBranch = "editor";
  const { git, effects } = mutationReader(snapshot);
  const generated: Parameters<
    CheckoutSessionOptions["gitMetadataGenerator"]["generatePullRequestText"]
  >[] = [];
  const submissions: Parameters<ForgeService["createPullRequest"]>[0][] = [];
  const merges: Parameters<ForgeService["mergePullRequest"]>[0][] = [];
  const pr = {
    number: 72,
    url: "https://code.invalid/tools/editor/pulls/72",
    title: "Editor improvements",
    state: "open",
    isMerged: false,
    baseRefName: "main",
    headRefName: "editor",
  };
  const service = createStub<ForgeService>({
    async createPullRequest(input) {
      submissions.push(input);
      if (submissions.length === 1) throw new Error("Base changed");
      snapshot.forge = {
        forge: "gitea",
        featuresEnabled: true,
        authState: "authenticated",
        pullRequest: pr,
        error: null,
      };
      return { url: pr.url, number: pr.number };
    },
    invalidate({ cwd: path }) {
      effects.push(`adapter:${path}`);
    },
    async mergePullRequest(input) {
      merges.push(input);
      return { success: true };
    },
  } satisfies Pick<ForgeService, "createPullRequest" | "invalidate" | "mergePullRequest">);
  runGit.mockImplementation(async (args) => (args[0] === "push" ? output() : checkoutRead(args)));
  const { checkout, delivery, frames, connect } = setup(
    {},
    { ...git, resolveForge: async () => ({ forge: "gitea", host: "code.invalid", service }) },
    {
      generator: {
        async generatePullRequestText(...args) {
          generated.push(args);
          return { title: "Generated title", body: "Review summary" };
        },
      },
    },
  );
  const source = connect("review");
  const create = {
    type: "checkout_pr_create_request",
    requestId: "create",
    cwd,
    baseRef: "main",
    title: "  Editor improvements  ",
  } satisfies SessionInboundMessage;
  await delivery.request(source, create, () => checkout.handleCheckoutPrCreateRequest(create));
  expect(frames.splice(0)).toEqual([
    {
      source,
      message: {
        type: "checkout_pr_create_response",
        payload: {
          cwd,
          requestId: "create",
          url: null,
          number: null,
          error: { code: "UNKNOWN", message: "Base changed" },
        },
      },
    },
  ]);
  expect(effects).toEqual([]);
  const retry = { ...create, body: "  Final summary  ", requestId: "retry" };
  await delivery.request(source, retry, () => checkout.handleCheckoutPrCreateRequest(retry));
  const merge = {
    type: "checkout_pr_merge_request",
    requestId: "merge",
    cwd,
    mergeMethod: "rebase",
  } satisfies SessionInboundMessage;
  await delivery.request(source, merge, () => checkout.handleCheckoutPrMergeRequest(merge));
  expect(frames).toEqual([
    {
      source,
      message: {
        type: "checkout_pr_create_response",
        payload: { cwd, requestId: "retry", url: pr.url, number: 72, error: null },
      },
    },
    {
      source,
      message: {
        type: "checkout_pr_merge_response",
        payload: { cwd, requestId: "merge", success: true, error: null },
      },
    },
  ]);
  expect(generated).toEqual([[cwd, "main"]]);
  expect(submissions).toEqual(
    ["Review summary", "Final summary"].map((body) => ({
      cwd,
      base: "main",
      head: "editor",
      title: pr.title,
      body,
    })),
  );
  expect(merges).toEqual([{ cwd, prNumber: 72, mergeMethod: "rebase", status: pr }]);
  expect(effects).toEqual([
    `adapter:${cwd}`,
    `invalidate:${cwd}`,
    "full:create-pr",
    "full:merge-pr-validation",
    `invalidate:${cwd}`,
    "full:merge-pr",
  ]);
});

test("rename retries after a ref lock and publishes the new branch before its workspace update and reply", async () => {
  const snapshot = localSnapshot();
  const { git, effects } = mutationReader(snapshot);
  let locked = true;
  const { checkout, delivery, connect, frames } = setup(
    {
      async scheduleRefreshForCwd(path) {
        effects.push(`diff:${path}`);
      },
    },
    {
      ...git,
      async validateBranchRef(_path, name) {
        if (locked) throw new Error("Reading refs failed");
        if (name === snapshot.git.currentBranch) return { kind: "local", name };
        return { kind: "remote-only", name, remoteRef: `origin/${name}` };
      },
    },
    {
      host: {
        async renameCurrentBranch(_path, branch) {
          if (locked) throw new Error("Branch is locked");
          const previousBranch = snapshot.git.currentBranch;
          snapshot.git.currentBranch = branch;
          return { previousBranch, currentBranch: branch };
        },
        handleWorkspaceGitBranchSnapshot(path, branch) {
          effects.push(`branch:${path}:${branch}`);
        },
        async emitWorkspaceUpdateForCwd(path) {
          effects.push(`workspace:${path}`);
        },
      },
    },
  );
  const source = connect("rename");
  const rename = async (requestId: string, branch: string) => {
    const request = {
      type: "checkout.rename_branch.request",
      requestId,
      branch,
      cwd,
    } satisfies SessionInboundMessage;
    await delivery.request(source, request, () =>
      checkout.handleCheckoutRenameBranchRequest(request),
    );
  };
  const validate = async (requestId: string) => {
    const request = {
      type: "validate_branch_request",
      branchName: "feature/editor",
      requestId,
      cwd,
    } satisfies SessionInboundMessage;
    await delivery.request(source, request, () => checkout.handleValidateBranchRequest(request));
  };
  await rename("invalid", "Feature Editor");
  await validate("blocked");
  await rename("locked", "feature/editor");
  expect(effects).toEqual([]);
  expect(frames.splice(0)).toEqual([
    {
      source,
      message: {
        type: "checkout.rename_branch.response",
        payload: {
          cwd,
          requestId: "invalid",
          success: false,
          currentBranch: null,
          error: {
            code: "UNKNOWN",
            message:
              "Branch name must contain only lowercase letters, numbers, hyphens, and forward slashes",
          },
        },
      },
    },
    {
      source,
      message: {
        type: "validate_branch_response",
        payload: {
          requestId: "blocked",
          exists: false,
          resolvedRef: null,
          isRemote: false,
          error: "Reading refs failed",
        },
      },
    },
    {
      source,
      message: {
        type: "checkout.rename_branch.response",
        payload: {
          cwd,
          requestId: "locked",
          success: false,
          currentBranch: null,
          error: { code: "UNKNOWN", message: "Branch is locked" },
        },
      },
    },
  ]);
  locked = false;
  await validate("before");
  await rename("retry", "feature/editor");
  await validate("after");
  expect(effects).toEqual([
    `invalidate:${cwd}`,
    "full:rename-branch",
    `diff:${cwd}`,
    `branch:${cwd}:feature/editor`,
    `workspace:${cwd}`,
  ]);
  expect(frames).toEqual([
    {
      source,
      message: {
        type: "validate_branch_response",
        payload: {
          requestId: "before",
          exists: true,
          resolvedRef: "origin/feature/editor",
          isRemote: true,
          error: null,
        },
      },
    },
    {
      source,
      message: {
        type: "checkout.rename_branch.response",
        payload: {
          cwd,
          requestId: "retry",
          success: true,
          currentBranch: "feature/editor",
          error: null,
        },
      },
    },
    {
      source,
      message: {
        type: "validate_branch_response",
        payload: {
          requestId: "after",
          exists: true,
          resolvedRef: "feature/editor",
          isRemote: false,
          error: null,
        },
      },
    },
  ]);
});

test("managed directory becomes a repository: worktrees and writes recover without losing the original directory", async () => {
  const directory = "/virtual/paseo/workspaces/wks_0000000000000012";
  const snapshot = localSnapshot();
  snapshot.git.isGit = false;
  snapshot.git.repoRoot = null;
  snapshot.git.currentBranch = null;
  const { git, effects } = mutationReader(snapshot);
  const { checkout, delivery, connect, frames } = setup(
    {
      async scheduleRefreshForCwd(path) {
        effects.push(`diff:${path}`);
      },
    },
    git,
  );
  const source = connect("managed");
  const list = {
    type: "checkout.worktrees.list.request",
    cwd: directory,
    requestId: "trees",
  } satisfies SessionInboundMessage;
  const save = {
    type: "stash_save_request",
    cwd: directory,
    requestId: "save",
  } satisfies SessionInboundMessage;
  const pull = {
    type: "checkout_pull_request",
    cwd: directory,
    requestId: "pull",
  } satisfies SessionInboundMessage;
  await delivery.request(source, list, () => checkout.handleWorktreesListRequest(list));
  await delivery.request(source, save, () => checkout.handleStashSaveRequest(save));
  expect(frames.splice(0)).toEqual([
    {
      source,
      message: {
        type: "checkout.worktrees.list.response",
        payload: { cwd: directory, requestId: "trees", worktrees: [], error: null },
      },
    },
    {
      source,
      message: {
        type: "stash_save_response",
        payload: {
          cwd: directory,
          requestId: "save",
          success: false,
          error: { code: "NOT_GIT_REPO", message: `Not a git repository: ${directory}` },
        },
      },
    },
  ]);
  expect(runGit.mock.calls).toEqual([]);
  expect(effects).toEqual([]);
  snapshot.git.isGit = true;
  snapshot.git.repoRoot = directory;
  snapshot.git.currentBranch = "editor";
  let retry = false;
  runGit.mockImplementation(async (args) => {
    if (args[0] === "worktree") {
      if (!retry) throw new Error("Worktree inventory busy");
      return output();
    }
    if (args[1] === "--show-toplevel") return output(`${directory}\n`);
    if (args[0] === "pull") return output();
    return checkoutRead(args);
  });
  await delivery.request(source, list, () => checkout.handleWorktreesListRequest(list));
  retry = true;
  await delivery.request(source, pull, () => checkout.handleCheckoutPullRequest(pull));
  await delivery.request(source, list, () => checkout.handleWorktreesListRequest(list));
  expect(frames).toEqual([
    {
      source,
      message: {
        type: "checkout.worktrees.list.response",
        payload: {
          cwd: directory,
          requestId: "trees",
          worktrees: [],
          error: { code: "UNKNOWN", message: "Worktree inventory busy" },
        },
      },
    },
    {
      source,
      message: {
        type: "checkout_pull_response",
        payload: { cwd: directory, requestId: "pull", success: true, error: null },
      },
    },
    {
      source,
      message: {
        type: "checkout.worktrees.list.response",
        payload: { cwd: directory, requestId: "trees", worktrees: [], error: null },
      },
    },
  ]);
  expect(effects).toEqual([`invalidate:${directory}`, "full:pull", `diff:${directory}`]);
  expect(runGit.mock.calls.map(([, options]) => options.cwd)).toEqual(Array(6).fill(directory));
});

test("auto-merge revalidates the checkout on every attempt and only successful changes invalidate the forge", async () => {
  const snapshot = localSnapshot();
  const { git, effects } = mutationReader(snapshot);
  const pr = {
    number: 15,
    title: "Preview",
    url: "https://code.invalid/team/editor/pulls/15",
    state: "open",
    baseRefName: "main",
    headRefName: "preview",
    isMerged: false,
  };
  const actions: string[] = [];
  let busy = true;
  const service = createStub<ForgeService>({
    async enablePullRequestAutoMerge({ prNumber, mergeMethod }) {
      actions.push(`enable:${prNumber}:${mergeMethod}`);
      if (busy) throw new Error("Checks pending");
      return { success: true };
    },
    async disablePullRequestAutoMerge({ prNumber }) {
      actions.push(`disable:${prNumber}`);
      return { success: true };
    },
  } satisfies Pick<ForgeService, "enablePullRequestAutoMerge" | "disablePullRequestAutoMerge">);
  const { checkout, delivery, connect, frames } = setup(
    {},
    { ...git, resolveForge: async () => ({ forge: "gitea", host: "code.invalid", service }) },
  );
  const source = connect("merge");
  async function setAuto(requestId: string, enabled: boolean, mergeMethod?: "squash") {
    const request = {
      type: "checkout.forge.set_auto_merge.request",
      cwd,
      requestId,
      enabled,
      mergeMethod,
    } satisfies SessionInboundMessage;
    await delivery.request(source, request, () =>
      checkout.handleCheckoutForgeSetAutoMergeRequest(request),
    );
  }
  const response = (requestId: string, enabled: boolean, error: string | null) => ({
    source,
    message: {
      type: "checkout.forge.set_auto_merge.response",
      payload: {
        requestId,
        enabled,
        cwd,
        success: error === null,
        error: error === null ? null : { code: "UNKNOWN", message: error },
      },
    },
  });
  await setAuto("unlinked", true, "squash");
  snapshot.forge = {
    forge: "gitea",
    featuresEnabled: true,
    authState: "authenticated",
    pullRequest: pr,
    error: null,
  };
  await setAuto("missing-method", true);
  await setAuto("extra-method", false, "squash");
  await setAuto("waiting", true, "squash");
  expect(frames.splice(0)).toEqual([
    response("unlinked", true, "Unable to determine current change request number for auto-merge"),
    response("missing-method", true, "mergeMethod is required when enabling auto-merge"),
    response("extra-method", false, "mergeMethod is not allowed when disabling auto-merge"),
    response("waiting", true, "Checks pending"),
  ]);
  expect(effects.splice(0)).toEqual(Array(4).fill("full:auto-merge-validation"));
  busy = false;
  snapshot.forge.pullRequest = {
    ...pr,
    number: 16,
    url: "https://code.invalid/team/editor/pulls/16",
  };
  await setAuto("retry", true, "squash");
  await setAuto("cancel", false);
  expect(actions).toEqual(["enable:15:squash", "enable:16:squash", "disable:16"]);
  expect(effects).toEqual([
    "full:auto-merge-validation",
    `invalidate:${cwd}`,
    "full:enable-pr-auto-merge",
    "full:auto-merge-validation",
    `invalidate:${cwd}`,
    "full:disable-pr-auto-merge",
  ]);
  expect(frames).toEqual([response("retry", true, null), response("cancel", false, null)]);
});

test("a failed PR snapshot and its failed forge lookup do not poison a subsequent successful status read", async () => {
  const snapshot = localSnapshot();
  const reads: Parameters<WorkspaceGitService["getSnapshot"]>[] = [];
  const { checkout, delivery, frames, connect } = setup(
    {},
    {
      async getSnapshot(...args) {
        reads.push(args);
        if (reads.length === 1) throw new Error("Status unavailable");
        return snapshot;
      },
      async resolveForge() {
        throw new Error("No adapter available");
      },
    },
  );
  const source = connect("status");
  const request = {
    type: "checkout_pr_status_request",
    cwd,
    requestId: "status",
  } satisfies SessionInboundMessage;
  await delivery.request(source, request, () => checkout.handleCheckoutPrStatusRequest(request));
  await delivery.request(source, request, () => checkout.handleCheckoutPrStatusRequest(request));
  expect(reads).toEqual([
    [cwd, { includeForge: true }],
    [cwd, { includeForge: true }],
  ]);
  expect(frames).toEqual([
    {
      source,
      message: {
        type: "checkout_pr_status_response",
        payload: {
          cwd,
          status: null,
          githubFeaturesEnabled: true,
          authState: "error",
          forge: "github",
          error: { code: "UNKNOWN", message: "Status unavailable" },
          requestId: "status",
        },
      },
    },
    {
      source,
      message: {
        type: "checkout_pr_status_response",
        payload: {
          cwd,
          status: null,
          githubFeaturesEnabled: false,
          authState: "no_remote",
          error: null,
          requestId: "status",
        },
      },
    },
  ]);
});

test("legacy search and modern search on the same request ID keep separate failure and item formats", async () => {
  const issue = {
    kind: "issue",
    number: 3,
    title: "Cursor",
    url: "https://code.invalid/team/editor/issues/3",
    state: "open",
    body: null,
    labels: ["editor"],
  } satisfies SearchResult["items"][number];
  const change = {
    ...issue,
    kind: "change_request",
    number: 4,
    url: "https://code.invalid/team/editor/pulls/4",
  } satisfies SearchResult["items"][number];
  const pending = deferred<SearchResult>();
  let ready = false;
  const { checkout, delivery, connect, frames } = setup(
    {},
    { resolveForge: async () => null },
    {
      github: {
        async searchIssuesAndPrs() {
          if (!ready) throw new Error("Index unavailable");
          return pending.promise;
        },
      },
    },
  );
  const old = connect("legacy"),
    modern = connect("modern");
  const request = {
    type: "github_search_request",
    cwd,
    requestId: "lookup",
    query: "cursor",
  } satisfies SessionInboundMessage;
  const neutral = { ...request, type: "forge.search.request" } satisfies SessionInboundMessage;
  await delivery.request(old, request, () => checkout.handleForgeSearchRequest(request));
  ready = true;
  const waiting = delivery.request(old, request, () => checkout.handleForgeSearchRequest(request));
  await delivery.request(modern, neutral, () => checkout.handleForgeSearchRequest(neutral));
  pending.resolve({ items: [issue, change], featuresEnabled: true, authState: "authenticated" });
  await waiting;
  expect(frames).toEqual([
    {
      source: old,
      message: {
        type: "github_search_response",
        payload: {
          requestId: "lookup",
          items: [],
          featuresEnabled: false,
          githubFeaturesEnabled: false,
          authState: "no_remote",
          error: "Index unavailable",
        },
      },
    },
    {
      source: modern,
      message: {
        type: "forge.search.response",
        payload: { requestId: "lookup", items: [], authState: "no_remote", error: null },
      },
    },
    {
      source: old,
      message: {
        type: "github_search_response",
        payload: {
          requestId: "lookup",
          items: [
            { ...issue, forge: "github" },
            { ...change, forge: "github", kind: "pr" },
          ],
          featuresEnabled: true,
          githubFeaturesEnabled: true,
          authState: "authenticated",
          error: null,
        },
      },
    },
  ]);
});

test("timeline requests reject incomplete identities, distinguish missing remotes and recover with review thread context", async () => {
  const note = {
    id: "comment-1",
    kind: "comment",
    author: "Reviewer",
    authorUrl: null,
    avatarUrl: null,
    createdAt: 1234,
    url: "https://code.invalid/team/editor/pulls/9",
    body: "Restore the cursor",
    reviewId: "r1",
    threadId: "t1",
    threadIsResolved: false,
    location: { path: "src/title.ts", line: 4 },
  } as const;
  const calls: Parameters<ForgeService["getPullRequestTimeline"]>[0][] = [];
  const service = createStub<ForgeService>({
    isAuthenticated: async () => true,
    async getPullRequestTimeline(input) {
      calls.push(input);
      if (calls.length === 1) throw new Error("Reviews unavailable");
      return {
        repoName: "editor",
        repoOwner: "team",
        prNumber: 9,
        items: [note],
        truncated: true,
        error: null,
      };
    },
  } satisfies Pick<ForgeService, "isAuthenticated" | "getPullRequestTimeline">);
  let linked = false;
  const { checkout, delivery, connect, frames } = setup(
    {},
    {
      resolveForge: async () => (linked ? { forge: "gitea", host: "code.invalid", service } : null),
    },
  );
  const source = connect("review");
  const read = async (requestId: string, prNumber: number) => {
    const request = {
      type: "pull_request_timeline_request",
      cwd,
      requestId,
      prNumber,
      repoOwner: "team",
      repoName: "editor",
    } satisfies SessionInboundMessage;
    await delivery.request(source, request, () =>
      checkout.handlePullRequestTimelineRequest(request),
    );
  };
  await read("invalid", 0);
  await read("local", 9);
  linked = true;
  await read("error", 9);
  await read("retry", 9);
  const lookup = { cwd, prNumber: 9, repoOwner: "team", repoName: "editor" };
  expect(calls).toEqual([lookup, lookup]);
  expect(frames).toEqual([
    {
      source,
      message: {
        type: "pull_request_timeline_response",
        payload: {
          cwd,
          prNumber: 0,
          requestId: "invalid",
          items: [],
          truncated: false,
          githubFeaturesEnabled: true,
          error: {
            kind: "unknown",
            message: "Pull request timeline request has invalid PR identity",
          },
        },
      },
    },
    {
      source,
      message: {
        type: "pull_request_timeline_response",
        payload: {
          cwd,
          prNumber: 9,
          requestId: "local",
          items: [],
          truncated: false,
          githubFeaturesEnabled: false,
          authState: "no_remote",
          error: {
            kind: "unknown",
            message: "No supported forge remote is configured for this workspace",
          },
        },
      },
    },
    {
      source,
      message: {
        type: "pull_request_timeline_response",
        payload: {
          cwd,
          prNumber: 9,
          requestId: "error",
          items: [],
          truncated: false,
          githubFeaturesEnabled: true,
          authState: "error",
          error: { kind: "unknown", message: "Reviews unavailable" },
        },
      },
    },
    {
      source,
      message: {
        type: "pull_request_timeline_response",
        payload: {
          cwd,
          prNumber: 9,
          requestId: "retry",
          items: [note],
          truncated: true,
          githubFeaturesEnabled: true,
          error: null,
        },
      },
    },
  ]);
});
