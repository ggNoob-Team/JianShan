import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { CodeBlock } from "~/components/code-block";
import { DocsMarkdown } from "~/components/docs-markdown";
import { DocsCopyPage } from "~/components/docs-copy-page";
import { DocsNav } from "~/components/docs-nav";
import { Breadcrumbs } from "~/components/breadcrumbs";
import { DocsOutline } from "~/components/docs-outline";
import { LanguageSelector } from "~/components/language-selector";
import { UntranslatedNotice } from "~/components/untranslated-notice";
import { LocaleProvider } from "~/i18n";
import { getI18n } from "~/i18n/translator";
import type { DocHeading, DocsNavNode } from "~/docs";

const OUTLINE_HEADINGS: DocHeading[] = [
  { depth: 2, id: "install", text: "Install" },
  { depth: 3, id: "configure", text: "Configure" },
  { depth: 4, id: "advanced", text: "Advanced" },
];

const NAV_NODES: DocsNavNode[] = [
  {
    type: "category",
    label: "Plugins",
    order: 1,
    children: [{ type: "page", segment: "guide", label: "Guide", href: "/docs/guide", order: 1 }],
  },
  {
    type: "group",
    segment: "advanced",
    label: "Advanced",
    order: 2,
    children: [
      { type: "page", segment: "config", label: "Config", href: "/docs/advanced/config", order: 2 },
    ],
  },
];

const BREADCRUMB_ITEMS = [{ label: "Docs", href: "/docs" }, { label: "Guide" }];

function htmlTextContent(html: string): string {
  const text = (node: DefaultTreeAdapterTypes.Node): string => {
    if ("value" in node) return node.value;
    if ("childNodes" in node) return node.childNodes.map(text).join("");
    return "";
  };
  return parseFragment(html).childNodes.map(text).join("");
}

async function renderLocale(path: string, child: ReactNode): Promise<string> {
  const rootRoute = createRootRoute();
  const localeRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "{-$locale}",
    component: () => <LocaleProvider>{child}</LocaleProvider>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([localeRoute]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
}

describe("website documentation SSR surfaces", () => {
  it("renders markdown headings, examples, localized links, and code without a browser", async () => {
    const html = await renderLocale(
      "/zh-CN",
      <DocsMarkdown lang="zh-CN">
        {[
          "## 安装 {#install}",
          "",
          "查看 [文档](/docs/cli) 和 `paseo run`。",
          "",
          ":::example[运行示例]",
          "",
          "```bash",
          "paseo run",
          "```",
          "",
          ":::",
        ].join("\n")}
      </DocsMarkdown>,
    );

    expect(html).toContain('<div class="docs-prose" lang="zh-CN">');
    expect(html).toContain('<h2 id="install"><a aria-label="链接到此部分" class="heading-anchor"');
    expect(html).toContain("安装</h2>");
    expect(html).toContain('href="/zh-CN/docs/cli"');
    expect(html).toContain('<details class="docs-example" id="运行示例">');
    expect(html).toContain("运行示例");
    expect(html).toContain("paseo run");
  });

  it("shows markdown actions, copy affordance, and the outline's visible labels in SSR", () => {
    const actions = renderToStaticMarkup(
      <I18nextProvider i18n={getI18n("en")}>
        <DocsCopyPage content="# Docs" markdownHref="/zh-CN/docs.md" />
        <CodeBlock size="sm">paseo run</CodeBlock>
      </I18nextProvider>,
    );
    const outline = renderToStaticMarkup(
      <I18nextProvider i18n={getI18n("en")}>
        <DocsOutline headings={OUTLINE_HEADINGS} />
      </I18nextProvider>,
    );

    expect(actions).toContain('aria-label="Copy page"');
    expect(actions).toContain('aria-label="More copy options"');
    expect(actions).not.toContain('href="/zh-CN/docs.md"');
    expect(htmlTextContent(actions)).toContain("$ paseo run");
    expect(actions).toContain('title="Copy to clipboard"');
    expect(outline).toContain('aria-label="On this page"');
    expect(outline).toContain('href="#install"');
    expect(outline).toContain('href="#configure"');
    expect(outline).toContain('href="#advanced"');
  });

  it("renders localized navigation and breadcrumbs with visible current-page labels", async () => {
    const html = await renderLocale(
      "/zh-CN",
      <>
        <DocsNav nodes={NAV_NODES} className="" />
        <Breadcrumbs items={BREADCRUMB_ITEMS} />
      </>,
    );

    expect(html).toContain("Plugins");
    expect(html).toContain("Advanced");
    expect(html).toContain('href="/zh-CN/docs/guide"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-label="面包屑导航"');
    expect(html).toContain("Guide");
  });

  it("renders translated and same-language notice paths deterministically", async () => {
    const translated = await renderLocale("/zh-CN", <UntranslatedNotice contentLocale="en" />);
    const sameLanguage = await renderLocale("/zh-CN", <UntranslatedNotice contentLocale="zh-CN" />);

    expect(translated).toContain("此页面尚未翻译成你的语言，因此以英文显示。");
    expect(translated).toContain('role="note"');
    expect(sameLanguage).toBe("");
  });

  it("renders a closed language selector with the current language and no phantom menu", async () => {
    const html = await renderLocale("/zh-CN", <LanguageSelector />);

    expect(html).toContain('aria-label="语言：简体中文"');
    expect(html).toContain("ZH");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('role="menu"');
  });
});
