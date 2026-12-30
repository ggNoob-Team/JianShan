import type { ParsedDiffFile } from "@getpaseo/protocol/messages";
import { describe, expect, it } from "vitest";
import {
  captureScrollAnchor,
  fileAtDocumentOffset,
  resolveScrollAnchor,
  visibleRowRange,
  buildDiffDocumentModel,
} from "./diff-document/model";
import {
  hitTestDiffDocument,
  selectAllSource,
  selectedSourceText,
} from "./diff-document/hit-testing";
import type {
  BuildDiffDocumentModelInput,
  DiffCell,
  DiffDocumentModel,
  DiffRow,
} from "./diff-document/types";

const measurer = { measure: (text: string) => Array.from(text).length * 10 };

function changedFile(path: string, oldText: string, newText: string): ParsedDiffFile {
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
          { type: "remove", content: oldText },
          { type: "add", content: newText },
        ],
      },
    ],
  };
}

function buildModel(overrides: Partial<BuildDiffDocumentModelInput> = {}): DiffDocumentModel {
  const input: BuildDiffDocumentModelInput = {
    files: [
      changedFile("src/one.ts", "old value", "new value"),
      changedFile("src/two.ts", "old", "new"),
    ],
    collapsedFilePaths: new Set(),
    layout: "unified",
    wrapLines: false,
    viewportWidth: 240,
    typography: { family: "monospace", size: 12, lineHeight: 18 },
    measureText: measurer,
    palette: {
      surface: "#000",
      headerSurface: "#111",
      border: "#222",
      foreground: "#fff",
      foregroundMuted: "#aaa",
      addition: "green",
      deletion: "red",
      additionBackground: "#010",
      deletionBackground: "#100",
      emptyBackground: "#111",
      selection: "blue",
      headerActiveSurface: "#222",
      headerBorder: "#333",
      statusSuccess: "green",
      statusDanger: "red",
      statusWarning: "orange",
      syntax: {},
    },
    labels: { binary: "Binary", tooLarge: "Too large" },
    ...overrides,
  };
  return buildDiffDocumentModel(input);
}

function firstLine(model: DiffDocumentModel): Extract<DiffRow, { kind: "line" }> {
  const row = model.rows.find(
    (candidate) =>
      candidate.kind === "line" &&
      candidate.cells.some((cell) => cell !== null && cell.type !== "header"),
  );
  if (!row || row.kind !== "line") throw new Error("Expected a diff line");
  return row;
}

function nonEmptyCell(row: Extract<DiffRow, { kind: "line" }>): DiffCell {
  const cell = row.cells.find(
    (candidate) =>
      candidate !== null && candidate.type !== "header" && candidate.content.length > 0,
  );
  if (!cell) throw new Error("Expected a source cell");
  return cell;
}

describe("diff document model and source selection", () => {
  it("returns the exact visible row window at file and row boundaries", () => {
    const model = buildModel();
    const first = model.files[0];
    const second = model.files[1];
    if (!first || !second) throw new Error("Expected two file sections");

    expect(fileAtDocumentOffset(model.files, first.top)).toBe(first);
    expect(fileAtDocumentOffset(model.files, first.bottom - 1)).toBe(first);
    expect(fileAtDocumentOffset(model.files, second.top)).toBe(second);
    expect(fileAtDocumentOffset(model.files, model.height)).toBeNull();

    const visible = visibleRowRange(model.rows, first.bodyTop, model.lineHeight);
    expect(visible.start).toBe(first.rowStart);
    expect(visible.end).toBeGreaterThan(visible.start);
    expect(visible.end).toBeLessThanOrEqual(first.rowEnd);
  });

  it("keeps a collapsed file addressable by its header without materializing body rows", () => {
    const model = buildModel({ collapsedFilePaths: new Set(["src/one.ts"]) });
    const first = model.files[0];
    const second = model.files[1];
    if (!first || !second) throw new Error("Expected two file sections");

    expect(first.isCollapsed).toBe(true);
    expect(first.rowStart).toBe(first.rowEnd);
    expect(first.bodyHeight).toBe(0);
    expect(fileAtDocumentOffset(model.files, first.top + 1)?.path).toBe("src/one.ts");
    expect(second.top).toBe(first.bottom);
    expect(model.rows.some((row) => row.path === "src/one.ts")).toBe(false);
  });

  it("captures and resolves a source anchor after the document is relaid out", () => {
    const narrow = buildModel({ viewportWidth: 120, wrapLines: true });
    const row = firstLine(narrow);
    const anchor = captureScrollAnchor(narrow, row.top + 2);
    if (!anchor) throw new Error("Expected a scroll anchor");

    const wide = buildModel({ viewportWidth: 360, wrapLines: true });
    const resolved = resolveScrollAnchor(wide, anchor);
    expect(resolved).toBeGreaterThanOrEqual(wide.files[0]?.top ?? 0);
    expect(resolved).toBeLessThanOrEqual(wide.height);
  });

  it("selects source from the hit cell and never crosses the opposite split side", () => {
    const model = buildModel({
      layout: "split",
      files: [changedFile("src/split.ts", "old side", "new side")],
    });
    const row = firstLine(model);
    const source = nonEmptyCell(row);
    const cellIndex = row.cells.indexOf(source);
    const hit = hitTestDiffDocument({
      model,
      x: (model.viewportWidth * (cellIndex + 0.5)) / row.cells.length,
      documentY: row.top + 2,
      horizontalOffset: 0,
    });
    if (!hit || hit.kind !== "cell") throw new Error("Expected a source cell hit");

    const allSource = selectAllSource(model, hit.position);
    if (!allSource) throw new Error("Expected a selection");
    const selected = selectedSourceText(model, allSource);
    const selectedSideText = model.rows
      .filter((candidate) => candidate.kind === "line")
      .map((candidate) =>
        candidate.kind === "line" ? candidate.cells[hit.position.cellIndex] : null,
      )
      .filter((cell): cell is DiffCell => cell !== null)
      .map((cell) => cell.content)
      .join("\n");
    expect(selected).toBe(selectedSideText);
  });
});
