/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import {
  useWorkspaceSetupStore,
  type WorkspaceSetupSnapshot,
} from "@/stores/workspace-setup-store";
import { setupPanelRegistration } from "./setup-panel";

const hostState = vi.hoisted(() => ({
  supportsObservation: true,
  supportsRun: true,
  client: null as {
    runWorkspaceSetup: (workspaceId: string) => Promise<{ error: string | null }>;
    observeWorkspaceSetup: (workspaceId: string) => {
      subscribe: (handlers: Record<string, (value: never) => void>) => () => void;
      release: () => Promise<void>;
    };
  } | null,
}));

vi.mock("@/panels/pane-context", () => ({
  usePaneContext: () => ({
    workspace: { serverId: "server-1", workspaceId: "workspace-1", key: "server-1:workspace-1" },
    target: { kind: "setup", workspaceId: "workspace-1" },
  }),
}));
vi.mock("@/components/retained-panel", () => ({ useRetainedPanelActive: () => true }));
vi.mock("@/hooks/use-app-visible", () => ({ useAppActivelyVisible: () => true }));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) =>
    feature === "workspaceSetupObservation" ? hostState.supportsObservation : hostState.supportsRun,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => hostState.client,
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => React.createElement("span", { "data-testid": "setup-loading" }),
}));
vi.mock("@/components/ui/alert", () => ({
  Alert: ({
    children,
    description,
    title,
    testID,
  }: {
    children?: React.ReactNode;
    description?: string;
    title?: string;
    testID?: string;
  }) =>
    React.createElement(
      "div",
      { "data-testid": testID },
      title ? React.createElement("strong", null, title) : null,
      description ? React.createElement("span", null, description) : null,
      children,
    ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    loading,
    onPress,
  }: {
    children?: React.ReactNode;
    loading?: boolean;
    onPress?: () => void;
  }) =>
    React.createElement(
      "button",
      { type: "button", disabled: loading, onClick: onPress },
      children,
    ),
}));

void testI18n;

const setupKey = buildWorkspaceTabPersistenceKey({
  serverId: "server-1",
  workspaceId: "workspace-1",
});
if (!setupKey) throw new Error("setup persistence key missing");

function snapshot(overrides: Partial<WorkspaceSetupSnapshot> = {}): WorkspaceSetupSnapshot {
  return {
    workspaceId: "workspace-1",
    status: "running",
    error: null,
    detail: {
      type: "worktree_setup",
      worktreePath: "/repo/worktree",
      branchName: "feature/setup",
      log: "",
      commands: [
        {
          index: 0,
          command: "npm run build",
          cwd: "/repo/worktree",
          status: "running",
          exitCode: null,
          durationMs: 1500,
          log: "progress 0%\rprogress 50%",
        },
        {
          index: 1,
          command: "npm test",
          cwd: "/repo/worktree",
          status: "completed",
          exitCode: 0,
          durationMs: 61_000,
          log: "all tests passed",
        },
      ],
    },
    blockedSource: undefined,
    updatedAt: 1,
    ...overrides,
  };
}

function renderPanel() {
  const Component = setupPanelRegistration.component;
  return render(<Component />);
}

beforeEach(() => {
  hostState.supportsObservation = true;
  hostState.supportsRun = true;
  hostState.client = null;
  useWorkspaceSetupStore.setState({ snapshots: {} });
  vi.stubGlobal("React", React);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("workspace setup panel", () => {
  it("shows the host upgrade warning when observation is unsupported", () => {
    hostState.supportsObservation = false;

    renderPanel();

    expect(screen.getByTestId("workspace-setup-status").textContent).toBe(
      "Waiting for setup output",
    );
    expect(screen.getByText("Update the host to view workspace setup details")).not.toBeNull();
    expect(screen.queryByTestId("setup-loading")).toBeNull();
  });

  it("renders command status, auto-expands running output, and processes carriage returns", () => {
    useWorkspaceSetupStore.setState({ snapshots: { [setupKey]: snapshot() } });

    renderPanel();

    expect(screen.getByTestId("workspace-setup-status").textContent).toBe("Running");
    expect(screen.getByText("npm run build")).not.toBeNull();
    expect(screen.getByText("1s")).not.toBeNull();
    expect(screen.getByTestId("workspace-setup-log").textContent).toContain("progress 50%");
    expect(screen.getByTestId("workspace-setup-log").textContent).not.toContain("progress 0%");

    fireEvent.click(screen.getByRole("button", { name: "npm run build1s" }));
    expect(screen.queryByTestId("workspace-setup-log")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "npm run build1s" }));
    expect(screen.getByTestId("workspace-setup-log").textContent).toContain("progress 50%");
  });

  it("shows completed empty state and blocked setup retry failures as actionable UI", async () => {
    useWorkspaceSetupStore.setState({
      snapshots: {
        [setupKey]: snapshot({
          status: "blocked",
          detail: { ...snapshot().detail, commands: [] },
          blockedSource: {
            kind: "change_request",
            forge: "github",
            number: 42,
            headRepository: "contributor/project",
          },
        }),
      },
    });
    hostState.client = {
      runWorkspaceSetup: vi.fn(async () => ({ error: "Host rejected setup" })),
      observeWorkspaceSetup: () => ({
        subscribe: () => () => undefined,
        release: async () => undefined,
      }),
    };

    renderPanel();

    expect(screen.getByTestId("workspace-setup-blocked").textContent).toContain(
      "Setup was not run",
    );
    fireEvent.click(screen.getByRole("button", { name: "Run setup" }));
    await waitFor(() => expect(screen.getByText("Host rejected setup")).not.toBeNull());

    act(() => {
      useWorkspaceSetupStore.setState({
        snapshots: {
          [setupKey]: snapshot({
            status: "completed",
            detail: { ...snapshot().detail, commands: [] },
            blockedSource: undefined,
          }),
        },
      });
    });
    expect(screen.getByTestId("workspace-setup-status").textContent).toBe("Completed");
    expect(screen.getByLabelText("No setup commands ran for this workspace")).not.toBeNull();
  });
});
