import { describe, expect, it } from "vitest";
import {
  MARKDOWN_COPY_LIST_START_ATTRIBUTE,
  MARKDOWN_COPY_IMAGE_SOURCES_ATTRIBUTE,
  TRAILING_CODE_LINE_BREAKS,
  markdownCopyCodeBlockDataSet,
  markdownCopyImageSourcesDataSet,
} from "./markup";

describe("assistant selection copy media behavior", () => {
  it("keeps only the first fence language token in copy metadata", () => {
    expect(markdownCopyCodeBlockDataSet("typescript title=demo.ts")).toEqual({
      paseoMarkdownTag: "pre",
      paseoMarkdownLanguage: "typescript",
    });
    expect(markdownCopyCodeBlockDataSet("  ")).toEqual({ paseoMarkdownTag: "pre" });
    expect(markdownCopyCodeBlockDataSet(null)).toEqual({ paseoMarkdownTag: "pre" });
  });

  it("serializes image source maps into the data attribute consumed by the copier", () => {
    const dataset = markdownCopyImageSourcesDataSet({ "![logo]": "https://example.test/logo.png" });
    expect(dataset).toEqual({
      paseoMarkdownImageSources: JSON.stringify({ "![logo]": "https://example.test/logo.png" }),
    });
    expect(MARKDOWN_COPY_IMAGE_SOURCES_ATTRIBUTE).toBe("data-paseo-markdown-image-sources");
    expect(MARKDOWN_COPY_LIST_START_ATTRIBUTE).toBe("data-paseo-markdown-list-start");
  });

  it("strips all trailing code line breaks but leaves internal blank lines intact", () => {
    expect("one\n\n  \n".replace(TRAILING_CODE_LINE_BREAKS, "")).toBe("one");
    expect("one\ntwo".replace(TRAILING_CODE_LINE_BREAKS, "")).toBe("one\ntwo");
  });
});
