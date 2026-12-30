/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canBeginMobilePanelGesture,
  createMobilePanelMotionState,
  getMobilePanelGesturePosition,
  isMobilePanelGestureCurrent,
  resolveMobilePanelGestureTarget,
  transitionMobilePanel,
} from "./model";
import { resolveMobilePanelGestureIntent } from "./gesture-intent";

const gestureCallbacks: Record<string, (...args: unknown[]) => unknown> = {};
const gestureMethods = {
  withRef: vi.fn(),
  enabled: vi.fn(),
  manualActivation: vi.fn(),
  onTouchesDown: vi.fn(),
  onTouchesMove: vi.fn(),
  onStart: vi.fn(),
  onUpdate: vi.fn(),
  onEnd: vi.fn(),
  onFinalize: vi.fn(),
};
for (const [name, method] of Object.entries(gestureMethods)) {
  method.mockImplementation((callback: (...args: unknown[]) => unknown) => {
    if (name.startsWith("on")) gestureCallbacks[name] = callback;
    return gestureMethods;
  });
  if (!name.startsWith("on")) method.mockReturnThis();
}
vi.mock("react-native-gesture-handler", () => ({
  Gesture: { Pan: () => gestureMethods, Native: () => gestureMethods },
  PointerType: { TOUCH: "touch" },
}));
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("react-native-reanimated", () => ({
  useSharedValue: <T>(value: T) => ({ value }),
  useDerivedValue: <T>(factory: () => T) => ({ value: factory() }),
}));
vi.mock("react-native-worklets", () => ({
  scheduleOnRN: (callback: () => void, ...args: []) => callback(...args),
  scheduleOnUI: (callback: () => void, ...args: []) => callback(...args),
}));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => true }));
vi.mock("@/constants/platform", () => ({ isWeb: true }));
vi.mock("@/contexts/horizontal-scroll-context", () => ({
  useHorizontalScrollOptional: () => null,
}));
vi.mock("@/hooks/pointer-capabilities", () => ({
  usePointerCapabilities: () => ({ touchScreen: true }),
}));
vi.mock("@/shell-layout/provider", () => ({
  useLeadingRegionLayout: () => ({ width: 400 }),
  useEffectiveOverlay: () => null,
}));
vi.mock("@/shell-layout/viewport-context", () => ({
  useViewportSnapshot: () => ({ width: 400, height: 800, safeArea: { bottom: 0 } }),
}));
const runtime = {
  beginGesture: vi.fn(() => 1),
  cancelGesture: vi.fn(),
  finishGesture: vi.fn(() => null),
  updateGesture: vi.fn(),
};
vi.mock("./provider", () => ({
  useMobilePanelGestureRefs: () => [],
  useMobilePanelsRuntime: () => ({
    ...runtime,
    leftOpenGestureRef: { current: undefined },
    leftCloseGestureRef: { current: undefined },
    motionState: { value: createMobilePanelMotionState({ target: "agent", revision: 0 }) },
    openGesturesBlocked: { value: false },
    position: { value: 0 },
  }),
}));
const panelActions = { showMobileAgentList: vi.fn(), showMobileAgent: vi.fn() };
vi.mock("@/stores/panel-store", () => ({
  usePanelStore: (selector: (state: typeof panelActions) => unknown) => selector(panelActions),
}));
vi.mock("@/mobile-panels/gestures", async (importOriginal) => importOriginal());
describe("mobile panel gestures upstream AD70", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });
  it("opens from the valid edge, updates position, and commits the requested panel", () => {
    const state = createMobilePanelMotionState({ target: "agent", revision: 4 });
    expect(
      resolveMobilePanelGestureIntent({
        enabled: true,
        deltaX: 15,
        deltaY: 0,
        direction: 1,
        openGesturesBlocked: false,
        openEdge: { startX: 12, windowWidth: 390 },
      }),
    ).toBe("activate");
    expect(
      canBeginMobilePanelGesture({
        state,
        origin: "agent",
        destination: "agent-list",
        position: 0,
      }),
    ).toBe(true);
    expect(
      getMobilePanelGesturePosition({
        origin: "agent",
        destination: "agent-list",
        startPosition: 0,
        translationX: 160,
        width: 400,
      }),
    ).toBe(-0.4);

    const started = transitionMobilePanel(state, { type: "gesture.begin", origin: "agent" }).state;
    const finished = transitionMobilePanel(started, {
      type: "gesture.finish",
      startedRevision: 4,
      success: true,
      target: "agent-list",
    });
    expect(finished.commit).toEqual({ startedRevision: 4, origin: "agent", target: "agent-list" });
    expect(finished.animationTarget).toBe("agent-list");
  });

  it("rejects interior or blocked touches and preserves state on stale cancellation", () => {
    expect(
      resolveMobilePanelGestureIntent({
        enabled: true,
        deltaX: 30,
        deltaY: 0,
        direction: 1,
        openGesturesBlocked: true,
        openEdge: { startX: 180, windowWidth: 390 },
      }),
    ).toBe("fail");
    expect(
      resolveMobilePanelGestureIntent({
        enabled: true,
        deltaX: 30,
        deltaY: 0,
        direction: 1,
        openGesturesBlocked: false,
        openEdge: { startX: 180, windowWidth: 390 },
      }),
    ).toBe("fail");
    const state = createMobilePanelMotionState({ target: "agent", revision: 8 });
    const started = transitionMobilePanel(state, { type: "gesture.begin", origin: "agent" }).state;
    expect(isMobilePanelGestureCurrent(started, 8)).toBe(true);
    expect(
      transitionMobilePanel(started, {
        type: "gesture.cancel",
        startedRevision: 7,
      }),
    ).toEqual({ state: started });
  });

  it("chooses close/open targets from distance and velocity, including cancellation", () => {
    const targetByDistance = resolveMobilePanelGestureTarget({
      origin: "agent-list",
      destination: "agent",
      position: 0.1,
      translationX: 320,
      velocityX: 0,
      width: 400,
    });
    expect(targetByDistance).toBe("agent");
    expect(
      resolveMobilePanelGestureTarget({
        origin: "agent",
        destination: "file-explorer",
        position: 0.8,
        translationX: 30,
        velocityX: 0,
        width: 400,
      }),
    ).toBe("file-explorer");

    const state = createMobilePanelMotionState({ target: "file-explorer", revision: 2 });
    const started = transitionMobilePanel(state, {
      type: "gesture.begin",
      origin: "file-explorer",
    }).state;
    const cancelled = transitionMobilePanel(started, {
      type: "gesture.cancel",
      startedRevision: 2,
      immediate: true,
    });
    expect(cancelled.snapTarget).toBe("file-explorer");
    expect(cancelled.state.gesture).toBeNull();
  });

  it("builds the real open-agent-list gesture with touch lifecycle handlers", async () => {
    const { useOpenAgentListGesture } = await import("./gestures");
    const { result } = renderHook(() => useOpenAgentListGesture(true));
    expect(result.current).toBe(gestureMethods);
    expect(gestureMethods.onTouchesDown).toHaveBeenCalledTimes(1);
    expect(gestureMethods.onTouchesMove).toHaveBeenCalledTimes(1);
    expect(gestureMethods.onStart).toHaveBeenCalledTimes(1);
    expect(gestureMethods.onUpdate).toHaveBeenCalledTimes(1);
    expect(gestureMethods.onEnd).toHaveBeenCalledTimes(1);
    expect(gestureMethods.onFinalize).toHaveBeenCalledTimes(1);

    const manager = { fail: vi.fn(), activate: vi.fn() };
    const touch = { absoluteX: 12, absoluteY: 300 };
    gestureCallbacks.onTouchesDown?.({ pointerType: "touch", changedTouches: [touch] }, manager);
    gestureCallbacks.onTouchesMove?.(
      { changedTouches: [{ absoluteX: 40, absoluteY: 300 }], numberOfTouches: 1 },
      manager,
    );
    gestureCallbacks.onStart?.();
    gestureCallbacks.onUpdate?.({ translationX: 40, velocityX: 0 });
    gestureCallbacks.onEnd?.({ translationX: 40, velocityX: 0 }, true);
    gestureCallbacks.onFinalize?.();

    expect(manager.fail).not.toHaveBeenCalled();
    expect(manager.activate).toHaveBeenCalledTimes(1);
    expect(runtime.beginGesture).toHaveBeenCalledWith({
      origin: "agent",
      destination: "agent-list",
    });
    expect(runtime.updateGesture).toHaveBeenCalled();
    expect(runtime.cancelGesture).toHaveBeenCalledWith(1);
  });
});
