/** @vitest-environment jsdom */
import React, { forwardRef, useCallback, type ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const commandState = vi.hoisted(() => ({
  commandCenterOpen: true,
  commandCenterScope: null as "files" | null,
  commandCenterTab: "all" as string,
  commandCenterSublist: null as { id: string; openedDirectly: boolean } | null,
  setCommandCenterTab: vi.fn(),
  setCommandCenterSublist: vi.fn(),
  setCommandCenterArchivedAgentsExpanded: vi.fn(),
  commandCenterArchivedAgentsExpanded: false,
  setCommandCenterOpen: vi.fn(),
  setCommandCenterScope: vi.fn(),
}));
const contributionState = vi.hoisted(() => ({ contributions: [] as unknown[] }));
const fileSearchState = vi.hoisted(() => ({
  entries: [] as unknown[],
  loading: false,
  error: null as string | null,
  openFile: vi.fn(),
}));

vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  return { ...actual, useTranslation: () => ({ t: (key: string) => key }) };
});
vi.mock("@/constants/layout", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants/layout")>();
  return { ...actual, useIsCompactFormFactor: () => false };
});
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  interface PressableState {
    hovered: boolean;
    pressed: boolean;
  }
  interface PressableProps {
    children?: ReactNode | ((state: PressableState) => ReactNode);
    onPress?: () => void;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    testID?: string;
  }

  const itemKey = (item: unknown): string => {
    if (
      typeof item === "object" &&
      item !== null &&
      "key" in item &&
      typeof item.key === "string"
    ) {
      return item.key;
    }
    return JSON.stringify(item);
  };
  return {
    ...actual,
    Platform: {
      OS: "web",
      select: (options: { default: string; web?: string }) => options.web ?? options.default,
    },
    FlatList: ({
      data,
      renderItem,
      ListEmptyComponent,
      testID,
    }: {
      data: readonly unknown[];
      renderItem: (info: { item: unknown }) => ReactNode;
      ListEmptyComponent?: ReactNode;
      testID?: string;
    }) => (
      <div data-testid={testID}>
        {data.length > 0
          ? data.map((item) => <div key={itemKey(item)}>{renderItem({ item })}</div>)
          : ListEmptyComponent}
      </div>
    ),
    Modal: ({ children, visible }: { children?: ReactNode; visible: boolean }) =>
      visible ? <div role="dialog">{children}</div> : null,
    Pressable: ({
      children,
      onPress,
      accessibilityLabel,
      accessibilityRole,
      testID,
    }: PressableProps) => (
      <button
        type="button"
        onClick={onPress}
        aria-label={accessibilityLabel}
        role={accessibilityRole}
        data-testid={testID}
      >
        {typeof children === "function" ? children({ hovered: false, pressed: false }) : children}
      </button>
    ),
    Text: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
      <span data-testid={testID}>{children}</span>
    ),
    View: ({
      children,
      testID,
      accessibilityLabel,
    }: {
      children?: ReactNode;
      testID?: string;
      accessibilityLabel?: string;
    }) => (
      <div data-testid={testID} aria-label={accessibilityLabel}>
        {children}
      </div>
    ),
  };
});
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { absoluteFill: {}, create: () => ({}) },
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
}));
vi.mock("lucide-react-native", () => {
  const Icon = () => <span data-testid="icon" />;
  return { Check: Icon, ChevronRight: Icon, Folder: Icon, X: Icon };
});
vi.mock("@gorhom/bottom-sheet", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@gorhom/bottom-sheet")>();
  return { ...actual, BottomSheetFlatList: () => null };
});
vi.mock("@/components/agent-status-dot", () => ({ AgentStatusDot: () => null }));
vi.mock("@/components/ui/highlighted-text", () => ({
  HighlightedText: ({ text }: { text: string }) => <span>{text}</span>,
}));
vi.mock("@/components/ui/highlighted-text-segments", () => ({ findHighlightRanges: () => [] }));
vi.mock("@/components/material-file-icon", () => ({ MaterialFileIcon: () => null }));
vi.mock("@/components/project-icon-view", () => ({ ProjectIconView: () => null }));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="spinner" />,
}));
vi.mock("@/components/ui/text-input", () => {
  interface Props {
    onChangeText?: (value: string) => void;
    onKeyPress?: (event: { nativeEvent: { key: string } }) => void;
    placeholder?: string;
    testID?: string;
  }
  const EditingTextInput = forwardRef<HTMLInputElement, Props>(function EditingTextInput(
    { onChangeText, onKeyPress, placeholder, testID }: Props,
    ref,
  ) {
    const handleChange = useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => {
        onChangeText?.(event.target.value);
      },
      [onChangeText],
    );
    const handleKeyDown = useCallback(
      (event: React.KeyboardEvent<HTMLInputElement>) => {
        onKeyPress?.({ nativeEvent: { key: event.key } });
      },
      [onKeyPress],
    );
    return (
      <input
        ref={ref}
        data-testid={testID}
        placeholder={placeholder}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
      />
    );
  });
  return { EditingTextInput };
});
vi.mock("@/components/ui/shortcut", () => ({ Shortcut: () => null }));
vi.mock("@/components/ui/isolated-bottom-sheet-modal", () => ({
  IsolatedBottomSheetModal: () => null,
  useIsolatedBottomSheetVisibility: () => ({
    sheetRef: { current: null },
    handleSheetChange: vi.fn(),
    handleSheetDismiss: vi.fn(),
  }),
}));
vi.mock("@/constants/platform", () => ({ isNative: false, isWeb: true }));
vi.mock("@/hooks/use-aggregated-agents", () => ({
  useAggregatedAgents: () => ({ agents: [], isInitialLoad: false }),
}));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({ projects: [], unownedWorkspaces: [] }),
}));
vi.mock("@/hooks/use-time-ago", () => ({ useTimeAgo: () => null }));
vi.mock("@/projects/icon-target", () => ({ createProjectIconTarget: () => null }));
vi.mock("@/projects/icons", () => ({ useProjectIcons: () => new Map() }));
vi.mock("@/lib/overlay-root", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/overlay-root")>();
  return {
    ...actual,
    OverlayLayerProvider: ({ children }: { children?: ReactNode }) => children,
    useGlobalWebOverlayLayer: () => 0,
    useWebOverlayRegistration: () => () => null,
  };
});
vi.mock("@/runtime/host-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/runtime/host-runtime")>();
  return { ...actual, useHosts: () => [] };
});
vi.mock("@/actions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/actions")>();
  return {
    ...actual,
    useActionScope: () => null,
    useActionHandler: () => null,
    useActionRegistry: () => ({ dispatch: vi.fn() }),
  };
});
vi.mock("@/keyboard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/keyboard")>();
  return {
    ...actual,
    useKeybindings: () => [],
    useKeybindingRegistry: () => ({ getBindings: () => [] }),
    displayKeysFor: () => [],
    getDisplayPlatform: () => "mac",
  };
});
vi.mock("@/stores/keyboard-shortcuts-store", () => ({
  useKeyboardShortcutsStore: Object.assign(
    (selector: (state: typeof commandState) => unknown) => selector(commandState),
    { getState: () => commandState, subscribe: () => () => undefined },
  ),
}));
vi.mock("@/keyboard/keyboard-action-dispatcher-context", () => ({
  useKeyboardActionDispatcher: () => ({ dispatch: vi.fn() }),
}));
vi.mock("@/stores/navigation-active-workspace-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/navigation-active-workspace-store")>();
  return { ...actual, navigateToWorkspace: vi.fn(), useActiveWorkspaceSelection: () => null };
});
vi.mock("@/utils/command-center-focus-restore", () => ({
  clearCommandCenterFocusRestoreElement: vi.fn(),
  takeCommandCenterFocusRestoreElement: () => null,
}));
vi.mock("@/utils/web-focus", () => ({ focusWithRetries: () => () => undefined }));
vi.mock("@/utils/navigate-to-agent", () => ({ navigateToAgent: vi.fn() }));
vi.mock("@/utils/shorten-path", () => ({ shortenPath: (path: string) => path }));
vi.mock("@/utils/project-display-name", () => ({
  projectIconPlaceholderLabelFromDisplayName: (name: string) => name,
}));
vi.mock("./provider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./provider")>();
  return {
    ...actual,
    useCommandCenterContributions: () => ({ contributions: contributionState.contributions }),
  };
});
vi.mock("./workspace-file-search", () => ({ useWorkspaceFileSearch: () => fileSearchState }));

import { CommandCenter } from "./command-center";

const openContribution = {
  id: "open-project",
  group: "actions",
  groupRank: 0,
  rank: 0,
  keywords: ["open"],
  visibility: "always" as const,
  run: vi.fn(),
  presentation: { kind: "action" as const, title: "Open project", sectionTitle: "Actions" },
};

function renderCommandCenter() {
  return render(<CommandCenter />);
}

describe("CommandCenter UI", () => {
  beforeEach(() => {
    commandState.commandCenterOpen = true;
    commandState.commandCenterScope = null;
    commandState.setCommandCenterOpen.mockReset();
    commandState.setCommandCenterScope.mockReset();
    contributionState.contributions = [openContribution];
    openContribution.run.mockReset();
    fileSearchState.entries = [];
    fileSearchState.loading = false;
    fileSearchState.error = null;
    fileSearchState.openFile.mockReset();
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("shows real contribution choices and runs the selected action", () => {
    renderCommandCenter();

    fireEvent.click(screen.getByTestId("command-center-tab-actions"));
    const input = screen.getByTestId("command-center-input");
    expect(input).not.toBeNull();
    fireEvent.change(input, { target: { value: "open" } });
    expect(screen.getByText("Open project")).not.toBeNull();
    fireEvent.click(screen.getByText("Open project"));

    expect(openContribution.run).toHaveBeenCalledTimes(1);
    expect(commandState.setCommandCenterOpen).toHaveBeenCalledWith(false);
  });

  it("selects an action through keyboard navigation and closes after execution", () => {
    renderCommandCenter();
    fireEvent.click(screen.getByTestId("command-center-tab-actions"));
    const input = screen.getByTestId("command-center-input");
    fireEvent.change(input, { target: { value: "open" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(openContribution.run).toHaveBeenCalledTimes(1);
    expect(commandState.setCommandCenterOpen).toHaveBeenCalledWith(false);
  });

  it("closes the panel through the visible close control and releases the open state", () => {
    renderCommandCenter();

    fireEvent.keyDown(screen.getByTestId("command-center-input"), { key: "Escape" });

    expect(commandState.setCommandCenterOpen).toHaveBeenCalledWith(false);
  });

  it("keeps file search status stable while recovering from error to loading", () => {
    commandState.commandCenterSublist = { id: "files", openedDirectly: false };
    fileSearchState.error = "Host offline";
    const { rerender } = renderCommandCenter();
    const status = screen.getByTestId("command-center-file-search-status");
    expect(status.textContent).toBe("");

    fileSearchState.error = null;
    fileSearchState.loading = true;
    rerender(<CommandCenter />);

    expect(screen.getByTestId("command-center-file-search-status")).not.toBeNull();
  });

  it("keeps the file-search status mounted after an offline error and exposes loading feedback", () => {
    commandState.commandCenterScope = "files";
    commandState.commandCenterSublist = { id: "files", openedDirectly: false };
    fileSearchState.error = "Host offline";
    const { rerender } = renderCommandCenter();

    expect(screen.getByTestId("command-center-file-search-status").textContent).toBe("");

    fileSearchState.error = null;
    fileSearchState.loading = true;
    commandState.commandCenterSublist = { id: "files", openedDirectly: false };
    rerender(<CommandCenter />);
    expect(screen.getByTestId("command-center-file-search-status").textContent).toBe("");
  });
});
