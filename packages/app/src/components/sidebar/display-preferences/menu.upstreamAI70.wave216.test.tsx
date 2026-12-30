/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { preferenceState } = vi.hoisted(() => ({
  preferenceState: {
    grouping: "project" as "project" | "none",
    titleSource: "title" as "title" | "branch",
    showBackground: false,
    rowItems: {
      branch: false,
      project: false,
      host: true,
      changeRequest: true,
      services: true,
      labels: true,
      waitingCount: true,
      heartbeats: true,
    },
    checksDisplay: "iconAndText" as "iconAndText" | "icon" | "none",
    trailing: "diff" as "diff" | "timestamp" | "none",
    persisted: [] as string[],
    errors: [] as string[],
    failNextPersist: false,
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  View: ({ children, style }: { children?: React.ReactNode; style?: unknown }) =>
    React.createElement("div", { style }, children),
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
  withUnistyles: <Props extends Record<string, unknown>>(Component: React.ComponentType<Props>) =>
    Component,
}));

vi.mock("lucide-react-native/icons/captions", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/circle", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/circle-check", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/circle-dashed", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/clock", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/diff", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/eye-off", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/folder", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/git-branch", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/git-pull-request", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/globe", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/heart-pulse", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/hourglass", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/list", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/list-filter", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/server", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/settings-2", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/tag", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/type", () => ({ default: () => null }));

vi.mock("@/components/ui/icon-button-chrome", () => ({
  iconButtonChromeHitSlop: () => undefined,
  useIconButtonChromeGlyphSize: () => 14,
  useIconButtonChromeStyle: () => undefined,
}));
vi.mock("@/components/ui/icon-color", () => ({ foregroundIconColorMapping: () => ({}) }));
vi.mock("@/components/ui/control-geometry", () => ({ bySizing: () => ({}), TOUCH_TARGET: 44 }));
vi.mock("@/components/hosts/host-menu-item", () => ({ HostMenuItem: () => null }));
vi.mock("@/components/project-icon-view", () => ({ ProjectIconView: () => null }));
vi.mock("@/plugins/icons", () => ({ PluginIconView: () => null }));
vi.mock("@/workspace-labels/swatch", () => ({ WorkspaceLabelDot: () => null }));
vi.mock("@/workspace-labels/manager-modal", () => ({
  WorkspaceLabelManagerModal: () => null,
}));
vi.mock("@/runtime/host-runtime", () => ({ useHosts: () => [] }));
vi.mock("@/components/sidebar/workspaces/model", () => ({
  useSidebarDisplayModel: () => ({
    allProjects: [],
    resolvedProjectFilters: [],
    resolvedLabelFilter: { labels: [] },
    workspaceSortSupported: true,
  }),
}));
vi.mock("@/projects/icons", () => ({ useProjectIcons: () => new Map() }));
vi.mock("@/workspace-labels", () => ({ useWorkspaceLabelProjection: () => ({ labels: [] }) }));
vi.mock("@/utils/sidebar-project-row-model", () => ({
  resolveSidebarProjectIconTargets: () => [],
}));
vi.mock("@/utils/project-display-name", () => ({
  projectIconPlaceholderLabelFromDisplayName: (name: string) => name,
}));

vi.mock("./model", () => ({
  useSidebarDisplayPreferences: () => ({
    showBackground: preferenceState.showBackground,
    toggleBackground: () => {
      preferenceState.showBackground = !preferenceState.showBackground;
      preferenceState.persisted.push(`background:${preferenceState.showBackground}`);
    },
    grouping: preferenceState.grouping,
    workspaceSort: "name",
    setWorkspaceSort: (sort: string) => preferenceState.persisted.push(`sort:${sort}`),
    setGrouping: (mode: "project" | "none") => {
      if (preferenceState.failNextPersist) {
        preferenceState.failNextPersist = false;
        preferenceState.errors.push("grouping persistence failed");
        return;
      }
      preferenceState.grouping = mode;
      preferenceState.persisted.push(`grouping:${mode}`);
    },
    titleSource: preferenceState.titleSource,
    setTitleSource: (source: "title" | "branch") => {
      preferenceState.titleSource = source;
      preferenceState.persisted.push(`title:${source}`);
    },
    rowItems: preferenceState.rowItems,
    toggleRowItem: (item: keyof typeof preferenceState.rowItems) => {
      preferenceState.rowItems[item] = !preferenceState.rowItems[item];
      preferenceState.persisted.push(`row:${item}:${preferenceState.rowItems[item]}`);
    },
    pluginRowBadgeItems: [],
    isPluginRowBadgeItemVisible: () => false,
    togglePluginRowBadgeItem: () => undefined,
    checksDisplay: preferenceState.checksDisplay,
    setChecksDisplay: (display: "iconAndText" | "icon" | "none") => {
      preferenceState.checksDisplay = display;
      preferenceState.persisted.push(`checks:${display}`);
    },
    trailing: preferenceState.trailing,
    toggleTrailing: (choice: "diff" | "timestamp") => {
      preferenceState.trailing = preferenceState.trailing === choice ? "none" : choice;
      preferenceState.persisted.push(`trailing:${preferenceState.trailing}`);
    },
    hostFilters: [],
    toggleHostFilter: () => undefined,
    clearHostFilters: () => undefined,
    projectFilters: [],
    toggleProjectFilter: () => undefined,
    clearProjectFilters: () => undefined,
    labelFilter: { labels: [] },
    toggleLabelFilter: () => undefined,
    clearLabelFilter: () => undefined,
  }),
}));

vi.mock("@/components/ui/menu", () => ({
  MenuRoot: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  MenuTrigger: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <button data-testid={testID} type="button">
      {children}
    </button>
  ),
  MenuSurface: ({
    children,
    pages,
    testID,
  }: {
    children?: React.ReactNode;
    pages?: readonly { id: string; content: React.ReactNode }[];
    testID?: string;
  }) => (
    <div data-testid={testID}>
      {children}
      {pages?.map((page) => (
        <div data-testid={`menu-page-${page.id}`} key={page.id}>
          {page.content}
        </div>
      ))}
    </div>
  ),
  MenuItem: ({
    children,
    onSelect,
    testID,
    disabled,
  }: {
    children?: React.ReactNode;
    onSelect?: () => void;
    testID?: string;
    disabled?: boolean;
  }) => (
    <button data-testid={testID} type="button" disabled={disabled} onClick={onSelect}>
      {children}
    </button>
  ),
  MenuSeparator: ({ testID }: { testID?: string }) => <hr data-testid={testID} />,
  MenuSubTrigger: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <button data-testid={testID} type="button">
      {children}
    </button>
  ),
}));

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  value: true,
  configurable: true,
});

const { SidebarDisplayPreferencesMenu } = await import("./menu");

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  preferenceState.grouping = "project";
  preferenceState.titleSource = "title";
  preferenceState.showBackground = false;
  preferenceState.checksDisplay = "iconAndText";
  preferenceState.trailing = "diff";
  preferenceState.persisted = [];
  preferenceState.errors = [];
  preferenceState.failNextPersist = false;
  preferenceState.rowItems.host = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(<SidebarDisplayPreferencesMenu variant="capsule" />);
  });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

function button(testID: string): HTMLButtonElement {
  const element = container?.querySelector<HTMLButtonElement>(`[data-testid="${testID}"]`);
  if (!element) throw new Error(`Missing ${testID}`);
  return element;
}

function buttonWithText(text: string): HTMLButtonElement {
  const buttons = container?.querySelectorAll<HTMLButtonElement>("button") ?? [];
  for (const candidate of buttons) {
    if (candidate.textContent === text) return candidate;
  }
  throw new Error(`Missing button with text ${text}`);
}

describe("SidebarDisplayPreferencesMenu upstream AI70 Wave216", () => {
  it("mounts all preference pages and persists grouping, title, row, checks, trailing, and background toggles", () => {
    expect(button("sidebar-display-preferences-menu")).not.toBeNull();
    expect(button("sidebar-display-preferences-content")).not.toBeNull();

    act(() => {
      button("sidebar-grouping-none").click();
      button("sidebar-workspace-title-source-branch").click();
      button("sidebar-row-item-host").click();
      button("sidebar-checks-display-icon").click();
      button("sidebar-workspace-trailing-timestamp").click();
      buttonWithText("sidebar.display.showBackground").click();
    });

    expect(preferenceState.persisted).toEqual([
      "grouping:none",
      "title:branch",
      "row:host:false",
      "checks:icon",
      "trailing:timestamp",
      "background:true",
    ]);
  });

  it("recovers after a persistence failure without losing a later selection", () => {
    preferenceState.failNextPersist = true;
    act(() => {
      button("sidebar-grouping-none").click();
    });
    expect(preferenceState.errors).toEqual(["grouping persistence failed"]);
    expect(preferenceState.persisted).toEqual([]);
    expect(preferenceState.grouping).toBe("project");

    act(() => {
      button("sidebar-grouping-none").click();
    });
    expect(preferenceState.errors).toEqual(["grouping persistence failed"]);
    expect(preferenceState.persisted).toEqual(["grouping:none"]);
    expect(preferenceState.grouping).toBe("none");
  });
});
