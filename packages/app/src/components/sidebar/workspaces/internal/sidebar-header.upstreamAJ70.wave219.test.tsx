/** @vitest-environment jsdom */

import React, { type ReactNode } from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

vi.hoisted(() => {
  Object.assign(globalThis, { __DEV__: false });
});
const longPressMocks = vi.hoisted(() => ({
  pressIn: vi.fn(),
  touchMove: vi.fn(),
  pressOut: vi.fn(),
}));
const sectionHeaderProps = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));

const selectionStore = { getRawServerId: () => "server-a" };

vi.mock("react-native", () => ({
  Platform: {
    OS: "web",
    select: (options: { web?: unknown; default?: unknown }) => options.web ?? options.default,
  },
  NativeModules: {},
  Dimensions: { get: () => ({ width: 1280, height: 800 }) },
  View: ({
    children,
    testID,
    ...props
  }: {
    children?: ReactNode;
    testID?: string;
    [key: string]: unknown;
  }) => (
    <div {...props} data-testid={testID}>
      {children}
    </div>
  ),
  Text: ({
    children,
    testID,
    numberOfLines: _numberOfLines,
    ...props
  }: {
    children?: ReactNode;
    testID?: string;
    numberOfLines?: number;
    [key: string]: unknown;
  }) => (
    <span {...props} data-testid={testID}>
      {children}
    </span>
  ),
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => new Proxy({}, { get: () => ({}) }) },
  withUnistyles: (component: unknown) => component,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("expo-router", () => ({ router: { navigate: vi.fn() } }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/constants/platform", () => ({ isWeb: true, isNative: false }));
vi.mock("@/hooks/hover-reveal", () => ({ useRevealsWithoutHover: () => false }));
vi.mock("@/hooks/use-is-local-daemon", () => ({ useLocalDaemonServerId: () => "server-a" }));
vi.mock("@/components/sidebar/workspaces/internal/model-provider", () => ({
  useSidebarModelStores: () => ({ selectionStore }),
}));
vi.mock("@/components/sidebar/use-long-press-drag-interaction", () => ({
  useLongPressDragInteraction: () => ({
    didLongPressRef: { current: false },
    handlePressIn: longPressMocks.pressIn,
    handleTouchMove: longPressMocks.touchMove,
    handlePressOut: longPressMocks.pressOut,
  }),
}));
vi.mock("@/components/ui/density-icon", () => ({ DensityIcon: () => null }));
vi.mock("@/components/sidebar/workspaces/internal/projection", () => ({
  resolveNoProjectCreateServerId: () => "server-a",
}));
vi.mock("@/components/sidebar/sidebar-group-header", () => ({
  SidebarGroupChevron: () => null,
  SidebarGroupNewWorkspaceButton: ({
    onPress,
    testID,
  }: {
    onPress?: () => void;
    testID?: string;
  }) => (
    <span data-testid={testID} onClick={onPress}>
      New
    </span>
  ),
  SidebarInlineChevron: () => null,
  sidebarGroupStyles: {},
}));
vi.mock("@/components/sidebar/sidebar-section-header", () => ({
  SidebarSectionHeader: ({
    title,
    onToggle,
    testID,
    actions,
    ...props
  }: {
    title: string;
    onToggle: () => void;
    testID: string;
    actions?: ReactNode;
    [key: string]: unknown;
  }) => {
    sectionHeaderProps.current = { title, onToggle, testID, actions, ...props };
    return (
      <>
        <button type="button" data-testid={testID} onClick={onToggle}>
          {title}
        </button>
        {actions}
      </>
    );
  },
}));
vi.mock("@/components/sidebar/display-preferences/menu", () => ({
  SIDEBAR_DISPLAY_MENU_TRIGGER_SIZE: 20,
  SidebarDisplayPreferencesMenu: () => (
    <button type="button" data-testid="display-preferences">
      Display
    </button>
  ),
}));
vi.mock("@/components/sidebar/project-leading-visual", () => ({
  ProjectLeadingVisual: () => null,
}));
vi.mock("@/components/sidebar/sidebar-metrics", () => ({ sectionActionSlot: () => ({}) }));
vi.mock("@/components/sidebar/sidebar-row-backdrop", () => ({
  getSidebarRowBackdrop: () => "surface0",
}));
vi.mock("@/components/status-ring/waiting", () => ({ WaitingRingIcon: () => null }));
vi.mock("@/components/status-ring/waiting", () => ({ WaitingRingIcon: () => null }));
vi.mock("@/components/ui/context-menu", () => ({
  ContextMenu: ({ children }: { children?: ReactNode }) => children,
  ContextMenuContent: ({ children }: { children?: ReactNode }) => children,
  ContextMenuTrigger: ({
    children,
    onPress,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    testID?: string;
  }) => (
    <div data-testid={testID} onClick={onPress}>
      {children}
    </div>
  ),
}));
vi.mock("@/components/ui/control-geometry", () => ({ controlSizingForLayout: () => "pointer" }));
vi.mock("@/components/ui/menu/menu-pointer", () => ({ isHoverPointer: () => false }));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => children,
  TooltipContent: () => null,
  TooltipTrigger: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/components/sidebar/project-actions", () => ({
  ProjectKebabMenu: () => null,
  ProjectMenuItems: () => null,
}));
vi.mock("@/projects/use-remove-project", () => ({
  useRemoveProject: () => ({ isRemoving: false, removeProject: vi.fn() }),
}));
vi.mock("@/styles/density", () => ({
  densityIconProps: () => ({}),
  densityIconBox: () => 16,
}));
vi.mock("@/utils/host-routes", () => ({ buildNewWorkspaceRoute: () => "/new-workspace" }));
vi.mock("@/utils/sidebar-project-row-model", () => ({
  resolveProjectCreateHost: () => ({
    serverId: "server-a",
    iconWorkingDir: "/repo",
    projectId: "project-a",
  }),
}));
vi.mock("@/utils/status-dot-color", () => ({ getStatusDotColor: () => "red" }));
vi.mock("@/components/icons/no-project-folder-icon", () => ({ NoProjectFolderIcon: () => null }));
vi.mock("@/components/icons/pie-circle-icon", () => ({ PieCircleIcon: () => null }));
vi.mock("lucide-react-native/icons/circle-alert", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/circle-check", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/circle-x", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/server", () => ({ default: () => null }));
vi.mock("@/components/ui/press-highlight", () => ({
  PressHighlight: ({
    children,
    onPress,
    onPressIn,
    onTouchMove,
    onPressOut,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    onPressIn?: () => void;
    onTouchMove?: () => void;
    onPressOut?: () => void;
    testID?: string;
  }) => (
    <button
      type="button"
      data-testid={testID}
      onClick={onPress}
      onMouseDown={onPressIn}
      onMouseMove={onTouchMove}
      onMouseUp={onPressOut}
    >
      {children}
    </button>
  ),
}));

import { router } from "expo-router";
import { SidebarHeader } from "./sidebar-header";
import type { Header } from "./types";

function header(overrides: Partial<Header> = {}): Header {
  return {
    level: "section",
    title: "Workspaces",
    label: "Workspaces",
    mark: null,
    fold: { kind: "workspaces" },
    collapsed: false,
    chevron: "afterTitle",
    displayMenu: false,
    create: null,
    menu: null,
    testID: "header",
    ...overrides,
  };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("SidebarHeader mounted behavior", () => {
  test("passes peek, trailing chevron, and display action state to a section header", () => {
    const { getByTestId } = render(
      <SidebarHeader
        header={header({ displayMenu: true, chevron: "trailing" })}
        onToggleFold={vi.fn()}
        peek
      />,
    );
    expect(sectionHeaderProps.current).toMatchObject({ peek: true, chevron: "trailing" });
    expect(getByTestId("display-preferences").textContent).toBe("Display");
  });

  test("toggles an already-expanded plain group without calling expand", () => {
    const onToggleFold = vi.fn();
    const { getByTestId } = render(
      <SidebarHeader
        header={header({
          level: "group",
          collapsed: false,
          testID: "expanded-group",
          fold: { kind: "group", key: "group-a" },
        })}
        onToggleFold={onToggleFold}
      />,
    );
    act(() => fireEvent.click(getByTestId("expanded-group")));
    expect(onToggleFold).toHaveBeenCalledWith({ kind: "group", key: "group-a" });
  });

  test("wires drag touch movement into a draggable group header", () => {
    longPressMocks.touchMove.mockClear();
    const { getByTestId } = render(
      <SidebarHeader
        header={header({ level: "group", testID: "drag-group" })}
        onToggleFold={vi.fn()}
        drag={vi.fn()}
      />,
    );
    act(() => fireEvent.mouseMove(getByTestId("drag-group")));
    expect(longPressMocks.touchMove).toHaveBeenCalledTimes(1);
  });

  test("creates an in-project workspace on the selected capable host", () => {
    const onBeforeCreateNavigate = vi.fn();
    const onToggleFold = vi.fn();
    const { getByTestId } = render(
      <SidebarHeader
        header={header({
          level: "group",
          title: "Project",
          testID: "project-header",
          create: {
            kind: "inProject",
            fallbackHost: { serverId: "server-a", iconWorkingDir: "/repo", projectId: "project-a" },
            connectedHosts: [
              { serverId: "server-a", iconWorkingDir: "/repo", projectId: "project-a" },
            ],
            displayName: "Project",
            testID: "create-project-workspace",
            ghostTestID: "ghost-create-project-workspace",
          },
        })}
        onToggleFold={onToggleFold}
        onBeforeCreateNavigate={onBeforeCreateNavigate}
      />,
    );

    act(() => fireEvent.click(getByTestId("create-project-workspace")));
    expect(onBeforeCreateNavigate).toHaveBeenCalledTimes(1);
    expect(router.navigate).toHaveBeenCalledWith("/new-workspace");
  });

  test("routes menu-backed project headers through the same fold action", () => {
    const onToggleFold = vi.fn();
    const onExpand = vi.fn();
    const { getByTestId } = render(
      <SidebarHeader
        header={header({
          level: "group",
          title: "Project",
          testID: "menu-project-header",
          menu: { viewKey: "project-a", projectName: "Project", hosts: [] },
          collapsed: true,
          fold: { kind: "project", viewKey: "project-a" },
        })}
        onToggleFold={onToggleFold}
        onExpand={onExpand}
      />,
    );

    act(() => fireEvent.click(getByTestId("menu-project-header")));
    expect(onExpand).toHaveBeenCalledTimes(1);
    expect(onToggleFold).toHaveBeenCalledWith({ kind: "project", viewKey: "project-a" });
  });

  test.each([
    ["host", { kind: "host" }],
    ["folder", { kind: "folder" }],
    ["running", { kind: "bucket", bucket: "running" }],
    ["failed", { kind: "bucket", bucket: "failed" }],
  ] as const)("mounts the %s group mark without losing the row action", (_name, mark) => {
    const onToggleFold = vi.fn();
    const { getByTestId } = render(
      <SidebarHeader
        header={header({ level: "group", title: "Marked", testID: `marked-${_name}`, mark })}
        onToggleFold={onToggleFold}
      />,
    );
    act(() => fireEvent.click(getByTestId(`marked-${_name}`)));
    expect(onToggleFold).toHaveBeenCalledWith({ kind: "workspaces" });
  });
});
