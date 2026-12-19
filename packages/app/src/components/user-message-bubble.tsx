import { useMemo, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { isWeb } from "@/constants/platform";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import {
  DEFAULT_USER_MESSAGE_BUBBLE_STYLE,
  resolveUserMessageBubbleTokens,
  type UserMessageBubbleColorScheme,
  type UserMessageBubbleOverlay,
  type UserMessageBubbleShadow,
  type UserMessageBubbleStyle,
} from "@/styles/user-message-bubble-style";
import type { Theme } from "@/styles/theme";

const COMPACT_PADDING_HORIZONTAL = 10;
const COMPACT_PADDING_VERTICAL = 9;
const EDITORIAL_COMPACT_PADDING_RIGHT = 22;
const TERMINAL_TEXT_SCALE = 0.92;
const TEXT_ROW_GAP = 8;

interface ShadowStyleProps {
  boxShadow?: string;
  shadowColor?: string;
  shadowOffset?: { width: number; height: number };
  shadowOpacity?: number;
  shadowRadius?: number;
  elevation?: number;
}

interface OverlayStyleProps {
  position: "absolute";
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  borderRadius: number;
  borderTopRightRadius: number;
  backgroundColor?: string;
  opacity?: number;
  borderWidth?: number;
  borderColor?: string;
}

interface WebTextMetrics {
  lineHeight?: number;
  overflowWrap?: "anywhere";
}

function textFontSize(style: UserMessageBubbleStyle, theme: Theme, compact: boolean): number {
  const baseSize = compact ? theme.fontSize.sm : theme.fontSize.content;
  return style === "terminal" ? Math.round(baseSize * TERMINAL_TEXT_SCALE) : baseSize;
}

function compactPaddingRight(style: UserMessageBubbleStyle): number {
  return style === "editorial" ? EDITORIAL_COMPACT_PADDING_RIGHT : COMPACT_PADDING_HORIZONTAL;
}

function webTextMetrics(fontSize: number, compact: boolean): WebTextMetrics {
  if (!isWeb) return {};
  return {
    lineHeight: Math.round(fontSize * (compact ? 1.45 : 1.4)),
    overflowWrap: "anywhere",
  };
}

function webAccentShadow(shadow: UserMessageBubbleShadow): string {
  const color = `color-mix(in srgb, ${shadow.color} ${Math.round(shadow.opacity * 100)}%, transparent)`;
  return `0 ${shadow.offsetY}px ${shadow.radius}px ${color}`;
}

function shadowStyleProps(
  shadow: UserMessageBubbleShadow | null,
  useWebAccentShadow: boolean,
): ShadowStyleProps {
  if (!shadow) return {};
  if (useWebAccentShadow) return { boxShadow: webAccentShadow(shadow) };
  return {
    shadowColor: shadow.color,
    shadowOffset: { width: 0, height: shadow.offsetY },
    shadowOpacity: shadow.opacity,
    shadowRadius: shadow.radius,
    elevation: shadow.elevation,
  };
}

function overlayFillStyleProps(
  overlay: UserMessageBubbleOverlay | null,
  borderRadius: number,
  borderTopRightRadius: number,
): Partial<OverlayStyleProps> {
  if (!overlay) return {};
  return {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius,
    borderTopRightRadius,
    backgroundColor: overlay.fillColor,
    opacity: overlay.fillOpacity,
  };
}

function overlayBorderStyleProps(
  overlay: UserMessageBubbleOverlay | null,
  borderRadius: number,
  borderTopRightRadius: number,
): Partial<OverlayStyleProps> {
  if (!overlay) return {};
  return {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius,
    borderTopRightRadius,
    borderWidth: overlay.borderWidth,
    borderColor: overlay.borderColor,
    opacity: overlay.borderOpacity,
  };
}

function createUserMessageBubbleStyleSheet(
  style: UserMessageBubbleStyle,
  colorScheme: UserMessageBubbleColorScheme,
) {
  return StyleSheet.create((theme) => {
    const tokens = resolveUserMessageBubbleTokens(style, colorScheme, theme);
    const useWebAccentShadow = isWeb && style === "accent";
    const shadow = shadowStyleProps(tokens.shadow, useWebAccentShadow);
    const normalTextSize = textFontSize(style, theme, false);

    return {
      // Each theme-dependent style object includes a direct theme-derived value so the
      // Unistyles Babel plugin registers the dependency for native and web updates.
      bubble: {
        position: "relative",
        minWidth: 0,
        maxWidth: "100%",
        flexShrink: 1,
        backgroundColor: resolveUserMessageBubbleTokens(style, colorScheme, theme).backgroundColor,
        borderColor: tokens.borderColor,
        borderWidth: tokens.borderWidth,
        borderRadius: tokens.borderRadius,
        borderTopRightRadius: tokens.borderTopRightRadius,
        paddingHorizontal: tokens.paddingHorizontal,
        paddingVertical: tokens.paddingVertical,
        paddingRight: tokens.paddingRight,
        ...shadow,
      },
      bubbleCompact: {
        paddingHorizontal: COMPACT_PADDING_HORIZONTAL,
        paddingVertical: COMPACT_PADDING_VERTICAL,
        paddingRight: compactPaddingRight(style),
      },
      text: {
        color: resolveUserMessageBubbleTokens(style, colorScheme, theme).textColor,
        fontSize: normalTextSize,
        fontFamily: tokens.fontFamily ?? undefined,
        ...webTextMetrics(normalTextSize, false),
      },
      textCompact: {
        fontSize: textFontSize(style, theme, true),
        ...webTextMetrics(textFontSize(style, theme, true), true),
      },
      textRow: {
        flexDirection: "row",
        alignItems: "flex-start",
        gap: TEXT_ROW_GAP,
        minWidth: 0,
        maxWidth: "100%",
      },
      terminalText: {
        flexShrink: 1,
        minWidth: 0,
      },
      overlayFill: {
        ...overlayFillStyleProps(
          resolveUserMessageBubbleTokens(style, colorScheme, theme).overlay,
          tokens.borderRadius,
          tokens.borderTopRightRadius,
        ),
      },
      overlayBorder: {
        ...overlayBorderStyleProps(
          resolveUserMessageBubbleTokens(style, colorScheme, theme).overlay,
          tokens.borderRadius,
          tokens.borderTopRightRadius,
        ),
      },
      rail: {
        position: "absolute",
        top: theme.spacing[1.5],
        bottom: theme.spacing[1.5],
        right: 0,
        width: tokens.railWidth,
        backgroundColor: tokens.railColor ?? undefined,
        borderTopLeftRadius: 3,
        borderBottomLeftRadius: 3,
      },
      prefix: {
        color: tokens.prefixColor ?? tokens.textColor,
        fontFamily: theme.fontFamily.mono,
        fontWeight: theme.fontWeight.bold,
        fontSize: normalTextSize,
        ...webTextMetrics(normalTextSize, false),
      },
      prefixCompact: {
        fontSize: textFontSize(style, theme, true),
        ...webTextMetrics(textFontSize(style, theme, true), true),
      },
    };
  });
}

const USER_MESSAGE_BUBBLE_STYLE_SHEETS = {
  classic: {
    light: createUserMessageBubbleStyleSheet("classic", "light"),
    dark: createUserMessageBubbleStyleSheet("classic", "dark"),
  },
  minimal: {
    light: createUserMessageBubbleStyleSheet("minimal", "light"),
    dark: createUserMessageBubbleStyleSheet("minimal", "dark"),
  },
  tonal: {
    light: createUserMessageBubbleStyleSheet("tonal", "light"),
    dark: createUserMessageBubbleStyleSheet("tonal", "dark"),
  },
  accent: {
    light: createUserMessageBubbleStyleSheet("accent", "light"),
    dark: createUserMessageBubbleStyleSheet("accent", "dark"),
  },
  editorial: {
    light: createUserMessageBubbleStyleSheet("editorial", "light"),
    dark: createUserMessageBubbleStyleSheet("editorial", "dark"),
  },
  terminal: {
    light: createUserMessageBubbleStyleSheet("terminal", "light"),
    dark: createUserMessageBubbleStyleSheet("terminal", "dark"),
  },
  midnight: {
    light: createUserMessageBubbleStyleSheet("midnight", "light"),
    dark: createUserMessageBubbleStyleSheet("midnight", "dark"),
  },
} as const;

export function UserMessageBubble({
  bubbleStyle = DEFAULT_USER_MESSAGE_BUBBLE_STYLE,
  colorScheme = "light",
  compact = false,
  children,
  testID = "user-message-bubble",
}: {
  bubbleStyle?: UserMessageBubbleStyle;
  colorScheme?: UserMessageBubbleColorScheme;
  compact?: boolean;
  children: ReactNode;
  testID?: string;
}) {
  const styles = USER_MESSAGE_BUBBLE_STYLE_SHEETS[bubbleStyle][colorScheme];
  const dataSet = useMemo(
    () => ({
      userMessageBubbleStyle: bubbleStyle,
      userMessageBubbleColorScheme: colorScheme,
    }),
    [bubbleStyle, colorScheme],
  );

  return (
    <View
      style={[styles.bubble, compact ? styles.bubbleCompact : null]}
      testID={testID}
      dataSet={dataSet}
    >
      {bubbleStyle === "tonal" ? (
        <>
          <View
            pointerEvents="none"
            aria-hidden
            style={styles.overlayFill}
            testID="user-message-bubble-tonal-fill"
          />
          <View
            pointerEvents="none"
            aria-hidden
            style={styles.overlayBorder}
            testID="user-message-bubble-tonal-border"
          />
        </>
      ) : null}
      {bubbleStyle === "editorial" ? (
        <View
          pointerEvents="none"
          aria-hidden
          style={styles.rail}
          testID="user-message-bubble-rail"
        />
      ) : null}
      {children}
    </View>
  );
}

export function UserMessageBubbleText({
  bubbleStyle = DEFAULT_USER_MESSAGE_BUBBLE_STYLE,
  colorScheme = "light",
  message,
  compact = false,
  selectable = true,
  dataSet,
}: {
  bubbleStyle?: UserMessageBubbleStyle;
  colorScheme?: UserMessageBubbleColorScheme;
  message: string;
  compact?: boolean;
  selectable?: boolean;
  dataSet?: Record<string, string>;
}) {
  const styles = USER_MESSAGE_BUBBLE_STYLE_SHEETS[bubbleStyle][colorScheme];
  const text = (
    <Text
      selectable={selectable}
      style={[
        styles.text,
        compact ? styles.textCompact : null,
        bubbleStyle === "terminal" ? styles.terminalText : null,
      ]}
      dataSet={dataSet}
    >
      {message}
    </Text>
  );

  if (bubbleStyle !== "terminal") return text;

  return (
    <View style={styles.textRow} dataSet={CODE_SURFACE_DATASET}>
      <Text
        accessible={false}
        aria-hidden
        selectable={false}
        style={[styles.prefix, compact ? styles.prefixCompact : null]}
      >
        ›
      </Text>
      {text}
    </View>
  );
}
