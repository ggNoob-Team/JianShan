/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { createAssistantSelectionClipboardContent } from "./content.web";

function mount(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.append(host);
  const message = host.querySelector<HTMLElement>('[data-testid="assistant-message"]');
  if (!message) throw new Error("Expected assistant message fixture");
  return message;
}

function selectNode(node: Node): Selection {
  const range = document.createRange();
  range.selectNode(node);
  const selection = window.getSelection();
  if (!selection) throw new Error("Expected browser selection");
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
}

function selectText(node: Text, start: number, end: number): Selection {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  const selection = window.getSelection();
  if (!selection) throw new Error("Expected browser selection");
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
}

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

describe("assistant selection clipboard lane T behavior", () => {
  it("copies a selected image using its authored source mapping and alt text", () => {
    const message = mount(`
      <div data-testid="assistant-message" data-paseo-markdown-image-sources='{"/preview.png":"https://cdn.test/diagram.png"}'>
        <p data-paseo-markdown-tag="p">Before</p>
        <div><img src="/preview.png" alt="Architecture diagram" /></div>
      </div>
    `);
    const image = message.querySelector("img");
    if (!image) throw new Error("Expected image fixture");
    const imageWrapper = image.parentElement;
    if (!imageWrapper) throw new Error("Expected image wrapper fixture");
    const content = createAssistantSelectionClipboardContent(selectNode(imageWrapper));
    expect(content).toEqual({
      plainText: "![Architecture diagram](https://cdn.test/diagram.png)",
      html: expect.stringContaining('src="https://cdn.test/diagram.png"'),
    });
    expect(content?.html).toContain('alt="Architecture diagram"');
  });

  it("keeps partial multiline code as raw text and preserves line structure in HTML", () => {
    const message = mount(`
      <div data-testid="assistant-message">
        <pre data-paseo-markdown-tag="pre" data-paseo-markdown-language="ts"><code data-paseo-markdown-tag="code">const one = 1;\nconst two = 2;\nconst three = 3;</code></pre>
      </div>
    `);
    const code = message.querySelector("code");
    if (!code || !code.firstChild || !(code.firstChild instanceof Text)) {
      throw new Error("Expected code text fixture");
    }
    const content = createAssistantSelectionClipboardContent(
      selectText(code.firstChild, 0, code.textContent?.length ?? 0),
    );
    expect(content?.plainText).toBe("const one = 1;\nconst two = 2;\nconst three = 3;");
    expect(content?.html).toBe(
      '<meta charset="utf-8"><pre><code class="language-ts">const one = 1;\nconst two = 2;\nconst three = 3;</code></pre>',
    );
  });

  it("flattens a partial table selection into selected cell lines when the header contract is incomplete", () => {
    const message = mount(`
      <div data-testid="assistant-message">
        <table data-paseo-markdown-tag="table">
          <thead><tr><th data-paseo-markdown-tag="th">Name</th><th data-paseo-markdown-tag="th">Value</th></tr></thead>
          <tbody><tr><td data-paseo-markdown-tag="td">only one cell</td></tr></tbody>
        </table>
      </div>
    `);
    const cell = message.querySelector("tbody td");
    if (!cell) throw new Error("Expected table cell fixture");
    const content = createAssistantSelectionClipboardContent(selectNode(cell));
    expect(content?.plainText).toBe("only one cell");
    expect(content?.plainText).not.toContain("|");
  });

  it("rejects a selection that crosses assistant message identities", () => {
    const host = document.createElement("div");
    host.innerHTML = `
      <div data-testid="agent-chat-scroll">
        <div data-message-id="message-a"><div data-testid="assistant-message"><p>First</p></div></div>
        <div data-message-id="message-b"><div data-testid="assistant-message"><p>Second</p></div></div>
      </div>
    `;
    document.body.append(host);
    const paragraphs = host.querySelectorAll("p");
    const first = paragraphs.item(0).firstChild;
    const second = paragraphs.item(1).firstChild;
    if (!(first instanceof Text) || !(second instanceof Text))
      throw new Error("Expected text nodes");
    const range = document.createRange();
    range.setStart(first, 0);
    range.setEnd(second, second.length);
    const selection = window.getSelection();
    if (!selection) throw new Error("Expected browser selection");
    selection.removeAllRanges();
    selection.addRange(range);
    expect(createAssistantSelectionClipboardContent(selection)).toBeNull();
  });
});
