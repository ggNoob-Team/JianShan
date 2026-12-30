import { describe, expect, it } from "vitest";
import {
  DEFAULT_TERMINAL_FONT_FAMILY,
  resolveTerminalFontFamily,
  resolveTerminalFontSize,
} from "./terminal-font";

describe("terminal font settings", () => {
  it("trims a configured family and falls back for blank input", () => {
    expect(resolveTerminalFontFamily("  Fira Code  ")).toBe("Fira Code");
    expect(resolveTerminalFontFamily("   ")).toBe(DEFAULT_TERMINAL_FONT_FAMILY);
    expect(resolveTerminalFontFamily(undefined)).toBe(DEFAULT_TERMINAL_FONT_FAMILY);
  });

  it("accepts finite positive sizes and rejects invalid settings", () => {
    expect(resolveTerminalFontSize(15)).toBe(15);
    expect(resolveTerminalFontSize(0)).toBe(13);
    expect(resolveTerminalFontSize(-2)).toBe(13);
    expect(resolveTerminalFontSize(Number.NaN)).toBe(13);
    expect(resolveTerminalFontSize(Number.POSITIVE_INFINITY)).toBe(13);
    expect(resolveTerminalFontSize(undefined)).toBe(13);
  });
});
