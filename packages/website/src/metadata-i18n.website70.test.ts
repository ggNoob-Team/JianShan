import { describe, expect, it } from "vitest";
import { docPageMeta } from "~/docs-meta";
import { formatDate, formatNumber } from "~/i18n/format";
import {
  isLocale,
  isPagePath,
  languageAlternates,
  localeFromParam,
  localeParam,
  localizePath,
  routeLocale,
  splitLocalePath,
  withLocalePrefix,
} from "~/i18n/locale";
import { buildLlmsTxt } from "~/llms";
import { pageMeta, siteUrl } from "~/meta";

const english = "en" as const;
const chinese = "zh-CN" as const;

describe("internationalized paths and formatting", () => {
  it("handles locale parameters and route fallbacks", () => {
    expect(isLocale("en")).toBe(true);
    expect(isLocale("zh-CN")).toBe(true);
    expect(isLocale("fr")).toBe(false);
    expect(isLocale(null)).toBe(false);
    expect(localeFromParam(undefined)).toBe(english);
    expect(localeFromParam("en")).toBeNull();
    expect(localeFromParam("fr")).toBeNull();
    expect(routeLocale({})).toBe(english);
    expect(routeLocale({ locale: "zh-CN" })).toBe(chinese);
    expect(routeLocale({ locale: "en" })).toBe(english);
    expect(localeParam(english)).toBeUndefined();
    expect(localeParam(chinese)).toBe(chinese);
  });

  it("distinguishes pages from files, endpoints, and external URLs", () => {
    for (const path of ["/", "/docs", "/docs/cli?mode=1", "/zh-CN/docs#top"]) {
      expect(isPagePath(path)).toBe(true);
    }
    for (const path of [
      "",
      "//docs",
      "/docs/cli.md",
      "/api/download",
      "/_serverFn/action",
      "/schemas/foo",
      "/plugins/thumb/592/x",
      "https://paseo.sh/docs",
    ]) {
      expect(isPagePath(path)).toBe(false);
    }
    expect(withLocalePrefix("/", chinese)).toBe("/zh-CN");
    expect(withLocalePrefix("/?from=home", chinese)).toBe("/zh-CN?from=home");
    expect(withLocalePrefix("/#features", chinese)).toBe("/zh-CN#features");
    expect(withLocalePrefix("/docs", english)).toBe("/docs");
    expect(localizePath("/zh-CN/docs?x=1#top", chinese)).toBe("/zh-CN/docs?x=1#top");
    expect(splitLocalePath("/zh-CN")).toEqual({ locale: chinese, path: "/" });
    expect(splitLocalePath("/zh-CN?x=1")).toEqual({ locale: chinese, path: "/?x=1" });
    expect(splitLocalePath("/unknown/docs")).toEqual({ locale: english, path: "/unknown/docs" });
  });

  it("builds alternate-language URLs and deterministic locale formatting", () => {
    expect(languageAlternates("/docs/cli")).toEqual([
      { hreflang: "en", path: "/docs/cli" },
      { hreflang: "zh-CN", path: "/zh-CN/docs/cli" },
      { hreflang: "x-default", path: "/docs/cli" },
    ]);
    expect(formatDate("2026-10-19T23:00:00-07:00", english)).toBe("Oct 20, 2026");
    expect(formatDate("2026-10-19T23:00:00-07:00", english, "long")).toBe("October 20, 2026");
    expect(formatDate(new Date("2026-10-19T00:00:00Z"), chinese)).toContain("2026");
    expect(formatNumber(1234567.5, english)).toBe("1,234,567.5");
    expect(formatNumber(1234567.5, chinese)).toBe("1,234,567.5");
  });
});

describe("page and language-model metadata", () => {
  it("includes image cards only when an image is supplied", () => {
    const withoutImage = pageMeta({
      title: "Docs",
      description: "Read",
      path: "/docs",
      locale: english,
    });
    expect(withoutImage.meta.some((entry) => entry.property === "og:image")).toBe(false);
    expect(withoutImage.links[0]).toEqual({ rel: "canonical", href: "https://paseo.sh/docs" });

    const withImage = pageMeta({
      title: "Docs",
      description: "Read",
      path: "/docs",
      locale: chinese,
      image: "https://paseo.sh/card.png",
    });
    expect(withImage.meta).toEqual(
      expect.arrayContaining([
        { property: "og:image", content: "https://paseo.sh/card.png" },
        { name: "twitter:image", content: "https://paseo.sh/card.png" },
      ]),
    );
    expect(siteUrl("/docs", chinese)).toBe("https://paseo.sh/zh-CN/docs");
  });

  it("uses translated docs metadata and an explicit not-found page", () => {
    const known = docPageMeta("", english);
    expect(known.meta[0]).toEqual(
      expect.objectContaining({ title: expect.stringContaining("Docs") }),
    );
    expect(known.links[0].href).toBe("https://paseo.sh/docs");

    const missing = docPageMeta("does-not-exist", chinese);
    expect(missing.meta[0]).toEqual(expect.objectContaining({ title: "页面不存在 - Paseo 文档" }));
    expect(missing.meta).toEqual(
      expect.arrayContaining([{ name: "description", content: "文档不存在。" }]),
    );
  });

  it("emits localized llms.txt sections with docs, agents, and optional pages", () => {
    const text = buildLlmsTxt(chinese);
    expect(text).toContain("# Paseo");
    expect(text).toContain("## 文档");
    expect(text).toContain("## 支持的 Agent");
    expect(text).toContain("/zh-CN/docs");
    expect(text).toContain("https://github.com/getpaseo/paseo");
    expect(text.endsWith("\n")).toBe(true);
  });
});
