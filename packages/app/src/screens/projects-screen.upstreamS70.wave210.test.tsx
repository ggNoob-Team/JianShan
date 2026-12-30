/** @vitest-environment jsdom */

import React, { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  projects: [] as Array<{
    viewKey: string;
    hosts: Array<{ serverId: string; projectId: string; projectName: string }>;
  }>,
  hostErrors: [] as Array<{ serverId: string; serverName: string; message: string }>,
  isLoading: false,
  openProjectSettings: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { hostName?: string; message?: string }) =>
      values?.hostName ? `${values.hostName}: ${values.message ?? ""}` : key,
  }),
}));
vi.mock("react-native", () => ({
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  Pressable: ({
    children,
    onPress,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({ spinnerColor: { color: "#aaa" } }) },
  withUnistyles: (component: React.ComponentType<Record<string, unknown>>) => component,
}));
vi.mock("lucide-react-native/icons/arrow-down", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/arrow-up", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/grip-vertical", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/trash", () => ({ default: () => null }));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({
    projects: state.projects,
    hostErrors: state.hostErrors,
    isLoading: state.isLoading,
  }),
}));
vi.mock("@/projects/icons", () => ({ useProjectIcons: () => new Map() }));
vi.mock("@/projects/icon-target", () => ({ createProjectIconTarget: () => null }));
vi.mock("@/hooks/sidebar-workspaces-view-model", () => ({
  appendMissingOrderKeys: ({ currentOrder }: { currentOrder: string[] }) => currentOrder,
  applyStoredOrdering: ({ items }: { items: unknown[] }) => items,
}));
vi.mock("@/stores/sidebar-order-store", () => ({
  useSidebarOrderStore: (selector: (state: unknown) => unknown) =>
    selector({ projectOrder: [], getProjectOrder: () => [], setProjectOrder: vi.fn() }),
}));
vi.mock("@/utils/sidebar-reorder", () => ({
  hasVisibleOrderChanged: () => false,
  mergeWithRemainder: ({ reorderedVisibleKeys }: { reorderedVisibleKeys: string[] }) =>
    reorderedVisibleKeys,
}));
vi.mock("@/components/draggable-list", () => ({
  DraggableList: ({
    data,
    renderItem,
    testID,
  }: {
    data: unknown[];
    renderItem: (input: {
      item: unknown;
      index: number;
      drag: () => void;
      isActive: boolean;
    }) => ReactNode;
    testID?: string;
  }) => (
    <div data-testid={testID}>
      {data.map((item, index) => {
        const key =
          typeof item === "object" && item !== null && "project" in item
            ? String((item as { project: { viewKey: string } }).project.viewKey)
            : String(item);
        return (
          <React.Fragment key={key}>
            {renderItem({ item, index, drag: () => {}, isActive: false })}
          </React.Fragment>
        );
      })}
    </div>
  ),
  DraggableListHandle: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/components/project-icon-view", () => ({ ProjectIconView: () => null }));
vi.mock("@/components/settings", () => ({
  SettingsCard: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SettingsDetailRow: ({
    children,
    label,
    onPress,
    testID,
  }: {
    children?: ReactNode;
    label: string;
    onPress?: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      <span>{label}</span>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    testID,
    disabled,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    testID?: string;
    disabled?: boolean;
  }) => (
    <button type="button" data-testid={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="projects-loading-spinner" />,
}));
vi.mock("@/components/sidebar/project-actions", () => ({
  useSidebarProjectRemove: () => ({ isRemovingProject: false, handleRemoveProject: vi.fn() }),
}));
vi.mock("@/styles/theme", () => ({ ICON_SIZE: { sm: 16 } }));
vi.mock("@/styles/settings", () => ({ settingsStyles: { card: {} } }));
vi.mock("@/navigation/settings-navigation", () => ({
  openProjectSettings: state.openProjectSettings,
}));

import ProjectsScreen from "./projects-screen";

describe("ProjectsScreen upstream recovery workflow", () => {
  beforeEach(() => {
    state.projects = [
      {
        viewKey: "project-a",
        hosts: [{ serverId: "host-a", projectId: "repo-a", projectName: "Alpha" }],
      },
    ];
    state.hostErrors = [];
    state.isLoading = false;
    state.openProjectSettings.mockReset();
  });
  afterEach(() => cleanup());

  it("keeps a project actionable while its host error is visible", () => {
    state.hostErrors = [{ serverId: "host-a", serverName: "Alpha host", message: "offline" }];
    render(<ProjectsScreen serverId="host-a" />);
    expect(screen.getByTestId("projects-host-errors").textContent).toContain("Alpha host: offline");
    fireEvent.click(screen.getByTestId("project-row-project-a"));
    expect(state.openProjectSettings).toHaveBeenCalledWith("host-a", "repo-a");
  });

  it("shows loading feedback instead of an empty list before the first response", () => {
    state.projects = [];
    state.isLoading = true;
    render(<ProjectsScreen serverId="host-a" />);
    expect(screen.getByTestId("projects-loading-spinner")).not.toBeNull();
    expect(screen.queryByTestId("projects-draggable-list")).toBeNull();
  });
});
