import { describe, expect, it, vi } from "vitest";
import { i18n, observeI18nInit, refreshLoadedTranslations } from "./init";

describe("observeI18nInit", () => {
  it("reports initialization failures", async () => {
    const error = new Error("init failed");
    const reportError = vi.fn();

    observeI18nInit(Promise.reject(error), reportError);
    await Promise.resolve();

    expect(reportError).toHaveBeenCalledWith("[i18n] Failed to initialize", error);
  });

  it("reloads already-mounted translation bundles without evaluating unloaded locales", async () => {
    await i18n.init({
      lng: "zh-CN",
      fallbackLng: "en",
      resources: {
        en: { translation: { title: "Before" } },
        "zh-CN": { translation: { title: "修改前" } },
      },
    });
    const readLocale = vi.fn(async (locale: string) => {
      if (locale === "en") return { title: "After" };
      if (locale === "zh-CN") return { title: "修改后" };
      return { title: "Unexpected" };
    });

    await refreshLoadedTranslations(readLocale);

    expect(readLocale).toHaveBeenCalledTimes(2);
    expect(i18n.language).toBe("zh-CN");
    expect(i18n.t("title")).toBe("修改后");
  });
});
