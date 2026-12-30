import { describe, expect, it } from "vitest";
import { getAlternativePage, getAlternativePages } from "./alternative-pages";

describe("alternative content", () => {
  it("orders the comparison pages by their navigation order", () => {
    const pages = getAlternativePages("en");

    expect(pages.map((page) => page.slug)).toEqual([
      "conductor",
      "superset",
      "openchamber",
      "happy-coder",
      "codex-app",
      "claude-desktop",
      "opencode-desktop",
      "orca",
    ]);
    expect(pages.map((page) => page.order)).toEqual([50, 51, 52, 53, 54, 55, 56, 57]);
  });

  it("keeps the page identity stable while selecting translated metadata and body", () => {
    const page = getAlternativePage("codex-app", "zh-CN");

    expect(page).toMatchObject({
      slug: "codex-app",
      href: "/alternatives/codex-app",
      name: "Codex App",
      title: "开源的 Codex App 替代品，支持原生移动端和多 Provider",
      locale: "zh-CN",
      order: 54,
    });
    expect(page?.content).toContain("Paseo 与 Codex App 对比");
    expect(getAlternativePage("does-not-exist", "en")).toBeUndefined();
  });
});
