import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: () => undefined }));

import { LegalPage } from "~/components/legal-page";
import { NotFoundPage } from "~/components/not-found-page";
import { alternativeRouteOptions } from "~/components/alternative-page";
import { LocaleProvider } from "~/i18n";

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

describe("website page SSR behavior", () => {
  it("renders the translated privacy page with localized internal links and external link safety", async () => {
    const html = await renderLocale("/zh-CN", <LegalPage name="privacy" />);

    expect(html).toContain('<h1 class="text-3xl font-medium text-foreground">隐私政策</h1>');
    expect(html).toContain('lang="zh-CN"');
    expect(html).toContain("本中文版本为英文原文的翻译");
    expect(html).toContain('href="https://www.aepd.es/"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("最后更新：");
  });

  it("renders a localized not-found page with an actionable home link", async () => {
    const html = await renderLocale("/zh-CN", <NotFoundPage />);

    expect(html).toContain("页面不存在。");
    expect(html).toContain("返回首页");
    expect(html).toContain('href="/zh-CN"');
    expect(html).toContain('<a href="/zh-CN"');
  });

  it("renders a translated alternative page and an explicit visible error for an unknown slug", async () => {
    const KnownAlternative = alternativeRouteOptions("codex-app").component;
    const MissingAlternative = alternativeRouteOptions("does-not-exist").component;
    const known = await renderLocale("/zh-CN", <KnownAlternative />);
    const missing = await renderLocale("/zh-CN", <MissingAlternative />);

    expect(known).toContain("Paseo 与 Codex App 对比");
    expect(known).toContain('class="docs-prose" lang="zh-CN"');
    expect(missing).toContain("页面不存在。");
    expect(missing).not.toContain("Paseo 与 Codex App 对比");
  });
});
