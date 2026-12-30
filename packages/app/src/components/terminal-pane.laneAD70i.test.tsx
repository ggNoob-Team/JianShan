/**
 * @vitest-environment jsdom
 */
import React, { type ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

interface HostProps {
  children?: ReactNode;
  testID?: string;
}

const fixture = vi.hoisted(() => ({
  client: null as object | null,
  connected: false,
  runtimeFocus: vi.fn(),
  openExplorer: vi.fn(),
  openWorkspaceFile: vi.fn(),
}));

vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    Platform: {
      ...actual.Platform,
      OS: "native",
      select: (options: { default: unknown; native?: unknown }) =>
        options.native ?? options.default,
    },
    Pressable: ({ children, testID }: HostProps) => (
      <button type="button" data-testid={testID}>
        {children}
      </button>
    ),
    Text: ({ children, testID }: HostProps) => <span data-testid={testID}>{children}</span>,
    View: ({ children, testID }: HostProps) => <div data-testid={testID}>{children}</div>,
    Keyboard: { dismiss: vi.fn() },
  };
});
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-reanimated")>();
  return {
    ...actual,
    default: {
      ...actual.default,
      View: ({ children, testID }: HostProps) => <div data-testid={testID}>{children}</div>,
    },
    runOnJS: <T,>(value: T) => value,
    useAnimatedReaction: () => undefined,
  };
});
vi.mock("react-native-unistyles", async (importOriginal) => importOriginal());
vi.mock("lucide-react-native", async (importOriginal) => importOriginal());
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  I18nextProvider: ({ children }: { children?: ReactNode }) => children,
  initReactI18next: { type: "3rdParty", init() {} },
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => fixture.client,
  useHostRuntimeIsConnected: () => fixture.connected,
  useHosts: () => [],
  getHostRuntimeStore: () => ({ fetchAgentTimeline: vi.fn() }),
}));
vi.mock("@/components/retained-panel", () => ({ useRetainedPanelActive: () => true }));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn(), info: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/hooks/use-app-visible", () => ({ useAppActivelyVisible: () => true }));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({
    settings: { monoFontFamily: "", terminalScrollbackLines: 500, codeFontSize: 14 },
  }),
}));
vi.mock("@/constants/layout", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants/layout")>();
  return { ...actual, useIsCompactFormFactor: () => false };
});
vi.mock("@/constants/platform", () => ({ isNative: true, isWeb: false }));
vi.mock("@/keyboard/shift", () => ({
  useKeyboardShiftStyle: () => ({ shift: 0, style: undefined }),
}));
vi.mock("@/stores/panel-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/stores/panel-store")>();
  return {
    ...actual,
    usePanelStore: (
      selector: (state: {
        mobilePanel: { target: string };
        showMobileAgentList: () => void;
      }) => unknown,
    ) => selector({ mobilePanel: { target: "agent" }, showMobileAgentList: fixture.runtimeFocus }),
  };
});
vi.mock("@/stores/session-store", () => {
  const useSessionStore = (
    selector: (state: {
      sessions: Record<string, { serverInfo: { features: Record<string, boolean> } }>;
      setFocusedTerminalId: () => void;
    }) => unknown,
  ) => selector({ sessions: {}, setFocusedTerminalId: fixture.runtimeFocus });
  useSessionStore.getState = () => ({ sessions: {} });
  return { useSessionStore };
});
vi.mock("@/mobile-panels/provider", () => ({ useBlockMobilePanelOpenGestures: () => undefined }));
vi.mock("@/terminal/runtime/workspace-terminal-session", () => ({
  getWorkspaceTerminalSession: () => ({ snapshots: { get: () => null } }),
}));
vi.mock("@/terminal/find", () => ({ TerminalFind: () => null }));
vi.mock("./terminal-emulator", () => ({ default: () => null }));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="loading-spinner" />,
}));
vi.mock("@/terminal/agent-prompt/terminal-agent-prompt", () => ({
  TerminalAgentPrompt: () => null,
}));
vi.mock("./terminal-copy-paste-actions", () => ({
  TerminalFloatingCopyAction: () => null,
  TerminalPasteAction: () => null,
}));
vi.mock("@/assistant-file-links/resolver", () => ({
  classifyForResolution: () => null,
  fetchDaemonResolution: vi.fn(),
}));
vi.mock("@/utils/clipboard", () => ({
  clipboardHasText: vi.fn(async () => false),
  copyToClipboard: vi.fn(),
  readClipboardText: vi.fn(async () => ""),
}));
vi.mock("@/utils/to-xterm-theme", () => ({
  toXtermTheme: () => ({ background: "#000", foreground: "#fff" }),
}));
vi.mock("@/utils/decode-utf8", () => ({
  decodeUtf8: (value: Uint8Array) => new TextDecoder().decode(value),
}));
vi.mock("@/terminal/agent-prompt/terminal-output", () => ({
  concatByteChunks: () => new Uint8Array(),
  sanitizeTerminalOutput: (value: string) => value,
}));
vi.mock("@/terminal/agent-prompt/terminal-execution", () => ({
  detectShellPromptAtEnd: () => false,
  detectTerminalInputRequest: () => false,
  hasTerminalCommandFinishedMarker: () => false,
  readTerminalOutputTail: () => "",
}));
vi.mock("./terminal-resize-debouncer", () => ({
  createTerminalResizeDebouncer: () => ({ schedule: vi.fn(), cancel: vi.fn() }),
}));
vi.mock("@/terminal/runtime/terminal-stream-controller", () => ({
  TerminalStreamController: vi.fn(() => ({ start: vi.fn(), stop: vi.fn() })),
}));
vi.mock("@/terminal/runtime/terminal-restore-options", () => ({
  resolveTerminalRestoreOptions: () => ({}),
}));
vi.mock("@/utils/terminal-keys", () => ({
  hasPendingTerminalModifiers: () => false,
  resolvePendingModifierDataInput: () => null,
}));
vi.mock("@/terminal/runtime/terminal-key-dispatch", () => ({
  createTerminalKeyInput: () => null,
  dispatchTerminalKeyInput: vi.fn(),
  EMPTY_TERMINAL_KEY_MODIFIERS: { ctrl: false, shift: false, alt: false },
}));
vi.mock("@/terminal/runtime/terminal-virtual-keyboard", () => ({
  resolveTerminalVirtualKeyboardRows: () => [],
  shouldShowTerminalVirtualKeyBar: () => false,
  shouldShowTerminalFloatingCopyAction: () => false,
  shouldShowTerminalPasteAction: () => false,
  getTerminalVirtualKeyboardControlId: () => "control",
}));
vi.mock("@/terminal/runtime/terminal-paste", () => ({ pasteTerminalClipboard: vi.fn() }));
vi.mock("@/workspace/file-open", () => ({
  normalizeWorkspaceFileLocation: (value: unknown) => value,
}));

import { TerminalPane } from "./terminal-pane";

describe("TerminalPane transport boundary lane AD70i", () => {
  afterEach(() => cleanup());

  it("shows a visible disconnected state without mounting the emulator or executing a command", () => {
    fixture.client = null;
    fixture.connected = false;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <TerminalPane
          serverId="server-a"
          workspaceId="workspace-a"
          projectId="project-a"
          cwd="/workspace/project-a"
          terminalId="terminal-a"
          isWorkspaceFocused
          isPaneFocused
          onOpenFileExplorer={fixture.openExplorer}
          onOpenPath={fixture.openWorkspaceFile}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByText("workspace.terminal.hostDisconnected")).not.toBeNull();
    expect(screen.queryByTestId("terminal-surface")).toBeNull();
    expect(fixture.openExplorer).not.toHaveBeenCalled();
  });
});
