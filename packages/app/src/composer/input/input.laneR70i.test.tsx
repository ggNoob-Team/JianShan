/** @vitest-environment jsdom */

import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MessagePayload } from "@/composer/types";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { ComposerKeyboardScopeProvider } from "@/composer/keyboard-scope";
import { MessageInput, type MessageInputProps } from "./input";

vi.mock("@/keyboard/internal/overlay", () => ({
  useOverlayRegistration: () => ({ ref: () => undefined, actionScope: null }),
  useOverlayLayer: () => "modal",
}));
vi.mock("@/lib/overlay-root", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/overlay-root")>();
  return { ...actual, useOverlayLayer: () => 0 };
});
vi.mock("@/keyboard/internal/react", () => ({
  KeybindingRegistryProvider: ({ children }: { children: React.ReactNode }) => children,
  useShortcutKeys: () => null,
  useHardwareKeyboardPresent: () => true,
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

vi.mock("@/keyboard", () => ({
  useOverlayRegistration: () => ({ ref: () => undefined, actionScope: null }),
  useShortcutKeys: () => null,
  useHardwareKeyboardPresent: () => true,
  hasSoftwareKeyboard: () => false,
  useKeyboardFocusSurface: () => undefined,
  supportsConfigurableComposerSendKeys: true,
  KeybindingRegistryProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/actions", () => ({
  ActionRegistryProvider: ({ children }: { children: React.ReactNode }) => children,
  useActionHandler: () => undefined,
  useActionScope: () => null,
  useActionRegistry: () => ({ register: () => undefined }),
}));
vi.mock("@/actions/internal/react", () => ({
  ActionScope: ({ children }: { children: React.ReactNode }) => children,
  useActionScope: () => null,
  useActionHandler: () => undefined,
}));

vi.mock("@floating-ui/react-native", () => ({
  flip: () => ({}),
  offset: () => ({}),
  shift: () => ({}),
  size: () => ({}),
  useFloating: () => ({
    floatingStyles: { left: 0, top: 0 },
    refs: { setFloating: () => undefined, setOffsetParent: () => undefined },
    update: () => undefined,
  }),
}));

function toastApi() {
  return { show: vi.fn(), copied: vi.fn(), error: vi.fn() };
}

function renderInput(overrides: Partial<MessageInputProps> = {}) {
  const props: MessageInputProps = {
    value: "queue this prompt",
    onChangeText: vi.fn(),
    onSubmit: vi.fn(),
    attachments: [],
    cwd: "/repo",
    attachmentMenuItems: [],
    client: null,
    defaultSendBehavior: "interrupt",
    sendShortcut: "enter",
    textReplacement: { kind: "initial", key: "initial", text: "queue this prompt" },
    submitButtonTestID: "composer-submit",
    ...overrides,
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ToastApiProvider api={toastApi()}>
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
  return { props, view };
}

function pressEnter(
  view: ReturnType<typeof render>,
  modifiers: { ctrlKey?: boolean; metaKey?: boolean } = {},
) {
  fireEvent.keyDown(view.getByRole("textbox"), {
    key: "Enter",
    shiftKey: false,
    ctrlKey: modifiers.ctrlKey ?? false,
    metaKey: modifiers.metaKey ?? false,
  });
}

afterEach(() => cleanup());

describe("MessageInput keyboard send ownership", () => {
  it("queues a running agent message on Ctrl+Enter when interrupt is the default", () => {
    const onSubmit = vi.fn();
    const onQueue = vi.fn<(payload: MessagePayload) => void>();
    const { view } = renderInput({ isAgentRunning: true, onSubmit, onQueue });

    pressEnter(view, { ctrlKey: true });

    expect(onQueue).toHaveBeenCalledExactlyOnceWith({
      text: "queue this prompt",
      attachments: [],
      cwd: "/repo",
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("submits a running agent message on plain Enter when interrupt is the default", () => {
    const onSubmit = vi.fn();
    const onQueue = vi.fn<(payload: MessagePayload) => void>();
    const { view } = renderInput({ isAgentRunning: true, onSubmit, onQueue });

    pressEnter(view);

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({
      text: "queue this prompt",
      attachments: [],
      cwd: "/repo",
      forceSend: true,
    });
    expect(onQueue).not.toHaveBeenCalled();
  });

  it("queues an attachment with the message through the keyboard path", () => {
    const onQueue = vi.fn<(payload: MessagePayload) => void>();
    const attachment = {
      kind: "workspace_file",
      path: "src/main.ts",
      selection: { kind: "whole_file" },
    } satisfies MessagePayload["attachments"][number];
    const { view } = renderInput({
      isAgentRunning: true,
      onQueue,
      attachments: [attachment],
    });

    pressEnter(view, { ctrlKey: true });

    expect(onQueue).toHaveBeenCalledExactlyOnceWith({
      text: "queue this prompt",
      attachments: [attachment],
      cwd: "/repo",
    });
  });

  it("lets a custom key handler consume Enter before queue or submit paths", () => {
    const onSubmit = vi.fn();
    const onQueue = vi.fn<(payload: MessagePayload) => void>();
    const onKeyPress = vi.fn(() => true);
    const { view } = renderInput({ isAgentRunning: true, onSubmit, onQueue, onKeyPress });

    pressEnter(view, { ctrlKey: true });

    expect(onKeyPress).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onQueue).not.toHaveBeenCalled();
  });
});
