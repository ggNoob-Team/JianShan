import { describe, expect, it } from "vitest";
import {
  createReviewFeedbackScope,
  type FeedbackAttachment,
  type FeedbackRecipient,
  type ReviewFeedbackPorts,
  type ReviewFeedbackSnapshot,
} from "./index";
import type { ReviewDraftComment } from "../state";

function comment(): ReviewDraftComment {
  return {
    id: "comment-1",
    filePath: "src/example.ts",
    side: "new",
    lineNumber: 2,
    body: "Please simplify this.",
    createdAt: "2026-12-28T00:00:00Z",
    updatedAt: "2026-12-28T00:00:00Z",
  };
}

function recipient(): FeedbackRecipient {
  return {
    agentId: "agent-1",
    tab: {
      key: "agent-agent-1",
      tabId: "agent-agent-1",
      kind: "agent",
      target: { kind: "agent", agentId: "agent-1" },
    },
  };
}

function attachment(): FeedbackAttachment {
  const contextLine = {
    type: "add" as const,
    content: "const next = value;",
    oldLineNumber: null,
    newLineNumber: 2,
  };
  return {
    kind: "review",
    reviewDraftKey: "draft-1",
    commentCount: 1,
    attachment: {
      type: "review",
      mimeType: "application/paseo-review",
      cwd: "/workspace",
      mode: "uncommitted",
      baseRef: null,
      comments: [
        {
          filePath: "src/example.ts",
          side: "new",
          lineNumber: 2,
          body: "Please simplify this.",
          context: {
            hunkHeader: "@@ -1 +1 @@",
            targetLine: contextLine,
            lines: [contextLine],
          },
        },
      ],
    },
  };
}

function ports(send: ReviewFeedbackPorts["send"]): ReviewFeedbackPorts {
  const currentComment = comment();
  const currentRecipient = recipient();
  const currentAttachment = attachment();
  const snapshot: ReviewFeedbackSnapshot = {
    comments: [currentComment],
    recipients: [currentRecipient],
    connected: true,
    attachment: currentAttachment,
  };
  return {
    read: () => snapshot,
    send,
    clearSent: () => undefined,
    failedMessage: () => "Feedback failed",
  };
}

describe("review feedback scope lane V70i", () => {
  it("recovers a scoped workflow after a failed send is unsubscribed and reopened", async () => {
    const rejectSend: { current: (error: Error) => void } = {
      current: () => undefined,
    };
    const scope = createReviewFeedbackScope();
    const first = scope.connect(
      "review-scope",
      ports(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectSend.current = reject;
          }),
      ),
    );
    const unsubscribe = first.subscribe(() => undefined);

    const sendPromise = first.press();
    await Promise.resolve();
    expect(first.getState().phase).toMatchObject({ kind: "sending" });
    rejectSend.current(new Error("recipient disconnected"));
    await sendPromise;
    await Promise.resolve();
    expect(first.getState().phase).toEqual({ kind: "failed", message: "recipient disconnected" });

    unsubscribe();
    await Promise.resolve();
    await Promise.resolve();
    const reopened = scope.connect(
      "review-scope",
      ports(async () => undefined),
    );
    expect(reopened.getState().phase).toEqual({ kind: "idle" });
    expect(reopened.getState().canSend).toBe(true);
  });
});
