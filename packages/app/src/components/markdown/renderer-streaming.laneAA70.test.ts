import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import type { Nodes } from "mdast";
import { gfm } from "micromark-extension-gfm";
import { describe, expect, it } from "vitest";
import { markdownLinkSource, prepareMarkdownSource } from "./source";
import { splitMermaidFences } from "./fence/mermaid/segments";
import {
  createMermaidRenderModel,
  getMermaidRenderRequest,
  reduceMermaidRenderModel,
  type MermaidRenderInput,
  type MermaidRenderModel,
} from "./fence/mermaid/render-model";
import { createStreamingMarkdownSplitter } from "./streaming";

function parseGfm(source: string) {
  return fromMarkdown(source, {
    extensions: [gfm()],
    mdastExtensions: gfmFromMarkdown(),
  });
}

function collectVisibleText(node: Nodes): string {
  if (node.type === "text" || node.type === "inlineCode" || node.type === "code") {
    return node.value;
  }
  return "children" in node ? node.children.map(collectVisibleText).join("") : "";
}

function renderDiagram(state: MermaidRenderModel): MermaidRenderModel {
  return reduceMermaidRenderModel(state, {
    type: "rendered",
    revision: state.revision,
    source: state.source,
    colorScheme: state.colorScheme,
    dimensions: { height: 160, width: 320 },
  });
}

function diagramInput(overrides: Partial<MermaidRenderInput> = {}): MermaidRenderInput {
  return {
    source: "flowchart TD\nA --> B",
    phase: "streaming",
    colorScheme: "dark",
    rejected: false,
    cached: null,
    ...overrides,
  };
}

describe("Markdown renderer streaming and source boundaries", () => {
  it("keeps the committed head monotonic while task lists, tables, and fences arrive incrementally", () => {
    const source = [
      "Intro with [a link](docs/guide.md).\n\n",
      "- [x] shipped\n",
      "  - [ ] nested\n\n",
      "| Name | State |\n",
      "| --- | --- |\n",
      "| one | open |\n\n",
      "```ts\n",
      'const value = "still fenced";\n',
      "```\n\n",
      "The final paragraph is still arriving",
    ].join("");

    const splitStreamingMarkdown = createStreamingMarkdownSplitter();
    let previousHeadLength = 0;
    for (let end = 0; end <= source.length; end += 1) {
      const prefix = source.slice(0, end);
      const split = splitStreamingMarkdown(prefix);
      const head = split.head.join("");
      expect(head + split.tail, `source prefix ${end}`).toBe(prefix);
      expect(head.length, `source prefix ${end}`).toBeGreaterThanOrEqual(previousHeadLength);
      expect(prefix.slice(0, head.length), `source prefix ${end}`).toBe(head);
      previousHeadLength = head.length;
    }

    expect(previousHeadLength).toBeLessThan(source.length);
  });

  it("segments only Mermaid fences and leaves ordinary fenced code in selectable Markdown", () => {
    const source = [
      "Before.\n\n",
      "```ts\nconst ordinary = true;\n```\n\n",
      "```mermaid\nflowchart TD\nA --> B\n```\n\n",
      "Between diagrams.\n\n",
      "```MERMAID\nsequenceDiagram\nAlice->>Bob: hello\n```\n\n",
      "After.",
    ].join("");

    const segments = splitMermaidFences(source);

    expect(segments.map((segment) => segment.kind)).toEqual([
      "markdown",
      "mermaid",
      "markdown",
      "mermaid",
      "markdown",
    ]);
    expect(segments.map((segment) => segment.id)).toEqual(["0", "1", "2", "3", "4"]);
    expect(
      segments.filter((segment) => segment.kind === "mermaid").map((segment) => segment.source),
    ).toEqual(["flowchart TD\nA --> B", "sequenceDiagram\nAlice->>Bob: hello"]);
    expect(segments[0].source).toContain("```ts\nconst ordinary = true;\n```");
    expect(segments[2].source).toContain("Between diagrams.");
    expect(segments[4].source).toBe("\n\nAfter.");
  });

  it("keeps the newest valid Mermaid diagram visible through an invalid streaming revision", () => {
    const first = renderDiagram(createMermaidRenderModel(diagramInput()));
    const extendedPending = reduceMermaidRenderModel(first, {
      type: "inputChanged",
      input: diagramInput({ source: "flowchart TD\nA --> B\nB --> C" }),
    });
    const extended = renderDiagram(extendedPending);
    const invalidPending = reduceMermaidRenderModel(extended, {
      type: "inputChanged",
      input: diagramInput({ source: "flowchart TD\nA --> B\nB --" }),
    });
    const failed = reduceMermaidRenderModel(invalidPending, {
      type: "renderFailed",
      revision: invalidPending.revision,
    });

    expect(failed.status).toBe("failed");
    expect(failed.visible).toEqual({
      source: "flowchart TD\nA --> B\nB --> C",
      colorScheme: "dark",
      height: 160,
      width: 320,
    });
    expect(getMermaidRenderRequest(failed)).toBeNull();
  });

  it("preserves links, code, table cells, task state, and visible text in one adapted source", () => {
    const source = [
      "# Release notes",
      "",
      "Open [the guide](docs/guide.md) and `src/index.ts`.",
      "",
      "- [x] shipped",
      "- [ ] pending",
      "",
      "| Column | Value |",
      "| --- | --- |",
      "| name | Paseo |",
      "",
      "```ts",
      'const selected = "visible";',
      "```",
    ].join("\n");
    const prepared = prepareMarkdownSource(source, "/workspace");
    const rendered = prepared.render();
    const tree = parseGfm(rendered);
    const links: Array<{ url: string; label: string }> = [];
    const codeBlocks: string[] = [];
    const visit = (node: Nodes) => {
      if (node.type === "link") {
        links.push({ url: node.url, label: node.children.map(collectVisibleText).join("") });
      }
      if (node.type === "code") codeBlocks.push(node.value);
      if ("children" in node) node.children.forEach(visit);
    };
    visit(tree);

    const taskList = tree.children.find((node) => node.type === "list");
    const table = tree.children.find((node) => node.type === "table");

    expect(rendered).toBe(source);
    expect(links).toEqual([{ url: "docs/guide.md", label: "the guide" }]);
    expect(codeBlocks).toEqual(['const selected = "visible";']);
    expect(taskList?.type).toBe("list");
    if (taskList?.type === "list") {
      expect(taskList.children.map((item) => item.checked)).toEqual([true, false]);
    }
    expect(table?.type).toBe("table");
    if (table?.type === "table") {
      const tableRows = table.children.map((row) => row.children.map(collectVisibleText));
      expect(tableRows).toEqual([
        ["Column", "Value"],
        ["name", "Paseo"],
      ]);
    }
    expect(collectVisibleText(tree)).toContain("Release notes");
    expect(collectVisibleText(tree)).toContain("the guide");
    expect(collectVisibleText(tree)).toContain("src/index.ts");
    expect(collectVisibleText(tree)).toContain("shipped");
    expect(collectVisibleText(tree)).toContain("pending");
    expect(collectVisibleText(tree)).toContain('selected = "visible";');
    expect(prepared.linkRecognition.inlineCode.test("src/index.ts")).toBe(true);
    expect(markdownLinkSource("docs/guide.md", "text")).toEqual({
      href: "docs/guide.md",
      text: "docs/guide.md",
      markup: "linkify",
    });
  });
});
