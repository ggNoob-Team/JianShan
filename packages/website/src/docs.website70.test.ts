import { describe, expect, it } from "vitest";
import {
  getDocsProducts,
  docMarkdownPath,
  getDoc,
  getDocs,
  getLegacyDocsRedirect,
  parseHeadings,
  resolveDocMarkdownPath,
} from "~/docs";

describe("documentation parsing and navigation", () => {
  it("keeps useful heading text while respecting explicit anchors and depth", () => {
    expect(
      parseHeadings(
        [
          "# excluded",
          "## **Install** the [`CLI`](https://paseo.sh) {#custom-install}",
          "### repeated title",
          "### repeated title",
          "##### too deep",
          "## []()",
          "## [Guide][reference]",
        ].join("\n"),
      ),
    ).toEqual([
      { depth: 2, text: "Install the CLI", id: "custom-install" },
      { depth: 3, text: "repeated title", id: "repeated-title" },
      { depth: 3, text: "repeated title", id: "repeated-title-1" },
      { depth: 2, text: "Guide", id: "guide" },
    ]);
  });

  it("builds product navigation trees with ordered page and group nodes", () => {
    const products = getDocsProducts("en");

    expect(products.map((product) => product.id)).toEqual(["core", "hub"]);
    for (const product of products) {
      expect(product.href).toMatch(/^\/docs(?:\/|$)/);
      expect(product.tree.length).toBeGreaterThan(0);
      expect(product.tree.every((node) => node.order >= 0)).toBe(true);
    }
    expect(products.flatMap((product) => product.tree).map((node) => node.type)).toEqual(
      expect.arrayContaining(["page"]),
    );
  });

  it("resolves real docs, caches each locale, and produces source URLs", () => {
    const english = getDocs("en");
    const chinese = getDocs("zh-CN");
    expect(getDocs("en")).toBe(english);
    expect(getDocs("zh-CN")).toBe(chinese);
    expect(english.length).toBeGreaterThan(0);

    const first = english[0];
    expect(getDoc(first.slug, "en")).toBe(first);
    expect(docMarkdownPath(first)).toMatch(/^\/docs(?:\/.*)?\.md$/);
    expect(resolveDocMarkdownPath(docMarkdownPath(first))).toEqual({ doc: first });
    expect(resolveDocMarkdownPath("/docs/not-a-real-doc.md")).toEqual({ doc: undefined });
    expect(resolveDocMarkdownPath("/docs/not-markdown")).toBeNull();

    const translated = chinese.find((candidate) => candidate.locale === "zh-CN");
    if (translated) {
      expect(docMarkdownPath(translated)).toContain("/zh-CN/");
      expect(resolveDocMarkdownPath(docMarkdownPath(translated))).toEqual({ doc: translated });
    }
  });
});

describe("legacy documentation redirects", () => {
  it.each([
    ["/docs/plugins/v0.7", "/docs/plugins"],
    ["/docs/plugins/v0.8/", "/docs/plugins"],
    ["/docs/plugins/v0.7.md", "/docs/plugins.md"],
    ["/docs/plugins/v0.8/index", "/docs/plugins"],
    ["/docs/plugins/v0.8/reference.md", "/docs/reference/plugins.md"],
    ["/docs/plugins/v0.7/providers/", "/docs/plugins/providers"],
    ["/docs/plugins/v0.8/migration.md", "/docs/plugins.md"],
  ])("redirects %s", (pathname, target) => {
    expect(getLegacyDocsRedirect(pathname)).toBe(target);
  });

  it("does not redirect unrelated plugin paths or newer versions", () => {
    expect(getLegacyDocsRedirect("/docs/plugins/v0.6")).toBeUndefined();
    expect(getLegacyDocsRedirect("/docs/plugins/v0.9/reference")).toBeUndefined();
    expect(getLegacyDocsRedirect("/docs/plugins/v0.8/unknown")).toBeUndefined();
  });
});
