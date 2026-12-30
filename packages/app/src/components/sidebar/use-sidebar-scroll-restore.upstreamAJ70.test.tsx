/** @vitest-environment jsdom */

import { act, renderHook } from "@testing-library/react";
import type {
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  View,
} from "react-native";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { clearSidebarScrollMemory, writeSidebarScrollOffset } from "./sidebar-scroll-restore";
import {
  useSidebarScrollRestore,
  type SidebarMeasurable,
  type SidebarScrollHandle,
} from "./use-sidebar-scroll-restore";

interface HookProps {
  scopeKey: string;
  active: boolean;
  activeRowKey?: string | null;
}

const VIEWPORT_Y = 200;
const VIEWPORT_HEIGHT = 400;
const ROW_HEIGHT = 64;

function viewport(height = VIEWPORT_HEIGHT): View {
  return {
    measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) =>
      callback(0, VIEWPORT_Y, 320, height),
  } as View;
}

function rowAt(y: number, height = ROW_HEIGHT): SidebarMeasurable {
  return {
    measureInWindow: (callback) => callback(0, y, 320, height),
  };
}

function scrollEvent(y: number): NativeSyntheticEvent<NativeScrollEvent> {
  return { nativeEvent: { contentOffset: { x: 0, y } } } as NativeSyntheticEvent<NativeScrollEvent>;
}

function renderRestore(input: HookProps) {
  const scrollTo = vi.fn();
  const scrollHandle: SidebarScrollHandle = { scrollTo };
  const hook = renderHook(
    ({ scopeKey, active, activeRowKey }: HookProps) =>
      useSidebarScrollRestore<SidebarScrollHandle>(scopeKey, { active, activeRowKey }),
    { initialProps: input },
  );

  act(() => {
    hook.result.current.scrollRef.current = scrollHandle;
    hook.result.current.viewportRef.current = viewport();
  });

  const layout = (contentHeight: number) => {
    act(() => {
      hook.result.current.onContentSizeChange(320, contentHeight);
      hook.result.current.onLayout({
        nativeEvent: { layout: { x: 0, y: 0, width: 320, height: VIEWPORT_HEIGHT } },
      } as LayoutChangeEvent);
    });
  };
  const onScroll = (y: number) => {
    act(() => hook.result.current.onScroll(scrollEvent(y)));
  };

  return { hook, scrollTo, layout, onScroll };
}

beforeEach(() => {
  clearSidebarScrollMemory();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useSidebarScrollRestore upstream behavior", () => {
  test("saves a user offset and restores it after the hook remounts", () => {
    const first = renderRestore({ scopeKey: "host-a|all", active: false });
    first.onScroll(420);
    first.hook.unmount();

    const second = renderRestore({ scopeKey: "host-a|all", active: false });
    second.layout(1_200);

    expect(second.scrollTo).toHaveBeenCalledWith({ y: 420, animated: false });
  });

  test("waits for a not-ready list before applying the remembered offset", () => {
    writeSidebarScrollOffset("host-a|all", 600);
    const restored = renderRestore({ scopeKey: "host-a|all", active: false });

    restored.layout(900);
    expect(restored.scrollTo).not.toHaveBeenCalled();

    restored.layout(1_100);
    expect(restored.scrollTo).toHaveBeenCalledWith({ y: 600, animated: false });
  });

  test("drops the old position when the list scope changes", () => {
    writeSidebarScrollOffset("host-a|all", 480);
    const restored = renderRestore({ scopeKey: "host-a|all", active: false });
    restored.layout(1_200);
    expect(restored.scrollTo).toHaveBeenCalledWith({ y: 480, animated: false });
    restored.scrollTo.mockClear();

    act(() => {
      restored.hook.rerender({ scopeKey: "host-a|filtered", active: false });
    });
    restored.layout(1_200);
    expect(restored.scrollTo).not.toHaveBeenCalled();

    act(() => {
      restored.hook.rerender({ scopeKey: "host-a|all", active: false });
    });
    restored.layout(1_200);
    expect(restored.scrollTo).not.toHaveBeenCalled();
  });

  test("retries until a late-rendered active row can be revealed", () => {
    const restored = renderRestore({
      scopeKey: "host-a|all",
      active: false,
      activeRowKey: "workspace-1",
    });
    restored.layout(1_200);

    act(() => {
      restored.hook.rerender({
        scopeKey: "host-a|all",
        active: true,
        activeRowKey: "workspace-1",
      });
      vi.advanceTimersByTime(32);
      restored.hook.result.current.registerRowNode("workspace-1", {}, rowAt(900));
      vi.advanceTimersByTime(32);
    });

    expect(restored.scrollTo).toHaveBeenCalledWith({ y: 700, animated: false });
  });

  test("cancels pending reveal retries when the hook unmounts", () => {
    const restored = renderRestore({
      scopeKey: "host-a|all",
      active: false,
      activeRowKey: "workspace-missing",
    });
    restored.layout(1_200);

    act(() => {
      restored.hook.rerender({
        scopeKey: "host-a|all",
        active: true,
        activeRowKey: "workspace-missing",
      });
    });
    restored.hook.unmount();
    act(() => vi.advanceTimersByTime(2_000));

    expect(restored.scrollTo).not.toHaveBeenCalled();
  });
});
