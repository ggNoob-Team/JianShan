import { I18nextProvider } from "react-i18next";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DocsSourceFooter } from "~/components/docs-source-footer";
import { getI18n } from "~/i18n/translator";
import type { Doc } from "~/docs";

const doc: Doc = {
  slug: "cli",
  href: "/docs/cli",
  sourcePath: "public-docs/cli.zh-CN.md",
  locale: "zh-CN",
  frontmatter: { title: "命令行", description: "", nav: "命令行", order: 10 },
  content: "",
  headings: [],
};

describe("documentation display components", () => {
  it("links to the exact source file and exposes the translated label in SSR HTML", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nextProvider,
        { i18n: getI18n("en") },
        createElement(DocsSourceFooter, { doc }),
      ),
    );

    expect(html).toContain("View on GitHub");
    expect(html).toContain("https://github.com/getpaseo/paseo/blob/main/public-docs/cli.zh-CN.md");
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noreferrer"');
  });
});
