import { describe, expect, it } from "vitest";
import { darkTheme } from "@/styles/theme";
import { getStatusDotColor } from "./status-dot-color";

describe("status dot color", () => {
  it.each([
    ["needs_input", darkTheme.colors.statusDotWarning],
    ["failed", darkTheme.colors.statusDotDanger],
    ["running", darkTheme.colors.statusDotRunning],
    ["attention", darkTheme.colors.statusDotSuccess],
  ] as const)("maps %s to its semantic color", (bucket, color) => {
    expect(getStatusDotColor({ theme: darkTheme, bucket })).toBe(color);
  });

  it("only paints done as inactive when requested", () => {
    expect(getStatusDotColor({ theme: darkTheme, bucket: "done" })).toBeNull();
    expect(getStatusDotColor({ theme: darkTheme, bucket: "done", showDoneAsInactive: true })).toBe(
      darkTheme.colors.border,
    );
  });
});
