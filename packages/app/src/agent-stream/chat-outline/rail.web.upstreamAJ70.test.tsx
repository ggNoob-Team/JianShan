/** @vitest-environment jsdom */

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { fireEvent } from "@testing-library/react";
import { View } from "react-native";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("react-native-reanimated", () => ({
  useReducedMotion: () => false,
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
}));

vi.mock("@/hooks/pointer-capabilities", () => ({
  hasFinePointer: () => true,
  hasTouchPrimaryPointer: () => false,
  usePointerCapabilities: () => ({ finePointer: true, touchScreen: false }),
}));

import { CoreRegistriesProvider } from "@/core-actions/testing";
import {
  createActivePromptPublisher,
  type ActivePromptPublisher,
  type ChatOutlinePrompt,
} from "./model";
import { ChatOutlineRail } from "./rail.web";

interface MountedRail {
  container: HTMLDivElement;
  root: Root;
  activePrompt: ActivePromptPublisher;
  rerender: (prompts: ChatOutlinePrompt[]) => void;
}

const mounted: MountedRail[] = [];
const RAIL_PARENT_STYLE = { position: "relative" as const, width: 900, height: 640 };

function prompts(count: number): ChatOutlinePrompt[] {
  return Array.from({ length: count }, (_, index) => ({
    seq: (index + 1) * 10,
    timestamp: new Date(Date.parse("2026-12-30T09:00:00.000Z") + index * 60_000).toISOString(),
    preview: `Prompt ${index + 1}`,
  }));
}

function mountRail(
  initialPrompts: ChatOutlinePrompt[],
  onJumpToPrompt: (seq: number) => void = vi.fn(),
): MountedRail & { onJumpToPrompt: (seq: number) => void } {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const activePrompt = createActivePromptPublisher();
  let currentPrompts = initialPrompts;
  const render = () => {
    root.render(
      <CoreRegistriesProvider>
        <View style={RAIL_PARENT_STYLE}>
          <ChatOutlineRail
            prompts={currentPrompts}
            activePrompt={activePrompt}
            onJumpToPrompt={onJumpToPrompt}
          />
        </View>
      </CoreRegistriesProvider>,
    );
  };
  act(() => {
    render();
  });
  const entry: MountedRail & { onJumpToPrompt: (seq: number) => void } = {
    container,
    root,
    activePrompt,
    rerender(nextPrompts) {
      currentPrompts = nextPrompts;
      act(() => {
        render();
      });
    },
    onJumpToPrompt,
  };
  mounted.push(entry);
  return entry;
}

function byTestId(container: HTMLElement, testId: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (!element) throw new Error(`Missing test id ${testId}`);
  return element;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ChatOutlineRail JSDOM behavior", () => {
  test("tracks active content, hover preview, and keyboard activation on a short rail", () => {
    const list = prompts(3);
    const onJumpToPrompt = vi.fn();
    const { activePrompt, container } = mountRail(list, onJumpToPrompt);
    const secondTick = byTestId(container, "chat-outline-tick-20");

    act(() => activePrompt.publish(20));
    expect(secondTick.getAttribute("aria-selected")).toBe("true");

    fireEvent.focus(secondTick);
    expect(byTestId(container, "chat-outline-preview").textContent).toContain("Prompt 2");

    act(() => {
      secondTick.focus();
      fireEvent.keyDown(secondTick, { key: "Enter" });
      fireEvent.click(secondTick);
    });
    expect(onJumpToPrompt).toHaveBeenCalledWith(20);
  });

  test("opens a long outline with visible virtual rows and follows wheel location", () => {
    const { container } = mountRail(prompts(120));
    const rangeTick = byTestId(container, "chat-outline-range-tick-10");

    act(() => fireEvent.focus(rangeTick));

    const list = byTestId(container.ownerDocument.body, "chat-outline-list");
    const scroller = byTestId(container.ownerDocument.body, "chat-outline-list-scroll");
    const before = scroller.scrollTop;
    const rail = byTestId(container, "chat-outline-rail");
    act(() => {
      rail.dispatchEvent(
        new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 96, deltaMode: 0 }),
      );
    });

    expect(list.getAttribute("role")).toBeNull();
    expect(scroller.scrollTop).toBeGreaterThan(before);
    const rows = document.body.querySelectorAll('[role="option"]');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(120);
  });

  test("closes an open list when prompt content becomes short", () => {
    const { container, rerender } = mountRail(prompts(80));
    act(() => fireEvent.focus(byTestId(container, "chat-outline-range-tick-4")));
    expect(document.body.querySelector('[data-testid="chat-outline-list"]')).not.toBeNull();

    rerender(prompts(4));
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(4);
    expect(document.body.querySelector('[data-testid="chat-outline-list"]')).toBeNull();
  });

  test("removes window and resize listeners when an open list unmounts", () => {
    const addEventListener = vi.spyOn(window, "addEventListener");
    const removeEventListener = vi.spyOn(window, "removeEventListener");
    const entry = mountRail(prompts(80));
    act(() => fireEvent.focus(byTestId(entry.container, "chat-outline-range-tick-4")));
    expect(document.body.querySelector('[data-testid="chat-outline-list"]')).not.toBeNull();

    act(() => entry.root.unmount());
    entry.container.remove();
    mounted.splice(mounted.indexOf(entry), 1);

    expect(removeEventListener.mock.calls.some(([type]) => type === "resize")).toBe(true);
    expect(removeEventListener.mock.calls.some(([type]) => type === "blur")).toBe(true);
    expect(addEventListener.mock.calls.some(([type]) => type === "resize")).toBe(true);
  });
});
