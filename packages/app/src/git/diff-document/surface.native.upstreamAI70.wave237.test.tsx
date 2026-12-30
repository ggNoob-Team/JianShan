/** @vitest-environment jsdom */
import React, { forwardRef, useCallback, useImperativeHandle, useLayoutEffect } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParsedDiffFile } from "@getpaseo/protocol/messages";
import type { DiffDocumentModel, DiffSurfaceProps } from "./types";

const modelState = vi.hoisted(() => ({
  fail: false,
}));

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  value: true,
  writable: true,
  configurable: true,
});

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
interface NativeViewProps {
  children?: React.ReactNode;
  testID?: string;
  onLayout?: (event: { nativeEvent: { layout: { width: number; height: number } } }) => void;
  onTouchStart?: React.TouchEventHandler<HTMLDivElement>;
  onTouchMove?: React.TouchEventHandler<HTMLDivElement>;
  onTouchEnd?: React.TouchEventHandler<HTMLDivElement>;
}

vi.mock("react-native", () => ({
  StyleSheet: { absoluteFill: {}, create: () => ({}) },
  View: (props: NativeViewProps) => {
    const layoutHandler = props.onLayout;
    useLayoutEffect(() => {
      layoutHandler?.({ nativeEvent: { layout: { width: 800, height: 600 } } });
    }, [layoutHandler]);
    return (
      <div
        data-testid={props.testID}
        onTouchEnd={props.onTouchEnd}
        onTouchMove={props.onTouchMove}
        onTouchStart={props.onTouchStart}
      >
        {props.children}
      </div>
    );
  },
  ScrollView: forwardRef(function ScrollView(
    props: NativeViewProps,
    ref: React.Ref<{ scrollTo: (input: { y: number; animated: boolean }) => void }>,
  ) {
    useImperativeHandle(ref, () => ({ scrollTo: () => undefined }));
    return <div data-testid={props.testID}>{props.children}</div>;
  }),
}));

vi.mock("react-native-reanimated", () => {
  const View = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    default: { View },
    View,
    createAnimatedComponent: (Component: React.ComponentType<Record<string, unknown>>) => Component,
    useAnimatedReaction: () => undefined,
    useAnimatedScrollHandler: (handlers: Record<string, unknown>) => handlers,
    useAnimatedStyle: (factory: () => unknown) => factory(),
    useDerivedValue: (factory: () => unknown) => ({ value: factory() }),
    useSharedValue: <Value,>(value: Value) => ({ value, get: () => value, set: () => undefined }),
  };
});
vi.mock("react-native-worklets", () => ({ scheduleOnRN: (callback: () => void) => callback() }));
vi.mock("@shopify/react-native-skia", () => ({
  Canvas: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Group: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Picture: () => null,
}));
vi.mock("@/keyboard/shift", () => ({ useKeyboardShift: () => ({ shift: { value: 0 } }) }));
vi.mock("@/styles/unistyles-inline-style", () => ({
  inlineUnistylesStyle: (style: unknown) => style,
}));
vi.mock("@/review", () => ({ InlineReviewThread: () => null }));
vi.mock("./horizontal-scroll.native", () => ({ HorizontalScroll: () => null }));
vi.mock("./document-file-header", () => ({
  DocumentFileHeader: ({
    file: diffFile,
    onToggleFile,
    onSelectPath,
  }: {
    file: ParsedDiffFile;
    onToggleFile: (path: string) => void;
    onSelectPath: (path: string) => void;
  }) => {
    const activate = useCallback(() => onToggleFile(diffFile.path), [diffFile.path, onToggleFile]);
    const select = useCallback(() => onSelectPath(diffFile.path), [diffFile.path, onSelectPath]);
    return (
      <div data-testid={`file-header-${diffFile.path}`}>
        <span>{diffFile.path}</span>
        <button data-testid={`activate-${diffFile.path}`} onClick={activate} type="button">
          activate
        </button>
        <button data-testid={`select-${diffFile.path}`} onClick={select} type="button">
          select
        </button>
      </div>
    );
  },
}));
vi.mock("./header-layout", () => ({
  diffInteractionWindowTop: () => 0,
  diffMaterializationWindow: () => undefined,
  resolveVisibleFileSections: (files: DiffDocumentModel["files"]) => files,
}));
vi.mock("./viewport", () => ({
  maxDiffScrollTop: () => 0,
  retainDiffViewport: (
    _current: { width: number; height: number },
    next: { width: number; height: number },
  ) => next,
}));
vi.mock("./horizontal-offsets", () => ({
  horizontalOffsetForPath: () => 0,
  retainHorizontalOffsetsForPaths: () => undefined,
}));
vi.mock("./native-hit-testing", () => ({ hitTestDiffBodyPoint: () => null }));
vi.mock("./native-slabs", () => ({
  buildNativeCanvasSlabs: () => [],
  nativeCanvasSlabsForViewport: () => [],
  nativeCanvasWindowBucket: () => 0,
  nativeCanvasWindowTop: () => 0,
}));
vi.mock("./paint.native", () => ({
  createNativePaints: () => ({}),
  recordNativeHeaderPicture: () => ({}),
  recordNativeSlabPictures: () => ({}),
}));
vi.mock("./text.native", () => ({
  createNativeTextLayoutStore: () => ({}),
  createNativeHeaderTextLayout: () => ({}),
  createNativeTextMeasurer: () => ({ measure: () => 8 }),
  disposeNativeTextLayout: () => undefined,
  prepareNativeTextLayout: () => ({}),
}));
vi.mock("./model", () => ({
  buildDiffDocumentModel: ({
    files,
    viewportWidth,
    layout,
    wrapLines,
  }: {
    files: ParsedDiffFile[];
    viewportWidth: number;
    layout: "unified" | "split";
    wrapLines: boolean;
  }) => {
    if (modelState.fail) throw new Error("diff model failed");
    return {
      files: files.map((diffFile, fileIndex) => ({
        file: diffFile,
        fileIndex,
        path: diffFile.path,
        top: fileIndex * 100,
        headerHeight: 32,
        bodyTop: fileIndex * 100 + 32,
        bodyHeight: 68,
        bottom: (fileIndex + 1) * 100,
        gutterWidth: 40,
        contentWidth: 760,
        rowStart: 0,
        rowEnd: 1,
        isCollapsed: false,
      })),
      rows: [],
      height: Math.max(files.length * 100, 100),
      lineHeight: 18,
      layout,
      wrapLines,
      viewportWidth,
      reviewGeometryKey: "memory",
    } satisfies DiffDocumentModel;
  },
  captureScrollAnchor: () => null,
  resolveRelayoutScrollTop: () => null,
  retainReusableModels: (models: unknown) => models,
  shouldApplyRelayoutScroll: () => false,
}));

const { DiffSurface } = await import("./surface.native");

class SurfaceErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    return this.state.error ? (
      <div data-testid="diff-error">{this.state.error.message}</div>
    ) : (
      this.props.children
    );
  }
}

function makeDiffFile(path: string): ParsedDiffFile {
  return {
    path,
    isNew: false,
    isDeleted: false,
    additions: 1,
    deletions: 1,
    hunks: [
      {
        oldStart: 1,
        oldCount: 1,
        newStart: 1,
        newCount: 1,
        lines: [
          { type: "header", content: "@@ -1 +1 @@" },
          { type: "remove", content: "old" },
          { type: "add", content: "new" },
        ],
      },
    ],
  };
}

const palette: DiffSurfaceProps["palette"] = {
  surface: "#fff",
  headerSurface: "#f4f4f5",
  border: "#ddd",
  foreground: "#111",
  foregroundMuted: "#777",
  addition: "#080",
  deletion: "#800",
  additionBackground: "#dfd",
  deletionBackground: "#fdd",
  emptyBackground: "#fafafa",
  selection: "#ccf",
  headerActiveSurface: "#eee",
  headerBorder: "#aaa",
  statusSuccess: "#080",
  statusDanger: "#800",
  statusWarning: "#880",
  syntax: {},
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  modelState.fail = false;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

const displayPreferences: DiffSurfaceProps["displayPreferences"] = {
  layout: "unified",
  wrapLines: false,
  codeFontSize: 12,
  monoFontFamily: "monospace",
};
const headerTypography: DiffSurfaceProps["headerTypography"] = {
  family: "sans-serif",
  size: 12,
  statSize: 11,
};
const collapsedFilePaths = new Set<string>();
const collapseState = { paths: [] as string[], onChange: vi.fn() };

async function renderSurface(
  files: ParsedDiffFile[],
  mode: DiffSurfaceProps["mode"],
  onToggleFile: (path: string) => void = vi.fn(),
) {
  const onSelectPath = vi.fn();
  const base = {
    files,
    displayPreferences,
    collapsedFilePaths,
    palette,
    headerTypography,
    selectedPath: null,
    onToggleFile,
    onSelectPath,
  };
  await act(async () => {
    if (mode.kind === "working") {
      root?.render(
        <DiffSurface
          {...base}
          collapseState={collapseState}
          mode={mode}
          onSelectPath={base.onSelectPath}
        />,
      );
    } else {
      root?.render(
        <SurfaceErrorBoundary key={modelState.fail ? "fail" : "ok"}>
          <DiffSurface {...base} mode={mode} />
        </SurfaceErrorBoundary>,
      );
    }
    await Promise.resolve();
  });
}

describe("native DiffSurface upstream AI70 Wave237", () => {
  it("mounts a visible diff header and handles file activation and selection", async () => {
    const onToggleFile = vi.fn();
    const onFilePress = vi.fn();
    await renderSurface(
      [makeDiffFile("src/example.ts")],
      { kind: "working", onFilePress },
      onToggleFile,
    );

    expect(container?.textContent).toContain("src/example.ts");
    const activate = container?.querySelector<HTMLButtonElement>(
      '[data-testid="activate-src/example.ts"]',
    );
    const select = container?.querySelector<HTMLButtonElement>(
      '[data-testid="select-src/example.ts"]',
    );
    if (!activate || !select) throw new Error("Missing diff actions");
    act(() => {
      activate.click();
      select.click();
    });
    expect(onToggleFile).toHaveBeenCalledWith("src/example.ts");
  });

  it("recovers from a model failure when the same mounted surface receives valid files", async () => {
    modelState.fail = true;
    await renderSurface([], { kind: "commit" });
    expect(container?.textContent).toContain("diff model failed");
    modelState.fail = false;
    await renderSurface([makeDiffFile("recovered.ts")], { kind: "commit" });
    expect(container?.textContent).toContain("recovered.ts");
  });
});
