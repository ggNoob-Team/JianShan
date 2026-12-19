import type { Theme } from "./theme";

export const USER_MESSAGE_BUBBLE_STYLES = [
  "classic",
  "minimal",
  "tonal",
  "accent",
  "editorial",
  "terminal",
  "midnight",
] as const;

export type UserMessageBubbleStyle = (typeof USER_MESSAGE_BUBBLE_STYLES)[number];
export type UserMessageBubbleColorScheme = "light" | "dark";

export const DEFAULT_USER_MESSAGE_BUBBLE_STYLE: UserMessageBubbleStyle = "minimal";

export interface UserMessageBubbleShadow {
  color: string;
  offsetY: number;
  opacity: number;
  radius: number;
  elevation: number;
}

export interface UserMessageBubbleOverlay {
  fillColor: string;
  fillOpacity: number;
  borderColor: string;
  borderWidth: number;
  borderOpacity: number;
}

export interface UserMessageBubbleTokens {
  backgroundColor: string;
  borderColor: string;
  borderWidth: number;
  borderRadius: number;
  borderTopRightRadius: number;
  paddingHorizontal: number;
  paddingVertical: number;
  paddingRight: number;
  textColor: string;
  /** Null keeps the app's default UI font; terminal uses the theme's mono stack. */
  fontFamily: string | null;
  shadow: UserMessageBubbleShadow | null;
  /** Absolute tint and border layers keep Tonal theme-reactive without JS color math. */
  overlay: UserMessageBubbleOverlay | null;
  railColor: string | null;
  railWidth: number;
  prefixColor: string | null;
}

function shadow(input: {
  color: string;
  offsetY: number;
  opacity: number;
  radius: number;
  elevation: number;
}): UserMessageBubbleShadow {
  return {
    color: input.color,
    offsetY: input.offsetY,
    opacity: input.opacity,
    radius: input.radius,
    elevation: input.elevation,
  };
}

const BUBBLE_SCHEME = {
  light: {
    tonalFillOpacity: 0.12,
    tonalBorderOpacity: 0.24,
    accentShadowOpacity: 0.24,
    accentShadowRadius: 9,
    editorialBackground: "#fbf8f1",
    editorialBorder: "#e6dfd1",
    editorialText: "#1a1a1e",
    terminalBorder: "#2d4a3e",
    midnightBackground: "#172554",
    midnightBorder: "#3b82f6",
    midnightShadowColor: "#2563eb",
    midnightShadowOpacity: 0.24,
    midnightShadowRadius: 11,
  },
  dark: {
    tonalFillOpacity: 0.18,
    tonalBorderOpacity: 0.34,
    accentShadowOpacity: 0.18,
    accentShadowRadius: 10,
    editorialBackground: "#24231f",
    editorialBorder: "#3d3a32",
    editorialText: "#f4f0e6",
    terminalBorder: "#36594a",
    midnightBackground: "#1e3a8a",
    midnightBorder: "#60a5fa",
    midnightShadowColor: "#60a5fa",
    midnightShadowOpacity: 0.18,
    midnightShadowRadius: 12,
  },
} as const;

function accentToken(colorScheme: UserMessageBubbleColorScheme, theme: Theme): string {
  return colorScheme === "dark" ? theme.colors.accentBright : theme.colors.accent;
}

function accentForegroundToken(colorScheme: UserMessageBubbleColorScheme, theme: Theme): string {
  return colorScheme === "dark" ? theme.colors.surface0 : theme.colors.accentForeground;
}

export function resolveUserMessageBubbleTokens(
  style: UserMessageBubbleStyle,
  colorScheme: UserMessageBubbleColorScheme,
  theme: Theme,
): UserMessageBubbleTokens {
  const scheme = BUBBLE_SCHEME[colorScheme];
  const base = {
    overlay: null,
    railColor: null,
    railWidth: 0,
    prefixColor: null,
  } satisfies Pick<UserMessageBubbleTokens, "overlay" | "railColor" | "railWidth" | "prefixColor">;

  switch (style) {
    case "classic":
      return {
        ...base,
        backgroundColor: theme.colors.surface3,
        borderColor: theme.colors.surface4,
        borderWidth: theme.borderWidth[1],
        borderRadius: theme.borderRadius["2xl"],
        borderTopRightRadius: theme.borderRadius.sm,
        paddingHorizontal: theme.spacing[4],
        paddingVertical: theme.spacing[4],
        paddingRight: theme.spacing[4],
        textColor: theme.colors.foreground,
        fontFamily: null,
        shadow: shadow({
          color: "#000000",
          offsetY: 4,
          opacity: 0.24,
          radius: 12,
          elevation: 4,
        }),
      };
    case "minimal":
      return {
        ...base,
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.surface3,
        borderWidth: theme.borderWidth[1],
        borderRadius: theme.borderRadius.xl,
        borderTopRightRadius: theme.borderRadius.xl,
        paddingHorizontal: theme.spacing[4],
        paddingVertical: theme.spacing[3],
        paddingRight: theme.spacing[4],
        textColor: theme.colors.foreground,
        fontFamily: null,
        shadow: null,
      };
    case "tonal": {
      const accent = accentToken(colorScheme, theme);
      return {
        ...base,
        backgroundColor: theme.colors.surface0,
        borderColor: theme.colors.surface3,
        borderWidth: theme.borderWidth[1],
        borderRadius: theme.borderRadius["2xl"],
        borderTopRightRadius: theme.borderRadius.md,
        paddingHorizontal: theme.spacing[4],
        paddingVertical: theme.spacing[3],
        paddingRight: theme.spacing[4],
        textColor: theme.colors.foreground,
        fontFamily: null,
        shadow: null,
        overlay: {
          fillColor: accent,
          fillOpacity: scheme.tonalFillOpacity,
          borderColor: accent,
          borderWidth: theme.borderWidth[1],
          borderOpacity: scheme.tonalBorderOpacity,
        },
      };
    }
    case "accent": {
      const background = accentToken(colorScheme, theme);
      return {
        ...base,
        backgroundColor: background,
        borderColor: background,
        borderWidth: theme.borderWidth[0],
        borderRadius: theme.borderRadius["2xl"],
        borderTopRightRadius: theme.borderRadius.lg,
        paddingHorizontal: theme.spacing[4],
        paddingVertical: theme.spacing[4],
        paddingRight: theme.spacing[4],
        textColor: accentForegroundToken(colorScheme, theme),
        fontFamily: null,
        shadow: shadow({
          color: background,
          offsetY: 4,
          opacity: scheme.accentShadowOpacity,
          radius: scheme.accentShadowRadius,
          elevation: 3,
        }),
      };
    }
    case "editorial":
      return {
        ...base,
        backgroundColor: scheme.editorialBackground,
        borderColor: scheme.editorialBorder,
        borderWidth: theme.borderWidth[1],
        borderRadius: theme.borderRadius.md,
        borderTopRightRadius: theme.borderRadius.md,
        paddingHorizontal: theme.spacing[4],
        paddingVertical: theme.spacing[4],
        paddingRight: theme.spacing[4] + 9,
        textColor: scheme.editorialText,
        fontFamily: null,
        shadow: null,
        railColor: accentToken(colorScheme, theme),
        railWidth: 3,
      };
    case "terminal":
      return {
        ...base,
        backgroundColor: "#111417",
        borderColor: scheme.terminalBorder,
        borderWidth: theme.borderWidth[1],
        borderRadius: theme.borderRadius.lg,
        borderTopRightRadius: theme.borderRadius.lg,
        paddingHorizontal: theme.spacing[4],
        paddingVertical: theme.spacing[3],
        paddingRight: theme.spacing[4],
        textColor: "#e8f5ee",
        fontFamily: theme.fontFamily.mono,
        shadow: null,
        prefixColor: "#7ccba0",
      };
    case "midnight":
      return {
        ...base,
        backgroundColor: scheme.midnightBackground,
        borderColor: scheme.midnightBorder,
        borderWidth: theme.borderWidth[1],
        borderRadius: theme.borderRadius["2xl"],
        borderTopRightRadius: theme.borderRadius.md,
        paddingHorizontal: theme.spacing[4],
        paddingVertical: theme.spacing[4],
        paddingRight: theme.spacing[4],
        textColor: "#eef4ff",
        fontFamily: null,
        shadow: shadow({
          color: scheme.midnightShadowColor,
          offsetY: 5,
          opacity: scheme.midnightShadowOpacity,
          radius: scheme.midnightShadowRadius,
          elevation: 4,
        }),
      };
  }
}
