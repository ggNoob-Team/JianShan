import { describe, expect, it } from "vitest";
import { buildReviewableDiffTargetKey, type ReviewableDiffTarget } from "@/utils/diff-layout";
import {
  getInlineReviewThreadState,
  getSplitInlineReviewThreadState,
  isInlineReviewEditorForTarget,
  INLINE_REVIEW_COMMENT_HEIGHT,
  INLINE_REVIEW_EDITOR_HEIGHT,
  INLINE_REVIEW_GAP,
  INLINE_REVIEW_VERTICAL_PADDING,
} from "./geometry";
import type { ReviewDraftComment } from "./store";

function target(overrides: Partial<ReviewableDiffTarget> = {}): ReviewableDiffTarget {
  const filePath = overrides.filePath ?? "src/example.ts";
  const side = overrides.side ?? "new";
  const lineNumber = overrides.lineNumber ?? 2;
  return {
    filePath,
    hunkHeader: "@@ -1,2 +1,2 @@",
    hunkIndex: 0,
    lineIndex: 2,
    oldLineNumber: null,
    newLineNumber: lineNumber,
    side,
    lineNumber,
    lineType: "add",
    content: "const value = next;",
    ...overrides,
    key: buildReviewableDiffTargetKey({
      filePath: overrides.filePath ?? filePath,
      side: overrides.side ?? side,
      lineNumber: overrides.lineNumber ?? lineNumber,
    }),
  };
}

function comment(id: string, lineNumber = 2): ReviewDraftComment {
  return {
    id,
    filePath: "src/example.ts",
    side: "new",
    lineNumber,
    body: id,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("inline review geometry", () => {
  it("matches editor targets by semantic location rather than object identity", () => {
    expect(
      isInlineReviewEditorForTarget({ target: target(), commentId: null, body: "" }, target()),
    ).toBe(true);
    expect(
      isInlineReviewEditorForTarget(
        { target: target(), commentId: null, body: "" },
        target({ lineNumber: 3 }),
      ),
    ).toBe(false);
    expect(isInlineReviewEditorForTarget(null, target())).toBe(false);
  });

  it("counts an existing edit once while keeping new comments visible", () => {
    const reviewTarget = target();
    const existing = comment("comment-1");
    const state = getInlineReviewThreadState({
      reviewTarget,
      reviewActions: {
        commentsByTarget: new Map([[reviewTarget.key, [existing, comment("comment-2")]]]),
        editor: { target: reviewTarget, commentId: existing.id, body: "editing" },
        onStartComment: () => {},
        onEditComment: () => {},
        onCancelEditor: () => {},
        onChangeEditorBody: () => {},
        onSaveEditor: () => {},
        onDeleteComment: () => {},
      },
    });

    expect(state).toEqual({
      comments: [existing, comment("comment-2")],
      hasEditor: true,
      editingCommentId: "comment-1",
      height:
        INLINE_REVIEW_COMMENT_HEIGHT +
        INLINE_REVIEW_EDITOR_HEIGHT +
        INLINE_REVIEW_GAP +
        INLINE_REVIEW_VERTICAL_PADDING * 2,
    });
  });

  it("uses the taller side of a split diff and returns null when both sides are empty", () => {
    const left = target({ side: "old", lineNumber: 1, oldLineNumber: 1, newLineNumber: null });
    const right = target();
    const actions = {
      commentsByTarget: new Map([[right.key, [comment("comment-1")]]]),
      editor: null,
      onStartComment: () => {},
      onEditComment: () => {},
      onCancelEditor: () => {},
      onChangeEditorBody: () => {},
      onSaveEditor: () => {},
      onDeleteComment: () => {},
    };

    expect(getSplitInlineReviewThreadState({ left, right, reviewActions: actions })).toMatchObject({
      left: null,
      right: { height: INLINE_REVIEW_COMMENT_HEIGHT + INLINE_REVIEW_VERTICAL_PADDING * 2 },
      height: INLINE_REVIEW_COMMENT_HEIGHT + INLINE_REVIEW_VERTICAL_PADDING * 2,
    });
    expect(
      getSplitInlineReviewThreadState({ left: null, right: null, reviewActions: actions }),
    ).toBeNull();
  });
});
