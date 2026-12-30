import { describe, expect, it } from "vitest";
import { PENDING_MARKDOWN_IMAGE, prepareMarkdownSource } from "./source";
import { createStreamingMarkdownStabilizer, PENDING_MARKDOWN_LINK } from "./streaming-stabilize";

describe("Markdown content safety and recovery boundaries", () => {
  it("keeps HTML comments inert while preserving visible entity text", () => {
    const prepared = prepareMarkdownSource("Visible<!-- secret --> AT&amp;T");
    expect(prepared.render()).toBe("Visible AT\\&T");
  });

  it("removes unsupported SVG images without exposing the original destination", () => {
    const prepared = prepareMarkdownSource("![badge](https://example.test/badge.svg)", undefined, {
      supportsSvg: false,
    });
    expect(prepared.render()).toBe("badge");
    expect(prepared.render()).not.toContain("example.test");
  });

  it("allows only HTTPS destinations in registry-style Markdown", () => {
    const prepared = prepareMarkdownSource(
      "[safe](https://example.test/docs) [local](/workspace/docs) ![image](file:///tmp/a.png)",
      "/workspace",
      { destinations: "https" },
    );
    expect(prepared.render()).toBe("[safe](https://example.test/docs) local image");
  });

  it("reserves pending image geometry and collapses confirmed failures to alt text", () => {
    const prepared = prepareMarkdownSource("![pending](image.png) ![broken](broken.png)");
    expect(prepared.render(new Map(), new Set(["broken.png"]), new Set(["image.png"]))).toBe(
      `![pending](<${PENDING_MARKDOWN_IMAGE}>) broken`,
    );
  });

  it("keeps an incomplete link inert, then restores it after a later edit", () => {
    const stabilizer = createStreamingMarkdownStabilizer();
    expect(stabilizer.stabilize("Read [the guide")).toBe(
      `Read [the guide](${PENDING_MARKDOWN_LINK})`,
    );
    expect(stabilizer.stabilize("Read [the guide](https://example.test/guide)")).toBe(
      "Read [the guide](https://example.test/guide)",
    );
    expect(stabilizer.stabilize("Read [the guide](https://example.test/guide) and done")).toBe(
      "Read [the guide](https://example.test/guide) and done",
    );
  });
});
