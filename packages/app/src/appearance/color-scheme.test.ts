import { describe, expect, it } from "vitest";
import { darkClaudeTheme, lightTheme, type ThemePreference } from "@/styles/theme";
import { resolveThemeColorScheme } from "./color-scheme";

describe("resolveThemeColorScheme", () => {
  it("uses the color scheme of each explicit built-in theme", () => {
    expect(resolveThemeColorScheme("light", null, "dark")).toBe("light");
    expect(resolveThemeColorScheme("dark", null, "light")).toBe("dark");
    expect(resolveThemeColorScheme("zinc", null, "light")).toBe("dark");
    expect(resolveThemeColorScheme("midnight", null, "light")).toBe("dark");
    expect(resolveThemeColorScheme("claude", null, "light")).toBe("dark");
    expect(resolveThemeColorScheme("ghostty", null, "light")).toBe("dark");
    expect(resolveThemeColorScheme("nikus", null, "light")).toBe("dark");
    expect(resolveThemeColorScheme("pureBlack", null, "light")).toBe("dark");
  });

  it("follows the system color scheme for adaptive mode", () => {
    expect(resolveThemeColorScheme("auto", null, "dark")).toBe("dark");
    expect(resolveThemeColorScheme("auto", null, "light")).toBe("light");
    expect(resolveThemeColorScheme("auto", null, null)).toBe("light");
  });

  it("uses a contributed plugin theme's declared color scheme", () => {
    expect(resolveThemeColorScheme("plugin", { colorScheme: "dark" }, "light")).toBe("dark");
    expect(resolveThemeColorScheme("plugin", { colorScheme: "light" }, "dark")).toBe("light");
  });

  it("falls back to adaptive behavior when a plugin theme is no longer available", () => {
    expect(resolveThemeColorScheme("plugin", null, "dark")).toBe("dark");
    expect(resolveThemeColorScheme("plugin", null, "light")).toBe("light");
  });

  it("defaults unknown preferences to light", () => {
    expect(resolveThemeColorScheme("unknown" as ThemePreference, null, "dark")).toBe("light");
    expect(resolveThemeColorScheme(lightTheme.colorScheme, null, null)).toBe("light");
    expect(darkClaudeTheme.colorScheme).toBe("dark");
  });
});
