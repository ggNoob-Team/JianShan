// @vitest-environment jsdom

import "@/test/window-local-storage";
import React from "react";
import { I18nextProvider } from "react-i18next";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { useReviewDraftStore } from "./store";
import { buildReviewableDiffTargetKey, type ReviewableDiffTarget } from "@/utils/diff-layout";
import { InlineReviewGutterCell, InlineReviewThread, useInlineReviewController } from "./surface";

vi.mock("react-native", async (importOriginal) => {
  const ReactModule = await import("react");
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    Pressable: ({
      accessibilityLabel,
      children,
      disabled,
      onPress,
      testID,
    }: {
      accessibilityLabel?: string;
      children?:
        | React.ReactNode
        | ((state: { hovered: boolean; pressed: boolean }) => React.ReactNode);
      disabled?: boolean;
      onPress?: () => void;
      testID?: string;
    }) => {
      const resolvedChildren =
        typeof children === "function" ? children({ hovered: false, pressed: false }) : children;
      return ReactModule.createElement(
        "button",
        {
          "aria-label": accessibilityLabel,
          "data-testid": testID,
          disabled,
          onClick: onPress,
          type: "button",
        },
        resolvedChildren,
      );
    },
  };
});

vi.mock("react-native-unistyles", async () => {
  const { darkTheme } = await import("@/styles/theme");
  return {
    StyleSheet: {
      create: (factory: unknown) => (typeof factory === "function" ? factory(darkTheme) : factory),
    },
    withUnistyles: <T,>(component: T) => component,
    useUnistyles: () => ({ theme: darkTheme, rt: { breakpoint: "md" } }),
  };
});

vi.mock("@/constants/platform", () => ({
  isWeb: true,
  isNative: false,
  getIsElectron: () => false,
}));

vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => false,
}));

function target(): ReviewableDiffTarget {
  return {
    filePath: "src/example.ts",
    hunkHeader: "@@ -1,2 +1,2 @@",
    hunkIndex: 0,
    lineIndex: 2,
    oldLineNumber: null,
    newLineNumber: 2,
    lineNumber: 2,
    side: "new",
    lineType: "add",
    content: "const value = next;",
    key: buildReviewableDiffTargetKey({
      filePath: "src/example.ts",
      side: "new",
      lineNumber: 2,
    }),
  };
}

function ReviewSurfaceFixture() {
  const reviewTarget = React.useMemo(() => target(), []);
  const actions = useInlineReviewController({ reviewDraftKey: "wave202-review" });
  const comments = actions.commentsByTarget.get(reviewTarget.key) ?? [];
  return (
    <>
      <InlineReviewGutterCell
        reviewTarget={reviewTarget}
        comments={comments}
        isEditorOpen={actions.editor !== null}
        isLineHovered
        actionTestID="add-comment-glyph"
        onStartComment={actions.onStartComment}
      >
        <span>2</span>
      </InlineReviewGutterCell>
      <InlineReviewThread
        reviewTarget={reviewTarget}
        reviewActions={actions}
        height={148}
        testID="review-thread"
      />
    </>
  );
}

function renderSurface() {
  return render(
    <I18nextProvider i18n={i18n}>
      <ReviewSurfaceFixture />
    </I18nextProvider>,
  );
}

beforeEach(() => {
  useReviewDraftStore.setState({ drafts: {} });
});

afterEach(() => {
  cleanup();
  useReviewDraftStore.setState({ drafts: {} });
  vi.restoreAllMocks();
});

describe("review surface mounted interaction", () => {
  it("opens the inline editor, rejects an empty save, then recovers and renders the saved thread", () => {
    renderSurface();

    fireEvent.click(screen.getByLabelText("Add review comment"));
    const editorInput = screen.getByTestId("inline-review-editor-input");
    const saveButton = screen.getByTestId("inline-review-editor-save") as HTMLButtonElement;

    expect(editorInput.getAttribute("data-testid")).toBe("inline-review-editor-input");
    expect(saveButton.disabled).toBe(true);
    fireEvent.click(saveButton);
    expect(useReviewDraftStore.getState().drafts["wave202-review"]).toBeUndefined();

    fireEvent.change(editorInput, { target: { value: "  Please simplify this branch.  " } });
    expect(saveButton.disabled).toBe(false);
    fireEvent.click(saveButton);

    const saved = useReviewDraftStore.getState().drafts["wave202-review"];
    expect(saved).toHaveLength(1);
    expect(saved?.[0]).toMatchObject({
      filePath: "src/example.ts",
      side: "new",
      lineNumber: 2,
      body: "Please simplify this branch.",
    });
    expect(screen.getByText("Please simplify this branch.").textContent).toBe(
      "Please simplify this branch.",
    );
    expect(screen.queryByTestId("inline-review-editor-input")).toBeNull();
  });

  it("edits the mounted comment and restores the thread after canceling an edit", () => {
    renderSurface();
    fireEvent.click(screen.getByLabelText("Add review comment"));
    fireEvent.change(screen.getByTestId("inline-review-editor-input"), {
      target: { value: "Initial review" },
    });
    fireEvent.click(screen.getByTestId("inline-review-editor-save"));

    fireEvent.click(
      screen.getByTestId(
        "review-comment-edit-" + useReviewDraftStore.getState().drafts["wave202-review"]?.[0]?.id,
      ),
    );
    const editInput = screen.getByTestId("inline-review-editor-input");
    fireEvent.change(editInput, { target: { value: "Updated review" } });
    fireEvent.click(screen.getByTestId("inline-review-editor-cancel"));

    expect(screen.getByText("Initial review").textContent).toBe("Initial review");
    expect(screen.queryByText("Updated review")).toBeNull();
    expect(useReviewDraftStore.getState().drafts["wave202-review"]?.[0]?.body).toBe(
      "Initial review",
    );
  });
});
