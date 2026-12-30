/** @vitest-environment jsdom */

import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import type { ToastApi } from "@/components/toast-host";
import { Composer } from "./index";
import type { MessagePayload } from "./types";

vi.mock("@/keyboard/internal/overlay", () => ({
  useOverlayRegistration: () => ({ ref: () => undefined, actionScope: null }),
}));
vi.mock("@/keyboard/internal/react", () => ({
  KeybindingRegistryProvider: ({ children }: { children: React.ReactNode }) => children,
  useShortcutKeys: () => null,
  useKeybindingRegistry: () => ({ subscribe: () => () => undefined, getBindings: () => [] }),
  useKeybindings: () => [],
}));

vi.mock("./input/input", () => ({
  MessageInput: ({
    onSubmit,
    submitButtonTestID,
    submitButtonAccessibilityLabel,
    value,
    attachments,
    cwd,
  }: {
    onSubmit?: (payload: MessagePayload) => void;
    submitButtonTestID?: string;
    submitButtonAccessibilityLabel?: string;
    value?: string;
    attachments?: MessagePayload["attachments"];
    cwd?: string;
  }) => {
    const handleSubmit = React.useCallback(() => {
      onSubmit?.({
        text: (value ?? "").trim(),
        attachments: attachments ?? [],
        cwd: cwd ?? "",
      });
    }, [attachments, cwd, onSubmit, value]);
    return (
      <div>
        <input role="textbox" value={value ?? ""} readOnly />
        <button
          type="button"
          data-testid={submitButtonTestID}
          aria-label={submitButtonAccessibilityLabel}
          onClick={handleSubmit}
        >
          Send
        </button>
      </div>
    );
  },
}));
vi.mock("@/composer/keyboard-scope", () => ({
  ComposerKeyboardScopeProvider: ({ children }: { children: React.ReactNode }) => children,
  useComposerKeyboardActions: () => undefined,
  useComposerKeyboardScope: () => ({
    isPaneFocused: true,
    isActiveComposer: true,
    isCommandCenterTarget: false,
  }),
}));

vi.mock("lucide-react-native", async (importOriginal) => {
  const Icon = () => null;
  return {
    ...(await importOriginal<typeof import("lucide-react-native")>()),
    Maximize2: Icon,
    Minimize2: Icon,
    ListTodo: Icon,
    Zap: Icon,
    Shield: Icon,
    ShieldAlert: Icon,
    ShieldCheck: Icon,
    ShieldEllipsis: Icon,
    ShieldOff: Icon,
    ShieldPlus: Icon,
    ShieldQuestionMark: Icon,
    SquareCheck: Icon,
    MessageSquareCode: Icon,
    Check: Icon,
  };
});

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => true,
  useHostRuntimeClient: () => null,
  getHostRuntimeStore: () => ({}),
  useHostRuntimeAgentDirectoryStatus: () => ({ status: "ready" }),
}));

vi.mock("@/notes/capture-context", () => ({
  NotesCaptureProvider: ({ children }: { children: React.ReactNode }) => children,
  useNotesCaptureOptional: () => null,
}));

vi.mock("@/notes/add-note-sheet", () => ({ AddNoteSheet: () => null }));
vi.mock("@/notes/add-to-notes-button", () => ({ AddToNotesButton: () => null }));
vi.mock("@/components/attachment-lightbox", () => ({ AttachmentLightbox: () => null }));
vi.mock("@/components/context-window-meter", () => ({ ContextWindowMeter: () => null }));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children?: React.ReactNode }) => children,
  TooltipTrigger: ({
    children,
    onPress,
    testID,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {children}
    </button>
  ),
  TooltipContent: () => null,
}));
vi.mock("@/components/ui/autocomplete-popover", () => ({
  AutocompletePopover: ({ children }: { children?: React.ReactNode }) => children,
}));
vi.mock("@/components/ui/combobox", () => ({
  Combobox: () => null,
  ComboboxItem: () => null,
  ComboboxTrigger: ({ children }: { children?: React.ReactNode }) => children,
}));

vi.mock("@/composer/agent-controls", () => ({
  AgentControls: () => null,
  DraftAgentControls: () => null,
}));

vi.mock("@/plugins", () => ({
  PluginResourceAttachmentPill: () => null,
  usePluginAttachmentPicker: () => ({ menuItems: [], picker: null }),
}));

vi.mock("@/contexts/voice-context", () => ({ useVoiceOptional: () => null }));
vi.mock("@/hooks/use-shortcut-keys", () => ({
  useShortcutKeys: () => null,
  hasSoftwareKeyboard: () => false,
  useKeyboardFocusSurface: () => undefined,
  KeybindingRegistryProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/keyboard", () => ({
  useShortcutKeys: () => null,
  hasSoftwareKeyboard: () => false,
  useKeyboardFocusSurface: () => undefined,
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

vi.mock("@/hooks/use-file-picker", () => ({
  useFilePicker: () => ({ pickFiles: async () => null }),
}));

vi.mock("@/hooks/use-image-attachment-picker", () => ({
  useImageAttachmentPicker: () => ({ pickImages: async () => null }),
  normalizePickedImageAssets: async () => [],
}));

vi.mock("./clipboard-image", () => ({ readClipboardImage: async () => null }));
vi.mock("expo-clipboard", () => ({}));
vi.mock("@/hooks/harmony-gallery-picker", () => ({
  hasHarmonyGalleryPicker: () => false,
  pickImagesWithHarmonyGallery: async () => null,
}));
vi.mock("@/hooks/use-keyboard-action-handler", () => ({
  useKeyboardActionHandler: () => undefined,
}));
vi.mock("@/components/file-drop/use-file-drop", () => ({ useFileDrop: () => undefined }));
vi.mock("@/plugins/client-slash-commands", () => ({
  usePluginClientSlashCommands: () => [],
}));

vi.mock("@floating-ui/react-native", () => ({
  flip: () => ({}),
  offset: () => ({}),
  shift: () => ({}),
  size: () => ({}),
  useFloating: () => ({
    floatingStyles: { left: 24, top: 80 },
    refs: {
      setFloating: () => undefined,
      setOffsetParent: () => undefined,
    },
    update: () => undefined,
  }),
}));

function toastApi(): ToastApi {
  return { show: vi.fn(), copied: vi.fn(), error: vi.fn() };
}

function renderComposer(onSubmitMessage: Parameters<typeof Composer>[0]["onSubmitMessage"]) {
  const props: Parameters<typeof Composer>[0] = {
    agentId: "agent-1",
    serverId: "server-1",
    isPaneFocused: true,
    onSubmitMessage,
    textSource: {
      getSnapshot: () => "hello from composer",
      subscribe: () => () => undefined,
    },
    onChangeText: vi.fn(),
    textReplacement: { kind: "initial", key: "initial", text: "hello from composer" },
    getDraftRevision: () => 0,
    attachments: [],
    onChangeAttachments: vi.fn(),
    cwd: "/repo",
    allowEmptySubmit: true,
    hasExternalContent: true,
    clearDraft: vi.fn(),
    submitButtonTestID: "composer-submit",
    submitButtonAccessibilityLabel: "Send message",
    submitLabel: "Send",
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ToastApiProvider api={toastApi()}>
        <Composer {...props} />
      </ToastApiProvider>
    </QueryClientProvider>,
  );
  return { view, props };
}

afterEach(() => cleanup());

describe("Composer integration submission flows", () => {
  it("forwards the editor snapshot and cwd to the parent submit owner", async () => {
    const onSubmitMessage = vi.fn(async () => undefined);
    const { view } = renderComposer(onSubmitMessage);

    await act(async () => {
      fireEvent.click(view.getByTestId("composer-submit"));
      await Promise.resolve();
    });

    expect(onSubmitMessage).toHaveBeenCalledExactlyOnceWith({
      text: "hello from composer",
      attachments: [],
      cwd: "/repo",
    });
  });

  it("surfaces a parent submit rejection as an alert instead of losing the editor", async () => {
    const onSubmitMessage = vi.fn(async () => {
      throw new Error("host rejected prompt");
    });
    const { view } = renderComposer(onSubmitMessage);

    await act(async () => {
      fireEvent.click(view.getByTestId("composer-submit"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view.getByRole("alert").textContent).toBe("host rejected prompt");
    expect(view.queryByRole("textbox")).not.toBeNull();
  });
});
