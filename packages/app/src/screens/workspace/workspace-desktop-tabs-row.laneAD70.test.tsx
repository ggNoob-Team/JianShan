/**
 * @vitest-environment jsdom
 */
import React, { useEffect, useLayoutEffect, useRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workspaceRef } from "@/workspace/ref";

const callbacks = vi.hoisted(() => ({
  closeTab: vi.fn(),
  navigateTab: vi.fn(),
  createTab: vi.fn(),
  reorderTabs: vi.fn(),
  setHovered: vi.fn(),
}));

const presentationCache = vi.hoisted(() => new Map<string, TabPresentation>());

interface HostProps {
  children?: React.ReactNode;
  testID?: string;
  accessibilityLabel?: string;
  "aria-selected"?: React.AriaAttributes["aria-selected"];
  disabled?: boolean;
  label?: string;
  onPress?: () => void;
  onPressIn?: () => void;
  onSelect?: () => void;
  onLayout?: (event: { nativeEvent: { layout: { width: number } } }) => void;
}

interface PressableProps extends Omit<HostProps, "children"> {
  children?: React.ReactNode | ((state: { hovered: boolean; pressed: boolean }) => React.ReactNode);
}

interface TabListItem {
  tab: { key: string };
  isActive: boolean;
}

interface TabPresentation {
  key: string;
  kind: WorkspaceTabDescriptor["kind"];
  label: string;
  subtitle: string;
  tooltip: string;
  modified: boolean;
  showCloseButton: boolean;
  titleState: "ready";
  icon: () => React.ReactNode;
  statusBucket: null;
}

vi.mock("react-native", () => ({
  Platform: {
    OS: "web",
    select: <T,>(options: { web?: T; default?: T }) => options.web ?? options.default,
  },
  StyleSheet: { create: (styles: unknown) => styles },
  UIManager: {},
  NativeModules: {},
  Animated: {
    View: "div",
    Text: "span",
    ScrollView: "div",
    createAnimatedComponent: (component: unknown) => component,
  },
  TouchableNativeFeedback: ({ children }: HostProps) => children,
  ScrollView: ({ children, testID }: HostProps) => <div data-testid={testID}>{children}</div>,
  Switch: () => null,
  Pressable: ({ children, onPress, onPressIn, testID, accessibilityLabel }: PressableProps) => (
    <button
      type="button"
      data-testid={testID}
      aria-label={accessibilityLabel}
      onClick={onPress}
      onMouseDown={onPressIn}
    >
      {typeof children === "function" ? children({ hovered: false, pressed: false }) : children}
    </button>
  ),
  TextInput: () => null,
  Text: ({ children, testID, accessibilityLabel, onLayout }: HostProps) => {
    const measured = useRef(false);
    useLayoutEffect(() => {
      if (measured.current) return;
      measured.current = true;
      onLayout?.({ nativeEvent: { layout: { width: 72 } } });
    }, [onLayout]);
    return (
      <span data-testid={testID} aria-label={accessibilityLabel}>
        {children}
      </span>
    );
  },
  View: React.forwardRef<HTMLDivElement, HostProps>(({ children, testID, onLayout }, ref) => {
    useEffect(() => {
      onLayout?.({ nativeEvent: { layout: { width: 500 } } });
    }, [onLayout]);
    return (
      <div ref={ref} data-testid={testID}>
        {children}
      </div>
    );
  }),
  useWindowDimensions: () => ({ width: 900, height: 700, scale: 1, fontScale: 1 }),
}));

vi.mock("react-native-reanimated", () => ({
  default: {
    ScrollView: ({ children, testID }: HostProps) => <div data-testid={testID}>{children}</div>,
    Switch: () => null,
  },
}));
vi.mock("react-native-unistyles", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-unistyles")>();
  return { ...actual };
});
vi.mock("lucide-react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lucide-react-native")>();
  const MissingIcon: React.ComponentType<{ size?: number; uniProps?: unknown }> = () => null;
  return {
    ...actual,
    ArrowRightToLine: actual.ArrowRightToLine ?? MissingIcon,
    Columns2: actual.Columns2 ?? MissingIcon,
    CopyX: actual.CopyX ?? MissingIcon,
    Ellipsis: actual.Ellipsis ?? MissingIcon,
    Maximize: actual.Maximize ?? MissingIcon,
    Minimize: actual.Minimize ?? MissingIcon,
    Rows2: actual.Rows2 ?? MissingIcon,
    X: actual.X ?? MissingIcon,
  };
});
vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  return { ...actual, useTranslation: () => ({ t: (key: string) => key }) };
});
vi.mock("@/constants/platform", () => ({ isNative: false, isWeb: true }));
vi.mock("@/constants/layout", () => ({
  WORKSPACE_SECONDARY_HEADER_HEIGHT: 40,
  useIsCompactFormFactor: () => false,
}));
vi.mock("@/components/sortable-inline-list", () => ({
  SortableInlineList: ({
    data,
    renderItem,
  }: {
    data: TabListItem[];
    renderItem: (input: {
      item: TabListItem;
      index: number;
      isActive: boolean;
      dragHandleProps: undefined;
    }) => React.ReactNode;
  }) => (
    <div data-testid="sortable-tabs">
      {data.map((item, index) => (
        <React.Fragment key={item.tab.key}>
          {renderItem({ item, index, isActive: item.isActive, dragHandleProps: undefined })}
        </React.Fragment>
      ))}
    </div>
  ),
}));
vi.mock("@/components/ui/context-menu", () => ({
  ContextMenu: ({ children }: HostProps) => <div>{children}</div>,
  ContextMenuContent: ({ children, testID }: HostProps) => (
    <div data-testid={testID}>{children}</div>
  ),
  ContextMenuItem: ({ children, onSelect, testID }: HostProps) => (
    <button type="button" data-testid={testID} onClick={onSelect}>
      {children}
    </button>
  ),
  ContextMenuSeparator: () => <hr />,
  ContextMenuTrigger: ({
    children,
    onPress,
    testID,
    accessibilityLabel,
    "aria-selected": ariaSelected,
  }: HostProps) => (
    <button
      type="button"
      data-testid={testID}
      aria-label={accessibilityLabel}
      aria-selected={ariaSelected}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: HostProps) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: HostProps) => <div>{children}</div>,
  DropdownMenuItem: ({ children, onSelect, testID }: HostProps) => (
    <button type="button" data-testid={testID} onClick={onSelect}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: HostProps) => <div>{children}</div>,
  TooltipContent: ({ children, testID }: HostProps) => <div data-testid={testID}>{children}</div>,
  TooltipTrigger: ({ children }: HostProps) => <div>{children}</div>,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children }: { children?: React.ReactNode }) => (
    <button type="button">{children}</button>
  ),
}));
vi.mock("@/components/ui/shortcut", () => ({ Shortcut: () => null }));
vi.mock("@/components/ui/pane-content-toolbar", () => ({
  paneContentToolbarTrailingPadding: () => 0,
  paneContentToolbarIconSize: () => 16,
  ToolbarButton: ({ children, onPress, testID, label }: HostProps) => (
    <button type="button" data-testid={testID} aria-label={label} onClick={onPress}>
      {children}
    </button>
  ),
  ToolbarControls: ({ children }: HostProps) => <div>{children}</div>,
}));
vi.mock("@/components/ui/icon-button-chrome", () => ({ smallIconButtonChromeFrameSize: () => 24 }));
vi.mock("@/components/ui/trailing-action-scrim", () => ({ TrailingActionScrim: () => null }));
vi.mock("@/components/ui/horizontal-scroll-boundary", () => ({
  HorizontalScrollBoundaryShades: () => null,
  useHorizontalScrollBoundary: () => ({
    onLayout: vi.fn(),
    onContentSizeChange: vi.fn(),
    onScroll: vi.fn(),
    leftShadeStyle: null,
    rightShadeStyle: null,
  }),
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="loading" />,
}));
vi.mock("@/hooks/use-shortcut-keys", () => ({ useShortcutKeys: () => null }));
vi.mock("@/keyboard", () => ({
  useShortcutKeys: () => null,
  useHardwareKeyboardPresent: () => false,
}));
vi.mock("@/actions", () => ({ useActionHandler: () => undefined, useActionScope: () => null }));
vi.mock("@/actions/internal/react", () => ({
  useActionHandler: () => undefined,
  useActionScope: () => null,
}));
vi.mock("@/hooks/use-keyboard-action-handler", () => ({
  useKeyboardActionHandler: () => undefined,
}));
vi.mock("@/screens/workspace/use-file-tab-menu", () => ({ FileTabMenu: () => null }));
vi.mock("@/shell-layout/provider", () => ({
  useCenterChromeLayout: () => ({ mode: "default", setMode: vi.fn() }),
}));
vi.mock("@/file-panels", () => ({
  useFilePanelOpenWithMenu: () => ({ pages: [], trigger: null }),
}));
vi.mock("@/screens/workspace/use-workspace-tab-layout", () => ({
  useWorkspaceTabLayout: ({ tabLabelWidths }: { tabLabelWidths: number[] }) => ({
    layout: {
      items: tabLabelWidths.map((width) => ({ width: Math.max(64, width), showLabel: true })),
      requiresHorizontalScrollFallback: false,
      closeButtonPolicy: "all",
    },
  }),
}));
vi.mock("@/screens/workspace/workspace-tab-presentation", () => ({
  WorkspaceTabPresentationResolver: ({
    tab,
    children,
  }: {
    tab: WorkspaceTabDescriptor;
    children: (presentation: TabPresentation) => React.ReactNode;
  }) => {
    let presentation = presentationCache.get(tab.key);
    if (!presentation) {
      presentation = {
        key: tab.key,
        kind: tab.kind,
        label: tab.target.kind === "agent" ? "Agent Alpha" : "Terminal",
        subtitle: "",
        tooltip: tab.target.kind === "agent" ? "Agent Alpha" : "Terminal",
        modified: tab.target.kind === "agent",
        showCloseButton: true,
        titleState: "ready",
        icon: () => <span />,
        statusBucket: null,
      };
      presentationCache.set(tab.key, presentation);
    }
    return children(presentation);
  },
  WorkspaceTabIcon: () => <span data-testid="tab-icon" />,
}));
vi.mock("@/screens/workspace/workspace-new-tab-menu", () => ({
  WorkspaceNewTabMenuContent: () => null,
}));
vi.mock("@/workspace-tabs/identity", () => ({
  buildDeterministicWorkspaceTabId: (target: WorkspaceTabDescriptor["target"]) => {
    if ("agentId" in target) return `${target.kind}-${target.agentId}`;
    if ("terminalId" in target) return `${target.kind}-${target.terminalId}`;
    return `${target.kind}-target`;
  },
  normalizeWorkspaceTabTarget: (target: WorkspaceTabDescriptor["target"]) => target,
  workspaceTabTargetsEqual: (
    left: WorkspaceTabDescriptor["target"],
    right: WorkspaceTabDescriptor["target"],
  ) => JSON.stringify(left) === JSON.stringify(right),
}));
vi.mock("@/screens/workspace/workspace-tab-menu", () => ({
  buildWorkspaceDesktopTabActions: ({
    tab,
    onCloseTab,
  }: {
    tab: WorkspaceTabDescriptor;
    onCloseTab: (tabId: string) => void;
  }) => ({
    contextMenuTestId: `workspace-tab-menu-${tab.tabId}`,
    closeButtonTestId: `workspace-tab-close-${tab.tabId}`,
    menuEntries: [
      {
        kind: "item",
        key: "close",
        label: "Close tab",
        testID: `menu-close-${tab.tabId}`,
        onSelect: () => onCloseTab(tab.tabId),
      },
    ],
  }),
}));
vi.mock("@/stores/session-store", () => {
  const state = { sessions: {}, agentLastActivity: new Map() };
  const useSessionStore = Object.assign(
    (selector: (value: typeof state) => unknown) => selector(state),
    { getState: () => state },
  );
  return { useSessionStore };
});
vi.mock("@/utils/time", () => ({ formatCompactTimeAgoAsProse: () => "" }));
vi.mock("@/hooks/use-time-ago", () => ({ useCompactTimeAgo: () => null }));
vi.mock("@/keyboard/handler-id", () => ({
  buildWorkspaceKeyboardHandlerId: () => "workspace-tabs",
}));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ error: vi.fn(), show: vi.fn(), success: vi.fn(), copied: vi.fn() }),
}));
vi.mock("@/components/ui/control-geometry", () => ({
  buttonControlHeight: () => 32,
  CONTROL_HEIGHTS: { sm: 32 },
}));

import { WorkspaceDesktopTabsRow } from "./workspace-desktop-tabs-row";
import type { WorkspaceTabDescriptor } from "./workspace-tabs-types";

const agentTab: WorkspaceTabDescriptor = {
  key: "agent:alpha",
  tabId: "agent:alpha",
  kind: "agent",
  target: { kind: "agent", agentId: "agent-alpha" },
};
const terminalTab: WorkspaceTabDescriptor = {
  key: "terminal:one",
  tabId: "terminal:one",
  kind: "terminal",
  target: { kind: "terminal", terminalId: "terminal-one" },
};

function renderRow(
  tabs = [
    { tab: agentTab, isActive: true, isCloseHovered: false, isClosingTab: false },
    { tab: terminalTab, isActive: false, isCloseHovered: false, isClosingTab: false },
  ],
) {
  return render(
    <WorkspaceDesktopTabsRow
      tabs={tabs}
      workspace={workspaceRef("server-a", "workspace-a")}
      setHoveredCloseTabKey={callbacks.setHovered}
      onNavigateTab={callbacks.navigateTab}
      onCloseTab={callbacks.closeTab}
      onCopyResumeCommand={vi.fn()}
      onCopyAgentId={vi.fn()}
      onCopyTerminalId={vi.fn()}
      onReloadAgent={vi.fn()}
      onRenameTab={vi.fn()}
      onCloseTabsToLeft={vi.fn()}
      onCloseTabsToRight={vi.fn()}
      onCloseOtherTabs={vi.fn()}
      onCreateNewTab={callbacks.createTab}
      onReorderTabs={callbacks.reorderTabs}
      focusModeEnabled={false}
      onExitFocusMode={vi.fn()}
      availableWidth={900}
    />,
  );
}

describe("WorkspaceDesktopTabsRow lane AD", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    presentationCache.clear();
  });
  afterEach(() => cleanup());

  it("resolves and displays each tab, preserves selected state, and exposes the new-tab action", () => {
    renderRow();

    expect(
      screen.getByTestId("workspace-tab-agent-agent-alpha").getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      screen.getByTestId("workspace-tab-terminal-terminal-one").getAttribute("aria-selected"),
    ).toBe("false");
    expect(screen.getByTestId("workspace-new-tab-button")).not.toBeNull();
  });

  it("navigates and closes the requested tab without crossing tab identities", () => {
    renderRow();

    fireEvent.click(screen.getByTestId("workspace-tab-terminal-terminal-one"));
    fireEvent.click(screen.getByTestId("workspace-tab-close-terminal:one"));

    expect(callbacks.navigateTab).toHaveBeenCalledWith("terminal:one");
    expect(callbacks.closeTab).toHaveBeenCalledWith("terminal:one");
    expect(callbacks.closeTab).toHaveBeenCalledTimes(1);
  });
});
