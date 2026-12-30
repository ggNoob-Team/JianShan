import { Terminal } from "@xterm/headless";
import { describe, expect, test } from "vitest";

import { captureTerminalLines } from "./terminal-capture.js";

async function writeTerminal(input: string): Promise<Terminal> {
  const terminal = new Terminal({ cols: 20, rows: 2, scrollback: 2 });
  await new Promise<void>((resolve) => terminal.write(input, resolve));
  return terminal;
}

describe("captureTerminalLines", () => {
  test("captures scrollback and grid as one ordered line range", async () => {
    const terminal = await writeTerminal("old\u001b[31m red\r\ncurrent\r\nnext");
    try {
      expect(captureTerminalLines(terminal.buffer.active, { start: 0, end: -1 })).toEqual({
        lines: ["old red", "current", "next"],
        totalLines: 3,
      });
    } finally {
      terminal.dispose();
    }
  });

  test("clamps out-of-range indexes and can preserve ANSI sequences", async () => {
    const terminal = await writeTerminal("\u001b[32mgreen");
    try {
      expect(
        captureTerminalLines(terminal.buffer.active, { start: -100, end: 100, stripAnsi: false }),
      ).toEqual({
        lines: ["green", ""],
        totalLines: 2,
      });
    } finally {
      terminal.dispose();
    }
  });
});
