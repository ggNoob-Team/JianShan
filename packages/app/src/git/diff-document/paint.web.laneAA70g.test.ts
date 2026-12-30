import type { ParsedDiffFile } from "@getpaseo/protocol/messages";
import { describe, expect, it } from "vitest";
import { buildDiffDocumentModel } from "./model";
import { paintWebFileHeader, paintWebViewport } from "./paint.web";
import type {
  BuildDiffDocumentModelInput,
  DiffDocumentModel,
  DiffPalette,
  DiffSelection,
  TextMeasurer,
} from "./types";

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface Fill extends Rect {
  color: string;
  clip: Rect | null;
}
interface TextPaint {
  text: string;
  x: number;
  y: number;
  color: string;
}

class CanvasRecorder {
  readonly fills: Fill[] = [];
  readonly texts: TextPaint[] = [];
  readonly clips: Rect[] = [];
  readonly transforms: number[][] = [];
  private fill = "";
  private fontValue = "";
  private clip: Rect | null = null;
  private readonly clipsStack: Array<Rect | null> = [];
  private pendingRect: Rect | null = null;
  readonly context: CanvasRenderingContext2D;

  constructor() {
    const setTransform = (
      ...args: [number, number, number, number, number, number] | [DOMMatrix2DInit?]
    ): void => {
      if (args.length === 6) {
        this.transforms.push(args as [number, number, number, number, number, number]);
      }
    };
    const context: Partial<CanvasRenderingContext2D> = {
      setTransform,
      clearRect: () => {},
      fillRect: (x: number, y: number, width: number, height: number) => {
        this.fills.push({ x, y, width, height, color: this.fill, clip: this.clip });
      },
      save: () => this.clipsStack.push(this.clip),
      restore: () => {
        this.clip = this.clipsStack.pop() ?? null;
      },
      beginPath: () => {
        this.pendingRect = null;
      },
      rect: (x: number, y: number, width: number, height: number) => {
        this.pendingRect = { x, y, width, height };
      },
      clip: () => {
        if (this.pendingRect) {
          this.clip = this.pendingRect;
          this.clips.push(this.pendingRect);
        }
      },
      translate: () => {},
      scale: () => {},
      roundRect: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => {},
      measureText: (text: string) =>
        ({
          width: text.length * 8,
          actualBoundingBoxAscent: 8,
          actualBoundingBoxDescent: 2,
        }) as TextMetrics,
      fillText: (text: string, x: number, y: number) => {
        this.texts.push({ text, x, y, color: this.fill });
      },
      fillStyle: "",
      font: "",
      textBaseline: "alphabetic" as CanvasTextBaseline,
      globalAlpha: 1,
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "butt" as CanvasLineCap,
      lineJoin: "miter" as CanvasLineJoin,
    };
    Object.defineProperty(context, "fillStyle", {
      configurable: true,
      get: () => this.fill,
      set: (value: string | CanvasGradient | CanvasPattern) => {
        this.fill = String(value);
      },
    });
    Object.defineProperty(context, "font", {
      configurable: true,
      get: () => this.fontValue,
      set: (value: string) => {
        this.fontValue = value;
      },
    });
    this.context = context as CanvasRenderingContext2D;
  }
}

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

const measureText: TextMeasurer = { measure: (text) => text.length * 8 };
const typography = { family: "monospace", size: 12, lineHeight: 18 };
const headerTypography = { family: "system-ui", size: 14, statSize: 12 };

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

function build(files: readonly ParsedDiffFile[]): DiffDocumentModel {
  const input: BuildDiffDocumentModelInput = {
    files,
    collapsedFilePaths: new Set(),
    layout: "unified",
    wrapLines: false,
    viewportWidth: 320,
    typography,
    measureText,
    palette,
    labels: { binary: "Binary file", tooLarge: "File too large" },
  };
  return buildDiffDocumentModel(input);
}

function paint(
  model: DiffDocumentModel,
  recorder: CanvasRecorder,
  options: Partial<Parameters<typeof paintWebViewport>[0]> = {},
) {
  paintWebViewport({
    context: recorder.context,
    model,
    palette,
    typography,
    headerTypography,
    measureText,
    scrollTop: 0,
    viewportWidth: 320,
    viewportHeight: 220,
    horizontalOffsets: new Map(),
    selection: null,
    activeHeaderPath: null,
    devicePixelRatio: 1,
    ...options,
  });
}

function lineIndex(model: DiffDocumentModel, content: string): number {
  return model.rows.findIndex(
    (row) => row.kind === "line" && row.cells.some((cell) => cell?.content === content),
  );
}

function hasCellContent(row: DiffDocumentModel["rows"][number], content: string): boolean {
  return row.kind === "line" && row.cells.some((cell) => cell?.content === content);
}

describe("web diff painting", () => {
  it("paints real add/delete rows with their backgrounds, gutters, and source text", () => {
    const model = build([parsedFile()]);
    const recorder = new CanvasRecorder();
    paint(model, recorder);

    const rowPaints = recorder.fills.filter(
      (fill) => fill.color === "delete-bg" || fill.color === "add-bg",
    );
    const removeRow = model.rows.find((row) => hasCellContent(row, "const oldValue = 1;"));
    const addRow = model.rows.find((row) => hasCellContent(row, "const newValue = 2;"));
    expect(removeRow?.kind).toBe("line");
    expect(addRow?.kind).toBe("line");
    if (removeRow?.kind !== "line" || addRow?.kind !== "line")
      throw new Error("Expected diff rows");
    expect(rowPaints).toEqual([
      {
        x: 0,
        y: removeRow.top,
        width: 320,
        height: removeRow.height,
        color: "delete-bg",
        clip: { x: 0, y: 0, width: 320, height: 220 },
      },
      {
        x: 0,
        y: addRow.top,
        width: 320,
        height: addRow.height,
        color: "add-bg",
        clip: { x: 0, y: 0, width: 320, height: 220 },
      },
    ]);
    expect(recorder.texts.map((entry) => entry.text)).toEqual([
      "@@ -1,2 +1,2 @@",
      "1",
      "const oldValue = 1;",
      "1",
      "const newValue = 2;",
      "2",
      "return value;",
      "+1",
      "-1",
      "example.ts",
      "src",
    ]);
  });

  it("paints selection rectangles from real source offsets and clips them to the code viewport", () => {
    const model = build([parsedFile()]);
    const addIndex = lineIndex(model, "const newValue = 2;");
    const selection: DiffSelection = {
      anchor: { fileIndex: 0, rowIndex: addIndex, cellIndex: 0, side: "new", sourceOffset: 6 },
      focus: { fileIndex: 0, rowIndex: addIndex, cellIndex: 0, side: "new", sourceOffset: 14 },
    };
    const recorder = new CanvasRecorder();
    paint(model, recorder, { selection });

    const selectionFills = recorder.fills.filter((fill) => fill.color === "selection");
    expect(selectionFills).toHaveLength(1);
    expect(selectionFills[0]).toEqual({
      x: model.files[0]!.gutterWidth + 8 + 6 * 8,
      y: model.rows[addIndex]!.top,
      width: 8 * 8,
      height: model.rows[addIndex]!.height,
      color: "selection",
      clip: {
        x: model.files[0]!.gutterWidth + 8,
        y: model.rows[addIndex]!.top,
        width: 320 - model.files[0]!.gutterWidth - 8,
        height: model.rows[addIndex]!.height,
      },
    });
  });

  it("clips a partial paint viewport and skips rows outside its document window", () => {
    const model = build([parsedFile("src/first.ts"), parsedFile("src/second.ts")]);
    const recorder = new CanvasRecorder();
    paint(model, recorder, { paintTop: 18, paintHeight: 18, viewportHeight: 36 });

    expect(recorder.transforms).toEqual([[1, 0, 0, 1, 0, 0]]);
    expect(recorder.clips[0]).toEqual({ x: 0, y: 18, width: 320, height: 18 });
    expect(recorder.texts.map((entry) => entry.text)).toEqual([
      "@@ -1,2 +1,2 @@",
      "+1",
      "-1",
      "first.ts",
      "src",
    ]);
    expect(recorder.texts.some((entry) => entry.text === "const newValue = 2;")).toBe(false);
    expect(recorder.fills.filter((fill) => fill.color === "surface")).toEqual([
      {
        x: 0,
        y: 18,
        width: 320,
        height: 18,
        color: "surface",
        clip: { x: 0, y: 18, width: 320, height: 18 },
      },
    ]);
  });

  it("paints the active file header separately from inactive headers", () => {
    const model = build([parsedFile("src/first.ts"), parsedFile("src/second.ts")]);
    const recorder = new CanvasRecorder();
    paint(model, recorder, { viewportHeight: model.height, activeHeaderPath: "src/second.ts" });

    const headerFills = recorder.fills.filter(
      (fill) => fill.color === "header" || fill.color === "active-header",
    );
    expect(headerFills.map((fill) => fill.color)).toEqual([
      "header",
      "header",
      "header",
      "active-header",
    ]);
    expect(recorder.texts.map((entry) => entry.text)).toContain("first.ts");
    expect(recorder.texts.map((entry) => entry.text)).toContain("second.ts");
  });

  it("renders the model's binary failure row and recovers to normal source painting", () => {
    const failed = build([parsedFile("src/data.bin", { status: "binary", hunks: [] })]);
    const failedRecorder = new CanvasRecorder();
    paint(failed, failedRecorder);
    expect(failed.rows).toEqual([
      expect.objectContaining({ kind: "status", label: "Binary file" }),
    ]);
    expect(failedRecorder.texts.map((entry) => entry.text)).toEqual([
      "Binary file",
      "+1",
      "-1",
      "data.bin",
      "src",
    ]);

    const recovered = build([parsedFile("src/data.bin")]);
    const recoveredRecorder = new CanvasRecorder();
    paint(recovered, recoveredRecorder);
    expect(recovered.rows.some((row) => row.kind === "status")).toBe(false);
    expect(recoveredRecorder.texts.map((entry) => entry.text)).toContain("const newValue = 2;");
    expect(recoveredRecorder.texts.map((entry) => entry.text)).not.toContain("Binary file");
  });
});

it("paints a direct active file header with its exact surface and change statistics", () => {
  const model = build([parsedFile("src/active.ts")]);
  const recorder = new CanvasRecorder();
  paintWebFileHeader({
    context: recorder.context,
    file: model.files[0]!,
    palette,
    typography: headerTypography,
    viewportWidth: 320,
    y: 12,
    activePath: "src/active.ts",
  });

  expect(recorder.fills.slice(0, 2)).toEqual([
    { x: 0, y: 12, width: 320, height: 30, color: "active-header", clip: null },
    { x: 0, y: 41, width: 320, height: 1, color: "header-border", clip: null },
  ]);
  expect(recorder.texts.map((entry) => entry.text)).toContain("+1");
  expect(recorder.texts.map((entry) => entry.text)).toContain("-1");
  expect(recorder.texts.map((entry) => entry.text)).toContain("active.ts");
});
