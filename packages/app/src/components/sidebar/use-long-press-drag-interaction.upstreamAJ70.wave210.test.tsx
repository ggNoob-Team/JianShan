/** @vitest-environment jsdom */

import { act, renderHook } from "@testing-library/react";
import type { GestureResponderEvent, NativeTouchEvent } from "react-native";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/constants/touch-timing", () => ({
  supportsTouchHaptics: true,
  usesTouchLongPressHold: true,
}));
vi.mock("expo-haptics", () => ({
  ImpactFeedbackStyle: { Medium: "medium" },
  selectionAsync: vi.fn(async () => undefined),
  impactAsync: vi.fn(async () => undefined),
}));

import * as Haptics from "expo-haptics";
import type { MenuContextValue } from "@/components/ui/menu/menu-context";
import { useLongPressDragInteraction } from "./use-long-press-drag-interaction";

interface TouchPoint {
  pageX: number;
  pageY: number;
}

type PressEvent = GestureResponderEvent;
const UNEXPECTED_EVENT_TARGET = "Unexpected native event target access";

function pressEvent(point: TouchPoint): PressEvent {
  const touch: NativeTouchEvent = {
    changedTouches: [],
    identifier: "touch-1",
    locationX: point.pageX,
    locationY: point.pageY,
    pageX: point.pageX,
    pageY: point.pageY,
    target: "touch-target",
    timestamp: 1,
    touches: [],
  };
  touch.changedTouches = [touch];
  touch.touches = [touch];
  return {
    bubbles: true,
    cancelable: true,
    defaultPrevented: false,
    eventPhase: 3,
    isTrusted: true,
    preventDefault: () => {},
    isDefaultPrevented: () => false,
    stopPropagation: () => {},
    isPropagationStopped: () => false,
    persist: () => {},
    timeStamp: 1,
    type: "responderMove",
    nativeEvent: touch,
    get currentTarget(): GestureResponderEvent["currentTarget"] {
      throw new Error(UNEXPECTED_EVENT_TARGET);
    },
    get target(): GestureResponderEvent["target"] {
      throw new Error(UNEXPECTED_EVENT_TARGET);
    },
  };
}

function menuController(): MenuContextValue {
  return {
    open: false,
    setOpen: vi.fn(),
    selectItem: vi.fn(),
    triggerRef: { current: null },
    anchorRect: null,
    setAnchorRect: vi.fn(),
    presentation: "popover",
    path: [],
    openSub: vi.fn(),
    closeSub: vi.fn(),
    goBack: vi.fn(() => false),
    prunePages: vi.fn(),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(Haptics.selectionAsync).mockClear();
  vi.mocked(Haptics.impactAsync).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useLongPressDragInteraction upstream behavior", () => {
  test("arms and starts a stationary drag after the long-press delay", () => {
    const drag = vi.fn();
    const { result } = renderHook(() =>
      useLongPressDragInteraction({ drag, menuController: null }),
    );

    act(() => result.current.handlePressIn(pressEvent({ pageX: 10, pageY: 20 })));
    act(() => vi.advanceTimersByTime(179));
    expect(drag).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(1));
    expect(drag).toHaveBeenCalledTimes(1);
    expect(result.current.didLongPressRef.current).toBe(true);
    expect(Haptics.selectionAsync).toHaveBeenCalledTimes(1);
  });

  test("cancels both timers for vertical scroll intent before a drag arms", () => {
    const drag = vi.fn();
    const { result } = renderHook(() =>
      useLongPressDragInteraction({ drag, menuController: null }),
    );

    act(() => result.current.handlePressIn(pressEvent({ pageX: 10, pageY: 20 })));
    act(() => {
      result.current.handleTouchMove(pressEvent({ pageX: 11, pageY: 40 }));
      vi.advanceTimersByTime(600);
    });

    expect(drag).not.toHaveBeenCalled();
    expect(result.current.didLongPressRef.current).toBe(true);
  });

  test("opens a context menu at the original point after a stationary hold", () => {
    const menu = menuController();
    const drag = vi.fn();
    const { result } = renderHook(() =>
      useLongPressDragInteraction({ drag, menuController: menu }),
    );

    act(() => result.current.handlePressIn(pressEvent({ pageX: 31, pageY: 47 })));
    act(() => vi.advanceTimersByTime(450));

    expect(menu.setAnchorRect).toHaveBeenCalledWith({ x: 31, y: 47, width: 0, height: 0 });
    expect(menu.setOpen).toHaveBeenCalledWith(true);
    expect(drag).toHaveBeenCalledTimes(1);
    expect(result.current.didLongPressRef.current).toBe(true);
  });

  test("uses a single drag activation and clears the active gesture on press out", () => {
    const drag = vi.fn();
    const { result } = renderHook(() =>
      useLongPressDragInteraction({ drag, menuController: null }),
    );

    act(() => result.current.handlePressIn(pressEvent({ pageX: 0, pageY: 0 })));
    act(() => vi.advanceTimersByTime(180));
    act(() => {
      result.current.handleTouchMove(pressEvent({ pageX: 20, pageY: 0 }));
      result.current.handleTouchMove(pressEvent({ pageX: 40, pageY: 0 }));
    });
    expect(drag).toHaveBeenCalledTimes(1);
    expect(Haptics.impactAsync).toHaveBeenCalledTimes(1);

    act(() => result.current.handlePressOut());
    expect(result.current.didLongPressRef.current).toBe(true);
  });

  test("releases pending timers when the hook unmounts", () => {
    const drag = vi.fn();
    const hook = renderHook(() => useLongPressDragInteraction({ drag, menuController: null }));

    act(() => hook.result.current.handlePressIn(pressEvent({ pageX: 4, pageY: 5 })));
    hook.unmount();
    act(() => vi.advanceTimersByTime(600));

    expect(drag).not.toHaveBeenCalled();
  });
});
