import { Skia } from "@shopify/react-native-skia";
import { describe, expect, it, vi } from "vitest";
import type { DiffCell, DiffPalette } from "./types";

const skia = vi.hoisted(() => {
  const paragraphs: Array<{ text: string; style: unknown; width: number }> = [];
  const font = {
    getGlyphIDs: (text: string) => Array.from(text, (character) => character.charCodeAt(0)),
    getTextWidth: (text: string) => text.length * 8,
    dispose: vi.fn(),
  };
  return { paragraphs, font };
});

vi.mock("@shopify/react-native-skia", () => ({
  Skia: {
    Color: (value: string) => `color:${value}`,
    ParagraphBuilder: {
      Make: () => {
        const paragraph = { text: "", style: null as unknown, width: 0 };
        skia.paragraphs.push(paragraph);
        return {
          pushStyle(style: unknown) {
            paragraph.style = style;
            return this;
          },
          addText(text: string) {
            paragraph.text += text;
            paragraph.width = text.length * 8;
            return this;
          },
          pop() {
            return this;
          },
          build() {
            return {
              layout: (width: number) => {
                paragraph.width = Math.min(paragraph.width, width);
              },
              getLongestLine: () => paragraph.width,
              getHeight: () => 18,
              getRectsForRange: () => [{ x: 0, width: paragraph.width }],
              dispose: vi.fn(),
            };
          },
        };
      },
    },
  },
  listFontFamilies: () => ["System", "Menlo", "SF Mono"],
  matchFont: () => skia.font,
}));

import {
  createNativeHeaderTextLayout,
  createNativeTextLayoutStore,
  disposeNativeTextLayout,
  nativeFontFamilies,
  shapeNativeHeaderText,
} from "./text.native";

const palette: DiffPalette = {
  surface: "#fff",
  headerSurface: "#f4f4f5",
  border: "#d4d4d8",
  foreground: "#18181b",
  foregroundMuted: "#71717a",
  addition: "#15803d",
  deletion: "#b91c1c",
  additionBackground: "#dcfce7",
  deletionBackground: "#fee2e2",
  emptyBackground: "#fafafa",
  selection: "#bfdbfe",
  headerActiveSurface: "#e4e4e7",
  headerBorder: "#a1a1aa",
  statusSuccess: "#16a34a",
  statusDanger: "#dc2626",
  statusWarning: "#d97706",
  syntax: {},
};

describe("native diff text layout boundaries", () => {
  it("normalizes configured header families and preserves platform fallbacks", () => {
    expect(nativeFontFamilies(' Menlo, "Menlo", SF Mono ')).toEqual([
      "Menlo",
      "SF Mono",
      "monospace",
      "System",
    ]);
    expect(
      createNativeHeaderTextLayout({
        configuredFamily: '"Menlo", system-ui, normal, Menlo',
        fontSize: 14,
        statFontSize: 12,
        palette,
      }),
    ).toMatchObject({
      families: ["Menlo"],
      fontSize: 14,
      statFontSize: 12,
      palette,
    });
  });

  it("shapes body and stat header text with the selected tone and size", () => {
    skia.paragraphs.length = 0;
    const layout = createNativeHeaderTextLayout({
      configuredFamily: "Menlo",
      fontSize: 14,
      statFontSize: 11,
      palette,
    });

    const body = shapeNativeHeaderText({
      layout,
      text: "src/app.ts",
      size: "body",
      tone: "foreground",
      maximumWidth: 120,
    });
    const stat = shapeNativeHeaderText({
      layout,
      text: "+3",
      size: "stat",
      tone: "statusSuccess",
    });

    expect(body).toEqual({ paragraph: expect.any(Object), width: 80, height: 18 });
    expect(stat).toEqual({ paragraph: expect.any(Object), width: 16, height: 18 });
    expect(skia.paragraphs.map((entry) => entry.text)).toEqual(["src/app.ts", "+3"]);
    expect(skia.paragraphs.map((entry) => entry.style)).toEqual([
      { fontFamilies: ["Menlo"], fontSize: 14, color: "color:#18181b" },
      { fontFamilies: ["Menlo"], fontSize: 11, color: "color:#16a34a" },
    ]);
  });

  it("cleans cached native resources and clears all retained maps", () => {
    const store = createNativeTextLayoutStore({
      configuredFamily: "Menlo",
      fontSize: 12,
      lineHeight: 18,
      palette,
    });
    const headerLayout = createNativeHeaderTextLayout({
      configuredFamily: "Menlo",
      fontSize: 12,
      statFontSize: 11,
      palette,
    });
    const paragraph = shapeNativeHeaderText({
      layout: headerLayout,
      text: "retained",
      size: "body",
      tone: "foreground",
    }).paragraph;
    const cell: DiffCell = {
      type: "context",
      content: "",
      lineNumber: null,
      tokens: [],
      fragments: [],
      reviewTarget: null,
      sourceIdentity: { hunkIndex: 0, lineIndex: 0, side: "old" },
    };
    store.ownedParagraphs.add(paragraph);
    store.paragraphsByCell.set(cell, [paragraph]);
    store.textStyles.set("#fff", {
      fontFamilies: ["Menlo"],
      fontSize: 12,
      color: Skia.Color("#fff"),
    });

    disposeNativeTextLayout(store);

    expect(paragraph.dispose).toHaveBeenCalledTimes(1);
    expect(store.ownedParagraphs.size).toBe(0);
    expect(store.paragraphsByCell.size).toBe(0);
    expect(store.textStyles.size).toBe(0);
    expect(skia.font.dispose).toHaveBeenCalledTimes(1);
  });
});
