/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Dimensions: {
    get: () => ({ width: 1024, height: 768 }),
    addEventListener: () => ({ remove() {} }),
  },
  Platform: {
    OS: "web",
    select: <T,>(values: { web?: T; default?: T }) => values.web ?? values.default,
  },
  View: React.forwardRef<
    HTMLDivElement,
    {
      children?: React.ReactNode;
      testID?: string;
      accessibilityLabel?: string;
      accessibilityRole?: React.AriaRole;
      tabIndex?: number;
      onPointerEnter?: React.PointerEventHandler<HTMLDivElement>;
      onPointerLeave?: React.PointerEventHandler<HTMLDivElement>;
    }
  >(function View(
    {
      children,
      testID,
      accessibilityLabel,
      accessibilityRole,
      tabIndex,
      onPointerEnter,
      onPointerLeave,
    },
    ref,
  ) {
    return (
      <div
        ref={ref}
        data-testid={testID}
        aria-label={accessibilityLabel}
        role={accessibilityRole}
        tabIndex={tabIndex}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
      >
        {children}
      </div>
    );
  }),
}));
vi.mock("react-native-reanimated", () => ({
  FadeIn: { duration: () => ({}) },
  FadeOut: { duration: () => ({}) },
  default: { View: "div" },
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => new Proxy({}, { get: () => ({}) }) },
}));
vi.mock("@/constants/platform", () => ({ isWeb: true, isNative: false }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/hooks/pointer-capabilities", () => ({
  usePointerCapabilities: () => ({ finePointer: true }),
}));
vi.mock("@/components/retained-panel", () => ({ useRetainedPanelActive: () => true }));
vi.mock("@/hooks/use-hover-safe-zone", () => ({ useHoverSafeZone: () => undefined }));
vi.mock("@/hooks/hover-safe-zone-tracker", () => ({ computeHoverBridgeRect: () => null }));
vi.mock("@/components/ui/floating-panel-portal", () => ({
  useFloatingPanelPortalHostName: () => undefined,
}));
vi.mock("@/lib/overlay-root", () => ({
  getOverlayRoot: () => document.body,
  OverlayLayerProvider: ({ children }: { children?: React.ReactNode }) => children,
  useOverlayLayer: () => 10,
}));
vi.mock("@/keyboard", () => ({
  useOverlayRegistration: ({
    onKeyDown,
  }: {
    onKeyDown: (event: { key: string; preventDefault: () => void }) => boolean;
  }) => ({
    ref: (node: HTMLElement | null) => {
      if (!node) return;
      node.addEventListener("keydown", (event) => {
        onKeyDown({ key: event.key, preventDefault: () => event.preventDefault() });
      });
    },
    actionScope: null,
  }),
}));
vi.mock("@gorhom/portal", () => ({
  Portal: ({ children }: { children?: React.ReactNode }) => children,
  usePortal: () => ({ removePortal: () => undefined }),
}));
vi.mock("@/components/ui/floating", () => ({
  FloatingSurface: React.forwardRef<
    HTMLDivElement,
    {
      children?: React.ReactNode;
      testID?: string;
      onLayout?: () => void;
      role?: React.AriaRole;
      accessibilityLabel?: string;
      style?: React.CSSProperties;
    }
  >(function FloatingSurface({ children, testID, onLayout, ...props }, ref) {
    React.useEffect(() => onLayout?.(), [onLayout]);
    return (
      <div
        ref={ref}
        data-testid={testID}
        role={props.role}
        aria-label={props.accessibilityLabel}
        style={props.style}
      >
        {children}
      </div>
    );
  }),
}));

import { HoverCard, HoverCardContent, HoverCardTrigger } from "./hover-card";

beforeEach(() => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.useFakeTimers();
  Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      x: 100,
      y: 100,
      left: 100,
      right: 180,
      top: 100,
      bottom: 130,
      width: 80,
      height: 30,
    }),
  });
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, value: 180 });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, value: 80 });
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    value: () => {
      let finish: (() => void) | null = null;
      return {
        cancel: vi.fn(),
        get onfinish() {
          return finish;
        },
        set onfinish(callback: (() => void) | null) {
          finish = callback;
          callback?.();
        },
      };
    },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function renderCard(disabled = false) {
  return render(
    <HoverCard disabled={disabled}>
      <HoverCardTrigger focusable accessibilityLabel="Show details">
        <button type="button">Trigger</button>
      </HoverCardTrigger>
      <HoverCardContent placement="bottom" testID="hover-card-content" accessibilityLabel="Details">
        <button type="button">Card action</button>
      </HoverCardContent>
    </HoverCard>,
  );
}

describe("HoverCard upstream behavior", () => {
  it("opens after pointer entry and stays mounted while pointer re-enters during close grace", () => {
    renderCard();
    const trigger = screen.getByLabelText("Show details");

    fireEvent.pointerOver(trigger);
    expect(screen.getByTestId("hover-card-content")).not.toBeNull();

    fireEvent.pointerLeave(trigger);
    vi.advanceTimersByTime(50);
    fireEvent.pointerOver(trigger);
    vi.advanceTimersByTime(100);

    expect(screen.getByTestId("hover-card-content")).not.toBeNull();
  });

  it("cleans up the mounted card when the parent disables it", () => {
    const view = renderCard();
    const trigger = screen.getByLabelText("Show details");
    fireEvent.pointerOver(trigger);
    expect(screen.getByTestId("hover-card-content")).not.toBeNull();

    view.rerender(
      <HoverCard disabled>
        <HoverCardTrigger focusable accessibilityLabel="Show details">
          <button type="button">Trigger</button>
        </HoverCardTrigger>
        <HoverCardContent placement="bottom" testID="hover-card-content">
          Details
        </HoverCardContent>
      </HoverCard>,
    );
    expect(screen.queryByTestId("hover-card-content")).toBeNull();
  });

  it("does not mount content while disabled and closes when disabled after opening", () => {
    const view = renderCard(true);
    const trigger = screen.getByLabelText("Show details");
    fireEvent.pointerOver(trigger);
    expect(screen.queryByTestId("hover-card-content")).toBeNull();

    view.rerender(
      <HoverCard>
        <HoverCardTrigger focusable accessibilityLabel="Show details">
          <button type="button">Trigger</button>
        </HoverCardTrigger>
        <HoverCardContent placement="bottom" testID="hover-card-content">
          Details
        </HoverCardContent>
      </HoverCard>,
    );
    fireEvent.pointerOver(screen.getByLabelText("Show details"));
    expect(screen.getByTestId("hover-card-content")).not.toBeNull();
  });

  it("opens from keyboard focus and Escape closes the mounted card", () => {
    renderCard();
    const trigger = screen.getByLabelText("Show details");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(screen.getByTestId("hover-card-content")).not.toBeNull();

    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(screen.queryByTestId("hover-card-content")).toBeNull();
  });
});
