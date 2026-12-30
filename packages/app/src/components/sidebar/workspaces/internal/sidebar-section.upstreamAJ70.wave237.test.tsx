/** @vitest-environment jsdom */

import React, { type ReactNode, useCallback } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
vi.hoisted(() => {
  Object.assign(globalThis, { __DEV__: false, IS_REACT_ACT_ENVIRONMENT: true });
});

const stores = { selectionStore: { subscribeKeys: () => () => {}, getEffectiveKey: () => null } };
vi.mock("expo-router", () => ({ router: { navigate: vi.fn() } }));
vi.mock("expo-constants", () => ({ default: { expoConfig: null } }));
vi.mock("react-native-reanimated", () => ({}));
vi.mock("react-native-gesture-handler", () => ({}));
vi.mock("@/constants/platform", () => ({ isWeb: true, isNative: false }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    Platform: {
      ...actual.Platform,
      OS: "web",
      select: (options: { web?: unknown; default?: unknown }) => options.web ?? options.default,
    },
    View: ({
      children,
      testID,
      accessibilityLabel,
      ...props
    }: {
      children?: ReactNode;
      testID?: string;
      accessibilityLabel?: string;
      [key: string]: unknown;
    }) => (
      <div {...props} data-testid={testID} aria-label={accessibilityLabel}>
        {children}
      </div>
    ),
    Text: ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) => (
      <span {...props}>{children}</span>
    ),
  };
});
vi.mock("lucide-react-native/icons/plus", () => ({ default: () => null }));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => new Proxy({}, { get: () => ({}) }) },
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/components/sidebar/workspaces/internal/model-provider", () => ({
  useSidebarModelStores: () => stores,
}));
vi.mock("@/components/sidebar/workspaces/internal/sidebar-header", () => ({
  SidebarHeader: ({
    header,
    onToggleFold,
    testID,
  }: {
    header: { title: string; fold: unknown; testID: string };
    onToggleFold: (fold: unknown) => void;
    testID?: string;
  }) => {
    const handleToggle = useCallback(() => onToggleFold(header.fold), [header.fold, onToggleFold]);
    return (
      <button type="button" data-testid={testID} onClick={handleToggle}>
        {header.title}
      </button>
    );
  },
}));
vi.mock("./sidebar-workspace-row", () => ({
  SidebarWorkspaceRow: ({
    row,
    onToggleWorkspacePin,
  }: {
    row: { key: string };
    onToggleWorkspacePin?: (key: string) => void;
  }) => {
    const handlePin = useCallback(
      () => onToggleWorkspacePin?.(row.key),
      [onToggleWorkspacePin, row.key],
    );
    return (
      <button type="button" data-testid={`workspace-row-${row.key}`} onClick={handlePin}>
        {row.key}
      </button>
    );
  },
}));
vi.mock("@/components/sidebar/sidebar-group-link", () => ({
  SidebarShowMoreLink: ({
    onPress,
    testID,
    hiddenCount,
  }: {
    onPress?: () => void;
    testID?: string;
    hiddenCount: number;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      Show {hiddenCount}
    </button>
  ),
  SidebarGroupLink: () => null,
}));
vi.mock("@/components/sidebar/sidebar-section-header", () => ({
  SidebarSectionBody: ({ children }: { children?: ReactNode }) => (
    <div data-testid="section-body">{children}</div>
  ),
}));
vi.mock("@/components/sidebar/empty-states", () => ({
  SidebarFilterEmptyState: () => <div data-testid="filter-empty">Clear filters</div>,
  SidebarProjectEmptyState: ({
    onAddProject,
    onImportSession,
  }: {
    onAddProject?: () => void;
    onImportSession?: () => void;
  }) => (
    <div data-testid="project-empty">
      <button type="button" onClick={onAddProject}>
        Add
      </button>
      <button type="button" onClick={onImportSession}>
        Import
      </button>
    </div>
  ),
}));
vi.mock("@/components/sidebar-agent-list-skeleton", () => ({
  SidebarAgentListSkeleton: () => <div data-testid="loading-empty">Loading</div>,
}));
vi.mock("@/components/sidebar/sidebar-list-scroll", () => ({
  useSidebarGroupReveal: () => ({ ref: () => {}, onLayout: () => {}, expanding: vi.fn() }),
}));
vi.mock("@/components/sidebar/workspaces/internal/sidebar-drag-sequence", () => ({
  SidebarDragSequence: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/utils/host-routes", () => ({ buildNewWorkspaceRoute: () => "/new" }));
vi.mock("@/utils/sidebar-project-row-model", () => ({
  resolveProjectCreateHost: () => ({
    serverId: "server",
    iconWorkingDir: "/repo",
    projectId: "project",
  }),
}));
vi.mock("@/components/sidebar/sidebar-group-visibility", () => ({
  resolveSidebarGroupVisibility: (rows: unknown) =>
    rows ?? {
      leading: null,
      items: [],
      listTestID: null,
      order: null,
      more: null,
    },
}));
vi.mock("@/hooks/use-sidebar-workspace-pin", () => ({
  useSidebarWorkspacePinController: () => vi.fn(),
}));
vi.mock("@/components/sidebar/sidebar-group-header", () => ({ sidebarGroupStyles: {} }));
vi.mock("@/components/draggable-list", () => ({
  DraggableList: ({
    data,
    renderItem,
  }: {
    data: readonly unknown[];
    renderItem: (info: { item: unknown }) => ReactNode;
  }) => (
    <>
      {data.map((item) => (
        <React.Fragment key={JSON.stringify(item)}>{renderItem({ item })}</React.Fragment>
      ))}
    </>
  ),
}));

import { SidebarSectionView } from "./sidebar-section";
import type { SidebarSection } from "./types";

const callbacks = {
  onToggleFold: vi.fn(),
  onToggleMore: vi.fn(),
  onReorderRows: vi.fn(),
  onReorderSections: vi.fn(),
  onToggleWorkspacePin: vi.fn(),
  onAddProject: vi.fn(),
  onImportSession: vi.fn(),
};
function section(overrides: Partial<SidebarSection> = {}): SidebarSection {
  return {
    key: "section",
    orderKey: null,
    expandKey: null,
    header: null,
    rows: null,
    body: [],
    layout: "section",
    ...overrides,
  };
}
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("SidebarSectionView upstream behavior", () => {
  test("renders visible rows and forwards row pin callbacks", () => {
    const { getByTestId } = render(
      <SidebarSectionView
        section={section({
          rows: {
            kind: "all",
            items: [{ key: "ws-1", project: null, hostBadge: null, canPin: true }],
            listTestID: "rows",
            order: null,
          },
          testID: "section",
        })}
        callbacks={callbacks}
      />,
    );
    expect(getByTestId("workspace-row-ws-1").textContent).toBe("ws-1");
    act(() => fireEvent.click(getByTestId("workspace-row-ws-1")));
    expect(callbacks.onToggleWorkspacePin).toHaveBeenCalledTimes(1);
  });
  test("renders the clear-filters empty state", () => {
    const { getByTestId } = render(
      <SidebarSectionView
        section={section({ body: [{ kind: "empty", view: "clearFilters" }] })}
        callbacks={callbacks}
      />,
    );
    expect(getByTestId("filter-empty").textContent).toBe("Clear filters");
  });

  test("renders the loading empty state", () => {
    const { getByTestId } = render(
      <SidebarSectionView
        section={section({ body: [{ kind: "empty", view: "loading" }] })}
        callbacks={callbacks}
      />,
    );
    expect(getByTestId("loading-empty").textContent).toBe("Loading");
  });

  test("runs add and import callbacks from the project empty state", () => {
    const { getByText: findText } = render(
      <SidebarSectionView
        section={section({ body: [{ kind: "empty", view: "addOrImport" }] })}
        callbacks={callbacks}
      />,
    );
    act(() => fireEvent.click(findText("Add")));
    act(() => fireEvent.click(findText("Import")));
    expect(callbacks.onAddProject).toHaveBeenCalledTimes(1);
    expect(callbacks.onImportSession).toHaveBeenCalledTimes(1);
  });

  test("renders a group section with an accessible row and callbacks isolated", () => {
    const { getByTestId } = render(
      <SidebarSectionView
        section={section({
          layout: "group",
          testID: "group-section",
          body: [{ kind: "empty", view: "clearFilters" }],
          accessibilityLabel: "Workspace group",
        })}
        callbacks={callbacks}
      />,
    );
    expect(getByTestId("group-section").getAttribute("aria-label")).toBe("Workspace group");
    expect(getByTestId("filter-empty").textContent).toBe("Clear filters");
  });
});
