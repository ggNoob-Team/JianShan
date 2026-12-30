import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_LOCALE,
  LANGUAGE_OPTIONS,
  formatLanguageOptionLabel,
  parseAppLanguage,
  resolveSupportedLocale,
} from "./locales";
import { createLanguageSwitcher } from "./sync-language";

describe("internationalization media behavior", () => {
  it("accepts only persisted application language values", () => {
    expect(parseAppLanguage("system")).toBe("system");
    expect(parseAppLanguage("pt-BR")).toBe("pt-BR");
    expect(parseAppLanguage("de")).toBeNull();
    expect(parseAppLanguage(42)).toBeNull();
    expect(LANGUAGE_OPTIONS.map((option) => option.value)).toEqual([
      "system",
      "ar",
      "en",
      "es",
      "fr",
      "ja",
      "ko",
      "pt-BR",
      "ru",
      "zh-CN",
    ]);
  });

  it("resolves system locales in order and falls back to English", () => {
    expect(resolveSupportedLocale("fr", ["zh-CN"])).toBe("fr");
    expect(resolveSupportedLocale("system", ["de-DE", "pt-BR"])).toBe("pt-BR");
    expect(resolveSupportedLocale("system", ["zh-Hans-CN"])).toBe("zh-CN");
    expect(resolveSupportedLocale("system", ["de-DE"])).toBe(DEFAULT_LOCALE);
  });

  it("labels system and translated language choices according to the active locale", () => {
    expect(formatLanguageOptionLabel(LANGUAGE_OPTIONS[0]!, "en", "Use device language")).toBe(
      "Use device language",
    );
    const spanish = LANGUAGE_OPTIONS[3];
    expect(formatLanguageOptionLabel(spanish, "en", "System")).toBe("Español - Spanish");
    expect(formatLanguageOptionLabel(spanish, "es", "System")).toBe("Español - español");
  });

  it("changes i18n only when needed and reports rejected changes", async () => {
    const unchanged = {
      loadLocale: vi.fn(async () => undefined),
      changeLanguage: vi.fn(async () => undefined),
    };
    await createLanguageSwitcher(unchanged)("en");
    expect(unchanged.loadLocale).toHaveBeenCalledWith("en");
    expect(unchanged.changeLanguage).toHaveBeenCalledWith("en");

    const reportError = vi.fn();
    const error = new Error("backend unavailable");
    const changing = {
      loadLocale: vi.fn(() => Promise.reject(error)),
      changeLanguage: vi.fn(async () => undefined),
    };
    await createLanguageSwitcher(changing, reportError)("fr");
    expect(changing.loadLocale).toHaveBeenCalledWith("fr");
    expect(changing.changeLanguage).not.toHaveBeenCalled();
    expect(reportError).toHaveBeenCalledWith("[i18n] Failed to change language", error);
  });
});
