import { describe, expect, it } from "vitest";
import {
  addReviewDraftComment,
  clearSentReviewDraftComments,
  getReviewDraftComments,
  resetReviewDraftStore,
  saveReviewDraftComment,
} from "./store";

describe("review draft workflow recovery", () => {
  it("creates a new draft when an open editor references an acknowledged comment", () => {
    resetReviewDraftStore();
    const original = addReviewDraftComment({
      key: "review:key",
      comment: {
        filePath: "src/app.ts",
        side: "new",
        lineNumber: 12,
        body: "Original",
      },
    });
    clearSentReviewDraftComments({ key: "review:key", comments: [original] });

    saveReviewDraftComment({
      key: "review:key",
      id: original.id,
      comment: {
        filePath: original.filePath,
        side: original.side,
        lineNumber: original.lineNumber,
        body: "Edited after send",
      },
    });

    expect(getReviewDraftComments("review:key")).toMatchObject([
      {
        filePath: "src/app.ts",
        side: "new",
        lineNumber: 12,
        body: "Edited after send",
      },
    ]);
    expect(getReviewDraftComments("review:key")?.[0]?.id).not.toBe(original.id);
    resetReviewDraftStore();
  });

  it("does not clear a comment that changed after the submitted snapshot", () => {
    resetReviewDraftStore();
    const current = addReviewDraftComment({
      key: "review:key",
      comment: {
        filePath: "src/app.ts",
        side: "new",
        lineNumber: 12,
        body: "Current",
      },
    });
    clearSentReviewDraftComments({
      key: "review:key",
      comments: [{ ...current, body: "Submitted", updatedAt: "2026-12-28T10:00:00.000Z" }],
    });

    expect(getReviewDraftComments("review:key")).toEqual([current]);
    resetReviewDraftStore();
  });
});
