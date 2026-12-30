/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import {
  createAssistantSelectionClipboardContent,
  createElementClipboardContent,
} from "./content.web";

function mount(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = `<div data-testid="assistant-message">${html}</div>`;
  document.body.append(host);
  const message = host.querySelector<HTMLElement>('[data-testid="assistant-message"]');
  if (!message) {
    throw new Error("Expected assistant message fixture");
  }
  return message;
}

if (typeof globalThis.CSS === "undefined") {
  Object.defineProperty(globalThis, "CSS", {
    configurable: true,
    value: { escape: (value: string) => value },
  });
} else if (typeof globalThis.CSS.escape !== "function") {
  Object.defineProperty(globalThis.CSS, "escape", {
    configurable: true,
    value: (value: string) => value,
  });
}

function requiredText(element: Element, selector = ":scope"): Text {
  const target = selector === ":scope" ? element : element.querySelector(selector);
  const text = target?.firstChild;
  if (!(text instanceof Text)) {
    throw new Error(`Expected a text node for ${selector}`);
  }
  return text;
}

function selectRange(
  startNode: Text,
  startOffset: number,
  endNode: Text,
  endOffset: number,
): Selection {
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  const selection = window.getSelection();
  if (!selection) {
    throw new Error("Expected browser selection");
  }
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
}

function selectText(node: Text, start: number, end: number): Selection {
  return selectRange(node, start, node, end);
}

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

describe("assistant selection copy web AV70", () => {
  it("returns null for absent, collapsed, and non-assistant selections", () => {
    expect(createAssistantSelectionClipboardContent(null)).toBeNull();

    const message = mount('<div data-paseo-markdown-tag="p">visible text</div>');
    const messageText = requiredText(message, '[data-paseo-markdown-tag="p"]');
    expect(createAssistantSelectionClipboardContent(selectText(messageText, 2, 2))).toBeNull();

    const outside = document.createElement("span");
    outside.textContent = "outside text";
    document.body.append(outside);
    expect(
      createAssistantSelectionClipboardContent(selectText(requiredText(outside), 0, 12)),
    ).toBeNull();
  });

  it("preserves complete nested formatting while dropping a partial outer edge", () => {
    const message = mount(
      '<div data-paseo-markdown-tag="p">prefix <span data-paseo-markdown-tag="strong">bold</span> suffix</div>',
    );
    const paragraph = requiredText(message, '[data-paseo-markdown-tag="p"]');
    const strong = requiredText(message, '[data-paseo-markdown-tag="strong"]');

    const content = createAssistantSelectionClipboardContent(selectRange(paragraph, 2, strong, 4));

    expect(content).toEqual({
      plainText: "efix **bold**",
      html: '<meta charset="utf-8"><p>efix <strong>bold</strong></p>\n',
    });
  });

  it("copies a Unicode grapheme selected from a real DOM text node without changing its value", () => {
    const message = mount('<div data-paseo-markdown-tag="p">before 🚀 café 世界 after</div>');
    const text = requiredText(message, '[data-paseo-markdown-tag="p"]');
    const value = text.data;
    const start = value.indexOf("🚀");
    const end = start + "🚀".length;

    const content = createAssistantSelectionClipboardContent(selectText(text, start, end));

    expect(content).toEqual({
      plainText: "🚀",
      html: '<meta charset="utf-8"><p>🚀</p>\n',
    });
  });

  it("copies nested list text and only keeps a marker that the real range crosses", () => {
    const message = mount(
      '<div data-paseo-markdown-tag="ul"><div data-paseo-markdown-tag="li"><span data-paseo-markdown-ignore="true" data-paseo-markdown-list-marker="true">•</span><div><span data-paseo-markdown-tag="strong">First nested</span></div></div><div data-paseo-markdown-tag="li"><span data-paseo-markdown-ignore="true" data-paseo-markdown-list-marker="true">•</span><div><span data-paseo-markdown-tag="em">Second nested</span></div></div></div>',
    );
    const firstMarker = message.querySelector<HTMLElement>(
      '[data-paseo-markdown-list-marker="true"]',
    );
    const secondText = message.querySelectorAll<HTMLElement>('[data-paseo-markdown-tag="em"]')[0];
    if (!firstMarker || !secondText) {
      throw new Error("Expected list marker and nested text");
    }

    const content = createAssistantSelectionClipboardContent(
      selectRange(firstMarker.firstChild as Text, 0, secondText.firstChild as Text, 6),
    );

    expect(content?.plainText).toBe("- **First nested**\n- Second");
    expect(content?.html).toBe(
      '<meta charset="utf-8"><div>- <strong>First nested</strong></div><div>- Second</div>\n',
    );
  });

  it("joins adjacent rows for one message and rejects a range crossing message ids", () => {
    const transcript = document.createElement("div");
    transcript.setAttribute("data-testid", "agent-chat-scroll");
    transcript.innerHTML =
      '<div data-message-id="same"><div data-testid="assistant-message"><p data-paseo-markdown-tag="p">First row</p></div></div><div data-message-id="same"><div data-testid="assistant-message"><p data-paseo-markdown-tag="p">Second row</p></div></div><div data-message-id="other"><div data-testid="assistant-message"><p data-paseo-markdown-tag="p">Other row</p></div></div>';
    document.body.append(transcript);
    const paragraphs = transcript.querySelectorAll<HTMLParagraphElement>("p");

    const sameMessage = createAssistantSelectionClipboardContent(
      selectRange(paragraphs[0]!.firstChild as Text, 0, paragraphs[1]!.firstChild as Text, 6),
    );
    expect(sameMessage).toEqual({
      plainText: "First row\n\nSecond",
      html: '<meta charset="utf-8"><p>First row</p>\n<p>Second</p>\n',
    });

    const differentMessages = createAssistantSelectionClipboardContent(
      selectRange(paragraphs[1]!.firstChild as Text, 0, paragraphs[2]!.firstChild as Text, 5),
    );
    expect(differentMessages).toBeNull();
  });

  it("restores authored admonition and math sources when copying a whole element", () => {
    const message = mount(
      '<div data-paseo-markdown-tag="blockquote" data-enrm-admonition-type="warning"><div data-enrm-admonition-title="true">Warning</div><p data-paseo-markdown-tag="p">Read <span data-math-source="x &lt; y">rendered math</span></p></div>',
    );

    const content = createElementClipboardContent(message);

    expect(content).toEqual({
      plainText: "> [!WARNING]\n> Read x < y",
      html: '<meta charset="utf-8"><blockquote>\n<p>[!WARNING]\nRead x &lt; y</p>\n</blockquote>\n',
    });
  });

  it("restores a fence source and language for a rendered non-code block", () => {
    const message = mount(
      '<div data-paseo-markdown-fence-source="graph TD\n  A-->B" data-paseo-markdown-language="mermaid"></div>',
    );

    const content = createElementClipboardContent(message);

    expect(content).toEqual({
      plainText: "```mermaid\ngraph TD\n  A-->B\n```",
      html: '<meta charset="utf-8"><pre><code class="language-mermaid">graph TD\n  A--&gt;B\n</code></pre>\n',
    });
  });

  it("copies a partial multiline code selection without Markdown delimiters", () => {
    const message = mount(
      '<pre data-paseo-markdown-tag="pre" data-paseo-markdown-language="ts"><code data-paseo-markdown-tag="code">const one = 1;\n  const two = 2;</code></pre>',
    );
    const code = message.querySelector("code");
    if (!code || !(code.firstChild instanceof Text)) {
      throw new Error("Expected code text node");
    }

    const content = createAssistantSelectionClipboardContent(
      selectText(code.firstChild, 0, code.firstChild.length),
    );

    expect(content).toEqual({
      plainText: "const one = 1;\n  const two = 2;",
      html: '<meta charset="utf-8"><pre><code class="language-ts">const one = 1;\n  const two = 2;</code></pre>',
    });
  });

  it("returns null for an empty element and a container containing only ignored nodes", () => {
    const empty = mount('<div data-paseo-markdown-tag="p"></div>');
    expect(createElementClipboardContent(empty)).toBeNull();

    const ignored = mount('<div><span data-paseo-markdown-ignore="true">copy button</span></div>');
    expect(createElementClipboardContent(ignored)).toBeNull();
  });
});
