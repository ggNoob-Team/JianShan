import { describe, expect, it } from "vitest";
import { createNativeHeadlessTerminal } from "./headless-terminal-state";
import {
  copyTerminalSelection,
  createTerminalSelectionModel,
  extractTerminalSelectedText,
  resolveTerminalSelectionRects,
  resolveTerminalWordSelection,
} from "./terminal-selection";

describe("terminal selection state and copy boundaries", () => {
  it("clamps a drag, preserves the anchor, and clears stale epochs", () => {
    const model = createTerminalSelectionModel();
    const bounds = { oldestRow: 4, newestRow: 8, coordinateEpoch: 3 };
    expect(model.begin({ coordinate: { row: 1, col: -2 }, bounds })).toEqual({
      range: { start: { row: 4, col: 0 }, end: { row: 4, col: 0 }, coordinateEpoch: 3 },
    });
    expect(model.update({ coordinate: { row: 20, col: 6 }, bounds })).toEqual({
      range: { start: { row: 4, col: 0 }, end: { row: 8, col: 6 }, coordinateEpoch: 3 },
    });
    expect(model.sync({ bounds: { ...bounds, coordinateEpoch: 4 } })).toEqual({ range: null });
    expect(model.clear()).toEqual({ range: null });
  });

  it("creates one rectangle per visible row with clamped terminal columns", () => {
    expect(
      resolveTerminalSelectionRects({
        selection: {
          start: { row: 8, col: -3 },
          end: { row: 11, col: 99 },
          coordinateEpoch: 1,
        },
        viewport: { firstRow: 9, rows: 2, cols: 10 },
        metrics: { cellWidth: 7, cellHeight: 12 },
      }),
    ).toEqual([
      { key: "9:0:9", x: 0, y: 0, width: 70, height: 12 },
      { key: "10:0:9", x: 0, y: 12, width: 70, height: 12 },
    ]);
  });

  it("copies wide-character selections without continuation-cell spaces and rejects stale ranges", async () => {
    const terminal = createNativeHeadlessTerminal({ rows: 4, cols: 30 });
    try {
      await terminal.write("alpha 한글 omega");
      const bounds = terminal.getBufferBounds();
      const selection = resolveTerminalWordSelection({
        terminal,
        coordinate: { row: bounds.cursorRow, col: 8 },
      });
      expect(selection).toEqual({
        start: { row: bounds.cursorRow, col: 6 },
        end: { row: bounds.cursorRow, col: 9 },
        coordinateEpoch: bounds.coordinateEpoch,
      });
      const copied: string[] = [];
      await expect(
        copyTerminalSelection({
          terminal,
          selection,
          clipboard: {
            writeText: async (text) => {
              copied.push(text);
            },
          },
        }),
      ).resolves.toBe("한글");
      expect(copied).toEqual(["한글"]);
      expect(
        extractTerminalSelectedText({
          terminal,
          selection: selection
            ? { ...selection, coordinateEpoch: bounds.coordinateEpoch - 1 }
            : null,
        }),
      ).toBe("");
    } finally {
      terminal.dispose();
    }
  });
});
