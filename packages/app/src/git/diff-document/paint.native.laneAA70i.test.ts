import type { ParsedDiffFile } from "@getpaseo/protocol/messages";
import { Skia } from "@shopify/react-native-skia";
import { describe, expect, it, vi } from "vitest";
import { buildDiffDocumentModel } from "./model";
import { createNativePaints, paintNativeViewport } from "./paint.native";
import { selectionRectangles } from "./hit-testing";
import { createNativeTextLayoutStore, type NativeTextLayout } from "./text.native";
import type { BuildDiffDocumentModelInput, DiffDocumentModel, DiffPalette } from "./types";

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface NativeCanvasLog {
  rects: Array<{ rect: Rect; color: string }>;
  texts: Array<{ text: string; x: number; y: number; color: string }>;
  clips: Rect[];
}

const nativeState = vi.hoisted(() => ({
  logs: [] as NativeCanvasLog[],
}));

vi.mock("@shopify/react-native-skia", () => {
  class MockPaint {
    color = "";

    setColor(color: string): void {
      this.color = color;
    }

    copy(): MockPaint {
      const copy = new MockPaint();
      copy.color = this.color;
      return copy;
    }

    setStyle(): void {}

    setStrokeWidth(): void {}

    setStrokeCap(): void {}

    setStrokeJoin(): void {}

    dispose(): void {}
  }

  const createCanvas = () => {
    const log: NativeCanvasLog = { rects: [], texts: [], clips: [] };
    nativeState.logs.push(log);
    const canvas = {
      drawRect(rect: Rect, paintValue: MockPaint): void {
        log.rects.push({ rect, color: paintValue.color });
      },
      drawText(text: string, x: number, y: number, paintValue: MockPaint): void {
        log.texts.push({ text, x, y, color: paintValue.color });
      },
      drawRRect(): void {},
      drawLine(): void {},
      drawCircle(): void {},
      save(): void {},
      restore(): void {},
      clipRect(rect: Rect): void {
        log.clips.push(rect);
      },
    };
    return canvas;
  };

  return {
    ClipOp: { Intersect: 1 },
    PaintStyle: { Stroke: 1 },
    StrokeCap: { Round: 1 },
    StrokeJoin: { Round: 1 },
    Skia: {
      Color: (color: string) => color,
      Paint: () => new MockPaint(),
      XYWHRect: (x: number, y: number, width: number, height: number) => ({
        x,
        y,
        width,
        height,
      }),
      RRectXY: (rect: Rect) => rect,
      PictureRecorder: () => ({
        beginRecording: () => createCanvas(),
        finishRecordingAsPicture: () => ({ dispose(): void {} }),
      }),
    },
    listFontFamilies: () => [],
    matchFont: () => ({
      getTextWidth: (text: string) => text.length * 8,
      getGlyphIDs: (text: string) => Array.from(text, () => 1),
      dispose(): void {},
    }),
  };
});

const palette: DiffPalette = {
  surface: "surface",
  headerSurface: "header",
  border: "border",
  foreground: "foreground",
  foregroundMuted: "muted",
  addition: "add",
  deletion: "delete",
  additionBackground: "add-bg",
  deletionBackground: "delete-bg",
  emptyBackground: "empty",
  selection: "selection",
  headerActiveSurface: "active-header",
  headerBorder: "header-border",
  statusSuccess: "success",
  statusDanger: "danger",
  statusWarning: "warning",
  syntax: {},
};

const typography = { family: "monospace", size: 12, lineHeight: 18 };

function parsedFile(
  path = "src/example.ts",
  overrides: Partial<ParsedDiffFile> = {},
): ParsedDiffFile {
  return {
    path,
    isNew: false,
    isDeleted: false,
    additions: 1,
    deletions: 1,
    hunks: [
      {
        oldStart: 1,
        oldCount: 2,
        newStart: 1,
        newCount: 2,
        lines: [
          { type: "header", content: "@@ -1,2 +1,2 @@" },
          { type: "remove", content: "const oldValue = 1;" },
          { type: "add", content: "const newValue = 2;" },
          { type: "context", content: "return value;" },
        ],
      },
    ],
    ...overrides,
  };
}

function build(
  files: readonly ParsedDiffFile[],
  reviewActions?: BuildDiffDocumentModelInput["reviewActions"],
): DiffDocumentModel {
  const input: BuildDiffDocumentModelInput = {
    files,
    collapsedFilePaths: new Set(),
    layout: "unified",
    wrapLines: false,
    viewportWidth: 320,
    typography,
    measureText: { measure: (text) => text.length * 8 },
    palette,
    labels: { binary: "Binary file", tooLarge: "File too large" },
    reviewActions,
  };
  return buildDiffDocumentModel(input);
}

function nativeTextLayout(): NativeTextLayout {
  const store = createNativeTextLayoutStore({
    configuredFamily: typography.family,
    fontSize: typography.size,
    lineHeight: typography.lineHeight,
    palette,
  });
  return { font: store.font, paragraphs: [] };
}

function paintViewport(
  model: DiffDocumentModel,
  scrollTop = 0,
  viewportHeight = model.height,
): NativeCanvasLog {
  nativeState.logs.length = 0;
  const canvas = createNativeCanvas();
  paintNativeViewport({
    canvas,
    model,
    viewportWidth: 320,
    viewportHeight,
    scrollTop,
    horizontalOffsets: {},
    textLayout: nativeTextLayout(),
    paints: createNativePaints(palette),
  });
  const log = nativeState.logs[0];
  if (!log) throw new Error("Expected the native canvas recorder");
  return log;
}

function createNativeCanvas() {
  const recorder = Skia.PictureRecorder();
  return recorder.beginRecording(Skia.XYWHRect(0, 0, 320, 240));
}

describe("native diff painting", () => {
  it("draws add, remove, and context rows with their gutters and source text", () => {
    const model = build([parsedFile()]);
    const log = paintViewport(model);

    expect(log.rects.filter(({ color }) => color === "add-bg")).toEqual([
      {
        rect: {
          x: 0,
          y: model.rows[2]!.top,
          width: 320,
          height: model.rows[2]!.height,
        },
        color: "add-bg",
      },
    ]);
    expect(log.rects.filter(({ color }) => color === "delete-bg")).toEqual([
      {
        rect: {
          x: 0,
          y: model.rows[1]!.top,
          width: 320,
          height: model.rows[1]!.height,
        },
        color: "delete-bg",
      },
    ]);
    expect(log.texts.map(({ text }) => text)).toEqual([
      "",
      "@@ -1,2 +1,2 @@",
      "1",
      "const oldValue = 1;",
      "1",
      "const newValue = 2;",
      "2",
      "return value;",
    ]);
  });

  it("clips code drawing to each native cell and shifts row coordinates with scroll", () => {
    const model = build([parsedFile()]);
    const addRow = model.rows.find((row) => row.kind === "line" && row.cells[0]?.type === "add");
    if (!addRow || addRow.kind !== "line") throw new Error("Expected an add row");

    const log = paintViewport(model, addRow.top, addRow.height);
    const file = model.files[0]!;
    const codeLeft = file.gutterWidth + 8;

    expect(log.clips).toEqual([
      {
        x: codeLeft,
        y: 0,
        width: 320 - file.gutterWidth - 8,
        height: addRow.height,
      },
    ]);
    expect(log.rects.filter(({ color }) => color === "add-bg")).toEqual([
      {
        rect: { x: 0, y: 0, width: 320, height: addRow.height },
        color: "add-bg",
      },
    ]);
    expect(log.texts.map(({ text }) => text)).toEqual(["1", "const newValue = 2;"]);
  });

  it("paints review space after a reviewed row while retaining the row divider", () => {
    const model = build([parsedFile()], reviewActionsForRemoveLine());
    const reviewedRow = model.rows.find(
      (row) => row.kind === "line" && row.cells[0]?.reviewTarget?.side === "old",
    );
    if (!reviewedRow || reviewedRow.kind !== "line") throw new Error("Expected a reviewed row");

    const log = paintViewport(model);
    const reviewBand = log.rects.find(
      ({ rect, color }) =>
        color === "surface" &&
        rect.y === reviewedRow.top + reviewedRow.height - reviewedRow.reviewHeight &&
        rect.height === reviewedRow.reviewHeight,
    );
    const divider = log.rects.find(
      ({ rect, color }) =>
        color === "border" &&
        rect.x === model.files[0]!.gutterWidth &&
        rect.y === reviewedRow.top &&
        rect.height === reviewedRow.height,
    );

    expect(reviewBand).toEqual({
      rect: {
        x: 0,
        y: reviewedRow.top + reviewedRow.height - reviewedRow.reviewHeight,
        width: 320,
        height: reviewedRow.reviewHeight,
      },
      color: "surface",
    });
    expect(divider).toEqual({
      rect: {
        x: model.files[0]!.gutterWidth,
        y: reviewedRow.top,
        width: 1,
        height: reviewedRow.height,
      },
      color: "border",
    });
  });

  it("computes native selection rectangles from source offsets and cell clipping bounds", () => {
    const model = build([parsedFile()]);
    const addIndex = model.rows.findIndex(
      (row) => row.kind === "line" && row.cells[0]?.type === "add",
    );
    const selection = {
      anchor: {
        fileIndex: 0,
        rowIndex: addIndex,
        cellIndex: 0,
        side: "new" as const,
        sourceOffset: 6,
      },
      focus: {
        fileIndex: 0,
        rowIndex: addIndex,
        cellIndex: 0,
        side: "new" as const,
        sourceOffset: 14,
      },
    };

    expect(selectionRectangles({ model, selection })).toEqual([
      {
        x: model.files[0]!.gutterWidth + 8 + 6 * 8,
        y: model.rows[addIndex]!.top,
        width: 8 * 8,
        height: model.lineHeight,
        fileIndex: 0,
        clipX: model.files[0]!.gutterWidth + 8,
        clipWidth: 320 - model.files[0]!.gutterWidth - 8,
      },
    ]);
  });
});

function reviewActionsForRemoveLine(): BuildDiffDocumentModelInput["reviewActions"] {
  const target = {
    key: "src/example.ts:old:1",
    filePath: "src/example.ts",
    hunkHeader: "@@ -1,2 +1,2 @@",
    hunkIndex: 0,
    lineIndex: 1,
    oldLineNumber: 1,
    newLineNumber: null,
    side: "old" as const,
    lineNumber: 1,
    lineType: "remove" as const,
    content: "const oldValue = 1;",
  };
  return {
    commentsByTarget: new Map(),
    editor: { target, body: "", commentId: null },
    onStartComment() {},
    onChangeEditorBody() {},
    onCancelEditor() {},
    onSaveEditor() {},
    onEditComment() {},
    onDeleteComment() {},
  };
}
