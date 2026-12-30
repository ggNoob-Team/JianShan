import { describe, expect, it } from "vitest";
import { encodeTerminalPaste } from "../runtime/terminal-paste";
import { resolveTerminalRestoreOptions } from "../runtime/terminal-restore-options";

describe("terminal webview upstream replacement contracts", () => {
  it("keeps bracketed paste and restore options explicit across the webview boundary", () => {
    expect(encodeTerminalPaste({ text: "echo ready", bracketedPaste: false })).toBe("echo ready");
    expect(encodeTerminalPaste({ text: "echo ready", bracketedPaste: true })).toBe(
      "\x1b[200~echo ready\x1b[201~",
    );
    expect(
      resolveTerminalRestoreOptions({
        supportsTerminalRestoreModes: true,
        canClaimSize: true,
        scrollbackLines: 500,
        size: { rows: 24, cols: 80 },
      }),
    ).toEqual({
      mode: "visible-snapshot",
      scrollbackLines: 500,
      size: { rows: 24, cols: 80 },
    });
  });
});
