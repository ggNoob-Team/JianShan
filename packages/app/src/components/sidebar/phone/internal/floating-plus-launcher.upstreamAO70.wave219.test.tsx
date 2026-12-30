/** @vitest-environment jsdom */

import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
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

interface GesturePoint {
  x: number;
  y: number;
}

type GestureMethod = (...args: GestureArgument[]) => GestureChain;
type GestureArgument = boolean | number | object | string | undefined;

interface GestureChain {
  activateAfterLongPress: GestureMethod;
  blocksExternalGesture: GestureMethod;
  maxDistance: GestureMethod;
  maxPointers: GestureMethod;
  onEnd(callback: (event: GesturePoint, success: boolean) => void): GestureChain;
  onFinalize(callback: () => void): GestureChain;
  onStart(callback: () => void): GestureChain;
  onTouchesCancelled: GestureMethod;
  onTouchesDown: GestureMethod;
  onTouchesMove: GestureMethod;
  onTouchesUp: GestureMethod;
  onUpdate(callback: (event: GesturePoint) => void): GestureChain;
  shouldCancelWhenOutside: GestureMethod;
}

interface GestureCallbacks {
  onEnd?: (event: { x: number; y: number }, success: boolean) => void;
  onFinalize?: () => void;
  onStart?: () => void;
  onUpdate?: (event: { x: number; y: number }) => void;
}

const mocks = vi.hoisted(() => ({
  combos: [] as Array<Record<string, string | null>>,
  panCallbacks: { current: null as GestureCallbacks | null },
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
  const makeGesture = (capturePan = false): GestureChain => {
    const chain: GestureChain = {
      activateAfterLongPress: () => chain,
      blocksExternalGesture: () => chain,
      maxDistance: () => chain,
      maxPointers: () => chain,
      onEnd: (callback: (event: GesturePoint, success: boolean) => void) => {
        if (capturePan) {
          mocks.panCallbacks.current = { ...mocks.panCallbacks.current, onEnd: callback };
        }
        return chain;
      },
      onFinalize: (callback: () => void) => {
        if (capturePan) {
          mocks.panCallbacks.current = { ...mocks.panCallbacks.current, onFinalize: callback };
        }
        return chain;
      },
      onStart: (callback: () => void) => {
        if (capturePan) {
          mocks.panCallbacks.current = { ...mocks.panCallbacks.current, onStart: callback };
        }
        return chain;
      },
      onTouchesCancelled: () => chain,
      onTouchesDown: () => chain,
      onTouchesMove: () => chain,
      onTouchesUp: () => chain,
      onUpdate: (callback: (event: GesturePoint) => void) => {
        if (capturePan) {
          mocks.panCallbacks.current = { ...mocks.panCallbacks.current, onUpdate: callback };
        }
        return chain;
      },
      shouldCancelWhenOutside: () => chain,
    };
    return chain;
  };
  return {
    Gesture: {
      Exclusive: (pan: GestureChain) => pan,
      Pan: () => makeGesture(true),
      Tap: () => makeGesture(),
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
vi.mock("react-native-worklets", () => ({
  scheduleOnRN: (...args: [() => void] | [(index: number) => void, number]) => {
    if (args.length === 1) {
      args[0]();
      return;
    }
    args[0](args[1]);
  },
}));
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
vi.mock("./use-recent-project-combos", () => ({ useRecentProjectCombos: () => mocks.combos }));

import { FloatingPlusLauncher } from "./floating-plus-launcher";

beforeEach(() => {
  mocks.combos = [];
  mocks.panCallbacks.current = null;
  mocks.routerPush.mockReset();
  mocks.tapNewWorkspace.mockReset();
  mocks.beforeNavigate.mockReset();
});

afterEach(() => cleanup());

describe("FloatingPlusLauncher upstream AO70 Wave219", () => {
  it("opens the recent-project scrub state and launches the hit pill on release", () => {
    mocks.combos = [
      {
        key: "synthetic-host:synthetic-project",
        serverId: "synthetic-host",
        hostLabel: "Synthetic host",
        projectId: "synthetic-project",
        projectViewKey: "synthetic-project",
        projectName: "Synthetic project",
        sourceDirectory: "/synthetic/project",
        iconDataUri: null,
        hostBadge: null,
      },
    ];
    render(
      <FloatingPlusLauncher
        bottomSafeArea={0}
        accessibilityLabel="New workspace"
        onTapNewWorkspace={mocks.tapNewWorkspace}
        onBeforeNavigate={mocks.beforeNavigate}
      />,
    );

    expect(screen.getByTestId("floating-pill-stack")).not.toBeNull();
    expect(screen.getByTestId("floating-pill-synthetic-host:synthetic-project")).not.toBeNull();
    const callbacks = mocks.panCallbacks.current;
    expect(callbacks).not.toBeNull();
    callbacks?.onStart?.();
    callbacks?.onUpdate?.({ x: 20, y: -30 });
    callbacks?.onEnd?.({ x: 20, y: -30 }, true);
    callbacks?.onFinalize?.();

    expect(mocks.beforeNavigate).toHaveBeenCalledTimes(1);
    expect(mocks.routerPush).toHaveBeenCalledWith("/synthetic-new-workspace");
  });

  it("cancels a scrub released outside the pill corridor without navigating", () => {
    mocks.combos = [
      {
        key: "synthetic-host:synthetic-project",
        serverId: "synthetic-host",
        hostLabel: "Synthetic host",
        projectId: "synthetic-project",
        projectViewKey: "synthetic-project",
        projectName: "Synthetic project",
        sourceDirectory: "/synthetic/project",
        iconDataUri: null,
        hostBadge: null,
      },
    ];
    render(
      <FloatingPlusLauncher
        bottomSafeArea={0}
        accessibilityLabel="New workspace"
        onTapNewWorkspace={mocks.tapNewWorkspace}
        onBeforeNavigate={mocks.beforeNavigate}
      />,
    );

    const callbacks = mocks.panCallbacks.current;
    expect(callbacks).not.toBeNull();
    callbacks?.onStart?.();
    callbacks?.onUpdate?.({ x: 20, y: 40 });
    callbacks?.onEnd?.({ x: 20, y: 40 }, true);
    callbacks?.onFinalize?.();

    expect(mocks.beforeNavigate).not.toHaveBeenCalled();
    expect(mocks.routerPush).not.toHaveBeenCalled();
  });
});
