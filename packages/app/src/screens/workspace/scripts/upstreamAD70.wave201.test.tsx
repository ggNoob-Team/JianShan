/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

interface HostProps {
  children?: ReactNode;
  testID?: string;
  disabled?: boolean;
  onPress?: () => void;
  onSelect?: () => void;
  onOpenChange?: (open: boolean) => void;
  accessibilityLabel?: string;
}
interface RenderHostProps extends Omit<HostProps, "children"> {
  children?: ReactNode | ((state: { hovered: boolean }) => ReactNode);
}

vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    Pressable: ({ children, testID, disabled, onPress, accessibilityLabel }: RenderHostProps) => (
      <button
        type="button"
        data-testid={testID}
        disabled={disabled}
        aria-label={accessibilityLabel}
        onClick={onPress}
      >
        {typeof children === "function" ? children({ hovered: false }) : children}
      </button>
    ),
    Text: ({ children, testID }: HostProps) => <span data-testid={testID}>{children}</span>,
    View: ({ children, testID }: HostProps) => <div data-testid={testID}>{children}</div>,
  };
});
vi.mock("react-native-unistyles", async (importOriginal) => importOriginal());
vi.mock("lucide-react-native", async (importOriginal) => importOriginal());
vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  return { ...actual, useTranslation: () => ({ t: (key: string) => key }) };
});
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="loading" />,
}));
vi.mock("@/components/ui/menu/menu-geometry", () => ({ MENU_ITEM_HEIGHT: 36 }));
vi.mock("@/components/ui/control-geometry", () => ({ HEADER_CONTROL_HEIGHT: 32 }));
vi.mock("@/components/ui/icon-color", () => ({ extraMutedIconColorMapping: () => ({}) }));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: RenderHostProps) => (
    <div>{typeof children === "function" ? children({ hovered: false }) : children}</div>
  ),
  TooltipContent: ({ children, testID }: HostProps) => <span data-testid={testID}>{children}</span>,
  TooltipTrigger: ({ children }: RenderHostProps) => (
    <div>{typeof children === "function" ? children({ hovered: false }) : children}</div>
  ),
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: HostProps) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: HostProps) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children, testID, accessibilityLabel }: HostProps) => (
    <div data-testid={testID} aria-label={accessibilityLabel}>
      {children}
    </div>
  ),
  DropdownMenuItem: ({ children, onSelect, testID, disabled }: HostProps) => (
    <button type="button" data-testid={testID} disabled={disabled} onClick={onSelect}>
      {children}
    </button>
  ),
  DropdownMenuSubTrigger: ({ children, testID }: HostProps) => (
    <button type="button" data-testid={testID}>
      {children}
    </button>
  ),
  DropdownMenuHint: ({ children }: HostProps) => <span>{children}</span>,
  useDropdownMenuClose: () => vi.fn(),
  useDropdownMenuSubTrigger: () => ({ onPress: vi.fn(), ref: { current: null } }),
}));
vi.mock("./tunnel-picker-page", () => ({ TunnelProvidersPage: () => null }));
vi.mock("./script-marks", () => ({
  ScriptIcon: () => <span />,
  ExitCodeBadge: ({ code }: { code: number }) => <span>{code}</span>,
}));
vi.mock("./script-status", () => ({ scriptToneColorMapping: () => () => ({}) }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn() }));
vi.mock("@/utils/open-service-url", () => ({ openServiceUrl: vi.fn() }));
vi.mock("@/utils/workspace-script-links", () => ({
  stripUrlProtocol: (url: string) => url.replace(/^https?:\/\//, ""),
}));

import { WorkspaceScriptsButton } from "./workspace-scripts-button";
import type { WorkspaceScriptActions } from "./use-workspace-script-actions";

const stoppedScript = {
  scriptName: "build",
  lifecycle: "stopped" as const,
  exitCode: null,
  command: "npm run build",
  type: "script" as const,
  hostname: "localhost",
  port: null,
  proxyUrl: null,
  health: null,
  terminalId: null,
};
const runningScript = {
  scriptName: "dev",
  lifecycle: "running" as const,
  exitCode: null,
  command: "npm run dev",
  type: "script" as const,
  hostname: "localhost",
  port: null,
  proxyUrl: null,
  health: null,
  terminalId: "terminal-dev",
};

type ScriptActions = WorkspaceScriptActions;
function actions(overrides: Partial<ScriptActions> = {}): ScriptActions {
  return {
    start: vi.fn(),
    stop: vi.fn(),
    restart: vi.fn(),
    isStartPending: false,
    isStopPending: false,
    isOpeningTunnel: () => false,
    isClosingTunnel: () => false,
    getTunnelError: () => null,
    resolveLocalLink: () => null,
    supportsTunnels: false,
    tunnelProviders: [],
    tunnelProvidersStatus: "idle",
    tunnelProvidersError: null,
    loadTunnelProviders: vi.fn(),
    openTunnel: vi.fn(),
    getTunnelProviderLabel: () => "",

    copyUrl: vi.fn(),
    closeTunnel: vi.fn(),
    ...overrides,
  };
}

describe("workspace scripts button upstream AD70", () => {
  afterEach(() => cleanup());

  it("mounts a stopped script row and starts it through the menu action", () => {
    const scriptActions = actions();
    render(<WorkspaceScriptsButton actions={scriptActions} scripts={[stoppedScript]} />);
    fireEvent.click(screen.getByTestId("workspace-scripts-start-build"));
    expect(scriptActions.start).toHaveBeenCalledWith("build");
  });

  it("keeps a pending start disabled instead of launching a duplicate script", () => {
    const scriptActions = actions({ isStartPending: true });
    render(<WorkspaceScriptsButton actions={scriptActions} scripts={[stoppedScript]} />);
    const row = screen.getByTestId("workspace-scripts-start-build");
    expect(row).toHaveProperty("disabled", true);
    fireEvent.click(row);
    expect(scriptActions.start).not.toHaveBeenCalled();
  });

  it("renders running scripts as navigable rows without offering a second start", () => {
    const scriptActions = actions();
    render(<WorkspaceScriptsButton actions={scriptActions} scripts={[runningScript]} />);
    expect(screen.getByText("dev")).not.toBeNull();
    expect(screen.queryByTestId("workspace-script-dev-run")).toBeNull();
  });
});
