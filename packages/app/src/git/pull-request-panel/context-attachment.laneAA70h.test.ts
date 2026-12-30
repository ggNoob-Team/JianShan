import { describe, expect, it } from "vitest";
import type { CheckoutCheckDetails } from "@getpaseo/protocol/messages";
import {
  buildPullRequestCheckContextAttachment,
  buildPullRequestCommentContextAttachment,
  buildPullRequestThreadContextAttachment,
  canAddPullRequestActivityToChat,
  type PullRequestContextBuilderInput,
} from "./context-attachment";
import type { PrPaneActivity, PrPaneCheck } from "./data";
import type { PrThreadEntry } from "./timeline";

const githubPullRequest = {
  provider: { id: "github", label: "GitHub" },
  forge: "github",
  pullRequest: {
    number: 42,
    title: "Fix flaky build",
    url: "https://github.com/getpaseo/paseo/pull/42",
  },
} satisfies Omit<PullRequestContextBuilderInput, "activity">;

function activity(overrides: Partial<PrPaneActivity> = {}): PrPaneActivity {
  return {
    id: "comment-9",
    provider: "github",
    kind: "comment",
    author: "octocat",
    avatarColor: "#0ea5e9",
    body: "The test is stable now.",
    age: "4h ago",
    url: "https://github.com/getpaseo/paseo/pull/42#issuecomment-9",
    ...overrides,
  };
}

function check(overrides: Partial<PrPaneCheck> = {}): PrPaneCheck {
  return {
    name: "ci / linux",
    provider: "github",
    status: "failure",
    url: "https://github.com/getpaseo/paseo/actions/runs/800/job/801",
    ...overrides,
  };
}

describe("context attachment formatting and recovery boundaries", () => {
  it("keeps a whitespace-only comment selectable but omits an empty body section", () => {
    const emptyComment = activity({
      body: " \n  ",
      location: {
        path: "src/release.ts",
        startLine: 10,
        line: 12,
        threadId: "release-9",
        isResolved: true,
        isOutdated: false,
      },
    });

    expect(canAddPullRequestActivityToChat(emptyComment)).toBe(false);
    expect(
      buildPullRequestCommentContextAttachment({
        ...githubPullRequest,
        activity: emptyComment,
      }),
    ).toEqual({
      kind: "forge.change_request_comment",
      id: "42:comment-9",
      title: "octocat",
      subtitle: "#42 Fix flaky build",
      url: "https://github.com/getpaseo/paseo/pull/42#issuecomment-9",
      text: [
        "GitHub pull request comment",
        "Pull request: #42 Fix flaky build",
        "Pull request URL: https://github.com/getpaseo/paseo/pull/42",
        "URL: https://github.com/getpaseo/paseo/pull/42#issuecomment-9",
        "Author: octocat",
        "Created: 4h ago",
        "Location: src/release.ts:10-12 · resolved · current · thread release-9",
      ].join("\n"),
    });
  });

  it("formats a general thread without a file path and filters blank replies", () => {
    const thread: PrThreadEntry = {
      kind: "thread",
      id: "thread:general-9",
      comments: [
        activity({
          id: "root-9",
          body: "Please update the release note.",
          url: "https://github.com/getpaseo/paseo/pull/42#discussion_r9",
        }),
        activity({ id: "blank-reply", author: "ci-bot", body: " \n" }),
        activity({ id: "reply-9", author: "mo", age: "1h ago", body: "Done." }),
      ],
    };

    expect(buildPullRequestThreadContextAttachment({ ...githubPullRequest, thread })).toEqual({
      kind: "forge.change_request_comment",
      id: "42:thread:general-9",
      title: "Discussion thread",
      subtitle: "#42 Fix flaky build",
      url: "https://github.com/getpaseo/paseo/pull/42#discussion_r9",
      text: [
        "GitHub pull request review thread",
        "Pull request: #42 Fix flaky build",
        "Pull request URL: https://github.com/getpaseo/paseo/pull/42",
        "URL: https://github.com/getpaseo/paseo/pull/42#discussion_r9",
        "",
        "octocat (4h ago):\nPlease update the release note.",
        "",
        "---",
        "",
        "mo (1h ago):\nDone.",
      ].join("\n"),
    });
  });

  it("formats annotation line variants and failed-job fallbacks from offline details", () => {
    const details: CheckoutCheckDetails = {
      checkRunId: 801,
      workflowRunId: null,
      name: "ci / linux",
      status: "completed",
      conclusion: "failure",
      url: "https://github.com/getpaseo/paseo/actions/runs/800/job/801",
      detailsUrl: null,
      output: null,
      annotations: [
        { path: "src/one.ts", startLine: 7 },
        { path: "src/two.ts", annotationLevel: "warning" },
        { message: "No file was reported" },
      ],
      failedJobs: [
        {
          jobId: 801,
          name: "unit tests",
          status: "queued",
          conclusion: null,
          url: null,
          logTail: "first line\nlast line",
          logTruncated: true,
        },
        {
          jobId: 802,
          name: "lint",
          status: null,
          conclusion: null,
          url: null,
        },
      ],
      truncated: true,
    };

    const attachment = buildPullRequestCheckContextAttachment({
      ...githubPullRequest,
      check: check({ detailRef: { checkRunId: 801 } }),
      githubDetails: details,
    });

    expect(attachment.url).toBe("https://github.com/getpaseo/paseo/actions/runs/800/job/801");
    expect(attachment.text).toBe(
      [
        "GitHub pull request check",
        "Pull request: #42 Fix flaky build",
        "Pull request URL: https://github.com/getpaseo/paseo/pull/42",
        "Check: ci / linux",
        "Status: failure",
        "Conclusion: failure",
        "Check URL: https://github.com/getpaseo/paseo/actions/runs/800/job/801",
        "Details URL: https://github.com/getpaseo/paseo/actions/runs/800/job/801",
        "",
        "Annotations:",
        "- src/one.ts:7",
        "- src/two.ts warning",
        "- unknown location: No file was reported",
        "",
        "Failed jobs:",
        "- unit tests: queued",
        "  ```",
        "  first line",
        "  last line",
        "  ```",
        "  Log tail truncated to the latest capped lines.",
        "- lint: unknown",
        "",
        "Note: Check details were truncated by GitHub/API or local caps.",
      ].join("\n"),
    );
  });

  it("recovers from unavailable check details to a detailed attachment without changing identity", () => {
    const input = {
      ...githubPullRequest,
      check: check({
        name: "status/context",
        detailRef: undefined,
        url: "https://github.com/getpaseo/paseo/status/context",
      }),
    };

    const unavailable = buildPullRequestCheckContextAttachment({
      ...input,
      githubDetails: null,
    });
    const recovered = buildPullRequestCheckContextAttachment({
      ...input,
      githubDetails: {
        checkRunId: 900,
        workflowRunId: null,
        name: "status/context",
        status: "completed",
        conclusion: "failure",
        url: "https://github.com/getpaseo/paseo/status/context",
        detailsUrl: "https://github.com/getpaseo/paseo/actions/runs/900",
        output: { title: "Failure", summary: null, text: null },
        annotations: [],
        failedJobs: [],
        truncated: false,
      },
    });

    expect(unavailable.id).toBe("42:check:status/context");
    expect(unavailable.url).toBe("https://github.com/getpaseo/paseo/status/context");
    expect(unavailable.text).not.toContain("Conclusion:");
    expect(recovered.id).toBe(unavailable.id);
    expect(recovered.url).toBe("https://github.com/getpaseo/paseo/actions/runs/900");
    expect(recovered.text).toContain("Conclusion: failure");
    expect(recovered.text).toContain(
      "Details URL: https://github.com/getpaseo/paseo/actions/runs/900",
    );
    expect(recovered.text).toContain("Output title: Failure");
  });
});
