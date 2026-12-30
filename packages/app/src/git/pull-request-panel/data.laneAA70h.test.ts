import { describe, expect, it } from "vitest";
import type {
  CheckoutPrStatusResponse,
  PullRequestTimelineResponse,
} from "@getpaseo/protocol/messages";
import { mapPrPaneData } from "./data";
import {
  createInMemoryUnsupportedTimelineRegistry,
  fetchPrPaneTimelinePage,
  selectPrPaneState,
  shouldFetchTimelineFrom,
  type PrPaneTimelineClient,
  type SelectPrPaneStateInput,
  unsupportedTimelineKey,
} from "./use-data";

type CheckoutPrStatus = NonNullable<CheckoutPrStatusResponse["payload"]["status"]>;
type PullRequestTimeline = PullRequestTimelineResponse["payload"];
type PullRequestTimelineInput = Parameters<PrPaneTimelineClient["pullRequestTimeline"]>[0];

const githubStatus: CheckoutPrStatus["github"] = {
  mergeStateStatus: null,
  autoMergeRequest: null,
  viewerCanEnableAutoMerge: false,
  viewerCanDisableAutoMerge: false,
  viewerCanMergeAsAdmin: false,
  viewerCanUpdateBranch: false,
  repository: {
    autoMergeAllowed: false,
    mergeCommitAllowed: false,
    squashMergeAllowed: false,
    rebaseMergeAllowed: false,
    viewerDefaultMergeMethod: null,
  },
  isMergeQueueEnabled: false,
  isInMergeQueue: false,
};

function status(overrides: Partial<CheckoutPrStatus> = {}): CheckoutPrStatus {
  return {
    forge: "github",
    number: 42,
    url: "https://github.com/getpaseo/paseo/pull/42",
    title: "Pull request data",
    state: "open",
    baseRefName: "main",
    headRefName: "feature/pr-data",
    isMerged: false,
    isDraft: false,
    mergeable: "UNKNOWN",
    checks: [],
    reviewDecision: null,
    repoOwner: "getpaseo",
    repoName: "paseo",
    github: githubStatus,
    ...overrides,
  };
}

function timeline(overrides: Partial<PullRequestTimeline> = {}): PullRequestTimeline {
  return {
    cwd: "/workspace/paseo",
    prNumber: 42,
    items: [],
    truncated: false,
    error: null,
    requestId: "timeline-1",
    githubFeaturesEnabled: true,
    ...overrides,
  };
}

function selectInput(overrides: Partial<SelectPrPaneStateInput> = {}): SelectPrPaneStateInput {
  return {
    status: null,
    statusPayloadError: null,
    statusError: null,
    statusIsLoading: false,
    statusIsFetching: false,
    githubFeaturesEnabled: true,
    timelineEnabled: true,
    shouldFetchTimeline: true,
    timelinePayload: undefined,
    timelineError: null,
    timelineIsLoading: false,
    timelineIsFetching: false,
    ...overrides,
  };
}

function unsupportedTimelineError(): Error {
  return Object.assign(new Error("Unsupported pull request timeline request"), {
    name: "DaemonRpcError",
    code: "unknown_schema",
    requestType: "pull_request_timeline_request",
  });
}

describe("pull request pane data normalization", () => {
  it("normalizes a merged PR, checks, and mixed timeline activity into pane data", () => {
    const now = Date.UTC(2026, 0, 2, 12, 0, 0);
    const result = mapPrPaneData(
      status({
        number: undefined,
        url: "https://github.com/getpaseo/paseo/pull/1284",
        state: "closed",
        isMerged: true,
        isDraft: true,
        reviewDecision: "approved",
        checks: [
          {
            name: "unit tests",
            status: "pending",
            duration: "2m",
            workflow: "CI",
            traits: ["action_required"],
            checkRunId: 17,
            workflowRunId: 18,
            url: null,
          },
        ],
      }),
      timeline({
        prNumber: 1284,
        items: [
          {
            id: "comment-1",
            kind: "comment",
            author: "Alice",
            authorUrl: "https://github.com/alice",
            avatarUrl: "https://avatars.example/alice.png",
            body: "Please verify the migration.",
            createdAt: now - 2 * 60_000,
            url: "https://github.com/getpaseo/paseo/pull/1284#comment-1",
            reviewId: "review-1",
            threadId: "thread-1",
            threadIsResolved: false,
            location: {
              path: "db/migrate.sql",
              line: 18,
              startLine: 16,
              threadId: "thread-1",
              isResolved: false,
              isOutdated: true,
            },
          },
          {
            id: "review-1",
            kind: "review",
            author: "Bob",
            body: "Approved after the update.",
            createdAt: now - 2 * 60 * 60_000,
            url: "https://github.com/getpaseo/paseo/pull/1284#review-1",
            reviewState: "approved",
          },
          {
            id: "empty-comment",
            kind: "comment",
            author: "ignored",
            body: " \n\t",
            createdAt: now,
            url: "https://example.com/empty",
          },
        ],
      }),
      now,
    );

    expect(result).toMatchObject({
      provider: { id: "github", label: "GitHub" },
      forge: "github",
      number: 1284,
      state: "merged",
      reviewDecision: "approved",
      awaitingReviewers: [],
      checks: [
        {
          provider: "github",
          name: "unit tests",
          status: "pending",
          workflow: "CI",
          timing: "running 2m",
          traits: ["action_required"],
          url: "https://github.com/getpaseo/paseo/pull/1284",
          detailRef: { checkRunId: 17, workflowRunId: 18 },
        },
      ],
    });
    expect(result?.activity).toHaveLength(2);
    expect(result?.activity[0]).toMatchObject({
      id: "comment-1",
      kind: "comment",
      author: "Alice",
      authorUrl: "https://github.com/alice",
      avatarUrl: "https://avatars.example/alice.png",
      body: "Please verify the migration.",
      age: "2m ago",
      reviewId: "review-1",
      threadId: "thread-1",
      threadIsResolved: false,
      location: {
        path: "db/migrate.sql",
        line: 18,
        startLine: 16,
        threadId: "thread-1",
        isResolved: false,
        isOutdated: true,
      },
    });
    expect(result?.activity[1]).toMatchObject({
      id: "review-1",
      kind: "review",
      author: "Bob",
      reviewState: "approved",
      body: "Approved after the update.",
      age: "2h ago",
    });
  });

  it("rejects malformed PR URLs and keeps stale timeline activity out of a valid PR", () => {
    expect(mapPrPaneData(status({ number: undefined, url: "not-a-url" }), null)).toBeNull();

    const result = mapPrPaneData(
      status({ number: 42 }),
      timeline({
        prNumber: 41,
        items: [
          {
            id: "stale-comment",
            kind: "comment",
            author: "stale",
            body: "Do not show this activity.",
            createdAt: 0,
            url: "https://example.com/stale",
          },
        ],
      }),
    );

    expect(result?.number).toBe(42);
    expect(result?.activity).toEqual([]);
  });
});

describe("pull request pane selection and retry boundaries", () => {
  it("transitions from timeline loading to recovered data without losing refresh state", () => {
    const pending = selectPrPaneState(
      selectInput({
        status: status(),
        timelineIsLoading: true,
      }),
    );

    expect(pending).toMatchObject({
      prNumber: 42,
      isLoading: true,
      activityLoading: true,
      isRefreshing: false,
      error: null,
    });
    expect(pending.data?.activity).toEqual([]);

    const recovered = selectPrPaneState(
      selectInput({
        status: status(),
        timelinePayload: timeline({
          items: [
            {
              id: "recovered-comment",
              kind: "comment",
              author: "reviewer",
              body: "Timeline recovered.",
              createdAt: Date.now(),
              url: "https://example.com/recovered",
            },
          ],
        }),
        timelineIsFetching: true,
      }),
    );

    expect(recovered).toMatchObject({
      prNumber: 42,
      isLoading: false,
      activityLoading: false,
      isRefreshing: true,
      error: null,
    });
    expect(recovered.data?.activity.map(({ id, body }) => ({ id, body }))).toEqual([
      { id: "recovered-comment", body: "Timeline recovered." },
    ]);
  });

  it("uses the explicit labels for payload errors and keeps an unsupported timeline error suppressed", () => {
    const payloadFailure = selectPrPaneState(
      selectInput({
        status: status(),
        timelinePayload: timeline({ error: { kind: "unknown", message: "timeline unavailable" } }),
        statusLoadFailedLabel: "Status could not be loaded",
        activityLoadFailedLabel: "Activity could not be loaded",
      }),
    );

    expect(payloadFailure.error?.message).toBe("timeline unavailable");

    const statusFailure = selectPrPaneState(
      selectInput({
        statusPayloadError: { code: "UNKNOWN", message: "" },
        statusLoadFailedLabel: "Status could not be loaded",
        timelineError: unsupportedTimelineError(),
      }),
    );

    expect(statusFailure.error?.message).toBe("Status could not be loaded");
  });

  it("retries a transient offline client failure and records only unsupported retries", async () => {
    const calls: PullRequestTimelineInput[] = [];
    let attempts = 0;
    const payload = timeline({ requestId: "retry-success" });
    const client: PrPaneTimelineClient = {
      pullRequestTimeline: async (input) => {
        calls.push(input);
        attempts += 1;
        if (attempts === 1) {
          throw new Error("offline boundary");
        }
        return payload;
      },
    };
    const registry = createInMemoryUnsupportedTimelineRegistry();
    const input = {
      client,
      registry,
      serverId: "host",
      cwd: "/workspace/paseo",
      prNumber: 42,
      repoOwner: "getpaseo",
      repoName: "paseo",
    };

    await expect(fetchPrPaneTimelinePage(input)).rejects.toThrow("offline boundary");
    expect(registry.has(unsupportedTimelineKey(input))).toBe(false);

    await expect(fetchPrPaneTimelinePage(input)).resolves.toBe(payload);
    expect(calls).toEqual([
      { cwd: "/workspace/paseo", prNumber: 42, repoOwner: "getpaseo", repoName: "paseo" },
      { cwd: "/workspace/paseo", prNumber: 42, repoOwner: "getpaseo", repoName: "paseo" },
    ]);

    const unsupportedRegistry = createInMemoryUnsupportedTimelineRegistry();
    const unsupportedClient: PrPaneTimelineClient = {
      pullRequestTimeline: async () => {
        throw unsupportedTimelineError();
      },
    };
    const unsupportedInput = { ...input, client: unsupportedClient, registry: unsupportedRegistry };

    await expect(fetchPrPaneTimelinePage(unsupportedInput)).rejects.toThrow(
      "Unsupported pull request timeline request",
    );
    expect(unsupportedRegistry.has(unsupportedTimelineKey(unsupportedInput))).toBe(true);
    expect(
      shouldFetchTimelineFrom({
        hasClient: true,
        isConnected: true,
        timelineEnabled: true,
        githubFeaturesEnabled: true,
        cwd: unsupportedInput.cwd,
        identity: {
          prNumber: unsupportedInput.prNumber,
          repoOwner: unsupportedInput.repoOwner,
          repoName: unsupportedInput.repoName,
        },
        timelineUnsupported: unsupportedRegistry.has(unsupportedTimelineKey(unsupportedInput)),
      }),
    ).toBe(false);
  });
});
