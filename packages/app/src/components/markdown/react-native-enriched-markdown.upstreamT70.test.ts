import { describe, expect, it, vi } from "vitest";
import {
  resolveAccessibilityLabels,
  DEFAULT_ACCESSIBILITY_LABELS,
} from "react-native-enriched-markdown/src/accessibilityLabelDefaults";
import { normalizeMarkdownShortcuts } from "react-native-enriched-markdown/src/normalizeMarkdownShortcuts";
import {
  normalizeLinkPatternEntries,
  normalizeLinkPillContent,
  normalizeLinkPillStyle,
} from "react-native-enriched-markdown/lib/module/linkVariantUtils.js";
import { recognizeTextLinks } from "react-native-enriched-markdown/src/web/recognizeTextLinks";
import type { ASTNode } from "react-native-enriched-markdown/src/web/types";

describe("official enriched markdown upstream contract", () => {
  it("normalizes shortcut flags from boolean, partial, and invalid input", () => {
    expect(normalizeMarkdownShortcuts(true)).toEqual({
      heading: true,
      unorderedList: true,
      orderedList: true,
    });
    expect(normalizeMarkdownShortcuts({ heading: true, orderedList: "yes" })).toEqual({
      heading: true,
      unorderedList: false,
      orderedList: false,
    });
    expect(normalizeMarkdownShortcuts(null)).toEqual({
      heading: false,
      unorderedList: false,
      orderedList: false,
    });
  });

  it("shallow-merges accessibility overrides while retaining every default label", () => {
    const resolved = resolveAccessibilityLabels({
      list: { bulletPoint: "Punkt" },
      table: { row: "Zeile {n}: {content}" },
      rotor: { images: "Bilder" },
    });
    expect(resolved).toEqual({
      ...DEFAULT_ACCESSIBILITY_LABELS,
      list: { ...DEFAULT_ACCESSIBILITY_LABELS.list, bulletPoint: "Punkt" },
      table: { row: "Zeile {n}: {content}" },
      rotor: { ...DEFAULT_ACCESSIBILITY_LABELS.rotor, images: "Bilder" },
    });
    expect(resolved.math.equation).toBe(DEFAULT_ACCESSIBILITY_LABELS.math.equation);
  });

  it("orders valid link patterns, drops invalid regexes, and clamps native pill geometry", () => {
    vi.stubGlobal("__DEV__", false);
    const patterns = normalizeLinkPatternEntries(
      { "https?://": "broad", "https://example.test/very-specific": "specific", "[": "invalid" },
      "testPatterns",
    );
    expect(patterns).toEqual([
      ["https://example.test/very-specific", "specific"],
      ["https?://", "broad"],
    ]);
    expect(
      normalizeLinkPillStyle({
        pill: { borderRadius: -4, paddingHorizontal: Number.NaN, maxWidth: 20 },
      }),
    ).toMatchObject({
      enabled: true,
      borderRadius: 0,
      paddingHorizontal: 6,
      maxWidth: 20,
    });
    expect(
      normalizeLinkPillContent({
        "https://z.test": { label: "Z", iconTintColor: "#fff" },
        "https://a.test": { label: "A" },
      }),
    ).toEqual([
      { url: "https://a.test", label: "A", iconUri: "", iconTintColor: undefined },
      { url: "https://z.test", label: "Z", iconUri: "", iconTintColor: "#fff" },
    ]);
    vi.unstubAllGlobals();
  });

  it("recognizes plain text and complete inline-code links while leaving opaque nodes unchanged", () => {
    const tree: ASTNode = {
      type: "Paragraph",
      children: [
        { type: "Text", content: "See example.test and " },
        { type: "Code", children: [{ type: "Text", content: "src/index.ts" }] },
        {
          type: "Link",
          attributes: { url: "https://existing.test" },
          children: [{ type: "Text", content: "existing" }],
        },
      ],
    };
    const recognized = recognizeTextLinks(tree, /example\.test/g, /^src\/index\.ts$/);
    const children = recognized.children;
    if (!children) throw new Error("Expected recognized markdown children");
    const originalChildren = tree.children;
    if (!originalChildren) throw new Error("Expected original markdown children");
    expect(children).toEqual([
      { type: "Text", content: "See " },
      {
        type: "Link",
        attributes: { url: "example.test", recognizedLink: "true" },
        children: [{ type: "Text", content: "example.test" }],
      },
      { type: "Text", content: " and " },
      {
        type: "Link",
        attributes: { url: "src/index.ts", recognizedLink: "true" },
        children: [{ type: "Code", children: [{ type: "Text", content: "src/index.ts" }] }],
      },
      originalChildren[2],
    ]);
  });
});
