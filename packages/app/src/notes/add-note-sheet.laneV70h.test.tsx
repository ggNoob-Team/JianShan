/** @vitest-environment jsdom */

import React, { useCallback, useEffect, useState, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AddNoteSheet, type AddNoteDraft } from "./add-note-sheet";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { count?: number }) =>
      key === "notes.selectionCount" ? `Selected ${values?.count ?? 0}` : key,
  }),
}));

vi.mock("react-native", () => ({
  Platform: {
    OS: "web",
    select: (values: { web?: unknown; default?: unknown }) => values.web ?? values.default,
  },
  Text: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
  View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: () => ({
      subtitle: {},
      body: {},
      picker: {},
      pickerHeader: {},
      pickerActions: {},
      pickerHint: {},
      selectionCount: {},
      fieldLabel: {},
      textArea: {},
      titleInput: {},
      commentInput: {},
      error: {},
      footer: {},
      footerButton: {},
    }),
  },
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
}));

vi.mock("lucide-react-native", () => ({
  Square: () => <span data-testid="square" />,
  SquareCheck: () => <span data-testid="square-check" />,
}));

vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    children,
    visible,
    testID,
  }: {
    children?: ReactNode;
    visible: boolean;
    testID?: string;
  }) => (visible ? <section data-testid={testID}>{children}</section> : null),
  AdaptiveTextInput: ({
    initialValue,
    onChangeText,
    resetKey,
    placeholder,
    testID,
    editable = true,
    multiline = false,
  }: {
    initialValue: string;
    onChangeText?: (value: string) => void;
    resetKey: string | number;
    placeholder?: string;
    testID?: string;
    editable?: boolean;
    multiline?: boolean;
  }) => {
    const [value, setValue] = useState(initialValue);
    useEffect(() => setValue(initialValue), [initialValue, resetKey]);
    const handleChange = useCallback(
      (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        const next = event.currentTarget.value;
        setValue(next);
        onChangeText?.(next);
      },
      [onChangeText],
    );
    if (multiline) {
      return (
        <textarea
          data-testid={testID}
          placeholder={placeholder}
          value={value}
          disabled={!editable}
          onChange={handleChange}
        />
      );
    }
    return (
      <input
        data-testid={testID}
        placeholder={placeholder}
        value={value}
        disabled={!editable}
        onChange={handleChange}
      />
    );
  },
}));

vi.mock("@/components/ui/form-field", () => ({
  FormTextInput: ({
    initialValue,
    onChangeText,
    testID,
    multiline,
  }: {
    initialValue: string;
    onChangeText?: (value: string) => void;
    testID?: string;
    multiline?: boolean;
  }) => {
    const Input = multiline ? "textarea" : "input";
    const handleChange = useCallback(
      (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
        onChangeText?.(event.currentTarget.value),
      [onChangeText],
    );
    return <Input data-testid={testID} defaultValue={initialValue} onChange={handleChange} />;
  },
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    testID,
    disabled,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    testID?: string;
    disabled?: boolean;
  }) => (
    <button type="button" data-testid={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));

vi.mock("@/components/ui/press-highlight", () => ({
  PressHighlight: ({
    children,
    onPress,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {children}
    </button>
  ),
}));

const draft: AddNoteDraft = {
  projectName: "Paseo",
  text: "First block\n\nSecond block",
  blocks: [
    { id: "first", text: "First block" },
    { id: "second", text: "Second block" },
  ],
};

const freshDraft: AddNoteDraft = { projectName: "Paseo", text: "Fresh capture" };

describe("AddNoteSheet lane V70h", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("keeps selection validation visible, exposes a daemon failure, and retries successfully", async () => {
    const onClose = vi.fn();
    const onSubmit = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("daemon unavailable"))
      .mockResolvedValueOnce(undefined);
    render(
      <AddNoteSheet visible draft={draft} resetKey={1} onClose={onClose} onSubmit={onSubmit} />,
    );

    expect((screen.getByTestId("add-note-text") as HTMLTextAreaElement).value).toBe(
      "First block\n\nSecond block",
    );
    expect(screen.getByTestId("add-note-selection-count").textContent).toBe("Selected 2");
    fireEvent.click(screen.getByRole("button", { name: "notes.clearSelection" }));
    expect(screen.getByTestId("add-note-selection-count").textContent).toBe("Selected 0");
    fireEvent.click(screen.getByRole("button", { name: "notes.addEntryConfirm" }));
    expect(screen.getByText("notes.nothingSelected").textContent).toBe("notes.nothingSelected");

    fireEvent.click(screen.getByRole("button", { name: "notes.selectAll" }));
    fireEvent.change(screen.getByTestId("add-note-title"), {
      target: { value: "  Queue review  " },
    });
    fireEvent.change(screen.getByTestId("add-note-comment"), {
      target: { value: "  useful context  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "notes.addEntryConfirm" }));
    await waitFor(() =>
      expect(screen.getByText("daemon unavailable").textContent).toBe("daemon unavailable"),
    );
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "notes.addEntryConfirm" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(onSubmit).toHaveBeenLastCalledWith({
      title: "Queue review",
      text: "First block\n\nSecond block",
      comment: "useful context",
    });
  });

  it("reseeds the captured text and clears stale errors when a new capture opens", async () => {
    const onSubmit = vi.fn<() => Promise<void>>().mockRejectedValue(new Error("save failed"));
    const onClose = vi.fn();
    const { rerender } = render(
      <AddNoteSheet visible draft={draft} resetKey={1} onClose={onClose} onSubmit={onSubmit} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "notes.addEntryConfirm" }));
    await waitFor(() => expect(screen.getByText("save failed").textContent).toBe("save failed"));

    act(() => {
      rerender(
        <AddNoteSheet
          visible
          draft={freshDraft}
          resetKey={2}
          onClose={onClose}
          onSubmit={onSubmit}
        />,
      );
    });
    expect((screen.getByTestId("add-note-text") as HTMLTextAreaElement).value).toBe(
      "Fresh capture",
    );
    expect(screen.queryByText("save failed")).toBeNull();
  });
});
