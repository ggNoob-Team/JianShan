import { describe, expect, it } from "vitest";
import {
  DEFAULT_USER_MESSAGE_BUBBLE_STYLE,
  USER_MESSAGE_BUBBLE_STYLES,
  resolveUserMessageBubbleTokens,
} from "./user-message-bubble-style";
import { THEME_OPTIONS, darkClaudeTheme, darkTheme, lightTheme, type Theme } from "./theme";

function parseHexColor(color: string): [number, number, number] {
  const hex = color.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(hex)) {
    throw new Error(`Expected a 6-digit hex color, received ${color}`);
  }
  return [
    Number.parseInt(hex.slice(0, 2), 16),
    Number.parseInt(hex.slice(2, 4), 16),
    Number.parseInt(hex.slice(4, 6), 16),
  ];
}

function blendHexColors(base: string, tint: string, amount: number): string {
  const baseRgb = parseHexColor(base);
  const tintRgb = parseHexColor(tint);
  const channels = baseRgb.map((channel, index) => {
    const tinted = channel * (1 - amount) + (tintRgb[index] ?? channel) * amount;
    return Math.round(tinted).toString(16).padStart(2, "0");
  });
  return `#${channels.join("")}`;
}

function relativeLuminance(color: string): number {
  const channels = parseHexColor(color).map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function contrastRatio(foreground: string, background: string): number {
  const darker = Math.min(relativeLuminance(foreground), relativeLuminance(background));
  const lighter = Math.max(relativeLuminance(foreground), relativeLuminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

const concreteThemes = THEME_OPTIONS.flatMap((option) =>
  "theme" in option ? [{ name: option.name, theme: option.theme as Theme }] : [],
);

describe("user message bubble style tokens", () => {
  it("exposes the seven approved styles with minimal as the default", () => {
    expect(USER_MESSAGE_BUBBLE_STYLES).toEqual([
      "classic",
      "minimal",
      "tonal",
      "accent",
      "editorial",
      "terminal",
      "midnight",
    ]);
    expect(DEFAULT_USER_MESSAGE_BUBBLE_STYLE).toBe("minimal");
  });

  it("keeps Classic aligned with the existing shadowed bubble contract", () => {
    const light = resolveUserMessageBubbleTokens("classic", "light", lightTheme);
    expect(light).toMatchObject({
      backgroundColor: lightTheme.colors.surface3,
      borderColor: lightTheme.colors.surface4,
      borderWidth: 1,
      borderRadius: lightTheme.borderRadius["2xl"],
      borderTopRightRadius: lightTheme.borderRadius.sm,
      paddingHorizontal: lightTheme.spacing[4],
      paddingVertical: lightTheme.spacing[4],
      paddingRight: lightTheme.spacing[4],
      textColor: lightTheme.colors.foreground,
      fontFamily: null,
      shadow: {
        color: "#000000",
        offsetY: 4,
        opacity: 0.24,
        radius: 12,
        elevation: 4,
      },
      overlay: null,
      railColor: null,
      railWidth: 0,
      prefixColor: null,
    });

    const dark = resolveUserMessageBubbleTokens("classic", "dark", darkTheme);
    expect(dark).toMatchObject({
      backgroundColor: darkTheme.colors.surface3,
      borderColor: darkTheme.colors.surface4,
      textColor: darkTheme.colors.foreground,
    });
  });

  it("resolves Minimal as a quiet, shadowless surface", () => {
    const light = resolveUserMessageBubbleTokens("minimal", "light", lightTheme);
    expect(light).toMatchObject({
      backgroundColor: lightTheme.colors.surface1,
      borderColor: lightTheme.colors.surface3,
      borderWidth: 1,
      borderRadius: lightTheme.borderRadius.xl,
      borderTopRightRadius: lightTheme.borderRadius.xl,
      paddingHorizontal: lightTheme.spacing[4],
      paddingVertical: lightTheme.spacing[3],
      paddingRight: lightTheme.spacing[4],
      textColor: lightTheme.colors.foreground,
      fontFamily: null,
      shadow: null,
      overlay: null,
      railColor: null,
      prefixColor: null,
    });

    const dark = resolveUserMessageBubbleTokens("minimal", "dark", darkTheme);
    expect(dark).toMatchObject({
      backgroundColor: darkTheme.colors.surface1,
      borderColor: darkTheme.colors.surface3,
      textColor: darkTheme.colors.foreground,
      shadow: null,
    });
  });

  it("tints Tonal through an overlay so theme tokens keep working on web and native", () => {
    const light = resolveUserMessageBubbleTokens("tonal", "light", lightTheme);
    expect(light).toMatchObject({
      backgroundColor: lightTheme.colors.surface0,
      borderColor: lightTheme.colors.surface3,
      textColor: lightTheme.colors.foreground,
      shadow: null,
      overlay: {
        fillColor: lightTheme.colors.accent,
        fillOpacity: 0.12,
        borderColor: lightTheme.colors.accent,
        borderWidth: 1,
        borderOpacity: 0.24,
      },
    });

    const dark = resolveUserMessageBubbleTokens("tonal", "dark", darkTheme);
    expect(dark.overlay).toEqual({
      fillColor: darkTheme.colors.accentBright,
      fillOpacity: 0.18,
      borderColor: darkTheme.colors.accentBright,
      borderWidth: 1,
      borderOpacity: 0.34,
    });

    const claude = resolveUserMessageBubbleTokens("tonal", "dark", darkClaudeTheme);
    expect(claude.overlay?.fillColor).toBe(darkClaudeTheme.colors.accentBright);
    expect(claude.overlay?.fillColor).not.toBe(dark.overlay?.fillColor);
  });

  it("uses the accent palette with a contrasting foreground for Accent", () => {
    const light = resolveUserMessageBubbleTokens("accent", "light", lightTheme);
    expect(light).toMatchObject({
      backgroundColor: lightTheme.colors.accent,
      borderColor: lightTheme.colors.accent,
      borderWidth: 0,
      borderRadius: lightTheme.borderRadius["2xl"],
      borderTopRightRadius: lightTheme.borderRadius.lg,
      textColor: lightTheme.colors.accentForeground,
      shadow: {
        color: lightTheme.colors.accent,
        offsetY: 4,
        opacity: 0.24,
        radius: 9,
        elevation: 3,
      },
    });

    const dark = resolveUserMessageBubbleTokens("accent", "dark", darkTheme);
    expect(dark).toMatchObject({
      backgroundColor: darkTheme.colors.accentBright,
      borderColor: darkTheme.colors.accentBright,
      textColor: darkTheme.colors.surface0,
      shadow: {
        color: darkTheme.colors.accentBright,
        offsetY: 4,
        opacity: 0.18,
        radius: 10,
        elevation: 3,
      },
    });

    const claude = resolveUserMessageBubbleTokens("accent", "dark", darkClaudeTheme);
    expect(claude.backgroundColor).toBe(darkClaudeTheme.colors.accentBright);
    expect(claude.textColor).toBe(darkClaudeTheme.colors.surface0);
  });

  it("adds Editorial rail, Terminal prefix, and Midnight depth as style-specific decoration", () => {
    const editorial = resolveUserMessageBubbleTokens("editorial", "light", lightTheme);
    expect(editorial).toMatchObject({
      backgroundColor: "#fbf8f1",
      borderColor: "#e6dfd1",
      borderRadius: lightTheme.borderRadius.md,
      borderTopRightRadius: lightTheme.borderRadius.md,
      paddingRight: lightTheme.spacing[4] + 9,
      textColor: "#1a1a1e",
      shadow: null,
      railColor: lightTheme.colors.accent,
      railWidth: 3,
    });

    const editorialDark = resolveUserMessageBubbleTokens("editorial", "dark", darkTheme);
    expect(editorialDark).toMatchObject({
      backgroundColor: "#24231f",
      borderColor: "#3d3a32",
      textColor: "#f4f0e6",
      railColor: darkTheme.colors.accentBright,
    });

    const terminal = resolveUserMessageBubbleTokens("terminal", "light", lightTheme);
    expect(terminal).toMatchObject({
      backgroundColor: "#111417",
      borderColor: "#2d4a3e",
      textColor: "#e8f5ee",
      fontFamily: lightTheme.fontFamily.mono,
      prefixColor: "#7ccba0",
      shadow: null,
    });

    const terminalDark = resolveUserMessageBubbleTokens("terminal", "dark", darkTheme);
    expect(terminalDark.borderColor).toBe("#36594a");

    const midnight = resolveUserMessageBubbleTokens("midnight", "light", lightTheme);
    expect(midnight).toMatchObject({
      backgroundColor: "#172554",
      borderColor: "#3b82f6",
      borderRadius: lightTheme.borderRadius["2xl"],
      borderTopRightRadius: lightTheme.borderRadius.md,
      textColor: "#eef4ff",
      shadow: {
        color: "#2563eb",
        offsetY: 5,
        opacity: 0.24,
        radius: 11,
        elevation: 4,
      },
    });

    const midnightDark = resolveUserMessageBubbleTokens("midnight", "dark", darkTheme);
    expect(midnightDark).toMatchObject({
      backgroundColor: "#1e3a8a",
      borderColor: "#60a5fa",
      textColor: "#eef4ff",
      shadow: {
        color: "#60a5fa",
        offsetY: 5,
        opacity: 0.18,
        radius: 12,
        elevation: 4,
      },
    });
  });

  it("keeps every style above 4.5:1 text contrast in every supported theme", () => {
    for (const { name, theme } of concreteThemes) {
      for (const style of USER_MESSAGE_BUBBLE_STYLES) {
        const tokens = resolveUserMessageBubbleTokens(style, theme.colorScheme, theme);
        const background = tokens.overlay
          ? blendHexColors(
              tokens.backgroundColor,
              tokens.overlay.fillColor,
              tokens.overlay.fillOpacity,
            )
          : tokens.backgroundColor;
        const ratio = contrastRatio(tokens.textColor, background);
        expect(ratio, `${name}/${style}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
