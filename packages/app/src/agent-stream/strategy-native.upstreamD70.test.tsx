/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  createRef,
  Fragment,
  type ReactNode,
  type Ref,
  useImperativeHandle,
  useLayoutEffect,
} from "react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RetainedPanelActivity } from "@/components/retained-panel";
import { i18n } from "@/i18n/i18next";
import type { StreamItem } from "@/types/stream";
import type { StreamRenderInput, StreamViewportHandle } from "./strategy";
import { createNativeStreamStrategy } from "./strategy-native";
import { StreamTopOverlayProvider } from "./top-overlay";

// JSDOM has no native scroll surface. Supply only its measurements, events and command sink;
// the strategy owns the data, gestures, pagination, anchors and when a command is issued.
function scroll(y: number, height = 2400, viewport = 400) {
  return {
    nativeEvent: {
      contentOffset: { x: 0, y },
      contentSize: { width: 360, height },
      layoutMeasurement: { width: 360, height: viewport },
      velocity: { x: 0, y: 0 },
    },
    timeStamp: 10,
  };
}
type ScrollEvent = ReturnType<typeof scroll>;
const scrollToEnd = vi.fn<(options: { animated: boolean }) => void>();
const scrollToIndex =
  vi.fn<(options: { index: number; animated: boolean; viewPosition: number }) => void>();
const cancelScroll = vi.fn();
const syncLayout = vi.fn();
let anchor: { key: string; offset: number } | null = null;
const commands = {
  cancelScroll,
  scrollToIndex,
  getNativeScrollRef: () => ({ scrollToEnd }),
  anchorVisibleContent: () => anchor,
};
interface Surface {
  ref: Ref<typeof commands>;
  data: StreamItem[];
  keyExtractor(item: StreamItem): string;
  renderItem(input: { item: StreamItem; index: number }): ReactNode;
  ListHeaderComponent: ReactNode;
  ListFooterComponent: ReactNode;
  projectWindowToEnd: boolean;
  drawDistance: number;
  maintainVisibleContentPosition:
    | false
    | { data: boolean; size: boolean; shouldRestorePosition(item: StreamItem): boolean };
  onLayout(event: { nativeEvent: { layout: { width: number; height: number } } }): void;
  onReady(): void;
  onContentSizeChange(width: number, height: number): void;
  onItemSizeChanged(info: {
    size: number;
    previous: number;
    itemKey: string;
    itemData: StreamItem;
  }): void;
  getEstimatedItemSize(item: StreamItem): number | undefined;
  onScroll(event: ScrollEvent): void;
  onScrollBeginDrag(event: ScrollEvent): void;
  onScrollEndDrag(event: ScrollEvent): void;
  onMomentumScrollBegin(): void;
  onMomentumScrollEnd(event: ScrollEvent): void;
}
let current: Surface | null = null;
function surface() {
  if (!current) throw new Error("Native list is not mounted");
  return current;
}
function ListSurface(props: Surface) {
  useImperativeHandle(props.ref, () => commands, []);
  useLayoutEffect(() => {
    current = props;
    return () => {
      current = null;
    };
  }, [props]);
  return (
    <>
      {props.ListHeaderComponent}
      {props.data.map((item, index) => (
        <Fragment key={props.keyExtractor(item)}>{props.renderItem({ item, index })}</Fragment>
      ))}
      {props.ListFooterComponent}
    </>
  );
}
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: ListSurface,
  useSyncLayout: () => syncLayout,
}));
vi.mock("@/keyboard/shift", () => ({ useKeyboardShift: () => ({ shift: { value: 0 } }) }));
vi.mock("@/mobile-panels/provider", () => ({ useIsMobilePanelActive: () => false }));
vi.mock("@/components/ui/button", () => ({
  Button: ({ onPress, children }: { onPress: () => void; children: ReactNode }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span role="progressbar" />,
}));

const frames = new Map<number, FrameRequestCallback>();
let clock = 0;
function advance(count = 1) {
  for (let step = 0; step < count; step++) {
    act(() => {
      clock += 16;
      // Callbacks scheduled by this batch belong to the next frame.
      const batch = new Map(frames);
      for (const [id, callback] of batch) if (frames.delete(id)) callback(clock);
    });
  }
}
beforeEach(() => {
  let id = 0;
  clock = 0;
  anchor = null;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
    frames.delete(handle);
  });
});
afterEach(() => {
  cleanup();
  frames.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
function message(id: string): StreamItem {
  return { id, kind: "user_message", text: id, timestamp: new Date(0) };
}
function mount(overrides: Partial<StreamRenderInput> = {}) {
  const strategy = createNativeStreamStrategy();
  const viewportRef = createRef<StreamViewportHandle>();
  const visibility = vi.fn<(visible: boolean) => void>();
  const near = vi.fn<(atBottom: boolean) => void>();
  const prefetch = vi.fn();
  let input: StreamRenderInput = {
    agentId: "agent",
    viewportRef,
    segments: {
      historyVirtualized: [message("old")],
      historyMounted: [message("prompt")],
      liveHead: [message("live")],
    },
    boundary: { hasVirtualizedHistory: true, hasMountedHistory: true, hasLiveHead: true },
    renderers: {
      renderHistoryVirtualizedRow: () => {
        throw new Error("Native list renders merged history");
      },
      renderHistoryMountedRow: (item, index, items) => (
        <span data-testid="row">{`history ${item.id} ${index}/${items.length}`}</span>
      ),
      renderLiveHeadRow: (item, index, items) => (
        <span data-testid="row">{`live ${item.id} ${index}/${items.length}`}</span>
      ),
      renderLiveAuxiliary: () => <span>streaming</span>,
    },
    pluginFooters: <span>extension</span>,
    listEmptyComponent: null,
    routeBottomAnchorRequest: null,
    isAuthoritativeHistoryReady: true,
    onInitialHistoryVisibilityChange: visibility,
    onNearBottomChange: near,
    onNearHistoryStart: async () => false,
    onPrefetchOlderHistory: prefetch,
    isLoadingOlderHistory: false,
    hasOlderHistory: false,
    olderHistoryProgressKey: "p1",
    scrollEnabled: true,
    listStyle: null,
    baseListContentContainerStyle: null,
    forwardListContentContainerStyle: null,
    contentMaxWidth: undefined,
    ...overrides,
  };
  const tree = (active: boolean) => (
    <I18nextProvider i18n={i18n}>
      <RetainedPanelActivity active={active}>
        <StreamTopOverlayProvider value={24}>{strategy.render(input)}</StreamTopOverlayProvider>
      </RetainedPanelActivity>
    </I18nextProvider>
  );
  const view = render(tree(true));
  return {
    visibility,
    near,
    prefetch,
    viewportRef,
    unmount: view.unmount,
    handle: () => {
      if (!viewportRef.current) throw new Error("Viewport unavailable");
      return viewportRef.current;
    },
    update: (changes: Partial<StreamRenderInput>, active = true) => {
      input = { ...input, ...changes };
      view.rerender(tree(active));
    },
  };
}
function layout(height: number) {
  surface().onLayout({ nativeEvent: { layout: { width: 360, height } } });
}
function place(height = 2400) {
  act(() => {
    layout(400);
    surface().onContentSizeChange(360, height);
  });
  expect(surface().projectWindowToEnd).toBe(false);
  act(() => surface().onReady());
  act(() => surface().onScroll(scroll(Math.max(0, height - 400), height)));
}
function dragTo(y: number) {
  act(() => surface().onScrollBeginDrag(scroll(2000)));
  act(() => {
    surface().onScroll(scroll(y));
    surface().onScrollEndDrag(scroll(y));
  });
  advance();
}
function restorableRows() {
  const policy = surface().maintainVisibleContentPosition;
  if (!policy) throw new Error("Expected a detached viewport");
  return surface()
    .data.filter(policy.shouldRestorePosition)
    .map((item) => item.id);
}
function measure(item: StreamItem, size: number) {
  act(() => surface().onItemSizeChanged({ itemData: item, itemKey: item.id, size, previous: 64 }));
}

describe("native stream viewport with measured list events", () => {
  it("waits for placement, shows retry after a failed fill, and settles inserted history only after reactivation", async () => {
    const first = Promise.withResolvers<boolean>();
    const second = Promise.withResolvers<boolean>();
    const load = vi
      .fn<() => Promise<boolean>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const view = mount({
      isInitialHistoryLoading: true,
      hasOlderHistory: true,
      onNearHistoryStart: load,
    });
    expect(view.visibility.mock.calls).toEqual([[false]]);
    place(280);
    expect(load).toHaveBeenCalledTimes(0);
    advance();
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("progressbar").parentElement?.getAttribute("data-testid")).toBe(
      "load-older-history-spinner",
    );
    await act(async () => {
      first.reject(new Error("cache unavailable"));
    });
    expect(view.visibility).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(load).toHaveBeenCalledTimes(2);
    view.update({ isLoadingOlderHistory: true });
    await act(async () => {
      second.resolve(true);
    });
    view.update(
      {
        olderHistoryProgressKey: "p2",
        segments: {
          historyVirtualized: [message("earlier"), message("old")],
          historyMounted: [message("prompt")],
          liveHead: [message("live")],
        },
      },
      false,
    );
    act(() => surface().onContentSizeChange(360, 940));
    advance(4);
    expect(screen.getAllByTestId("row").map((row) => row.textContent)).toEqual([
      "history earlier 0/3",
      "history old 1/3",
      "history prompt 2/3",
      "live live 0/1",
    ]);
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
    view.update({ isLoadingOlderHistory: false }, false);
    advance(4);
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
    view.update({});
    advance(3);
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
    expect(surface().projectWindowToEnd).toBe(true);
  });

  it("keeps a fling detached through a prepend, then targets only the replacement of the removed reading row", () => {
    const view = mount({ hasOlderHistory: true });
    place();
    const reserve = surface().drawDistance;
    anchor = { key: "prompt", offset: 15 };
    act(() => surface().onScrollBeginDrag(scroll(2000)));
    act(() => {
      surface().onScroll(scroll(540));
      surface().onScrollEndDrag(scroll(540));
      surface().onMomentumScrollBegin();
    });
    expect(view.prefetch).toHaveBeenCalledTimes(1);
    advance(4);
    expect(surface().drawDistance).toBe(reserve);
    expect(restorableRows()).toEqual(["old", "prompt", "live"]);
    expect(view.near).toHaveBeenLastCalledWith(false);
    const prepend = message("earlier");
    const replacements = new Map([["prompt", "summary"]]);
    view.update({
      segments: {
        historyVirtualized: [prepend, message("old")],
        historyMounted: [message("prompt")],
        liveHead: [message("live")],
      },
      readingRowReplacements: replacements,
    });
    expect(scrollToIndex).toHaveBeenCalledTimes(0);
    expect(surface().getEstimatedItemSize(prepend)).toBe(64);
    measure(prepend, 97);
    const summary = message("summary");
    view.update({
      segments: {
        historyVirtualized: [prepend, message("old")],
        historyMounted: [summary],
        liveHead: [message("live")],
      },
    });
    expect(surface().getEstimatedItemSize(summary)).toBe(97);
    expect(scrollToIndex.mock.calls).toEqual([[{ index: 2, animated: false, viewPosition: 0 }]]);
    act(() => surface().onMomentumScrollEnd(scroll(540)));
    advance(2);
    expect(surface().drawDistance).toBe(2000);
    expect(scrollToEnd).toHaveBeenCalledTimes(0);
    act(() => view.handle().scrollToBottom());
    advance();
    expect(scrollToEnd.mock.calls).toEqual([[{ animated: false }]]);
    expect(cancelScroll).toHaveBeenCalledTimes(1);
    expect(surface().projectWindowToEnd).toBe(true);
    expect(view.near).toHaveBeenLastCalledWith(true);
  });

  it("respects gesture ownership on release, native bounce and delayed message submission", () => {
    const view = mount();
    place();
    dragTo(1998);
    expect(surface().projectWindowToEnd).toBe(false);
    expect(view.near).toHaveBeenLastCalledWith(false);
    act(() => surface().onMomentumScrollEnd(scroll(2000)));
    expect(surface().projectWindowToEnd).toBe(false);
    act(() => view.handle().scrollToBottom());
    advance(4);
    expect(scrollToEnd.mock.calls).toEqual([[{ animated: true }]]);
    act(() => surface().onScrollBeginDrag(scroll(2000)));
    act(() => {
      surface().onScroll(scroll(2015));
      surface().onScrollEndDrag(scroll(2015));
      surface().onMomentumScrollBegin();
      surface().onContentSizeChange(360, 2600);
    });
    expect(surface().projectWindowToEnd).toBe(false);
    act(() => surface().onMomentumScrollEnd(scroll(2000, 2600)));
    advance(4);
    expect(surface().projectWindowToEnd).toBe(true);
    expect(scrollToEnd).toHaveBeenLastCalledWith({ animated: false });
    scrollToEnd.mockClear();
    act(() => surface().onScrollBeginDrag(scroll(2200, 2600)));
    act(() => {
      surface().onScroll(scroll(800, 2600));
      view.handle().scrollToBottom("message-sent");
    });
    advance(2);
    expect(scrollToEnd).toHaveBeenCalledTimes(0);
    act(() => surface().onScrollEndDrag(scroll(800, 2600)));
    advance(5);
    expect(scrollToEnd.mock.calls).toEqual([[{ animated: false }]]);
    act(() => {
      view.handle().prepareForViewportChange();
      layout(340);
    });
    advance(4);
    expect(scrollToEnd).toHaveBeenCalledTimes(2);
  });

  it("switches a pending last-row disclosure to the arriving reply and releases only after two quiet frames", () => {
    const view = mount();
    place();
    const apply = vi.fn();
    act(() => view.handle().holdRow("live", apply, "bottom"));
    expect(surface().projectWindowToEnd).toBe(true);
    expect(syncLayout).toHaveBeenCalledTimes(1);
    dragTo(900);
    act(() => view.handle().holdRow("live", apply, "bottom"));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(surface().projectWindowToEnd).toBe(true);
    const reply = message("reply");
    view.update({
      segments: {
        historyVirtualized: [message("old")],
        historyMounted: [message("prompt"), message("live")],
        liveHead: [reply],
      },
    });
    expect(surface().projectWindowToEnd).toBe(false);
    advance();
    expect(apply).toHaveBeenCalledTimes(2);
    expect(syncLayout).toHaveBeenCalledTimes(2);
    expect(restorableRows()).toEqual(["reply"]);
    advance();
    measure(reply, 105);
    advance();
    expect(restorableRows()).toEqual(["reply"]);
    advance();
    expect(restorableRows()).toEqual(["old", "prompt", "live", "reply"]);
    act(() => view.handle().holdRow("prompt", apply, "top"));
    expect(restorableRows()).toEqual(["prompt"]);
    act(() => surface().onScrollBeginDrag(scroll(900)));
    expect(restorableRows()).toEqual(["old", "prompt", "live", "reply"]);
    expect(scrollToEnd).toHaveBeenCalledTimes(0);
  });

  it("cancels pending drag release, pagination and anchor frames on teardown even if the page arrives late", async () => {
    const page = Promise.withResolvers<boolean>();
    const load = vi.fn(() => page.promise);
    const view = mount({ hasOlderHistory: true, onNearHistoryStart: load });
    place();
    act(() => surface().onScrollBeginDrag(scroll(2000)));
    act(() => {
      surface().onScroll(scroll(120));
      surface().onScrollEndDrag(scroll(120));
    });
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
    const reported = view.near.mock.calls.length;
    view.unmount();
    expect(view.viewportRef.current).toBeNull();
    expect(frames.size).toBe(0);
    await act(async () => {
      page.resolve(true);
    });
    advance(4);
    expect(load).toHaveBeenCalledTimes(1);
    expect(view.near).toHaveBeenCalledTimes(reported);
    expect(scrollToEnd).toHaveBeenCalledTimes(0);
  });
});
