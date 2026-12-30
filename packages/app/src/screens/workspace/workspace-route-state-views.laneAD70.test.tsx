/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceRouteState } from "./workspace-route-state";

interface HostProps {
  children?: React.ReactNode;
  testID?: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  onPress?: () => void;
  Platform?: unknown;
  StyleSheet?: unknown;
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
    NativeModules: {},
    Text: ({ children, testID }: HostProps) => <span data-testid={testID}>{children}</span>,
    View: ({ children, testID, accessibilityLabel }: HostProps) => (
      <div data-testid={testID} aria-label={accessibilityLabel}>
        {children}
      </div>
    ),
  };
});
vi.mock("lucide-react-native", () => {
  const Icon = () => <span />;
  return { ArrowLeftToLine: Icon, RotateCw: Icon, Settings: Icon };
});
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
vi.mock("react-native-unistyles", async (importOriginal) => importOriginal());
vi.mock("@/screens/workspace/use-enter-to-unarchive.web", () => ({
  useEnterToUnarchive: () => undefined,
}));
vi.mock("@/archived-workspaces", () => ({
  useArchivedWorkspace: () => ({ workspace: null, isLoading: false, error: null }),
}));
vi.mock("@/components/ui/loading-state", () => ({
  LoadingState: ({
    testID,
    accessibilityLabel,
    hideSpinner,
  }: {
    testID?: string;
    accessibilityLabel?: string;
    hideSpinner?: boolean;
  }) => (
    <div data-testid={testID} aria-label={accessibilityLabel}>
      {hideSpinner ? null : <span data-testid="loading-spinner" />}
    </div>
  ),
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="loading-spinner" />,
}));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: HostProps) => <div>{children}</div>,
  TooltipContent: ({ children }: HostProps) => <div>{children}</div>,
  TooltipTrigger: ({ children }: HostProps) => <div>{children}</div>,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onPress, disabled, testID }: HostProps) => (
    <button type="button" data-testid={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/utils/daemons", () => ({
  formatConnectionStatus: (status: string) => `status:${status}`,
}));

import { renderWorkspaceRouteGate } from "./workspace-route-state-views";

const actions = {
  onRetryHost: vi.fn(),
  onManageHost: vi.fn(),
  onDismissMissingWorkspace: vi.fn(),
  onRecoverWorkspace: vi.fn(),
  onRetryRecoveryInspection: vi.fn(),
  onUnarchiveWorkspace: vi.fn(),
};

function renderState(state: WorkspaceRouteState) {
  return render(
    <div>
      {renderWorkspaceRouteGate({ serverId: "server-a", state, isRouteFocused: true, actions })}
    </div>,
  );
}

describe("workspace route gate lane AD", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows connection progress and host identity while the workspace is loading", () => {
    renderState({ kind: "loading", hostName: "Build host", waitingFor: "connection" });

    expect(screen.getByTestId("loading-spinner")).not.toBeNull();
    expect(screen.getByLabelText("workspace.route.connecting")).not.toBeNull();
  });

  it("keeps missing and unavailable workspaces actionable through the back action", () => {
    renderState({ kind: "missing", hostName: "Build host" });
    fireEvent.click(screen.getByRole("button", { name: "common.actions.back" }));
    expect(actions.onDismissMissingWorkspace).toHaveBeenCalledTimes(1);

    cleanup();
    renderState({
      kind: "recoveryUnavailable",
      hostName: "Build host",
      message: "The workspace directory cannot be recreated.",
    });
    expect(screen.getByText("The workspace directory cannot be recreated.")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "common.actions.back" }));
    expect(actions.onDismissMissingWorkspace).toHaveBeenCalledTimes(2);
  });

  it("shows recovery details and disables duplicate restore while recovery is running", () => {
    renderState({
      kind: "archived",
      hostName: "Build host",
      recovery: {
        kind: "recoverable",
        recovery: {
          kind: "recoverable",
          workspaceId: "workspace-a",
          workspaceName: "Feature branch",
          action: "restore",
          branch: "feature/login",
        },
        phase: "ready",
        error: null,
      },
    });

    expect(screen.getByTestId("workspace-archived-name").textContent).toBe("Feature branch");
    expect(screen.getByTestId("workspace-archived-branch").textContent).toContain("feature/login");
    fireEvent.click(screen.getByTestId("workspace-recovery-action"));
    expect(actions.onUnarchiveWorkspace).toHaveBeenCalledTimes(1);

    cleanup();
    renderState({
      kind: "archived",
      hostName: "Build host",
      recovery: {
        kind: "recoverable",
        recovery: {
          kind: "recoverable",
          workspaceId: "workspace-a",
          workspaceName: "Feature branch",
          action: "restore",
          branch: "feature/login",
        },
        phase: "unarchiving",
        error: null,
      },
    });
    expect(screen.getByTestId("workspace-recovery-action")).not.toBeNull();
    expect(screen.getByText("workspace.route.recovery.unarchivingAction")).not.toBeNull();
  });

  it("exposes retry and host-management actions when the host is unreachable", () => {
    renderState({
      kind: "unreachable",
      hostName: "Build host",
      connectionStatus: "offline",
      helloRejection: null,
      lastError: "transport closed",
    });

    expect(screen.getByText("workspace.route.hostOffline:Build host")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "common.actions.retry" }));
    fireEvent.click(screen.getByRole("button", { name: "workspace.route.manageHost" }));
    expect(actions.onRetryHost).toHaveBeenCalledTimes(1);
    expect(actions.onManageHost).toHaveBeenCalledTimes(1);
  });
});
