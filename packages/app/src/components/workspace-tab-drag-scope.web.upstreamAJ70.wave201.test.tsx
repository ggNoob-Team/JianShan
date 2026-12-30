/** @vitest-environment jsdom */

import React, { act, useCallback } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.hoisted(() => {
  Object.assign(globalThis, { __DEV__: false });
});

import {
  clearResidentBrowserWebviewsForTests,
  presentBrowserWebview,
} from "@/desktop/browser/resident-webviews";
import {
  collectAllPanes,
  collectAllTabs,
  createDefaultLayout,
  createTabInLayout,
  type WorkspaceLayout,
} from "@/stores/workspace-layout-actions";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import { workspaceRef } from "@/workspace/ref";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/lib/overlay-root", () => ({
  getOverlayRoot: () => {
    let root = document.getElementById("overlay-root");
    if (!root) {
      root = document.createElement("div");
      root.id = "overlay-root";
      document.body.appendChild(root);
    }
    return root;
  },
}));
vi.mock("@/plugins/workspace-panels/locations", () => ({
  panelTargetSupportsHost: () => true,
}));
vi.mock("@/desktop/browser/resident-webviews", () => ({
  presentBrowserWebview: (_id: string, webview: HTMLElement) => {
    const surface = document.createElement("div");
    surface.dataset.residentSurface = "true";
    surface.style.pointerEvents = "auto";
    surface.appendChild(webview);
    document.body.appendChild(surface);
  },
  clearResidentBrowserWebviewsForTests: () => {
    document
      .querySelectorAll<HTMLElement>("[data-resident-surface]")
      .forEach((surface) => surface.remove());
  },
  suspendBrowserSurfacePointerEvents: () => {
    const surfaces = [...document.querySelectorAll<HTMLElement>("[data-resident-surface]")];
    for (const surface of surfaces) surface.style.pointerEvents = "none";
    return () => {
      for (const surface of surfaces) surface.style.pointerEvents = "auto";
    };
  },
}));
vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  NativeModules: {},
  Dimensions: { get: () => ({ width: 1280, height: 800 }) },
  View: ({
    children,
    testID,
    ...props
  }: {
    children?: React.ReactNode;
    testID?: string;
    [key: string]: unknown;
  }) =>
    React.createElement(
      "div",
      { ...props, ...(testID ? { "data-testid": testID } : {}) },
      children,
    ),
  Text: ({
    children,
    numberOfLines,
    ...props
  }: {
    children?: React.ReactNode;
    numberOfLines?: number;
    [key: string]: unknown;
  }) => {
    void numberOfLines;
    return React.createElement("span", props, children);
  },
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
}));
vi.mock("@/screens/workspace/workspace-tab-presentation", () => ({
  WorkspaceTabPresentationResolver: ({
    children,
  }: {
    children: (value: { titleState: "ready"; label: string }) => React.ReactNode;
  }) => children({ titleState: "ready", label: "Tab" }),
  WorkspaceTabIcon: () => null,
}));
import { WorkspaceTabDragScope } from "./workspace-tab-drag-scope.web";

interface DragTabProps {
  id: string;
  paneId: string;
  droppable?: boolean;
}

const NOOP_MOVE = () => {};
const NOOP_REORDER = () => {};
const NOOP_SPLIT = () => {};
let reorderSink: string[][] | null = null;
const RECORD_REORDER = (paneId: string, tabIds: string[]) => {
  reorderSink?.push([paneId, ...tabIds]);
};

function DragTab({ id, paneId, droppable = false }: DragTabProps) {
  const draggable = useDraggable({ id, data: { kind: "workspace-tab", paneId, tabId: id } });
  const droppableState = useDroppable({
    id: `drop-${id}`,
    data: { kind: "workspace-tab", paneId, tabId: id },
    disabled: !droppable,
  });
  const setNodeRef = useCallback(
    (node: HTMLButtonElement | null) => {
      draggable.setNodeRef(node);
      droppableState.setNodeRef(node);
    },
    [draggable, droppableState],
  );
  return (
    <button
      ref={setNodeRef}
      type="button"
      data-testid={id}
      {...draggable.listeners}
      {...draggable.attributes}
    >
      {id}
    </button>
  );
}

async function pointer(target: EventTarget, type: string, x: number): Promise<void> {
  await act(async () => {
    target.dispatchEvent(
      Object.assign(new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: 5 }), {
        isPrimary: true,
      }),
    );
    await Promise.resolve();
  });
}

function configureTabRects(container: HTMLElement): void {
  const source = container.querySelector<HTMLElement>('[data-testid="tab-a"]');
  const target = container.querySelector<HTMLElement>('[data-testid="tab-b"]');
  if (!source || !target) throw new Error("Expected both draggable tabs");
  Object.defineProperty(source, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ left: 0, top: 0, right: 80, bottom: 30, width: 80, height: 30 }),
  });
  Object.defineProperty(target, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ left: 100, top: 0, right: 180, bottom: 30, width: 80, height: 30 }),
  });
}

async function startDrag(container: HTMLElement): Promise<void> {
  const tab = container.querySelector('[data-testid="tab-a"]');
  if (!tab) throw new Error("Expected source tab");
  await pointer(tab, "pointerdown", 5);
  await pointer(document, "pointermove", 140);
}

function presentBrowser(): HTMLElement {
  const anchor = document.createElement("div");
  Object.assign(anchor.style, {
    position: "fixed",
    left: "0",
    top: "100px",
    width: "400px",
    height: "300px",
  });
  document.body.appendChild(anchor);
  const webview = document.createElement("div");
  presentBrowserWebview("browser-a", webview, anchor, anchor, { mode: "responsive" });
  anchor.remove();
  if (!webview.parentElement) throw new Error("Expected a browser surface");
  return webview.parentElement;
}

function layoutWithTwoTabs(): { layout: WorkspaceLayout; tabs: WorkspaceTab[] } {
  const initial = createDefaultLayout();
  const first = createTabInLayout({
    layout: initial,
    target: { kind: "new_tab" },
    now: 1,
    placement: { mode: "pane", paneId: "main" },
    explorerSidebarPaneId: null,
    createTabId: () => "tab-a",
  });
  if (!first) throw new Error("Expected the first tab");
  const second = createTabInLayout({
    layout: first.layout,
    target: { kind: "new_tab" },
    now: 2,
    placement: { mode: "pane", paneId: "main" },
    explorerSidebarPaneId: null,
    createTabId: () => "tab-b",
  });
  if (!second) throw new Error("Expected the second tab");
  const tabs = collectAllTabs(second.layout.root);
  const mainPane = collectAllPanes(second.layout.root)[0];
  if (!mainPane) throw new Error("Expected the main pane");
  const layout: WorkspaceLayout = {
    ...second.layout,
    root: {
      kind: "pane",
      pane: {
        ...mainPane,
        tabIds: ["tab-a", "tab-b"],
        focusedTabId: "tab-a",
      },
    },
  };
  return { layout, tabs };
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
    await Promise.resolve();
  });
  container?.remove();
  root = null;
  container = null;
  clearResidentBrowserWebviewsForTests();
  vi.unstubAllGlobals();
});

describe("workspace tab drag scope upstream behavior", () => {
  test("suspends resident browser pointer events through a real drag and restores them on drop", async () => {
    const surface = presentBrowser();
    act(() => {
      root?.render(
        <WorkspaceTabDragScope
          layout={null}
          explorerSidebarPaneId={null}
          allowCrossPane
          workspace={workspaceRef("server-a", "workspace-a")}
          uiTabs={[]}
          onMoveTabToPane={NOOP_MOVE}
          onReorderTabsInPane={NOOP_REORDER}
          onSplitPane={NOOP_SPLIT}
        >
          <DragTab id="tab-a" paneId="main" />
        </WorkspaceTabDragScope>,
      );
    });
    if (!container) throw new Error("Expected test container");

    await startDrag(container);
    expect(surface.style.pointerEvents).toBe("none");

    await pointer(document, "pointerup", 140);
    expect(surface.style.pointerEvents).toBe("auto");
  });

  test("clears the drag and releases browser surfaces on Escape and unmount", async () => {
    const surface = presentBrowser();
    act(() => {
      root?.render(
        <WorkspaceTabDragScope
          layout={null}
          explorerSidebarPaneId={null}
          allowCrossPane
          workspace={workspaceRef("server-a", "workspace-a")}
          uiTabs={[]}
          onMoveTabToPane={NOOP_MOVE}
          onReorderTabsInPane={NOOP_REORDER}
          onSplitPane={NOOP_SPLIT}
        >
          <DragTab id="tab-a" paneId="main" />
        </WorkspaceTabDragScope>,
      );
    });
    if (!container) throw new Error("Expected test container");

    await startDrag(container);
    expect(surface.style.pointerEvents).toBe("none");
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape", bubbles: true }));
    });
    expect(surface.style.pointerEvents).toBe("auto");

    await startDrag(container);
    expect(surface.style.pointerEvents).toBe("none");
    act(() => root?.render(null));
    expect(surface.style.pointerEvents).toBe("auto");
  });

  test("reorders a dragged tab when it crosses another tab in the same pane", async () => {
    const { layout, tabs } = layoutWithTwoTabs();
    reorderSink = [];
    act(() => {
      root?.render(
        <WorkspaceTabDragScope
          layout={layout}
          explorerSidebarPaneId={null}
          allowCrossPane
          workspace={workspaceRef("server-a", "workspace-a")}
          uiTabs={tabs}
          onMoveTabToPane={NOOP_MOVE}
          onReorderTabsInPane={RECORD_REORDER}
          onSplitPane={NOOP_SPLIT}
        >
          <DragTab id="tab-a" paneId="main" />
          <DragTab id="tab-b" paneId="main" droppable />
        </WorkspaceTabDragScope>,
      );
    });
    if (!container) throw new Error("Expected test container");
    configureTabRects(container);

    await startDrag(container);
    const target = container.querySelector<HTMLElement>('[data-testid="tab-b"]');
    if (!target) throw new Error("Expected target tab");
    await pointer(target, "pointermove", 170);
    await pointer(target, "pointerup", 170);

    expect(reorderSink).toEqual([["main", "tab-b", "tab-a"]]);
    reorderSink = null;
  });
});
