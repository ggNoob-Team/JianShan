/** @vitest-environment jsdom */

import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface MockTheme {
  borderRadius: Record<string, number>;
  colors: Record<string, string>;
  fontSize: Record<string, number>;
  fontWeight: Record<string, string>;
  opacity: Record<number, number>;
  shadow: Record<string, object>;
  spacing: Record<number, number>;
}

type GestureArgument = boolean | number | object | string | undefined;
type GestureMethod = (...args: GestureArgument[]) => GestureChain;

interface GestureChain {
  activateAfterLongPress: GestureMethod;
  blocksExternalGesture: GestureMethod;
  maxDistance: GestureMethod;
  maxPointers: GestureMethod;
  onEnd: GestureMethod;
  onFinalize: GestureMethod;
  onStart: GestureMethod;
  onTouchesCancelled: GestureMethod;
  onTouchesDown: GestureMethod;
  onTouchesMove: GestureMethod;
  onTouchesUp: GestureMethod;
  onUpdate: GestureMethod;
  shouldCancelWhenOutside: GestureMethod;
}

const mocks = vi.hoisted(() => ({
  combos: [] as Array<Record<string, string>>,
  routerPush: vi.fn(),
  tapNewWorkspace: vi.fn(),
  beforeNavigate: vi.fn(),
}));

vi.mock("expo-haptics", () => ({
  ImpactFeedbackStyle: { Medium: "medium" },
  impactAsync: vi.fn(async () => undefined),
  selectionAsync: vi.fn(async () => undefined),
}));
vi.mock("expo-router", () => ({ router: { push: mocks.routerPush } }));
vi.mock("react-native", () => ({
  StyleSheet: { absoluteFill: {}, create: <T,>(styles: T) => styles },
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  View: function MockView({
    accessibilityLabel,
    accessibilityRole,
    children,
    onAccessibilityAction,
    onClick,
    onKeyDown,
    testID,
  }: {
    accessibilityLabel?: string;
    accessibilityRole?: string;
    children?: React.ReactNode;
    onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void;
    onClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
    onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
    testID?: string;
  }) {
    const handleDoubleClick = React.useCallback(
      () => onAccessibilityAction?.({ nativeEvent: { actionName: "activate" } }),
      [onAccessibilityAction],
    );
    return (
      <div
        aria-label={accessibilityLabel}
        data-testid={testID}
        role={accessibilityRole}
        onClick={onClick}
        onKeyDown={onKeyDown}
        onDoubleClick={handleDoubleClick}
      >
        {children}
      </div>
    );
  },
}));
vi.mock("react-native-gesture-handler", () => {
  const makeGesture = (): GestureChain => {
    const chain: GestureChain = {
      activateAfterLongPress: () => chain,
      blocksExternalGesture: () => chain,
      maxDistance: () => chain,
      maxPointers: () => chain,
      onEnd: () => chain,
      onFinalize: () => chain,
      onStart: () => chain,
      onTouchesCancelled: () => chain,
      onTouchesDown: () => chain,
      onTouchesMove: () => chain,
      onTouchesUp: () => chain,
      onUpdate: () => chain,
      shouldCancelWhenOutside: () => chain,
    };
    return chain;
  };
  return {
    Gesture: {
      Exclusive: (..._gestures: GestureChain[]) => makeGesture(),
      Pan: makeGesture,
      Tap: makeGesture,
    },
    GestureDetector: ({ children }: { children?: React.ReactNode }) => children,
  };
});
vi.mock("react-native-reanimated", () => ({
  default: { View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div> },
  Easing: { out: (value: string) => value, quad: "quad" },
  useAnimatedStyle: () => ({}),
  useDerivedValue: <T,>(factory: () => T) => ({ value: factory() }),
  useSharedValue: <T,>(value: T) => ({ value }),
  withDelay: (_delay: number, value: number) => value,
  withSpring: (value: number) => value,
  withTiming: (value: number) => value,
}));
vi.mock("react-native-unistyles", () => {
  const theme: MockTheme = {
    borderRadius: new Proxy({}, { get: () => 0 }),
    colors: new Proxy({}, { get: () => "#000" }),
    fontSize: new Proxy({}, { get: () => 14 }),
    fontWeight: new Proxy({}, { get: () => "400" }),
    opacity: new Proxy({}, { get: () => 1 }),
    shadow: { md: {} },
    spacing: new Proxy({}, { get: () => 0 }),
  };
  return {
    StyleSheet: { create: (factory: (value: MockTheme) => object) => factory(theme) },
    withUnistyles: (component: React.ComponentType) => component,
  };
});
vi.mock("react-native-worklets", () => ({ scheduleOnRN: (callback: () => void) => callback() }));
vi.mock("@/components/sidebar/project-leading-visual", () => ({
  ProjectStatusIndicator: () => null,
}));
vi.mock("@/components/ui/floating-control", () => ({
  FLOATING_CHROME_BORDER_WIDTH: 1,
  FLOATING_CONTROL_SIZE: 48,
  FLOATING_GAP: 8,
  FLOATING_RAIL: 12,
  floatingChrome: () => ({}),
}));
vi.mock("@/components/ui/icon-button-chrome", () => ({
  useIconButtonChromeGlyphSize: () => 20,
}));
vi.mock("@/constants/platform", () => ({ isWeb: true }));
vi.mock("@/constants/touch-timing", () => ({ supportsTouchHaptics: false }));
vi.mock("@/hosts/host-badge", () => ({ HostBadge: () => null }));
vi.mock("@/mobile-panels/provider", () => ({ useMobilePanelGestureRefs: () => [] }));
vi.mock("@/shell-layout/provider", () => ({
  useLeadingRegionLayout: () => ({ width: 390 }),
}));
vi.mock("@/shell-layout/viewport-context", () => ({ useViewportSnapshot: () => ({ width: 390 }) }));
vi.mock("@/sidebar-nav", () => ({ builtinSidebarNavIcon: () => () => null }));
vi.mock("@/styles/unistyles-inline-style", () => ({
  inlineUnistylesStyle: (style: object) => style,
}));
vi.mock("@/utils/host-routes", () => ({
  buildNewWorkspaceRoute: () => "/synthetic-new-workspace",
}));
vi.mock("./floating-pill-geometry", () => ({ hitTestFloatingPill: () => -1 }));
vi.mock("./use-recent-project-combos", () => ({ useRecentProjectCombos: () => mocks.combos }));

import { FloatingPlusLauncher } from "./floating-plus-launcher";

function renderChildren(plusButton: React.ReactNode): React.ReactNode {
  return <div data-testid="wrapped-plus-button">{plusButton}</div>;
}

beforeEach(() => {
  mocks.combos = [];
  mocks.routerPush.mockReset();
  mocks.tapNewWorkspace.mockReset();
  mocks.beforeNavigate.mockReset();
});

afterEach(() => cleanup());

describe("FloatingPlusLauncher upstream AO70 Wave216", () => {
  it("mounts the empty launcher and activates a new workspace by click and keyboard", () => {
    render(
      <FloatingPlusLauncher
        bottomSafeArea={0}
        accessibilityLabel="New workspace"
        onTapNewWorkspace={mocks.tapNewWorkspace}
        onBeforeNavigate={mocks.beforeNavigate}
      />,
    );

    const plusButton = screen.getByTestId("sidebar-global-new-workspace");
    expect(screen.queryByTestId("floating-pill-stack")).toBeNull();
    fireEvent.click(plusButton);
    fireEvent.keyDown(plusButton, { key: "Enter" });
    fireEvent.keyDown(plusButton, { key: " " });

    expect(mocks.tapNewWorkspace).toHaveBeenCalledTimes(3);
    expect(mocks.beforeNavigate).not.toHaveBeenCalled();
  });

  it("renders the supplied bar wrapper and activates through the accessibility action", () => {
    render(
      <FloatingPlusLauncher
        bottomSafeArea={16}
        accessibilityLabel="Create synthetic workspace"
        onTapNewWorkspace={mocks.tapNewWorkspace}
        onBeforeNavigate={mocks.beforeNavigate}
      >
        {renderChildren}
      </FloatingPlusLauncher>,
    );

    expect(screen.getByTestId("wrapped-plus-button")).not.toBeNull();
    const plusButton = screen.getByTestId("sidebar-global-new-workspace");
    fireEvent.doubleClick(plusButton);

    expect(mocks.tapNewWorkspace).toHaveBeenCalledTimes(1);
    expect(plusButton.getAttribute("aria-label")).toBe("Create synthetic workspace");
  });
});
