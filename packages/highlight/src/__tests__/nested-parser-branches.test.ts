import { describe, expect, it } from "vitest";
import { highlightCode } from "../highlighter.js";

type HighlightLine = ReturnType<typeof highlightCode>[number];

function styledTokens(code: string, filename: string) {
  return highlightCode(code, filename)
    .flat()
    .filter((token) => token.style !== null);
}

describe("Svelte nested parser selection", () => {
  it.each([
    '<script type="text/typescript">const value: number = 1;</script>',
    '<script lang="ts">const value: number = 1;</script>',
  ])("parses TypeScript script attributes: %s", (code) => {
    const tokens = styledTokens(code, "component.svelte");

    expect(tokens).toEqual(
      expect.arrayContaining([
        { text: "const", style: "keyword" },
        { text: "value", style: "definition" },
        { text: "number", style: "type" },
        { text: "1", style: "number" },
      ]),
    );
  });

  it("uses JavaScript for module scripts", () => {
    const tokens = styledTokens(
      '<script type="module">const value = 1;</script>',
      "component.svelte",
    );

    expect(tokens).toEqual(
      expect.arrayContaining([
        { text: '"module"', style: "string" },
        { text: "const", style: "keyword" },
        { text: "value", style: "definition" },
      ]),
    );
    expect(tokens).not.toContainEqual({ text: "number", style: "type" });
  });

  it("does not parse unsupported style languages as CSS", () => {
    const tokens = styledTokens(
      '<style lang="less">.card { color: red; }</style>',
      "component.svelte",
    );

    expect(tokens).toEqual(
      expect.arrayContaining([
        { text: "style", style: "tag" },
        { text: '"less"', style: "string" },
      ]),
    );
    expect(tokens).not.toContainEqual({ text: "color", style: "property" });
  });
});

describe("Astro nested parser selection", () => {
  it("accepts a BOM before TypeScript frontmatter", () => {
    const code = "\ufeff---\nconst value: number = 1;\n---\n<p>{value}</p>";
    const tokens = styledTokens(code, "page.astro");

    expect(tokens).toEqual(
      expect.arrayContaining([
        { text: "const", style: "keyword" },
        { text: "number", style: "type" },
        { text: "value", style: "variable" },
      ]),
    );
  });

  it("does not treat a non-fenced prefix as frontmatter", () => {
    const code = "---not-frontmatter\n<p>text</p>";
    const lines = highlightCode(code, "page.astro");

    const renderLine = (line: HighlightLine) => line.map((token) => token.text).join("");

    expect(lines.map(renderLine)).toEqual(code.split("\n"));
    expect(lines.flat()).not.toContainEqual({ text: "not", style: "keyword" });
  });

  it("uses the TSX dialect for a script lang attribute", () => {
    const tokens = styledTokens('<script lang="tsx">const node = <div />;</script>', "page.astro");

    expect(tokens).toEqual(
      expect.arrayContaining([
        { text: "const", style: "keyword" },
        { text: "node", style: "definition" },
        { text: "div", style: "tag" },
      ]),
    );
  });

  it("leaves external scripts unparsed", () => {
    const tokens = styledTokens('<script src="./main.ts">const value = 1;</script>', "page.astro");

    expect(tokens).not.toContainEqual({ text: "const", style: "keyword" });
    expect(tokens).not.toContainEqual({ text: "value", style: "definition" });
  });
});

describe("Vue nested parser selection", () => {
  it("uses the TSX dialect for a script lang attribute", () => {
    const tokens = styledTokens('<script lang="tsx">const node = <div />;</script>', "page.vue");

    expect(tokens).toEqual(
      expect.arrayContaining([
        { text: "const", style: "keyword" },
        { text: "node", style: "definition" },
        { text: "div", style: "tag" },
      ]),
    );
  });

  it("leaves external scripts unparsed", () => {
    const tokens = styledTokens('<script src="./main.ts">const value = 1;</script>', "page.vue");

    expect(tokens).not.toContainEqual({ text: "const", style: "keyword" });
    expect(tokens).not.toContainEqual({ text: "value", style: "definition" });
  });
});
