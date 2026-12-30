/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  openLink: vi.fn(),
  copyLink: vi.fn(),
}));

vi.mock("@/assistant-file-links", () => ({
  useAssistantFileLinkEnvironment: () => ({}),
  useAssistantFileLinkActions: () => ({
    canResolveFile: () => false,
    open: mocks.openLink,
  }),
}));

vi.mock("@/hooks/use-copy-link", () => ({
  useCopyLink: () => mocks.copyLink,
}));

vi.mock("@/components/markdown/images", () => ({
  retainEphemeralMarkdownOccurrence: () => vi.fn(),
  useMarkdownSource: (text: string) => ({
    markdown: text,
    imageSources: {},
    linkRecognition: undefined,
    linkSource: (url: string) => ({ kind: "url", url }),
  }),
}));

// Keep the test on the library's semantic DOM renderer rather than the app's
// syntax-highlighting and tooltip implementations.
vi.mock("@/components/markdown/renderers", () => ({ WEB_RENDERERS: undefined }));

vi.mock("@/components/attachment-lightbox", async () => {
  const ReactModule = await import("react");
  function AttachmentLightbox({ source }: { source: { uri: string } }) {
    return ReactModule.createElement("div", {
      role: "dialog",
      "aria-label": "Image preview",
      "data-uri": source.uri,
    });
  }
  return { AttachmentLightbox };
});

import { MarkdownRenderer } from "./renderer";

describe("MarkdownRenderer visible interactions", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React);
    mocks.openLink.mockReset();
    mocks.copyLink.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders text, a code fence, and selection-friendly DOM while keeping link and image actions visible", async () => {
    const url = "https://example.test/docs";
    const image = "data:image/png;base64,AA==";
    const markdown = [
      "# Visible answer",
      "",
      `[Open docs](${url})`,
      "",
      `![Screenshot](${image})`,
      "",
      "```ts",
      "const answer = 42;",
      "```",
    ].join("\n");

    const { container } = render(<MarkdownRenderer text={markdown} />);

    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Visible answer" })).not.toBeNull(),
    );

    const docsLink = screen.getByRole("link", { name: "Open docs" });
    expect(docsLink.getAttribute("href")).toBe(url);
    const codeBlock = screen.getByLabelText("Code block: ts");
    expect(codeBlock.textContent).toContain("const answer = 42;");

    fireEvent.click(screen.getByRole("link", { name: "Open docs" }));
    expect(mocks.openLink).toHaveBeenCalledWith({ kind: "url", url }, "preferred");

    fireEvent.click(screen.getByRole("button", { name: "Screenshot" }));
    const imagePreview = screen.getByRole("dialog", { name: "Image preview" });
    expect(imagePreview.getAttribute("data-uri")).toBe(image);

    const markdownRoot = container.querySelector<HTMLElement>(".enrm-text");
    expect(markdownRoot).not.toBeNull();
    expect(markdownRoot?.style.userSelect).toBe("text");
    expect(markdownRoot?.getAttribute("aria-busy")).not.toBe("true");
  });

  it("keeps progressively revealed text visible through the streaming renderer contract", async () => {
    const { container, rerender } = render(
      <MarkdownRenderer text="First visible chunk" streaming />,
    );

    await waitFor(() => expect(screen.getByText("First visible chunk")).not.toBeNull());
    const expandedText = `First visible chunk

Second visible chunk`;
    rerender(<MarkdownRenderer text={expandedText} streaming />);

    await waitFor(() =>
      expect(container.textContent).toBe("First visible chunkSecond visible chunk"),
    );
    expect(container.textContent).toBe("First visible chunkSecond visible chunk");
  });
});
