import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { describe, expect, it } from "vitest";
import { docsRemarkPlugins, docsRehypePlugins } from "./docs-rehype";

function render(markdown: string): string {
  return renderToStaticMarkup(
    createElement(
      ReactMarkdown,
      {
        remarkPlugins: docsRemarkPlugins,
        rehypePlugins: docsRehypePlugins("Link to this section"),
      },
      markdown,
    ),
  );
}

describe("docs example directives", () => {
  it("turns an example directive into a collapsed details block with a generated id", () => {
    const html = render(":::example[Install the CLI]\nRun `paseo` here.\n:::");

    expect(html).toContain('<details class="docs-example" id="install-the-cli">');
    expect(html).toContain('<summary class="docs-example-summary">Install the CLI</summary>');
    expect(html).toContain("<code>paseo</code>");
    expect(html).not.toContain("containerDirective");
  });

  it("keeps distinct ids for repeated example titles", () => {
    const html = render(
      [":::example[Try it]", "First", ":::", "", ":::example[Try it]", "Second", ":::"].join("\n"),
    );

    expect(html).toContain('id="try-it"');
    expect(html).toContain('id="try-it-1"');
    expect(html).toContain("First");
    expect(html).toContain("Second");
  });
});
