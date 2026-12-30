import { describe, expect, it } from "vitest";
import {
  addCommentToState,
  clearReviewInState,
  deleteCommentFromState,
  normalizePersistedState,
  updateCommentInState,
  type ReviewDraftComment,
  type ReviewDraftStoreState,
} from "./state";

const comment: ReviewDraftComment = {
  id: "comment-1",
  filePath: "src/example.ts",
  side: "new",
  lineNumber: 4,
  body: "Initial",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const state: ReviewDraftStoreState = { drafts: { "review-1": [comment] } };

describe("review draft state transitions", () => {
  it("updates only the targeted comment and preserves immutable fields", () => {
    const next = updateCommentInState(state, {
      key: "review-1",
      id: comment.id,
      updates: { body: "Updated" },
      updatedAt: "2026-01-02T00:00:00.000Z",
    });

    expect(next).toEqual({
      drafts: {
        "review-1": [{ ...comment, body: "Updated", updatedAt: "2026-01-02T00:00:00.000Z" }],
      },
    });
    expect(
      updateCommentInState(state, {
        key: "review-1",
        id: "missing",
        updates: { body: "Ignored" },
        updatedAt: "2026-01-02T00:00:00.000Z",
      }),
    ).toBe(state);
  });

  it("deletes and clears only existing draft scopes", () => {
    const deleted = deleteCommentFromState(state, { key: "review-1", id: comment.id });
    expect(deleted).toEqual({ drafts: { "review-1": [] } });
    expect(deleteCommentFromState(state, { key: "review-1", id: "missing" })).toBe(state);
    expect(clearReviewInState(state, { key: "review-1" })).toEqual({ drafts: {} });
    expect(clearReviewInState(state, { key: "missing" })).toBe(state);
  });

  it("drops invalid persisted data while retaining valid strict records", () => {
    expect(normalizePersistedState(null)).toEqual({ drafts: {} });
    expect(
      normalizePersistedState({
        drafts: { "review-1": [comment] },
        activeModesByScope: { "review-1": "all" },
      }),
    ).toEqual({ drafts: {} });
    expect(normalizePersistedState({ drafts: { "review-1": [comment] } })).toEqual({
      drafts: { "review-1": [comment] },
    });
  });

  it("appends a comment without mutating the previous draft array", () => {
    const nextComment = { ...comment, id: "comment-2" };
    const next = addCommentToState(state, { key: "review-1", comment: nextComment });

    expect(next.drafts["review-1"]).toEqual([comment, nextComment]);
    expect(state.drafts["review-1"]).toEqual([comment]);
  });
});
