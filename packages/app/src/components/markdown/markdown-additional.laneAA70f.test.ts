import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import type { Nodes } from "mdast";
import { describe, expect, it } from "vitest";
import { PENDING_MARKDOWN_IMAGE, markdownLinkSource, prepareMarkdownSource } from "./source";

function parseGfm(source: string) {
  return fromMarkdown(source, {
    extensions: [gfm()],
    mdastExtensions: gfmFromMarkdown(),
  });
}

function visibleText(node: Nodes): string {
  if (node.type === "text" || node.type === "inlineCode" || node.type === "code") return node.value;
  return "children" in node ? node.children.map(visibleText).join("") : "";
}

describe("additional Markdown behavior lane AA70", () => {
  it("keeps image identity and title metadata while replacing only mapped local sources", () => {
    const source = [
      '![Local](assets/logo.png "Logo")',
      "",
      "![Remote](https://example.test/remote.png)",
      "",
      "[![Reference][chart]][report]",
      "",
      '[chart]: diagrams/chart.png "Chart"',
      "[report]: https://example.test/report",
    ].join("\n");
    const prepared = prepareMarkdownSource(source);

    expect(
      prepared.images.map(({ source: imageSource, alt, title }) => ({ imageSource, alt, title })),
    ).toEqual([
      { imageSource: "assets/logo.png", alt: "Local", title: "Logo" },
      { imageSource: "https://example.test/remote.png", alt: "Remote", title: null },
      { imageSource: "diagrams/chart.png", alt: "Reference", title: "Chart" },
    ]);
    expect(
      prepared.render(
        new Map([
          ["assets/logo.png", "blob:logo"],
          ["diagrams/chart.png", "blob:chart"],
        ]),
      ),
    ).toBe(
      [
        '![Local](<blob:logo> "Logo")',
        "",
        "![Remote](https://example.test/remote.png)",
        "",
        '[![Reference](<blob:chart> "Chart")][report]',
        "",
        '[chart]: diagrams/chart.png "Chart"',
        "[report]: https://example.test/report",
      ].join("\n"),
    );
  });

  it("renders pending images with the reserved box and unavailable images as exact alt text", () => {
    const prepared = prepareMarkdownSource(
      '![Pending](pending.png "Pending title") and ![Broken](broken.png "Broken title")',
    );

    expect(prepared.render(new Map(), new Set(["broken.png"]), new Set(["pending.png"]))).toBe(
      `![Pending](<${PENDING_MARKDOWN_IMAGE}> "Pending title") and Broken`,
    );
  });

  it("adds workspace link hover metadata only when the author did not provide a title", () => {
    const source = [
      "[Guide](/workspace/docs/guide.md)",
      '[Named](/workspace/docs/named.md "Custom title")',
      '[Empty](/workspace/docs/empty.md "")',
    ].join("\n");

    expect(prepareMarkdownSource(source, "/workspace").render()).toBe(
      [
        '[Guide](/workspace/docs/guide.md "docs/guide.md")',
        '[Named](/workspace/docs/named.md "Custom title")',
        '[Empty](/workspace/docs/empty.md "")',
      ].join("\n"),
    );
  });

  it("keeps HTML code contents literal while choosing a safe delimiter", () => {
    const source = String.raw`Before <code> \\*literal* ` + "`tick`" + String.raw` </code> after`;
    expect(prepareMarkdownSource(source).render()).toBe("Before `` \\\\*literal* `tick` `` after");
  });

  it("preserves empty table cells and parses list, task, table, and fence structure exactly", () => {
    const source = [
      "3. first",
      "4. second",
      "",
      "- [x] shipped",
      "- [ ] pending",
      "",
      "| Name || State |",
      "| :--- | :---: | ---: |",
      "| one || open |",
      "",
      "```md",
      "||literal spoiler|| &amp; `code`",
      "```",
    ].join("\n");
    const rendered = prepareMarkdownSource(source).render();
    const tree = parseGfm(rendered);

    expect(rendered).toBe(
      [
        "3. first",
        "4. second",
        "",
        "- [x] shipped",
        "- [ ] pending",
        "",
        "| Name | | State |",
        "| :--- | :---: | ---: |",
        "| one | | open |",
        "",
        "```md",
        "||literal spoiler|| &amp; `code`",
        "```",
      ].join("\n"),
    );
    expect(tree.children).toHaveLength(4);
    expect(tree.children[0]).toMatchObject({ type: "list", ordered: true, start: 3 });
    expect(tree.children[1]).toMatchObject({ type: "list" });
    if (tree.children[1]?.type !== "list") throw new Error("Expected a task list");
    expect(tree.children[1].children.map((item) => item.checked)).toEqual([true, false]);
    expect(tree.children[2]).toMatchObject({ type: "table", align: ["left", "center", "right"] });
    if (tree.children[2]?.type !== "table") throw new Error("Expected a GFM table");
    expect(tree.children[2].children.map((row) => row.children.map(visibleText))).toEqual([
      ["Name", "", "State"],
      ["one", "", "open"],
    ]);
    expect(tree.children[3]).toEqual({
      type: "code",
      lang: "md",
      meta: null,
      value: "||literal spoiler|| &amp; `code`",
      position: expect.any(Object),
    });
  });

  it("returns distinct copy metadata for authored, linkified, and inline-code links", () => {
    expect(markdownLinkSource("docs/guide.md")).toEqual({
      href: "docs/guide.md",
      text: "docs/guide.md",
    });
    expect(markdownLinkSource("docs/guide.md", "text")).toEqual({
      href: "docs/guide.md",
      text: "docs/guide.md",
      markup: "linkify",
    });
    expect(markdownLinkSource("src/index.ts", "inline-code")).toEqual({
      href: "src/index.ts",
      text: "src/index.ts",
      sourceType: "inline-code",
    });
  });
});
