import { describe, expect, it } from "vitest";
import { darkTheme } from "@/styles/theme";
import { getCodeInsets, lineNumberGutterWidth } from "./code-insets";

describe("code insets", () => {
  it("keeps the gutter wide enough for at least two digits", () => {
    expect(lineNumberGutterWidth(1, 12)).toBe(lineNumberGutterWidth(99, 12));
    expect(lineNumberGutterWidth(100, 12)).toBeGreaterThan(lineNumberGutterWidth(99, 12));
  });

  it("scales the gutter by the number of displayed digits and font size", () => {
    expect(lineNumberGutterWidth(999, 10)).toBe(33);
    expect(lineNumberGutterWidth(999, 20)).toBe(51);
  });

  it("uses the theme spacing contract for code padding", () => {
    expect(getCodeInsets(darkTheme)).toEqual({
      padding: darkTheme.spacing[3],
      extraRight: darkTheme.spacing[4],
      extraBottom: darkTheme.spacing[3],
    });
  });
});
