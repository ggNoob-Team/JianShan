import { describe, expect, it } from "vitest";
import { PENDING_MARKDOWN_IMAGE, markdownLinkSource, prepareMarkdownSource } from "./source";

describe("markdown source lane T behavior", () => {
  it("preserves link provenance for markdown, linkified text, and inline code", () => {
    expect(markdownLinkSource("src/app.ts")).toEqual({ href: "src/app.ts", text: "src/app.ts" });
    expect(markdownLinkSource("src/app.ts", "text")).toEqual({
      href: "src/app.ts",
      text: "src/app.ts",
      markup: "linkify",
    });
    expect(markdownLinkSource("src/app.ts", "inline-code")).toEqual({
      href: "src/app.ts",
      text: "src/app.ts",
      sourceType: "inline-code",
    });
  });

  it("resolves workspace images while preserving pending and unavailable states", () => {
    const prepared = prepareMarkdownSource(
      'Before\n\n![cat](assets/cat.png "small cat")\n\nAfter',
      "/workspace",
      { supportsSvg: true },
    );
    expect(prepared.images).toEqual([
      {
        source: "assets/cat.png",
        alt: "cat",
        title: "small cat",
        start: 8,
        end: 42,
      },
    ]);
    expect(prepared.render(new Map([["assets/cat.png", "blob:cat-preview"]]))).toContain(
      '![cat](<blob:cat-preview> "small cat")',
    );
    expect(prepared.render(new Map(), new Set(["assets/cat.png"]))).toContain("cat");
    expect(prepared.render(new Map(), new Set(), new Set(["assets/cat.png"]))).toContain(
      `![cat](<${PENDING_MARKDOWN_IMAGE}> "small cat")`,
    );
  });

  it("escapes SVG images on native and keeps authored SVG on web", () => {
    const native = prepareMarkdownSource("![diagram](diagram.svg)", "/workspace", {
      supportsSvg: false,
    });
    expect(native.images).toEqual([]);
    expect(native.render()).toBe("diagram");

    const web = prepareMarkdownSource("![diagram](diagram.svg)", "/workspace", {
      supportsSvg: true,
    });
    expect(web.images).toEqual([
      { source: "diagram.svg", alt: "diagram", title: null, start: 0, end: 23 },
    ]);
    expect(web.render(new Map([["diagram.svg", "blob:diagram-preview"]]))).toBe(
      "![diagram](<blob:diagram-preview>)",
    );
  });

  it("adds workspace link hover titles and leaves explicit titles untouched", () => {
    const prepared = prepareMarkdownSource(
      '[entry](/repo/src/index.ts) [named](/repo/src/main.ts "Main") [empty](/repo/src/a.ts "")',
      "/repo",
    );
    expect(prepared.render()).toBe(
      '[entry](/repo/src/index.ts "src/index.ts") [named](/repo/src/main.ts "Main") [empty](/repo/src/a.ts "")',
    );
  });

  it("normalizes entities, spoiler delimiters, empty table cells, and standalone image paragraphs", () => {
    const prepared = prepareMarkdownSource(
      "AT&amp;T || ready\n\n| A || B |\n| --- || --- |\n| 1 || 2 |\n\nlead\n![plot](plot.png)\ntrail",
      "/repo",
    );
    const rendered = prepared.render();
    expect(rendered).toContain("AT\\&T \\|\\| ready");
    expect(rendered).toContain("| A \\|\\| B |");
    expect(rendered).toContain("| --- \\|\\| --- |");
    expect(rendered).toContain("| 1 \\|\\| 2 |");
    expect(rendered).toContain("lead\n\nplot\n\ntrail");
  });

  it("recognizes complete inline-code file paths without confusing ordinary code", () => {
    const prepared = prepareMarkdownSource(
      "`src/index.ts` and `not a path` and `https://example.test/a.ts`",
      "/repo",
    );
    expect(prepared.linkRecognition.inlineCode.test("src/index.ts")).toBe(true);
    expect(prepared.linkRecognition.inlineCode.test("not a path")).toBe(false);
    expect(prepared.linkRecognition.inlineCode.test("https://example.test/a.ts")).toBe(true);
    expect(prepared.linkRecognition.text.test("src/index.ts:12")).toBe(true);
  });
});
