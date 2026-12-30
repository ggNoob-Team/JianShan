import { describe, expect, it } from "vitest";
import { markdownLinkSource, prepareMarkdownSource } from "./source";
import { normalizeMarkdownHtml } from "./html";

describe("Markdown source and HTML adaptation lane AA70", () => {
  it("recognizes a literal-percent path in prose and inline code without decoding it", () => {
    const path = "src/components/my%20file.ts";
    const source = `Read ${path}, then \`${path}\`.`;
    const prepared = prepareMarkdownSource(source, "/repo");

    const proseMatches = [
      ...`Read ${path}, then continue.`.matchAll(prepared.linkRecognition.text),
    ].map(([match]) => match);
    expect(proseMatches).toEqual([path]);
    expect(prepared.linkRecognition.inlineCode.test(path)).toBe(true);
    expect(prepared.linkSource(path, "inline-code")).toEqual({
      href: path,
      text: path,
      sourceType: "inline-code",
    });
  });

  it("keeps text link metadata distinct from authored Markdown links with titles", () => {
    const url = "/repo/src/file.ts";
    const source = `[Open](${url} "Review source")`;

    expect(markdownLinkSource(url, "text")).toEqual({
      href: url,
      text: url,
      markup: "linkify",
    });
    expect(prepareMarkdownSource(source, "/repo").render()).toBe(source);
  });

  it("normalizes a details summary containing inline code while keeping its body expanded", () => {
    expect(
      normalizeMarkdownHtml(
        "<details><summary>Build <code>src/main.ts</code></summary>Body stays visible.</details>",
      ),
    ).toBe("**Build `src/main.ts`**\n\nBody stays visible.");
  });

  it("removes comments, decodes an entity, and preserves an HTML line break", () => {
    const source = "Before<!-- internal note --><span>AT&amp;T</span><br>After";

    expect(prepareMarkdownSource(source).render()).toBe("BeforeAT\\&T  \nAfter");
  });

  it("keeps HTML table cells separated, including empty header and body cells", () => {
    const source =
      "<table><tr><th>H</th><th></th><th>K</th></tr><tr><td>A</td><td></td><td>C</td></tr></table>";

    expect(normalizeMarkdownHtml(source)).toBe("H  K\n\nA  C");
  });

  it("does not add an extra blank block between nested closing HTML containers", () => {
    expect(normalizeMarkdownHtml("<div><p>Alpha</p></div><section>Beta</section>")).toBe(
      "Alpha\n\nBeta",
    );
  });

  it("normalizes HTML outside a fenced code block without changing the fenced source", () => {
    const source =
      "~~~html\n<details><summary>literal</summary><p>code body</p></details>\n~~~\n\n<details><summary>Live</summary>Body</details>";

    expect(prepareMarkdownSource(source).render()).toBe(
      "~~~html\n<details><summary>literal</summary><p>code body</p></details>\n~~~\n\n\n\n**Live**\n\nBody",
    );
  });
});
