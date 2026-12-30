/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { I18nextProvider } from "react-i18next";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { RetainedPanelActivity } from "@/components/retained-panel";
import { i18n } from "@/i18n/i18next";
import type { StreamItem } from "@/types/stream";
import type { StreamRenderInput, StreamViewportHandle } from "./strategy";
import { createWebStreamStrategy } from "./strategy-web";

vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});

const frames = new Map<number, FrameRequestCallback>();
let frameId = 0;
vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
  frames.set(++frameId, callback);
  return frameId;
});
vi.stubGlobal("cancelAnimationFrame", (id: number) => {
  frames.delete(id);
});
vi.stubGlobal("CSS", {
  ...window.CSS,
  escape: (identifier: string) => encodeURIComponent(identifier),
});

class ManualResizeObserver implements ResizeObserver {
  static readonly active = new Set<ManualResizeObserver>();
  readonly elements = new Set<Element>();
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(element: Element) {
    this.elements.add(element);
    ManualResizeObserver.active.add(this);
  }
  unobserve(element: Element) {
    this.elements.delete(element);
    if (this.elements.size === 0) this.disconnect();
  }
  disconnect() {
    this.elements.clear();
    ManualResizeObserver.active.delete(this);
  }
  static deliver(element: Element) {
    act(() => {
      const batch = new Set(ManualResizeObserver.active);
      for (const observer of batch) {
        if (observer.elements.has(element)) observer.callback([], observer);
      }
    });
  }
}
vi.stubGlobal("ResizeObserver", ManualResizeObserver);
afterEach(() => {
  cleanup();
  frames.clear();
  ManualResizeObserver.active.clear();
});
afterAll(() => {
  vi.unstubAllGlobals();
});
function advance(count = 1) {
  for (let i = 0; i < count; i++) {
    act(() => {
      const batch = new Map(frames);
      for (const [id, fn] of batch) if (frames.delete(id)) fn(performance.now());
    });
  }
}

function touch(target: HTMLElement, clientY: number, ended = false) {
  const point = {
    target,
    clientX: 100,
    clientY,
    pageX: 100,
    pageY: clientY,
    identifier: 1,
    force: 0.5,
  };
  return { changedTouches: [point], touches: ended ? [] : [point] };
}

function messages(...ids: string[]): StreamItem[] {
  return ids.map((id) => ({ kind: "user_message", id, text: id, timestamp: new Date(0) }));
}
function setRowHeight(heights: Map<string, number>, id: string, height: number): void {
  heights.set(id, height);
}

// Supply the layout JSDOM lacks. Row positions come from the committed DOM order, the
// virtual spacer and the actual transforms, independently of the strategy's reading anchor.
function rect(x: number, y: number, width: number, height: number): DOMRect {
  return {
    x,
    y,
    width,
    height,
    top: y,
    left: x,
    right: x + width,
    bottom: y + height,
    toJSON: () => ({ x, y, width, height }),
  };
}

function layout() {
  const heights = new Map<string, number>();
  const top = 40;
  let offset = 0;
  let viewportHeight = 400;
  const viewport = () => screen.getByTestId("agent-chat-scroll");
  const host = () => {
    const node = screen.getByTestId("older-history-slot").nextElementSibling;
    if (!(node instanceof HTMLElement)) throw new Error("Missing rows host");
    return node;
  };
  const spacerHeight = () => {
    const spacer = host().firstElementChild;
    if (!(spacer instanceof HTMLElement)) throw new Error("Missing spacer");
    return Number.parseFloat(spacer.style.height) || 0;
  };
  const flowRows = () =>
    host().querySelectorAll<HTMLElement>("[data-history-row-id]:not([data-index])");
  function position(stop?: HTMLElement) {
    let y = spacerHeight();
    for (const node of flowRows()) {
      if (node === stop) break;
      y += node.offsetHeight;
    }
    return y;
  }
  function attachRow(child: HTMLSpanElement | null) {
    const node = child?.parentElement;
    if (!node) return;
    const id = node.dataset.historyRowId;
    if (!id) throw new Error("Row missing id");
    Object.defineProperty(node, "offsetHeight", {
      configurable: true,
      get: () => heights.get(id) ?? 100,
    });
    node.getBoundingClientRect = () => {
      const transform = node.style.transform;
      const y = transform
        ? Number.parseFloat(transform.slice("translateY(".length))
        : position(node);
      return rect(0, top + 48 + y - viewport().scrollTop, 360, node.offsetHeight);
    };
  }
  function attachViewport() {
    const scroller = viewport();
    const rows = host();
    rows.getBoundingClientRect = () => rect(0, top + 48 - scroller.scrollTop, 360, position());
    scroller.getBoundingClientRect = () => rect(0, top, 360, viewportHeight);
    const clamp = (y: number) => Math.min(Math.max(0, y), scroller.scrollHeight - viewportHeight);
    Object.defineProperties(scroller, {
      clientHeight: { get: () => viewportHeight },
      offsetHeight: { get: () => viewportHeight },
      clientWidth: { value: 360 },
      offsetWidth: { value: 360 },
      scrollWidth: { value: 360 },
      scrollHeight: { get: () => Math.max(viewportHeight, 64 + position()) },
      scrollTop: {
        get: () => {
          offset = clamp(offset);
          return offset;
        },
        set: (value: number) => {
          offset = clamp(value);
        },
      },
    });
    scroller.scrollTo = (options?: number | ScrollToOptions, y?: number) => {
      scroller.scrollTop =
        typeof options === "number" ? (y ?? 0) : (options?.top ?? scroller.scrollTop);
    };
    ManualResizeObserver.deliver(scroller);
    return scroller;
  }
  function bounds(id: string) {
    const node = host().querySelector<HTMLElement>(`[data-history-row-id="${id}"]`);
    if (!node) throw new Error(`Row ${id} is not mounted`);
    return node.getBoundingClientRect();
  }
  return {
    heights,
    attachRow,
    attachViewport,
    bounds,
    resize: (height: number) => {
      viewportHeight = height;
      ManualResizeObserver.deliver(viewport());
    },
  };
}

function mount(ids: string[], overrides: Partial<StreamRenderInput> = {}) {
  const strategy = createWebStreamStrategy({ isMobileBreakpoint: true });
  const viewportRef = createRef<StreamViewportHandle>();
  const geometry = layout();
  const row = (item: StreamItem) => <span ref={geometry.attachRow}>{item.id}</span>;
  const visibility = vi.fn<(visible: boolean) => void>();
  const near = vi.fn<(near: boolean) => void>();
  const reading = vi.fn<(id: string | null) => void>();
  const prefetch = vi.fn();
  let input: StreamRenderInput = {
    agentId: "chat",
    viewportRef,
    segments: { historyMounted: messages(...ids), historyVirtualized: [], liveHead: [] },
    boundary: { hasVirtualizedHistory: false, hasMountedHistory: true, hasLiveHead: false },
    renderers: {
      renderHistoryMountedRow: row,
      renderHistoryVirtualizedRow: row,
      renderLiveHeadRow: row,
      renderLiveAuxiliary: () => null,
    },
    listEmptyComponent: null,
    routeBottomAnchorRequest: null,
    isAuthoritativeHistoryReady: true,
    onInitialHistoryVisibilityChange: visibility,
    onNearBottomChange: near,
    onReadingPositionChange: reading,
    onNearHistoryStart: async () => false,
    onPrefetchOlderHistory: prefetch,
    isLoadingOlderHistory: false,
    hasOlderHistory: false,
    olderHistoryProgressKey: "p1",
    scrollEnabled: true,
    listStyle: null,
    baseListContentContainerStyle: null,
    forwardListContentContainerStyle: null,
    contentMaxWidth: 360,
    ...overrides,
  };
  const tree = (active: boolean) => (
    <I18nextProvider i18n={i18n}>
      <RetainedPanelActivity active={active}>{strategy.render(input)}</RetainedPanelActivity>
    </I18nextProvider>
  );
  const view = render(tree(true));
  const scroller = geometry.attachViewport();
  function update(changes: Partial<StreamRenderInput>, active = true) {
    const segments = changes.segments ?? input.segments;
    input = {
      ...input,
      ...changes,
      boundary: {
        hasVirtualizedHistory: segments.historyVirtualized.length > 0,
        hasMountedHistory: segments.historyMounted.length > 0,
        hasLiveHead: segments.liveHead.length > 0,
      },
    };
    view.rerender(tree(active));
  }
  function scroll(y: number) {
    scroller.scrollTop = y;
    fireEvent.scroll(scroller);
  }
  function handle() {
    if (!viewportRef.current) throw new Error("Missing stream viewport");
    return viewportRef.current;
  }
  return {
    ...geometry,
    scroller,
    visibility,
    near,
    reading,
    prefetch,
    update,
    scroll,
    handle,
    viewportRef,
    unmount: view.unmount,
  };
}
const history = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
function mounted(ids: string[]) {
  return { historyMounted: messages(...ids), historyVirtualized: [], liveHead: [] };
}

describe("web timeline reading and pagination ownership", () => {
  it("latches a short remote page, retries from the header and settles a fill delayed by panel deactivation", async () => {
    const first = Promise.withResolvers<boolean>();
    const retry = Promise.withResolvers<boolean>();
    const load = vi
      .fn<() => Promise<boolean>>()
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(new Error("offline"))
      .mockReturnValueOnce(retry.promise);
    const view = mount(["nine", "ten"], {
      isInitialHistoryLoading: true,
      hasOlderHistory: true,
      olderHistoryRemoteProgressKey: "remote-1",
      onNearHistoryStart: load,
    });
    expect(view.scroller.style.opacity).toBe("0");
    expect(load).toHaveBeenCalledTimes(0);
    advance();
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("load-older-history-spinner").parentElement).toBe(
      screen.getByTestId("older-history-slot"),
    );
    await act(async () => {
      first.resolve(true);
    });
    view.update({
      segments: mounted(history.slice(7)),
      olderHistoryProgressKey: "p2",
      olderHistoryRemoteProgressKey: "remote-2",
    });
    advance(5);
    expect(view.visibility.mock.calls).toEqual([[false], [true]]);
    expect(view.scroller.style.opacity).toBe("1");
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.keyDown(view.scroller, { key: "Home" });
    });
    expect(load).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(load).toHaveBeenCalledTimes(3);
    view.update({ isLoadingOlderHistory: true }, false);
    await act(async () => {
      retry.resolve(true);
    });
    view.update(
      {
        segments: mounted(history),
        olderHistoryProgressKey: "p3",
        hasOlderHistory: false,
        isLoadingOlderHistory: false,
      },
      false,
    );
    advance(5);
    expect(view.scroller.scrollTop).toBe(0);
    view.update({});
    advance(4);
    expect(screen.queryByTestId("load-older-history-spinner")).toBeNull();
    expect(view.scroller.scrollTop).toBe(664);
    expect(view.near).toHaveBeenLastCalledWith(true);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("preserves a touch reader through a remote prepend and a folded replacement before rejoining live output", async () => {
    const page = Promise.withResolvers<boolean>();
    const load = vi.fn(() => page.promise);
    const view = mount(history, { hasOlderHistory: true, onNearHistoryStart: load });
    const { scroller } = view;
    advance(2);
    expect(scroller.scrollTop).toBe(664);
    fireEvent.touchStart(scroller, touch(scroller, 40));
    fireEvent.touchMove(scroller, touch(scroller, 135));
    view.scroll(375);
    expect(view.prefetch).toHaveBeenCalledTimes(1);
    expect(view.reading).toHaveBeenLastCalledWith("four");
    fireEvent.touchMove(scroller, touch(scroller, 240));
    view.scroll(75);
    fireEvent.touchEnd(scroller, touch(scroller, 240, true));
    expect(view.reading).toHaveBeenLastCalledWith("one");
    expect(load).toHaveBeenCalledTimes(1);
    const before = view.bounds("one").top;
    await act(async () => {
      page.resolve(true);
    });
    const expanded = ["older-a", "older-b", ...history];
    view.update({ olderHistoryProgressKey: "p2", segments: mounted(expanded) });
    advance(4);
    expect(scroller.scrollTop).toBe(275);
    expect(view.bounds("one").top).toBe(before);
    expect(view.near).toHaveBeenLastCalledWith(false);
    expect(load).toHaveBeenCalledTimes(1);
    view.update({
      segments: mounted(["summary", ...history.slice(1)]),
      readingRowReplacements: new Map([["one", "summary"]]),
    });
    expect(scroller.scrollTop).toBe(48);
    expect(view.bounds("summary").top).toBe(scroller.getBoundingClientRect().top);
    view.update({
      segments: { ...mounted(["summary", ...history.slice(1)]), liveHead: messages("reply") },
    });
    expect(scroller.scrollTop).toBe(48);
    view.scroll(762);
    expect(scroller.style.overflowAnchor).toBe("none");
    view.scroll(763);
    expect(scroller.style.overflowAnchor).toBe("none");
    view.scroll(764);
    expect(scroller.style.overflowAnchor).toBe("none");
    view.scroll(750);
    view.scroll(764);
    expect(scroller.style.overflowAnchor).toBe("auto");
    view.heights.set("reply", 180);
    ManualResizeObserver.deliver(scroller);
    expect(scroller.scrollTop).toBe(844);
  });

  it("keeps a bottom trigger at its original screen coordinate through browser clamping and a hidden-panel resize", () => {
    const view = mount(history);
    const { scroller } = view;
    advance(2);
    fireEvent.keyDown(scroller, { key: "PageUp" });
    view.scroll(630);
    const trigger = view.bounds("seven").bottom;
    act(() =>
      view.handle().holdRow("seven", setRowHeight.bind(null, view.heights, "seven", 25), "bottom"),
    );
    expect(scroller.scrollTop).toBe(589);
    ManualResizeObserver.deliver(scroller);
    expect(scroller.scrollTop).toBe(555);
    expect(view.bounds("seven").bottom).toBe(trigger);
    view.update({}, false);
    view.resize(950);
    expect(scroller.scrollTop).toBe(39);
    view.heights.set("one", 160);
    view.resize(400);
    view.update({});
    expect(scroller.scrollTop).toBe(615);
    expect(view.bounds("seven").bottom).toBe(trigger);
    act(() =>
      view.handle().holdRow("seven", setRowHeight.bind(null, view.heights, "seven", 145), "top"),
    );
    const top = view.bounds("seven").top;
    ManualResizeObserver.deliver(scroller);
    expect(view.bounds("seven").top).toBe(top);
    expect(scroller.scrollTop).toBe(615);
    act(() => {
      view.handle().scrollToBottom();
      view.handle().prepareForViewportChange();
    });
    expect(scroller.scrollTop).toBe(769);
    view.unmount();
    expect(view.viewportRef.current).toBeNull();
    expect(ManualResizeObserver.active.size).toBe(0);
    expect(frames.size).toBe(0);
  });

  it("settles a search occurrence until abort, then gives keyboard and touch control over subsequent jumps", () => {
    const view = mount(history);
    advance(2);
    const { scroller } = view;
    const handle = view.handle();
    const jump = handle.scrollToMessage;
    if (!jump || !handle.focus) throw new Error("Web viewport navigation missing");
    handle.focus();
    expect(document.activeElement).toBe(scroller);
    const abort = new AbortController();
    const targetTop = vi.fn(() => view.bounds("three").top + 35);
    act(() => jump("three", { signal: abort.signal, targetTop }));
    expect(scroller.scrollTop).toBe(240);
    advance();
    expect(scroller.scrollTop).toBe(275);
    abort.abort();
    const sampled = targetTop.mock.calls.length;
    advance(4);
    expect(targetTop).toHaveBeenCalledTimes(sampled);
    act(() => jump("five"));
    expect(scroller.scrollTop).toBe(440);
    fireEvent.keyDown(scroller, { key: "PageUp" });
    view.scroll(210);
    advance(3);
    expect(scroller.scrollTop).toBe(210);
    act(() => jump("two"));
    fireEvent.touchStart(scroller, touch(scroller, 25));
    view.scroll(180);
    fireEvent.touchEnd(scroller, touch(scroller, 25, true));
    advance(3);
    expect(scroller.scrollTop).toBe(180);
    view.update({}, false);
    view.update({});
    expect(scroller.style.overflowAnchor).toBe("none");
    expect(scroller.scrollTop).toBe(180);
    act(() => view.handle().scrollToMessage?.("four"));
    expect(scroller.scrollTop).toBe(340);
    view.unmount();
    expect(frames.size).toBe(0);
    expect(ManualResizeObserver.active.size).toBe(0);
  });

  it("retains the measured reading row as prepended history enters the virtual window and rows above it grow", async () => {
    const view = mount(history);
    advance(2);
    const { scroller } = view;
    fireEvent.keyDown(scroller, { key: "ArrowUp" });
    view.scroll(370);
    const top = view.bounds("four").top;
    const older = messages("a", "b", "c", ...history.slice(0, 6));
    const segments = {
      historyVirtualized: older,
      historyMounted: messages(...history.slice(6)),
      liveHead: messages("reply"),
    };
    view.update({ segments });
    await act(async () => {
      advance(4);
    });
    expect(scroller.scrollTop).toBe(670);
    expect(view.bounds("four").top).toBe(top);
    expect(view.reading).toHaveBeenLastCalledWith("four");
    const earlier = scroller.querySelector<HTMLElement>('[data-history-row-id="a"][data-index]');
    if (!earlier) throw new Error("Expected virtual history row");
    view.heights.set("a", 185);
    ManualResizeObserver.deliver(earlier);
    advance(3);
    expect(scroller.scrollTop).toBe(755);
    expect(view.bounds("four").top).toBe(top);
    expect(view.near).toHaveBeenLastCalledWith(false);
    view.unmount();
    expect(ManualResizeObserver.active.size).toBe(0);
  });
});
