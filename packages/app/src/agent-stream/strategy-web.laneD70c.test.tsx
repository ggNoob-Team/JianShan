/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONTENT_MAX_WIDTH } from "@/styles/theme";
import type { StreamItem } from "@/types/stream";
import type { StreamRenderInput, StreamSegmentRenderers, StreamViewportHandle } from "./strategy";
import { createWebStreamStrategy } from "./strategy-web";

vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
  withUnistyles: (Component: React.ComponentType) => Component,
}));

function message(index: number): Extract<StreamItem, { kind: "user_message" }> {
  return {
    kind: "user_message",
    id: `lane-message-${index}`,
    text: `Message ${index}`,
    timestamp: new Date(`2026-12-28T00:00:${String(index).padStart(2, "0")}.000Z`),
  };
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function renderers(): StreamSegmentRenderers {
  return {
    renderHistoryVirtualizedRow: (item) => <div>{item.id}</div>,
    renderHistoryMountedRow: (item) => <div>{item.id}</div>,
    renderLiveHeadRow: (item) => <div>{item.id}</div>,
    renderLiveAuxiliary: () => null,
  };
}

describe("web stream strategy lane D pagination recovery", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  let originalScrollTo: HTMLElement["scrollTo"] | undefined;

  beforeEach(() => {
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      value: true,
      configurable: true,
    });
    Object.defineProperty(globalThis, "ResizeObserver", {
      value: class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
      configurable: true,
    });
    originalScrollTo = HTMLElement.prototype.scrollTo;
    HTMLElement.prototype.scrollTo = vi.fn();
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
    }
    root = null;
    container?.remove();
    container = null;
    if (originalScrollTo) HTMLElement.prototype.scrollTo = originalScrollTo;
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
    vi.restoreAllMocks();
  });

  it("abandons a failed history-start load, then rearms and loads on a new upward gesture", async () => {
    const strategy = createWebStreamStrategy({ isMobileBreakpoint: true });
    const viewportRef = React.createRef<StreamViewportHandle>();
    const onNearHistoryStart = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    const onPrefetchOlderHistory = vi.fn();
    const input: StreamRenderInput = {
      agentId: "agent-1",
      segments: {
        historyVirtualized: [],
        historyMounted: [message(1), message(2), message(3)],
        liveHead: [],
      },
      boundary: {
        hasVirtualizedHistory: false,
        hasMountedHistory: true,
        hasLiveHead: false,
      },
      renderers: renderers(),
      listEmptyComponent: null,
      viewportRef,
      routeBottomAnchorRequest: null,
      isAuthoritativeHistoryReady: true,
      onNearBottomChange: vi.fn(),
      onNearHistoryStart,
      onPrefetchOlderHistory,
      isLoadingOlderHistory: false,
      hasOlderHistory: true,
      olderHistoryProgressKey: "epoch-1:20",
      scrollEnabled: true,
      listStyle: null,
      baseListContentContainerStyle: null,
      forwardListContentContainerStyle: null,
      contentMaxWidth: DEFAULT_CONTENT_MAX_WIDTH,
    };
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => root?.render(strategy.render(input)));
    const scrollContainer = container.querySelector('[data-testid="agent-chat-scroll"]');
    if (!(scrollContainer instanceof HTMLElement))
      throw new Error("Expected chat scroll container");
    Object.defineProperty(scrollContainer, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(scrollContainer, "scrollHeight", { configurable: true, value: 2_000 });
    scrollContainer.scrollTop = 1_000;

    await act(async () => {
      await nextAnimationFrame();
    });
    act(() => {
      scrollContainer.dispatchEvent(new WheelEvent("wheel", { deltaY: -500 }));
      scrollContainer.scrollTop = 500;
      scrollContainer.dispatchEvent(new Event("scroll"));
    });
    expect(onPrefetchOlderHistory).toHaveBeenCalledTimes(1);
    expect(onNearHistoryStart).toHaveBeenCalledTimes(0);

    act(() => {
      scrollContainer.dispatchEvent(new WheelEvent("wheel", { deltaY: -500 }));
      scrollContainer.scrollTop = 0;
      scrollContainer.dispatchEvent(new Event("scroll"));
    });
    await act(async () => Promise.resolve());
    expect(onNearHistoryStart).toHaveBeenCalledTimes(1);

    act(() => {
      scrollContainer.dispatchEvent(new WheelEvent("wheel", { deltaY: -500 }));
      scrollContainer.scrollTop = 0;
      scrollContainer.dispatchEvent(new Event("scroll"));
    });
    await act(async () => Promise.resolve());
    expect(onNearHistoryStart).toHaveBeenCalledTimes(2);
    expect(onNearHistoryStart).toHaveBeenLastCalledWith();
  });
});
