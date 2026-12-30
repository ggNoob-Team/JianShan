import { describe, expect, it } from "vitest";
import { darkClaudeTheme, lightTheme } from "@/styles/theme";
import { resolveThemeColorScheme } from "./color-scheme";

describe("appearance media behavior", () => {
  it("keeps explicit themes fixed and adaptive mode tied to the system", () => {
    expect(resolveThemeColorScheme("light", null, "dark")).toBe("light");
    expect(resolveThemeColorScheme("dark", null, "light")).toBe("dark");
    expect(resolveThemeColorScheme("auto", null, "dark")).toBe("dark");
    expect(resolveThemeColorScheme("auto", null, null)).toBe("light");
    expect(lightTheme.colorScheme).toBe("light");
    expect(darkClaudeTheme.colorScheme).toBe("dark");
  });

  it("uses a plugin theme declaration and adapts when the declaration is unavailable", () => {
    expect(resolveThemeColorScheme("plugin", { colorScheme: "dark" }, "light")).toBe("dark");
    expect(resolveThemeColorScheme("plugin", { colorScheme: "light" }, "dark")).toBe("light");
    expect(resolveThemeColorScheme("plugin", null, "dark")).toBe("dark");
    expect(resolveThemeColorScheme("plugin", null, "light")).toBe("light");
  });
});
