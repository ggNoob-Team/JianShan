import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChangeRequestSnapshot } from "./change-request-source.js";
import type { CurrentPullRequestLookup, CurrentPullRequestStatus } from "./forge-service.js";
import {
  createGitHubService,
  type GitHubCommandResult,
  type GitHubCommandRunner,
  type GitHubCommandRunnerOptions,
  type GitHubService,
} from "./github-service.js";

const start = Date.parse("2026-12-01T12:00:00Z");
const project = "https://github.com/studio/tools";
const url = `${project}/pull/17`;
const otherUrl = `${project}/pull/18`;
const checkout = { cwd: "/memory/tools", headRef: "feature" };
const executable = "/memory/bin/gh";

type Reply = GitHubCommandResult | Error | Promise<GitHubCommandResult>;
const replies: Reply[] = [];
const calls: { args: string[]; options: GitHubCommandRunnerOptions }[] = [];
let service: GitHubService;

const runner: GitHubCommandRunner = async (args, options) => {
  calls.push({ args, options });
  const reply = replies.shift();
  if (!reply || args[0] !== "api" || options.executablePath !== executable) {
    throw new Error(`Unexpected offline invocation: ${args.join(" ")}`);
  }
  if (reply instanceof Error) throw reply;
  return reply;
};

beforeEach(() => {
  vi.useFakeTimers({ now: start });
  service = createGitHubService({
    runner,
    resolveGhPath: async () => executable,
    resolveRepoHost: async () => "github.com",
    resolveRepoSlug: async () => "studio/tools",
    resolveOriginRepository: async () => "studio/tools",
  });
});

afterEach(() => {
  service.dispose?.();
  vi.useRealTimers();
  replies.length = 0;
  calls.length = 0;
});

function json(body: object): GitHubCommandResult {
  return { stdout: JSON.stringify(body), stderr: "" };
}

function graphql(data: Record<string, unknown>): GitHubCommandResult {
  return json({ data });
}

function failedCommand(stderr: string, body?: object) {
  return Object.assign(new Error("gh exited 1"), {
    code: 1,
    stderr,
    stdout: body ? JSON.stringify(body) : "",
  });
}

function page<T>(nodes: T[], endCursor: string | null = null) {
  return { nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } };
}

function run(id: number, conclusion: string | null) {
  return {
    __typename: "CheckRun",
    name: "compile",
    id: `job-${id}`,
    databaseId: id,
    status: conclusion === null ? "IN_PROGRESS" : "COMPLETED",
    conclusion,
    detailsUrl: `${project}/actions/runs/${id}/job/${id}`,
    checkSuite: { workflowRun: { databaseId: id + 100, workflow: { name: "Release" } } },
  };
}

function context(state: string) {
  return { __typename: "StatusContext", id: "external", context: "deploy", state, targetUrl: null };
}

type Check = ReturnType<typeof run> | ReturnType<typeof context>;

function exact(headRefOid: string, nodes: Check[] = [], cursor: string | null = null) {
  return {
    state: "OPEN",
    headRefOid,
    reviewDecision: "REVIEW_REQUIRED",
    statusCheckRollup: { state: "PENDING", contexts: page(nodes, cursor) },
    comments: page([]),
    reviews: page([]),
    reviewThreads: page([]),
    timelineItems: { nodes: [] },
  };
}

function observe(address: string) {
  const snapshots: ChangeRequestSnapshot[] = [];
  const errors: unknown[] = [];
  const release = service.changeRequests.observe(address, {
    async snapshot(value) {
      snapshots.push(value);
    },
    error(error) {
      errors.push(error);
    },
  });
  return { snapshots, errors, release };
}

function retain(lookup: CurrentPullRequestLookup) {
  const statuses: (CurrentPullRequestStatus | null)[] = [];
  const errors: unknown[] = [];
  const subscription = service.retainCurrentPullRequestStatusPoll?.({
    ...lookup,
    onStatus(value) {
      statuses.push(value);
    },
    onError(error) {
      errors.push(error);
    },
  });
  if (!subscription) throw new Error("Expected GitHub workspace polling support");
  return { statuses, errors, release: subscription.unsubscribe };
}

function candidate(number: number, headRefOid: string, headRefName = "feature") {
  return {
    number,
    title: `Change ${number}`,
    url: `${project}/pull/${number}`,
    headRefName,
    headRefOid,
    headRepositoryOwner: { login: "studio" },
    baseRefName: "main",
    state: "OPEN",
    reviewDecision: "CHANGES_REQUESTED",
    mergeStateStatus: "BLOCKED",
    autoMergeRequest: null,
    viewerCanUpdateBranch: true,
  };
}

function repository(...nodes: ReturnType<typeof candidate>[]) {
  return {
    owner: { login: "studio" },
    defaultBranchRef: { name: "main" },
    squashMergeAllowed: true,
    pullRequests: { nodes },
  };
}

function checks(...nodes: Check[]) {
  return {
    pullRequest: {
      commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes } } } }] },
    },
  };
}

it("discards a torn check page, then combines reruns and published thread replies on the next head", async () => {
  const old = run(2, "CANCELLED");
  const rerun = run(3, "SUCCESS");
  const editedAt = "2026-12-01T11:55:00Z";
  const inline = {
    id: "reply",
    url: `${url}#discussion_r12`,
    publishedAt: "2026-12-01T11:00:00Z",
    lastEditedAt: editedAt,
  };
  replies.push(
    graphql({ request0: { pullRequest: exact("before", [old], "first") } }),
    graphql({ request0: { pullRequest: exact("after", [rerun]) } }),
    graphql({
      request0: {
        pullRequest: {
          ...exact("after", [old, context("EXPECTED")], "second"),
          reviewThreads: page([
            {
              id: "thread-8",
              comments: page([{ ...inline, id: "draft", publishedAt: null }], "replies"),
            },
          ]),
          timelineItems: {
            nodes: [
              { id: "queue", reason: "checks failed" },
              { id: "merge", reason: "merged" },
            ],
          },
        },
      },
    }),
    graphql({
      request0: { pullRequest: exact("after", [rerun]) },
      request1: { comments: page([inline]) },
    }),
    graphql({
      request0: {
        pullRequest: {
          ...exact("after", [rerun, context("SUCCESS")]),
          state: "MERGED",
          reviewDecision: "APPROVED",
        },
      },
    }),
  );
  const watch = observe(url);
  await vi.advanceTimersByTimeAsync(25);
  expect(calls[1]?.args[3]).toContain('contexts(first: 100, after: "first")');
  expect(watch.snapshots).toEqual([]);
  expect(watch.errors).toMatchObject([
    {
      message: `Could not read ${url}.`,
      cause: { message: "The pull request checks changed during pagination." },
    },
  ]);

  await vi.advanceTimersByTimeAsync(19_975);
  expect(calls[3]?.args[3]).toContain('contexts(first: 100, after: "second")');
  expect(calls[3]?.args[3]).toContain('request1: node(id: "thread-8")');
  expect(calls[3]?.args[3]).toContain('comments(first: 100, after: "replies")');
  expect(watch.snapshots).toEqual([
    {
      state: "open",
      headSha: "after",
      checksState: "pending",
      reviewDecision: "REVIEW_REQUIRED",
      checks: [
        { id: "job-3", name: "compile", state: "passed", url: rerun.detailsUrl },
        { id: "external", name: "deploy", state: "pending" },
      ],
      activity: [
        {
          id: "queue",
          kind: "merge queue removal",
          url,
          message: "Removed from the merge queue (checks failed).",
        },
        { id: "reply", kind: "inline comment", url: inline.url, updatedAt: editedAt },
      ],
    },
  ]);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(watch.snapshots[1]).toMatchObject({
    state: "merged",
    headSha: "after",
    reviewDecision: "APPROVED",
    checksState: "passed",
    activity: [],
  });
  expect(watch.errors).toHaveLength(1);
  watch.release();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(calls).toHaveLength(5);
});

it("salvages only healthy aliases on CLI failure and refuses an unscoped GraphQL error before recovery", async () => {
  const data = {
    request0: { pullRequest: exact("one", [run(10, "ACTION_REQUIRED"), context("PENDING")]) },
    request1: { pullRequest: exact("two", [context("SUCCESS")]) },
  };
  replies.push(
    failedCommand("GraphQL: incomplete reviews", {
      data,
      errors: [{ path: ["request1", "pullRequest", "reviews", 0] }],
    }),
    json({ data, errors: [{ message: "gateway timeout" }] }),
    graphql(data),
  );
  const first = observe(url);
  const second = observe(otherUrl);
  await vi.advanceTimersByTimeAsync(25);
  expect(first.errors).toEqual([]);
  expect(first.snapshots).toMatchObject([
    { headSha: "one", checksState: "failed", checks: [{ state: "failed" }, { state: "pending" }] },
  ]);
  expect(second.snapshots).toEqual([]);
  expect(second.errors).toMatchObject([{ message: `Could not read ${otherUrl}.` }]);
  await vi.advanceTimersByTimeAsync(19_975);
  expect(first.snapshots).toHaveLength(1);
  expect(second.snapshots).toEqual([]);
  expect(first.errors).toMatchObject([
    { cause: { message: "GitHub could not complete the polling request." } },
  ]);
  expect(second.errors[1]).toMatchObject({
    cause: { message: "GitHub could not complete the polling request." },
  });
  await vi.advanceTimersByTimeAsync(15_000);
  expect(first.snapshots.map((snapshot) => snapshot.headSha)).toEqual(["one", "one"]);
  expect(second.snapshots).toMatchObject([{ headSha: "two", checksState: "passed" }]);
  expect(calls).toHaveLength(3);
});

it("holds new and existing watches through the GraphQL reset grace period and resumes them together", async () => {
  replies.push(
    failedCommand("GraphQL: API rate limit exceeded"),
    json({ resources: { graphql: { remaining: 0, reset: start / 1000 + 60 } } }),
    graphql({
      request0: { pullRequest: exact("retry") },
      request1: { pullRequest: exact("joined") },
    }),
  );
  const first = observe(url);
  await vi.advanceTimersByTimeAsync(25);
  expect(calls[1]?.args).toEqual(["api", "rate_limit"]);
  expect(first.errors).toMatchObject([
    { cause: { kind: "command-error", stderr: "GraphQL: API rate limit exceeded" } },
  ]);
  const abandoned = observe(otherUrl);
  const joined = observe(otherUrl);
  abandoned.release();
  await vi.advanceTimersByTimeAsync(60_974);
  expect(abandoned.errors).toEqual([]);
  expect(joined.errors).toMatchObject([
    { name: "GitHubGraphqlPollPausedError", remaining: 0, resetAt: "2026-12-01T12:01:01.000Z" },
  ]);
  expect(calls).toHaveLength(2);
  expect(first.snapshots).toEqual([]);
  expect(joined.snapshots).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(calls).toHaveLength(3);
  expect(calls[2]?.args[3]).toContain("pullRequest(number: 17)");
  expect(calls[2]?.args[3]).toContain("pullRequest(number: 18)");
  expect(first.snapshots).toMatchObject([{ headSha: "retry", checksState: "neutral" }]);
  expect(joined.snapshots).toMatchObject([{ headSha: "joined", checksState: "neutral" }]);
  expect(abandoned.snapshots).toEqual([]);
});

it("retries a failed Enterprise host probe, sharing the successful probe across exact watches", async () => {
  const host = "forge.example.test";
  const firstUrl = service.changeRequests.resolve(`https://${host}/Team/Tools/pull/017#checks`);
  expect(service.changeRequests.describe(firstUrl)).toBe(`${host}/team/tools #17`);
  const batch = graphql({
    request0: { pullRequest: exact("a") },
    request1: { pullRequest: exact("b") },
  });
  replies.push(failedCommand("HTTP 401: authentication required"), json({}), batch, batch);
  const first = observe(firstUrl);
  const second = observe(`https://${host}/team/tools/pull/18`);
  await vi.advanceTimersByTimeAsync(25);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.args).toEqual(["api", "--hostname", host, "--silent", "user"]);
  expect(calls[0]?.options.envOverlay).toEqual({
    GH_HOST: host,
    GH_TOKEN: "",
    GITHUB_TOKEN: "",
    GH_ENTERPRISE_TOKEN: "",
    GITHUB_ENTERPRISE_TOKEN: "",
  });
  expect(first.errors).toMatchObject([
    { kind: "auth-failure", stderr: "HTTP 401: authentication required" },
  ]);
  expect(second.errors).toEqual(first.errors);
  expect(first.snapshots).toEqual([]);
  await vi.advanceTimersByTimeAsync(34_975);
  expect(calls.map(({ args }) => args[1])).toEqual([
    "--hostname",
    "--hostname",
    "graphql",
    "graphql",
  ]);
  expect(calls.map(({ options }) => options.envOverlay?.GH_HOST)).toEqual([host, host, host, host]);
  expect(first.snapshots.map((snapshot) => snapshot.headSha)).toEqual(["a", "a"]);
  expect(second.snapshots.map((snapshot) => snapshot.headSha)).toEqual(["b", "b"]);
});

it("shares exact checks only for matching heads and refetches just the divergent workspace in a mixed wave", async () => {
  const secondCheckout = { cwd: "/memory/docs", headRef: "docs" };
  const discovery = {
    t0: repository(candidate(17, "feature-1")),
    t1: repository(candidate(18, "docs-1", "docs")),
  };
  const latest = run(12, "SUCCESS");
  replies.push(
    graphql(discovery),
    graphql({ t0: checks(context("EXPECTED")), t1: checks(run(8, null)) }),
    graphql({
      request0: { pullRequest: exact("feature-1", [context("EXPECTED")]) },
      request1: { pullRequest: exact("docs-1", [run(8, null)]) },
    }),
    graphql({
      ...discovery,
      request0: { pullRequest: exact("feature-1", [run(9, "FAILURE"), latest]) },
      request1: { pullRequest: exact("docs-2", [context("ERROR")]) },
    }),
    graphql({ t0: checks(run(13, "SKIPPED"), context("SUCCESS")) }),
  );
  const feature = retain(checkout);
  const docs = retain(secondCheckout);
  const featureWatch = observe(url);
  const docsWatch = observe(otherUrl);
  await vi.advanceTimersByTimeAsync(25);
  expect(calls).toHaveLength(3);
  expect(feature.statuses).toMatchObject([{ number: 17, checksStatus: "pending" }]);
  expect(docs.statuses).toMatchObject([{ number: 18, checksStatus: "pending" }]);

  await vi.advanceTimersByTimeAsync(19_975);
  expect(calls[3]?.args[3]).toContain("query PaseoMixedPullRequestPoll");
  expect(calls[4]?.args[3]).toContain("query PaseoBatchPullRequestChecks");
  expect(calls[4]?.args[3]).toContain("pullRequest(number: 18)");
  expect(calls[4]?.args[3]).not.toContain("pullRequest(number: 17)");
  expect(featureWatch.snapshots[1]).toMatchObject({ headSha: "feature-1", checksState: "passed" });
  expect(feature.statuses[1]).toMatchObject({
    number: 17,
    headSha: "feature-1",
    reviewDecision: "changes_requested",
    checksStatus: "success",
    checks: [
      {
        name: "compile",
        status: "success",
        checkRunId: 12,
        workflowRunId: 112,
        workflow: "Release",
        url: latest.detailsUrl,
      },
    ],
    forgeSpecific: {
      forge: "github",
      mergeStateStatus: "BLOCKED",
      viewerCanUpdateBranch: true,
      repository: { squashMergeAllowed: true },
    },
  });
  expect(docsWatch.snapshots[1]).toMatchObject({ headSha: "docs-2", checksState: "failed" });
  expect(docs.statuses[1]).toMatchObject({
    number: 18,
    headSha: "docs-1",
    checksStatus: "success",
    checks: [
      { name: "compile", status: "skipped", checkRunId: 13 },
      { name: "deploy", status: "success", url: null },
    ],
  });
  await expect(service.getCurrentPullRequestStatus(secondCheckout)).resolves.toEqual(
    docs.statuses[1],
  );
  expect(calls).toHaveLength(5);
  expect([...feature.errors, ...docs.errors, ...featureWatch.errors, ...docsWatch.errors]).toEqual(
    [],
  );
  service.dispose?.();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(calls).toHaveLength(5);
});

it("backs off discovery and check failures on a shared checkout, then returns to the pending cadence", async () => {
  const discovery = graphql({ t0: repository(candidate(17, "build")) });
  const pending = graphql({ t0: checks(run(1, "FAILURE"), context("PENDING")) });
  replies.push(
    discovery,
    pending,
    { stdout: "invalid JSON", stderr: "" },
    discovery,
    graphql({ t0: { pullRequest: null } }),
    discovery,
    failedCommand("GraphQL: unavailable"),
    discovery,
    pending,
    graphql({ t0: repository() }),
  );
  const original = retain(checkout);
  await vi.advanceTimersByTimeAsync(0);
  expect(original.statuses).toMatchObject([
    { checksStatus: "failure", checks: [{ status: "failure" }, { status: "pending" }] },
  ]);
  const subscriber = retain(checkout);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(original.errors).toMatchObject([
    { stderr: "GitHub batch PR status response is missing repository studio/tools" },
  ]);
  expect(subscriber.errors).toEqual(original.errors);
  original.release();
  original.release();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(subscriber.errors[1]).toMatchObject({
    stderr: "GitHub batch PR checks response is missing studio/tools#17",
  });
  await vi.advanceTimersByTimeAsync(39_999);
  expect(calls).toHaveLength(5);
  await vi.advanceTimersByTimeAsync(1);
  expect(subscriber.errors[2]).toMatchObject({ exitCode: 1, stderr: "GraphQL: unavailable" });
  expect(subscriber.statuses).toEqual([]);
  await vi.advanceTimersByTimeAsync(79_999);
  expect(calls).toHaveLength(7);
  await vi.advanceTimersByTimeAsync(1);
  expect(subscriber.statuses).toEqual(original.statuses);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(subscriber.statuses).toEqual([original.statuses[0], null]);
  expect(original.errors).toHaveLength(1);
  expect(original.statuses).toHaveLength(1);
  expect(subscriber.errors).toHaveLength(3);
  subscriber.release();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(calls).toHaveLength(10);
});

it("uses the origin default branch and the terminal head when reusing a redirected fork's checks", async () => {
  const lookup = { ...checkout, headSha: "pinned" };
  const parent = { owner: { login: "core" }, name: "kit" };
  const fork = graphql({ t0: { ...repository(), isFork: true, parent } });
  function redirected(sha: string, defaultBranch = "main") {
    const closed = {
      ...candidate(17, sha),
      url: "https://github.com/core/kit/pull/17",
      state: "CLOSED",
    };
    const unrelated = { ...candidate(19, "pinned"), headRepositoryOwner: { login: "neighbor" } };
    const older = {
      ...closed,
      number: 15,
      url: "https://github.com/core/kit/pull/15",
      headRefOid: "other",
    };
    return graphql({
      t0: {
        ...repository(unrelated, older, closed),
        owner: parent.owner,
        defaultBranchRef: { name: "feature" },
      },
      origin0: { defaultBranchRef: { name: defaultBranch } },
    });
  }
  replies.push(
    fork,
    redirected("pinned"),
    graphql({ t0: checks(run(15, "TIMED_OUT")) }),
    redirected("pinned"),
    redirected("replaced"),
    graphql({ t0: checks(run(16, "SUCCESS")) }),
    redirected("replaced", "feature"),
  );
  const poll = retain(lookup);
  await vi.advanceTimersByTimeAsync(0);
  expect(calls[1]?.args[3]).toContain('t0: repository(owner: "core", name: "kit")');
  expect(calls[1]?.args[3]).toContain('origin0: repository(owner: "studio", name: "tools")');
  expect(calls[2]?.args[3]).toContain("pullRequest(number: 17)");
  expect(poll.statuses).toMatchObject([
    {
      number: 17,
      repoOwner: "core",
      repoName: "kit",
      state: "closed",
      headSha: "pinned",
      checksStatus: "failure",
    },
  ]);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(calls).toHaveLength(4);
  expect(calls[3]?.args[3]).toEqual(calls[1]?.args[3]);
  expect(poll.statuses[1]).toEqual(poll.statuses[0]);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(poll.statuses[2]).toMatchObject({
    number: 17,
    headSha: "replaced",
    checksStatus: "success",
    checks: [{ checkRunId: 16 }],
  });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(poll.statuses).toHaveLength(4);
  expect(poll.statuses[3]).toBeNull();
  expect(poll.errors).toEqual([]);
  expect(calls).toHaveLength(7);
});

it("drops an in-flight checks result after release and runs the replacement against fresh discovery", async () => {
  let finish: (result: GitHubCommandResult) => void = () => {
    throw new Error("The deferred check request was not initialized");
  };
  const inFlight = new Promise<GitHubCommandResult>((resolve) => {
    finish = resolve;
  });
  replies.push(
    graphql({ t0: repository(candidate(17, "old")) }),
    inFlight,
    graphql({ t0: repository(candidate(21, "new")) }),
    graphql({ t0: checks(context("SUCCESS")) }),
  );
  const former = retain(checkout);
  await vi.advanceTimersByTimeAsync(0);
  expect(calls[1]?.args[3]).toContain("pullRequest(number: 17)");
  former.release();
  service.invalidate({ cwd: checkout.cwd });
  const next = retain(checkout);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(calls).toHaveLength(2);
  finish(graphql({ t0: checks(context("FAILURE")) }));
  await vi.advanceTimersByTimeAsync(1);
  expect(calls[3]?.args[3]).toContain("pullRequest(number: 21)");
  expect(former.statuses).toEqual([]);
  expect(former.errors).toEqual([]);
  expect(next.errors).toEqual([]);
  expect(next.statuses).toMatchObject([{ number: 21, headSha: "new", checksStatus: "success" }]);
  await expect(service.getCurrentPullRequestStatus(checkout)).resolves.toEqual(next.statuses[0]);
  expect(calls).toHaveLength(4);
});
