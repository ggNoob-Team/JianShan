import { describe, expect, it } from "vitest";
import { getLegalDocument } from "./legal";

describe("legal content", () => {
  it("loads the English privacy policy with its source date and content", () => {
    const document = getLegalDocument("privacy", "en");

    expect(document).toMatchObject({
      title: "Privacy Policy",
      description:
        "What stays on your machines, what the encrypted relay can see, and what Paseo Hub stores.",
      lastUpdated: "2026-08-29",
      locale: "en",
    });
    expect(document.content).toContain("Paseo is local-first.");
  });

  it("uses the Chinese translation while preserving the English material-change date", () => {
    const document = getLegalDocument("terms", "zh-CN");

    expect(document).toMatchObject({
      title: "服务条款",
      description: "官方 Paseo 中继和托管 Paseo Hub 服务的条款。",
      lastUpdated: "2026-08-29",
      locale: "zh-CN",
    });
    expect(document.content).toContain("本中文版本为英文原文的翻译");
    expect(document.content).not.toContain("These Terms govern");
  });
});
