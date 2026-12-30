/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParsedDiffFile } from "@getpaseo/protocol/messages";
import { i18n as testI18n } from "@/i18n/i18next";
import { buildDiffDocumentModel } from "./model";
import type { BuildDiffDocumentModelInput, DiffDocumentModel, DiffSurfaceProps } from "./types";
import { DiffSurface } from "./surface.web";
import { resolveRelayoutScrollTop } from "./model";

const cache = vi.hoisted(() => ({
  typography: vi.fn(),
  buildModel: vi.fn(),
}));
const copyToClipboard = vi.hoisted(() => vi.fn(async () => undefined));
const toast = vi.hoisted(() => ({ copied: vi.fn(), error: vi.fn() }));
const paintWebViewport = vi.hoisted(() => vi.fn());
const paintWebFileHeader = vi.hoisted(() => vi.fn());

vi.mock("./workspace-cache", () => ({
  useDiffDocumentWorkspaceCache: () => cache,
}));
vi.mock("./paint.web", () => ({ paintWebViewport, paintWebFileHeader }));
vi.mock("./document-file-header", () => ({
  DocumentFileHeader: ({
    file: headerFile,
    onSelectPath,
    onToggleFile,
  }: {
    file: { path: string };
    onSelectPath: (path: string) => void;
    onToggleFile: (path: string) => void;
  }) =>
    React.createElement(
      "div",
      null,
      React.createElement(
        "button",
        {
          type: "button",
          "data-testid": `diff-header-${headerFile.path}`,
          onClick: () => onSelectPath(headerFile.path),
        },
        headerFile.path,
      ),
      React.createElement(
        "button",
        {
          type: "button",
          "data-testid": `diff-collapse-${headerFile.path}`,
          onClick: () => onToggleFile(headerFile.path),
        },
        "collapse",
      ),
    ),
}));
vi.mock("./horizontal-scroll.web", () => ({ HorizontalScroll: () => null }));
vi.mock("@/components/ui/overlay-scrollbar/dom-overlay-scrollbar", () => ({
  DomOverlayScrollbar: () => null,
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => toast }));
vi.mock("@/utils/clipboard", () => ({ copyToClipboard }));
vi.mock("@/review", () => ({
  InlineReviewAddButton: () => null,
  InlineReviewThread: () => null,
}));
vi.mock("@/components/ui/context-menu", () => ({
  ContextMenu: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children),
  ContextMenuTrigger: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children),
  ContextMenuContent: ({ children, testID }: { children?: React.ReactNode; testID?: string }) =>
    React.createElement("div", { "data-testid": testID }, children),
  ContextMenuItem: ({
    children,
    disabled,
    onSelect,
    testID,
  }: {
    children?: React.ReactNode;
    disabled?: boolean;
    onSelect?: () => void;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      { type: "button", disabled, "data-testid": testID, onClick: onSelect },
      children,
    ),
  ContextMenuSeparator: () => React.createElement("hr"),
}));

void testI18n;

interface ViewportSize {
  width: number;
  height: number;
}
let emitResize: ((size: ViewportSize) => void) | null = null;
let lastResizeObserver: { disconnected: boolean } | null = null;

class StableResizeObserver {
  private readonly state = { disconnected: false };

  constructor(callback: (entries: Array<{ contentRect: ViewportSize }>) => void) {
    lastResizeObserver = this.state;
    emitResize = (size) => callback([{ contentRect: size }]);
  }

  observe(_target: Element): void {
    if (this.state.disconnected) return;
  }

  disconnect(): void {
    this.state.disconnected = true;
  }
}

const originalCanvasContext = HTMLCanvasElement.prototype.getContext;
const originalBounds = HTMLElement.prototype.getBoundingClientRect;
const originalSetPointerCapture = HTMLElement.prototype.setPointerCapture;
const originalHasPointerCapture = HTMLElement.prototype.hasPointerCapture;
const originalReleasePointerCapture = HTMLElement.prototype.releasePointerCapture;
const originalFontsDescriptor = Object.getOwnPropertyDescriptor(document, "fonts");

function file(path: string, index: number): ParsedDiffFile {
  return {
    path,
    isNew: false,
    isDeleted: false,
    additions: 1,
    deletions: 1,
    hunks: [
      {
        oldStart: index + 1,
        oldCount: 1,
        newStart: index + 1,
        newCount: 1,
        lines: [
          { type: "header", content: `@@ -${index + 1} +${index + 1} @@` },
          { type: "remove", content: `old-${index}` },
          { type: "add", content: `new-${index}` },
        ],
      },
    ],
  };
}

const files = Array.from({ length: 30 }, (_, index) => file(`src/file-${index}.ts`, index));

function allDiffSourceText(input: readonly ParsedDiffFile[]): string {
  const lines: string[] = [];
  for (const entry of input) {
    for (const hunk of entry.hunks) {
      for (const line of hunk.lines) lines.push(line.content);
    }
  }
  return lines.join("\n");
}

const palette: DiffSurfaceProps["palette"] = {
  surface: "#fff",
  headerSurface: "#f4f4f5",
  border: "#d4d4d8",
  foreground: "#18181b",
  foregroundMuted: "#71717a",
  addition: "#15803d",
  deletion: "#b91c1c",
  additionBackground: "#dcfce7",
  deletionBackground: "#fee2e2",
  emptyBackground: "#fafafa",
  selection: "#bfdbfe",
  headerActiveSurface: "#e4e4e7",
  headerBorder: "#a1a1aa",
  statusSuccess: "#16a34a",
  statusDanger: "#dc2626",
  statusWarning: "#d97706",
  syntax: {},
};

interface SurfaceOverrides {
  files?: ParsedDiffFile[];
  mode?: DiffSurfaceProps["mode"];
  onSelectPath?: (path: string) => void;
  onToggleFile?: (path: string) => void;
}

function makeProps(overrides: SurfaceOverrides = {}): DiffSurfaceProps {
  const mode = overrides.mode ?? { kind: "commit" as const };
  const base = {
    files: overrides.files ?? files,
    displayPreferences: {
      layout: "unified" as const,
      wrapLines: false,
      codeFontSize: 12,
      monoFontFamily: "monospace",
    },
    collapsedFilePaths: new Set<string>(),
    onToggleFile: overrides.onToggleFile ?? vi.fn(),
    selectedPath: null,
    onSelectPath: overrides.onSelectPath ?? vi.fn(),
    palette,
    headerTypography: { family: "sans-serif", size: 12, statSize: 11 },
  };
  if (mode.kind === "working") {
    return {
      ...base,
      mode,
      collapseState: { paths: [], onChange: vi.fn() },
    };
  }
  return { ...base, mode };
}

let renderedModel: DiffDocumentModel | null = null;

function renderSurface(overrides: SurfaceOverrides = {}) {
  const props = makeProps(overrides);
  cache.typography.mockReturnValue({
    isReady: () => true,
    typography: { family: "monospace", size: 12, lineHeight: 18 },
    measureText: { measure: (text: string) => text.length * 8 },
    load: async () => undefined,
  });
  cache.buildModel.mockImplementation((input: BuildDiffDocumentModelInput) => {
    renderedModel = buildDiffDocumentModel({ ...input, materializationWindow: undefined });
    return renderedModel;
  });
  const result = render(<DiffSurface {...props} />);
  act(() => emitResize?.({ width: 240, height: 120 }));
  return { ...result, props };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("ResizeObserver", StableResizeObserver);
  vi.stubGlobal("requestAnimationFrame", (callback: (time: number) => void) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  emitResize = null;
  lastResizeObserver = null;
  renderedModel = null;
  paintWebViewport.mockReset();
  paintWebFileHeader.mockReset();
  copyToClipboard.mockReset();
  copyToClipboard.mockResolvedValue(undefined);
  toast.copied.mockReset();
  toast.error.mockReset();
  Object.defineProperty(globalThis, "devicePixelRatio", { configurable: true, value: 1 });
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { load: vi.fn(async () => []), ready: Promise.resolve() },
  });
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      setTransform: vi.fn(),
    }),
  });
  Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      bottom: 120,
      height: 120,
      left: 0,
      right: 240,
      toJSON: () => ({}),
      top: 0,
      width: 240,
      x: 0,
      y: 0,
    }),
  });
  Object.defineProperty(HTMLElement.prototype, "setPointerCapture", {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", {
    configurable: true,
    value: () => true,
  });
  Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: originalCanvasContext,
  });
  Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
    configurable: true,
    value: originalBounds,
  });
  Object.defineProperty(HTMLElement.prototype, "setPointerCapture", {
    configurable: true,
    value: originalSetPointerCapture,
  });
  Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", {
    configurable: true,
    value: originalHasPointerCapture,
  });
  Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", {
    configurable: true,
    value: originalReleasePointerCapture,
  });
  if (originalFontsDescriptor) {
    Object.defineProperty(document, "fonts", originalFontsDescriptor);
  } else {
    Reflect.deleteProperty(document, "fonts");
  }
});

describe("web diff surface interaction boundary", () => {
  it("virtualizes file headers across multiple scroll windows and locates a focused file", () => {
    const onSelectPath = vi.fn();
    const focusPath = files[18]?.path;
    if (!focusPath) throw new Error("Focus fixture is missing");
    const { rerender } = renderSurface({ onSelectPath });

    const scroll = screen.getByTestId("git-diff-scroll");
    expect(screen.getByTestId("diff-file-0-body")).not.toBeNull();
    expect(screen.queryByTestId("diff-file-20-body")).toBeNull();

    act(() => {
      scroll.scrollTop = 1800;
      fireEvent.scroll(scroll);
    });
    expect(screen.queryByTestId("diff-file-0-body")).toBeNull();
    expect(screen.getByTestId("diff-file-20-body")).not.toBeNull();

    rerender(
      <DiffSurface
        {...makeProps({ mode: { kind: "working", focusPath, focusRequestId: 1 }, onSelectPath })}
      />,
    );
    expect(scroll.scrollTop).toBe(renderedModel?.files[18]?.top);
    fireEvent.click(screen.getByTestId(`diff-header-${focusPath}`));
    expect(onSelectPath).toHaveBeenCalledWith(focusPath);

    rerender(<DiffSurface {...makeProps({ mode: { kind: "commit" } })} />);
    expect(screen.getByTestId("git-diff-scroll")).not.toBeNull();
  });

  it("selects source through pointer drag, copies browser text, and supports context actions", async () => {
    renderSurface();
    const scroll = screen.getByTestId("git-diff-scroll");
    const pointer = { button: 0, clientX: 36, clientY: 68, pointerId: 1, pointerType: "mouse" };

    fireEvent.pointerDown(scroll, pointer);
    fireEvent.pointerMove(scroll, { ...pointer, clientX: 180 });
    fireEvent.pointerUp(scroll, { ...pointer, clientX: 180 });

    fireEvent.click(screen.getByTestId("diff-source-select-all"));
    expect(screen.getByTestId("diff-source-copy-selection").hasAttribute("disabled")).toBe(false);
    const clipboard = { setData: vi.fn() };
    fireEvent.copy(scroll, { clipboardData: clipboard });
    expect(clipboard.setData).toHaveBeenCalledWith("text/plain", allDiffSourceText(files));

    fireEvent.contextMenu(scroll, { clientX: 100, clientY: 68 });
    fireEvent.click(screen.getByTestId("diff-source-copy-line"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(copyToClipboard).toHaveBeenCalledWith("new-0");
    expect(toast.copied).toHaveBeenCalledWith("Copied");

    fireEvent.keyDown(scroll, { key: "Escape" });
    expect(screen.getByTestId("diff-source-copy-selection").hasAttribute("disabled")).toBe(true);
  });

  it("restores scroll through relayout and disconnects viewport observers on cleanup", () => {
    const { rerender, unmount } = renderSurface();
    const scroll = screen.getByTestId("git-diff-scroll");

    act(() => {
      scroll.scrollTop = 500;
      fireEvent.scroll(scroll);
    });
    const previousModel = renderedModel;
    if (!previousModel) throw new Error("Initial diff model is missing");
    const expandedFirstFile = file("src/file-0.ts", 0);
    expandedFirstFile.hunks[0]!.lines.push({ type: "add", content: "extra line" });
    const nextFiles = [expandedFirstFile, ...files.slice(1)];
    const nextProps = makeProps({ files: nextFiles });
    rerender(<DiffSurface {...nextProps} />);

    const nextModel = renderedModel;
    if (!nextModel) throw new Error("Relayout diff model is missing");
    expect(scroll.scrollTop).toBe(resolveRelayoutScrollTop(previousModel, nextModel, 500));

    unmount();
    expect(lastResizeObserver?.disconnected).toBe(true);
  });
});

it("collapses a file header through the public web surface callback and keeps the interaction mounted", () => {
  const onToggleFile = vi.fn();
  const onSelectPath = vi.fn();
  const result = renderSurface({
    mode: { kind: "working", onFilePress: vi.fn() },
    onSelectPath,
    onToggleFile,
  });
  void result;
  fireEvent.click(screen.getByTestId("diff-collapse-src/file-0.ts"));
  expect(onToggleFile).toHaveBeenCalledWith("src/file-0.ts");
  expect(screen.getByTestId("git-diff-scroll")).not.toBeNull();
});
