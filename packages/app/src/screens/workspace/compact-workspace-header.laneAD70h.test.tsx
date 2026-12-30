/**
 * @vitest-environment jsdom
 */
import React, { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import { workspaceRef } from "@/workspace/ref";

interface HostProps {
  children?: ReactNode;
  testID?: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  onPress?: () => void;
}

vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    Platform: {
      OS: "web",
      select: <T,>(options: { web?: T; default?: T }) => options.web ?? options.default,
    },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
    Keyboard: { dismiss: vi.fn() },
    Pressable: ({ children, testID, accessibilityLabel, onPress, disabled }: HostProps) => (
      <button
        type="button"
        data-testid={testID}
        aria-label={accessibilityLabel}
        disabled={disabled}
        onClick={onPress}
      >
        {children}
      </button>
    ),
    Text: ({ children, testID }: HostProps) => <span data-testid={testID}>{children}</span>,
    View: ({ children, testID }: HostProps) => <div data-testid={testID}>{children}</div>,
  };
});
vi.mock("react-native-unistyles", async (importOriginal) => importOriginal());
vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, values?: Record<string, string>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key,
    }),
  };
});
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ error: vi.fn(), show: vi.fn(), success: vi.fn(), copied: vi.fn() }),
}));
vi.mock("@/hosts/host-refusal-sheet", () => ({ HostRefusalHeaderButton: () => null }));
vi.mock("@/components/headers/compact-header", () => ({
  CompactHeader: ({
    title,
    titleTestID,
    subtitle,
    actions,
    loading,
  }: {
    title: string;
    titleTestID?: string;
    subtitle: ReactNode;
    actions: ReactNode;
    loading: boolean;
  }) => (
    <div data-testid="compact-header" data-loading={String(loading)}>
      <h1 data-testid={titleTestID}>{title}</h1>
      <div data-testid="compact-subtitle">{subtitle}</div>
      <div data-testid="compact-actions">{actions}</div>
    </div>
  ),
}));
vi.mock("@/screens/workspace/workspace-explorer-toggle", () => ({
  EXPLORER_TOGGLE_KEYS: [],
  WorkspaceExplorerToggle: ({ onPress, label }: { onPress: () => void; label: string }) => (
    <button type="button" data-testid="explorer-toggle" aria-label={label} onClick={onPress}>
      explorer
    </button>
  ),
}));
vi.mock("@/screens/workspace/workspace-header-project-row", () => ({
  WorkspaceHeaderProjectRow: ({ subtitle }: { subtitle: string }) => (
    <span data-testid="project-row">{subtitle}</span>
  ),
}));
vi.mock("@/components/ui/icon-button-chrome", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/icon-button-chrome")>();
  return { ...actual, useIconButtonChromeStyle: () => undefined };
});
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, testID, onPress, disabled }: HostProps) => (
    <button type="button" data-testid={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/combobox", () => ({
  Combobox: ({
    options,
    value,
    open,
    onSelect,
    renderOption,
    footer,
  }: {
    options: Array<{ id: string; label: string; description: string }>;
    value: string;
    open: boolean;
    onSelect: (id: string) => void;
    renderOption: (input: {
      option: { id: string; label: string; description: string };
      selected: boolean;
      active: boolean;
      onPress: () => void;
    }) => ReactNode;
    footer: ReactNode;
  }) =>
    open ? (
      <div data-testid="combobox">
        {options.map((option) =>
          renderOption({
            option,
            selected: option.id === value,
            active: false,
            onPress: () => onSelect(option.id),
          }),
        )}
        {footer}
      </div>
    ) : null,
}));
interface PresentationFixture {
  label: string;
  subtitle: string;
  tooltip: string;
  modified: boolean;
  showCloseButton: boolean;
  titleState: "ready";
  kind: WorkspaceTabDescriptor["kind"];
  statusBucket: null;
  icon: () => null;
}

vi.mock("@/screens/workspace/workspace-tab-presentation", () => ({
  WorkspaceTabPresentationResolver: ({
    tab,
    children,
  }: {
    tab: WorkspaceTabDescriptor;
    children: (presentation: PresentationFixture) => ReactNode;
  }) => {
    const label = tab.target.kind === "terminal" ? "Terminal" : "Agent Alpha";
    return children({
      label,
      subtitle: "",
      tooltip: label,
      modified: false,
      showCloseButton: true,
      titleState: "ready",
      kind: tab.kind,
      statusBucket: null,
      icon: () => null,
    });
  },
  WorkspaceTabOptionRow: ({
    children,
    onPress,
    testID,
    presentation,
  }: {
    children?: ReactNode;
    onPress: () => void;
    testID?: string;
    presentation: PresentationFixture;
  }) => (
    <button
      type="button"
      data-testid={
        testID ?? `workspace-tab-option-${presentation.label.toLowerCase().replaceAll(" ", "-")}`
      }
      onClick={onPress}
    >
      {children ?? presentation.label}
    </button>
  ),
}));
vi.mock("@/screens/workspace/use-file-tab-menu", () => ({
  useFileTabMenu: () => ({ menuEntries: [], openWith: { pages: [], trigger: null } }),
}));
vi.mock("@/file-panels", () => ({
  useFilePanelOpenWithMenu: () => ({ pages: [], trigger: null }),
}));
vi.mock("@/screens/workspace/workspace-tab-trailing-accessory", () => ({
  MobileTabTrailingAccessory: () => null,
}));
vi.mock("@/screens/workspace/workspace-tab-menu", () => ({
  buildWorkspaceTabMenuEntries: () => [],
}));
vi.mock("lucide-react-native", async (importOriginal) => importOriginal());

import { CompactWorkspaceHeader, MobileWorkspaceTabSwitcher } from "./compact-workspace-header";

const agentTab: WorkspaceTabDescriptor = {
  key: "agent-a",
  tabId: "agent-a",
  kind: "agent",
  target: { kind: "agent", agentId: "agent-a" },
};
const terminalTab: WorkspaceTabDescriptor = {
  key: "terminal-a",
  tabId: "terminal-a",
  kind: "terminal",
  target: { kind: "terminal", terminalId: "terminal-a" },
};

function tabActions() {
  return {
    onCopyResumeCommand: vi.fn(),
    onCopyAgentId: vi.fn(),
    onCopyTerminalId: vi.fn(),
    onCopyFilePath: vi.fn(),
    onReloadAgent: vi.fn(),
    onRenameTab: vi.fn(),
    onCloseTab: vi.fn(),
    onCloseTabsAbove: vi.fn(),
    onCloseTabsBelow: vi.fn(),
    onCloseOtherTabs: vi.fn(),
  };
}

function ExplorerAction({ onPress }: { onPress: () => void }) {
  return (
    <button type="button" aria-label="Toggle explorer" onClick={onPress}>
      explorer
    </button>
  );
}

const noop = () => undefined;

describe("compact workspace header lane AD70h", () => {
  afterEach(() => cleanup());

  it("renders the project row and explorer action inside the compact header", () => {
    const onToggleExplorer = vi.fn();
    const explorerAction = React.createElement(ExplorerAction, { onPress: onToggleExplorer });
    const tabSwitcher = React.createElement("span", { "data-testid": "tab-switcher" });
    render(
      <CompactWorkspaceHeader
        serverId="server-a"
        isLoading={false}
        title="Workspace A"
        subtitle="Project A"
        isSubtitleDistinct
        explorerAction={explorerAction}
        tabSwitcher={tabSwitcher}
        inDesktopTitlebar={false}
        headerVariant="compact"
        isRouteFocused
        isCompact
      >
        <span data-testid="header-child">tab controls</span>
      </CompactWorkspaceHeader>,
    );

    expect(screen.getByTestId("workspace-header-title").textContent).toBe("Workspace A");
    expect(screen.getByTestId("project-row").textContent).toBe("Project A");
    expect(screen.getByTestId("header-child").textContent).toBe("tab controls");
    fireEvent.click(screen.getByRole("button", { name: "Toggle explorer" }));
    expect(onToggleExplorer).toHaveBeenCalledTimes(1);
  });

  it("opens the mobile tab switcher, selects a tab, and runs footer creation actions", () => {
    const actions = tabActions();
    const onSelectSwitcherTab = vi.fn();
    const onCreateDraftTab = vi.fn();
    const onCreateTerminal = vi.fn();
    render(
      <MobileWorkspaceTabSwitcher
        tabs={[agentTab, terminalTab]}
        activeTabKey={agentTab.key}
        workspace={workspaceRef("server-a", "workspace-a")}
        onSelectSwitcherTab={onSelectSwitcherTab}
        createTerminalDisabled={false}
        onCreateDraftTab={onCreateDraftTab}
        onCreateTerminal={onCreateTerminal}
        {...actions}
      />,
    );

    fireEvent.click(screen.getByTestId("workspace-tab-switcher-trigger"));
    expect(screen.getByTestId("combobox")).not.toBeNull();
    fireEvent.click(screen.getByTestId("workspace-tab-option-terminal"));
    fireEvent.click(screen.getByTestId("workspace-tab-switcher-new-agent"));
    fireEvent.click(screen.getByTestId("workspace-tab-switcher-trigger"));
    fireEvent.click(screen.getByTestId("workspace-tab-switcher-new-terminal"));

    expect(onSelectSwitcherTab).toHaveBeenCalledWith("terminal-a");
    expect(onCreateDraftTab).toHaveBeenCalledTimes(1);
    expect(onCreateTerminal).toHaveBeenCalledTimes(1);
  });

  it("keeps terminal creation disabled while allowing tab selection", () => {
    const actions = tabActions();
    const onSelectSwitcherTab = vi.fn();
    const onCreateTerminal = vi.fn();
    render(
      <MobileWorkspaceTabSwitcher
        tabs={[agentTab, terminalTab]}
        activeTabKey={agentTab.key}
        workspace={workspaceRef("server-a", "workspace-a")}
        onSelectSwitcherTab={onSelectSwitcherTab}
        createTerminalDisabled
        onCreateDraftTab={noop}
        onCreateTerminal={onCreateTerminal}
        {...actions}
      />,
    );

    fireEvent.click(screen.getByTestId("workspace-tab-switcher-trigger"));
    fireEvent.click(screen.getByTestId("workspace-tab-option-terminal"));
    fireEvent.click(screen.getByTestId("workspace-tab-switcher-new-terminal"));

    expect(onSelectSwitcherTab).toHaveBeenCalledWith("terminal-a");
    expect(screen.getByTestId("workspace-tab-switcher-new-terminal")).toHaveProperty(
      "disabled",
      true,
    );
    expect(onCreateTerminal).not.toHaveBeenCalled();
  });
});
