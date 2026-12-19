import { createContext, useContext, type ReactNode } from "react";
import { THEME_OPTIONS, type Theme, type ThemePreference } from "@/styles/theme";

export type ResolvedColorScheme = "light" | "dark";

export function resolveThemeColorScheme(
  preference: ThemePreference,
  contributedTheme: Pick<Theme, "colorScheme"> | null,
  systemColorScheme: "light" | "dark" | "unspecified" | null | undefined,
): ResolvedColorScheme {
  if (contributedTheme) return contributedTheme.colorScheme;
  if (preference === "auto" || preference === "plugin") {
    return systemColorScheme === "dark" ? "dark" : "light";
  }
  const option = THEME_OPTIONS.find((candidate) => candidate.name === preference);
  if (option && "theme" in option) {
    return option.theme.colorScheme;
  }
  return "light";
}

const ThemeColorSchemeContext = createContext<ResolvedColorScheme>("light");

export function ThemeColorSchemeProvider({
  colorScheme,
  children,
}: {
  colorScheme: ResolvedColorScheme;
  children: ReactNode;
}) {
  return (
    <ThemeColorSchemeContext.Provider value={colorScheme}>
      {children}
    </ThemeColorSchemeContext.Provider>
  );
}

export function useThemeColorScheme(): ResolvedColorScheme {
  return useContext(ThemeColorSchemeContext);
}
