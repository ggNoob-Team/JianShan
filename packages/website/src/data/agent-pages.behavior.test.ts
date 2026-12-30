import { describe, expect, it } from "vitest";
import { getTranslator } from "~/i18n";
import { AGENT_PAGES, getAgentPage } from "./agent-pages";

describe("agent landing page catalog", () => {
  it("returns translated copy for a known agent page", () => {
    expect(getAgentPage("codex", getTranslator("en"))).toEqual({
      slug: "codex",
      name: "Codex",
      title: "Open source app for Codex",
      subtitle:
        "Run OpenAI's Codex on your machine, drive it from your phone or desktop. Same setup, same machine, no laptop required.",
      metaTitle: "Codex Mobile and Desktop App, Open Source",
      metaDescription:
        "Open source mobile and desktop app for OpenAI Codex. Launch agents on your machine, monitor progress, and ship code from anywhere. Self-hosted.",
    });
    expect(getAgentPage("codex", getTranslator("zh-CN"))).toEqual({
      slug: "codex",
      name: "Codex",
      title: "Codex 的开源应用",
      subtitle:
        "在你的机器上运行 OpenAI 的 Codex，从手机或桌面端操控。同样的配置，同一台机器，不必守在笔记本前。",
      metaTitle: "Codex 开源移动端与桌面端应用",
      metaDescription:
        "OpenAI Codex 的开源移动端与桌面端应用。在你的机器上启动 Agent，随时随地跟踪进度、交付代码。自托管。",
    });
  });

  it("keeps every catalog entry backed by English marketing copy", () => {
    const pages = AGENT_PAGES.map((agent) => getAgentPage(agent.slug, getTranslator("en")));

    expect(pages).toHaveLength(AGENT_PAGES.length);
    expect(pages.map((page) => page.slug)).toEqual(AGENT_PAGES.map((agent) => agent.slug));
    expect(pages.map((page) => page.title).some((title) => title.length === 0)).toBe(false);
    expect(pages.map((page) => page.subtitle).some((subtitle) => subtitle.length === 0)).toBe(
      false,
    );
  });
});
