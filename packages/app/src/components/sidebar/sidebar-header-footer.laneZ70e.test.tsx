/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act } from "@testing-library/react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, getByTestId } from "@testing-library/dom";
import { resolveCloseAgentTabPolicy } from "@/subagents/close-tab-policy";

type AdapterStyle = React.CSSProperties | false | null | undefined | AdapterStyle[];
function flattenStyle(style: AdapterStyle): React.CSSProperties {
  if (!style || typeof style !== "object") return {};
  if (!Array.isArray(style)) return style;
  return style.reduce<React.CSSProperties>(
    (result, item) => Object.assign(result, flattenStyle(item)),
    {},
  );
}

vi.mock("react-native", () => {
  const View = ({
    children,
    style,
    testID,
    pointerEvents,
    ...props
  }: React.HTMLAttributes<HTMLDivElement> & {
    style?: AdapterStyle;
    testID?: string;
    pointerEvents?: string;
  }) =>
    React.createElement(
      "div",
      {
        ...props,
        style: flattenStyle(style),
        "data-testid": testID,
        "data-pointer-events": pointerEvents,
      },
      children,
    );
  const Text = ({
    children,
    style,
    testID,
    ...props
  }: React.HTMLAttributes<HTMLSpanElement> & { style?: AdapterStyle; testID?: string }) =>
    React.createElement(
      "span",
      { ...props, style: flattenStyle(style), "data-testid": testID },
      children,
    );
  const Pressable = ({
    children,
    onPress,
    testID,
    accessibilityLabel,
    accessibilityRole,
    style,
    ...props
  }: Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children" | "style"> & {
    children?:
      | React.ReactNode
      | ((state: { hovered: boolean; pressed: boolean }) => React.ReactNode);
    onPress?: () => void;
    testID?: string;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    style?: AdapterStyle;
  }) => {
    const content =
      typeof children === "function" ? children({ hovered: false, pressed: false }) : children;
    return React.createElement(
      "button",
      {
        ...props,
        type: "button",
        style: flattenStyle(style),
        "data-testid": testID,
        "aria-label": accessibilityLabel,
        role: accessibilityRole,
        onClick: onPress,
      },
      content,
    );
  };
  return {
    View,
    Text,
    Pressable,
    Platform: {
      OS: "web",
      select: (options: { web?: unknown; default?: unknown }) => options.web ?? options.default,
    },
  };
});
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: () =>
      new Proxy(
        {
          highlight: {},
          visible: { backgroundColor: "rgb(1, 2, 3)" },
          iconSpacer: (size: number) => ({ width: size }),
          iconSpacerCompact: (size: number) => ({ width: size }),
        },
        { get: (target, key) => target[key as keyof typeof target] ?? (() => ({})) },
      ),
  },
  withUnistyles: (component: unknown) => component,
}));
vi.mock("@/components/ui/density-icon", () => ({ DensityIcon: () => null }));
vi.mock("@/components/ui/shortcut", () => ({ Shortcut: () => null }));
vi.mock("@/components/ui/press-row", () => ({
  PressRow: ({
    children,
    actions,
    onPress,
    pressTestID,
    accessibilityLabel,
    accessibilityRole,
    "aria-selected": ariaSelected,
    ...props
  }: {
    children?: ReactNode | ((state: { hovered: boolean; pressed: boolean }) => ReactNode);
    actions?: ReactNode;
    onPress?: () => void;
    pressTestID?: string;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    "aria-selected"?: boolean;
  }) => {
    const content =
      typeof children === "function" ? children({ hovered: false, pressed: false }) : children;
    return (
      <div {...props}>
        <button
          type="button"
          data-testid={pressTestID}
          aria-label={accessibilityLabel}
          aria-selected={ariaSelected}
          role={accessibilityRole}
          onClick={onPress}
        >
          {content}
        </button>
        {actions}
      </div>
    );
  },
}));
vi.mock("@/components/ui/press-highlight", () => ({
  PressHighlight: ({
    children,
    onPress,
    testID,
  }: {
    children?: ReactNode | ((state: { hovered: boolean; pressed: boolean }) => ReactNode);
    onPress?: () => void;
    testID?: string;
  }) => {
    const content =
      typeof children === "function" ? children({ hovered: false, pressed: false }) : children;
    return (
      <button type="button" data-testid={testID} onClick={onPress}>
        {content}
      </button>
    );
  },
}));
vi.mock("@/components/ui/control-geometry", () => ({
  controlSizingForLayout: () => "pointer",
  sectionHeaderHitSlop: () => 0,
  bySizing: (value: { pointer: number }) => value.pointer,
  iconSizeFor: () => 16,
  TOOLBAR_CONTROL_HEIGHT: 32,
  mapLayout: (value: number, transform: (value: number) => number) => ({
    touch: transform(value),
    pointer: transform(value),
  }),
  TOUCH_TARGET: 44,
}));
vi.mock("@/components/sidebar/sidebar-group-header", () => ({
  SidebarGroupChevron: () => null,
  SidebarInlineChevron: () => null,
  sidebarGroupStyles: {},
}));
vi.mock("@/hooks/hover-reveal", () => ({ useRevealsWithoutHover: () => false }));
vi.mock("@/constants/layout", () => ({
  HEADER_INNER_HEIGHT: 40,
  HEADER_INNER_HEIGHT_MOBILE: 36,
  useIsCompactFormFactor: () => false,
}));
vi.mock("@/constants/platform", () => ({ isWeb: true, isNative: false }));
vi.mock("@/styles/density", () => ({
  density: { iconButton: 32, rowHeight: 32, tightRowHeight: 28 },
  TIGHT_ROW_HEIGHTS: { pointer: 28, touch: 44 },
  densityIconBox: () => 16,
}));
vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal()),
  useTranslation: () => ({
    t: (key: string, values?: { count?: number }) => {
      if (key === "sidebar.workspace.actions.showMoreCount")
        return `Show ${values?.count ?? 0} more`;
      if (key === "sidebar.workspace.actions.showLess") return "Show less";
      return key;
    },
  }),
}));

import { SidebarFooterIconHighlight } from "./sidebar-footer-icon-highlight";
import { SidebarShowMoreLink } from "./sidebar-group-link";
import { SidebarHeaderRow } from "./sidebar-header-row";
import { SidebarSectionHeader } from "./sidebar-section-header";

const TRAILING_ACTION = <span data-testid="trailing">Manage</span>;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
function mount(element: React.ReactElement) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(element));
  return container;
}
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe("sidebar header and footer mounted interactions", () => {
  it("renders an active header and invokes its visible row action", () => {
    const onPress = vi.fn();
    const host = mount(
      <SidebarHeaderRow
        icon={null}
        label="Workspaces"
        onPress={onPress}
        isActive
        testID="workspaces-header"
      />,
    );
    const button = getByTestId(host, "workspaces-header");
    expect(button.textContent).toContain("Workspaces");
    expect(button.getAttribute("aria-selected")).toBe("true");
    act(() => fireEvent.click(button));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("keeps trailing header actions outside the row button while forwarding their press", () => {
    const onPress = vi.fn();
    const host = mount(
      <SidebarHeaderRow
        icon={null}
        label="Projects"
        onPress={onPress}
        testID="projects-header"
        trailing={TRAILING_ACTION}
      />,
    );
    const trailing = getByTestId(host, "trailing");
    expect(trailing.closest("button")).not.toBe(getByTestId(host, "projects-header"));
    act(() => fireEvent.click(trailing));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("expands a mounted section header and exposes its current title", () => {
    const onToggle = vi.fn();
    const host = mount(
      <SidebarSectionHeader title="Recent" collapsed onToggle={onToggle} testID="recent" />,
    );
    expect(getByTestId(host, "recent").textContent).toContain("Recent");
    act(() => fireEvent.click(getByTestId(host, "recent")));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("toggles the mounted show-more link label and callback", () => {
    const onPress = vi.fn();
    const host = mount(
      <SidebarShowMoreLink expanded={false} hiddenCount={3} onPress={onPress} testID="show-more" />,
    );
    expect(getByTestId(host, "show-more").textContent).toContain("Show 3 more");
    act(() => fireEvent.click(getByTestId(host, "show-more")));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("passes footer pointerEvents to the DOM layer and retains visible highlight style", () => {
    const host = mount(
      <>
        <SidebarFooterIconHighlight visible={false} />
        <SidebarFooterIconHighlight visible />
      </>,
    );
    const highlights = host.querySelectorAll("div");
    expect(highlights).toHaveLength(2);
    expect(highlights[0]?.getAttribute("data-pointer-events")).toBe("none");
    expect(highlights[1]?.getAttribute("style") ?? "").toContain("background-color");
  });
});

describe("sidebar close policy retained migration behavior", () => {
  it("keeps root, live child, archived child, and missing-parent policies explicit", () => {
    expect(resolveCloseAgentTabPolicy(null)).toEqual({ kind: "archive-on-close" });
    expect(
      resolveCloseAgentTabPolicy({
        serverId: "host",
        workspaceId: "ws",
        parentAgentId: null,
        labels: {},
      }),
    ).toEqual({ kind: "archive-on-close" });
    expect(
      resolveCloseAgentTabPolicy(
        { serverId: "host", workspaceId: "ws", parentAgentId: "parent", labels: {} },
        { workspaceId: "ws", archivedAt: null },
      ),
    ).toEqual({ kind: "layout-only" });
    expect(
      resolveCloseAgentTabPolicy({
        serverId: "host",
        workspaceId: "ws",
        parentAgentId: "child",
        labels: {},
      }),
    ).toEqual({ kind: "archive-on-close" });
  });
});
