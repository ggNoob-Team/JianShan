import { describe, expect, it } from "vitest";
import type { TerminalCell } from "@getpaseo/protocol/messages";
import { createNativeHeadlessTerminal } from "./headless-terminal-state";
import { extractTerminalSelectedText, resolveTerminalWordSelection } from "./terminal-selection";
import {
  createTerminalCellStyleResolver,
  parseTerminalColor,
  DEFAULT_TERMINAL_THEME,
  NATIVE_TERMINAL_SELECTION_COLORS,
} from "./colors";

function cell(
  char: string,
  overrides: Partial<TerminalCell> & { width?: number } = {},
): TerminalCell & { width?: number } {
  return { char, ...overrides };
}

describe("native terminal colors and row rendering", () => {
  it("resolves ANSI, indexed, RGB, inverse, dim, and decorations with stable cache keys", () => {
    const resolver = createTerminalCellStyleResolver(DEFAULT_TERMINAL_THEME);
    const ansi = resolver.resolve(cell("A", { fg: 1, fgMode: 1, bold: true, underline: true }));
    const indexed = resolver.resolve(cell("B", { fg: 196, fgMode: 2 }));
    const rgb = resolver.resolve(cell("C", { fg: 0x123456, fgMode: 3, bg: 0x010203, bgMode: 3 }));
    const inverse = resolver.resolve(
      cell("D", { fg: 2, fgMode: 1, bg: 4, bgMode: 1, inverse: true }),
    );
    const dimStrike = resolver.resolve(cell("E", { dim: true, strikethrough: true }));

    expect(ansi).toEqual({
      foreground: parseTerminalColor(DEFAULT_TERMINAL_THEME.red, 0),
      background: 0,
      flags: 5,
    });
    expect(indexed.foreground).toBe(0xffff0000);
    expect(rgb).toEqual({ foreground: 0xff123456, background: 0xff010203, flags: 0 });
    expect(inverse).toEqual({
      foreground: parseTerminalColor(DEFAULT_TERMINAL_THEME.blue, 0),
      background: parseTerminalColor(DEFAULT_TERMINAL_THEME.green, 0),
      flags: 0,
    });
    expect(dimStrike.flags).toBe(24);
    expect(resolver.resolve(cell("A", { fg: 1, fgMode: 1, bold: true, underline: true }))).toEqual(
      ansi,
    );
    expect(NATIVE_TERMINAL_SELECTION_COLORS).toEqual({ background: 0x472684ff });
  });

  it("keeps wide-character columns and copied selection text aligned with the native grid", async () => {
    const terminal = createNativeHeadlessTerminal({ rows: 3, cols: 30 });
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
      expect(extractTerminalSelectedText({ terminal, selection })).toBe("한글");
    } finally {
      terminal.dispose();
    }
  });
});
