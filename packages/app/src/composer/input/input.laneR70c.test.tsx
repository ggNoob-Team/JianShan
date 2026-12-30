/** @vitest-environment jsdom */

import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComposerAttachment } from "@/attachments/types";
import { ToastApiProvider } from "@/contexts/toast-context";
import type { ToastApi } from "@/components/toast-host";
import { ComposerKeyboardScopeProvider } from "@/composer/keyboard-scope";
import { ComposerEditingSession } from "@/composer/editing-session";
import { MessageInput, type MessageInputProps } from "./input";

vi.mock("@/keyboard/internal/overlay", () => ({
  useOverlayRegistration: () => ({ ref: () => undefined, actionScope: null }),
}));
vi.mock("@/keyboard/internal/react", () => ({
  KeybindingRegistryProvider: ({ children }: { children: React.ReactNode }) => children,
  useShortcutKeys: () => null,
  useHardwareKeyboardPresent: () => false,
  useKeybindingRegistry: () => ({ subscribe: () => () => undefined, getBindings: () => [] }),
  useKeybindings: () => [],
}));

vi.mock("@/composer/keyboard-scope", () => ({
  ComposerKeyboardScopeProvider: ({ children }: { children: React.ReactNode }) => children,
  useComposerKeyboardScope: () => ({
    isPaneFocused: true,
    isActiveComposer: true,
    isCommandCenterTarget: false,
  }),
}));

vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  Maximize2: () => null,
  Minimize2: () => null,
}));

function createToastApi(): ToastApi {
  return {
    show: vi.fn(),
    copied: vi.fn(),
    error: vi.fn(),
  };
}

afterEach(() => cleanup());

function renderInput(overrides: Partial<MessageInputProps> = {}) {
  const props: MessageInputProps = {
    value: "hello composer",
    onChangeText: vi.fn(),
    onSubmit: vi.fn(),
    attachments: [],
    cwd: "/repo",
    attachmentMenuItems: [],
    client: null,
    defaultSendBehavior: "interrupt",
    sendShortcut: "enter",
    textReplacement: { kind: "initial", key: "initial", text: "hello composer" },
    submitButtonTestID: "composer-submit",
    ...overrides,
  };
  const toast = createToastApi();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ToastApiProvider api={toast}>
        <ComposerKeyboardScopeProvider
          isPaneFocused={true}
          isActiveComposer={true}
          isCommandCenterTarget={false}
        >
          <MessageInput {...props} />
        </ComposerKeyboardScopeProvider>
      </ToastApiProvider>
    </QueryClientProvider>,
  );
  return { props, toast, view };
}

describe("MessageInput visible interaction flows", () => {
  it("submits the controlled text and current attachments from the primary button", () => {
    const attachment = {
      kind: "workspace_file",
      path: "src/app.ts",
      selection: { kind: "whole_file" },
    } satisfies ComposerAttachment;
    const onSubmit = vi.fn();
    const { view } = renderInput({
      attachments: [attachment],
      onSubmit,
    });

    fireEvent.click(view.getByTestId("composer-submit"));

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({
      text: "hello composer",
      attachments: [attachment],
      cwd: "/repo",
    });
  });

  it("exposes the submission failure in the fullscreen composer footer", () => {
    const editingSession = new ComposerEditingSession();
    editingSession.setFullscreen(true);
    const { view } = renderInput({
      editingSession,
      submissionError: <span>Unable to send message</span>,
    });

    expect(view.getByText("Unable to send message").textContent).toBe("Unable to send message");
  });

  it("routes a loading submit press to the retry callback instead of submitting again", () => {
    const onSubmit = vi.fn();
    const onSubmitLoadingPress = vi.fn();
    const { view } = renderInput({
      isSubmitLoading: true,
      onSubmit,
      onSubmitLoadingPress,
    });

    fireEvent.click(view.getByTestId("composer-submit"));

    expect(onSubmitLoadingPress).toHaveBeenCalledTimes(1);
    expect(onSubmitLoadingPress.mock.calls[0]?.[0]).toMatchObject({ type: "click" });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("renders read-only composer text without exposing an editable textbox", () => {
    const { view } = renderInput({
      readOnly: true,
      value: "Imported prompt",
      textReplacement: { kind: "replace", key: "imported", text: "Imported prompt" },
    });

    expect(view.getByTestId("composer-readonly-content").textContent).toBe("Imported prompt");
    expect(view.queryByRole("textbox")).toBeNull();
  });
});
