import { describe, expect, it } from "vitest";
import { highlightCode } from "../highlighter.js";
import type { HighlightStyle, HighlightToken } from "../types.js";

interface Case {
  name: string;
  filename: string;
  code: string;
  expected: HighlightToken[];
}

function styledTokens(code: string, filename: string): HighlightToken[] {
  return highlightCode(code, filename)
    .flat()
    .filter((token) => token.style !== null);
}

function sourceLines(lines: HighlightToken[][]): string[] {
  return lines.map((line) => line.map((token) => token.text).join(""));
}

describe("highlightCode bundled language coverage", () => {
  const cases: Case[] = [
    {
      name: "C",
      filename: "main.c",
      code: "int main() { return 0; }",
      expected: [
        { text: "int", style: "type" },
        { text: "main", style: "definition" },
        { text: "return", style: "keyword" },
        { text: "0", style: "number" },
      ],
    },
    {
      name: "C++",
      filename: "main.cpp",
      code: "#include <vector>\nint main() { return 0; }",
      expected: [
        { text: "#include", style: "meta" },
        { text: "<vector>", style: "string" },
        { text: "int", style: "type" },
        { text: "return", style: "keyword" },
      ],
    },
    {
      name: "JSON",
      filename: "config.json",
      code: '{"enabled": true, "count": 3, "name": null}',
      expected: [
        { text: '"enabled"', style: "property" },
        { text: "true", style: "literal" },
        { text: "3", style: "number" },
        { text: "null", style: "literal" },
      ],
    },
    {
      name: "CSS",
      filename: "style.css",
      code: ".card { color: red; margin: 8px; }",
      expected: [
        { text: "card", style: "class" },
        { text: "color", style: "property" },
        { text: "red", style: "keyword" },
        { text: "8", style: "number" },
      ],
    },
    {
      name: "HTML",
      filename: "index.html",
      code: '<button disabled class="primary">Click</button>',
      expected: [
        { text: "button", style: "tag" },
        { text: "disabled", style: "attribute" },
        { text: "class", style: "attribute" },
        { text: '"primary"', style: "string" },
      ],
    },
    {
      name: "XML",
      filename: "note.xml",
      code: '<note id="1"><to>Alice</to></note>',
      expected: [
        { text: "note", style: "tag" },
        { text: "id", style: "attribute" },
        { text: '"1"', style: "string" },
        { text: "to", style: "tag" },
      ],
    },
    {
      name: "Java",
      filename: "Hello.java",
      code: "public class Hello { int count = 1; }",
      expected: [
        { text: "public", style: "keyword" },
        { text: "class", style: "keyword" },
        { text: "Hello", style: "definition" },
        { text: "int", style: "type" },
        { text: "count", style: "definition" },
        { text: "1", style: "number" },
      ],
    },
    {
      name: "Go",
      filename: "main.go",
      code: "package main\nfunc main() { return }",
      expected: [
        { text: "package", style: "keyword" },
        { text: "func", style: "keyword" },
        { text: "main", style: "definition" },
        { text: "return", style: "keyword" },
      ],
    },
    {
      name: "PHP",
      filename: "index.php",
      code: "<?php $count = 1;",
      expected: [
        { text: "<?php", style: "meta" },
        { text: "$count", style: "variable" },
        { text: "1", style: "number" },
      ],
    },
    {
      name: "YAML",
      filename: "config.yaml",
      code: "enabled: true\ncount: 3",
      expected: [
        { text: "enabled", style: "definition" },
        { text: "count", style: "definition" },
      ],
    },
    {
      name: "Rust",
      filename: "main.rs",
      code: "fn main() { let count: i32 = 1; }",
      expected: [
        { text: "fn", style: "keyword" },
        { text: "main", style: "definition" },
        { text: "let", style: "keyword" },
        { text: "count", style: "definition" },
        { text: "i32", style: "type" },
        { text: "1", style: "number" },
      ],
    },
    {
      name: "Elixir",
      filename: "hello.ex",
      code: 'defmodule Hello do\n  def greet, do: "hi"\nend',
      expected: [
        { text: "defmodule", style: "keyword" },
        { text: "do", style: "keyword" },
        { text: "def", style: "keyword" },
        { text: "greet", style: "definition" },
        { text: "do:", style: "keyword" },
        { text: '"hi"', style: "string" },
        { text: "end", style: "keyword" },
      ],
    },
    {
      name: "Markdown",
      filename: "README.md",
      code: "# Heading\n\n[link](https://example.com)",
      expected: [
        { text: "#", style: "heading meta" as HighlightStyle },
        { text: " Heading", style: "heading" },
        { text: "link", style: "link" },
        { text: "https://example.com", style: "link link" as HighlightStyle },
      ],
    },
    {
      name: "JSX",
      filename: "component.jsx",
      code: 'const view = <Card title="Hi" />;',
      expected: [
        { text: "const", style: "keyword" },
        { text: "view", style: "definition" },
        { text: "Card", style: "tag" },
        { text: "title", style: "attribute" },
        { text: '"Hi"', style: "string" },
      ],
    },
  ];

  it.each(cases)("highlights $name syntax", ({ filename, code, expected }) => {
    const tokens = styledTokens(code, filename);

    for (const token of expected) expect(tokens).toContainEqual(token);
    expect(sourceLines(highlightCode(code, filename))).toEqual(code.split("\n"));
  });

  it.each([
    ["h", "int size = 1;"],
    ["cc", "int main() { return 0; }"],
    ["cxx", "int main() { return 0; }"],
    ["hpp", "int size = 1;"],
    ["hxx", "int size = 1;"],
    ["m", "int main() { return 0; }"],
    ["mm", "int main() { return 0; }"],
    ["htm", "<p>text</p>"],
    ["yml", "enabled: true"],
    ["exs", "defmodule Hello do\nend"],
    ["mdx", "# Heading"],
    ["mjs", "export const value = 1;"],
    ["cjs", "module.exports = 1;"],
  ] as const)("preserves source text for the .$0 alias", (extension, code) => {
    const filename = `fixture.${extension}`;
    const lines = highlightCode(code, filename);

    expect(sourceLines(lines)).toEqual(code.split("\n"));
    expect(lines.flat().some((token) => token.style !== null)).toBe(true);
  });
});

describe("highlightCode line boundaries", () => {
  it("preserves a trailing newline as an empty highlighted line", () => {
    expect(highlightCode("const value = 1;\n", "fixture.ts")).toEqual([
      [
        { text: "const", style: "keyword" },
        { text: " ", style: null },
        { text: "value", style: "definition" },
        { text: " ", style: null },
        { text: "=", style: "operator" },
        { text: " ", style: null },
        { text: "1", style: "number" },
        { text: ";", style: "punctuation" },
      ],
      [{ text: "", style: null }],
    ]);
  });

  it("does not parse an unsupported file while preserving every line", () => {
    const code = "first\n\nlast";

    expect(highlightCode(code, "fixture.log")).toEqual([
      [{ text: "first", style: null }],
      [{ text: "", style: null }],
      [{ text: "last", style: null }],
    ]);
  });
});
