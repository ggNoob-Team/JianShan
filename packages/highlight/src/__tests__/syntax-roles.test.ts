import { describe, expect, it } from "vitest";
import { createCodeMirrorHighlightStyle, syntaxRoleTags } from "../syntax-roles.js";
import { darkHighlightColors, lightHighlightColors } from "../colors.js";
import { SYNTAX_THEME_IDS, SYNTAX_THEME_OPTIONS, resolveSyntaxColors } from "../themes.js";

describe("createCodeMirrorHighlightStyle", () => {
  it("creates one CodeMirror rule for every syntax role mapping", () => {
    const style = createCodeMirrorHighlightStyle(darkHighlightColors);

    expect(style.specs).toHaveLength(syntaxRoleTags.length);
    expect(style.specs.map((spec) => spec.color)).toEqual(
      syntaxRoleTags.map(({ role }) => darkHighlightColors[role]),
    );
  });

  it("uses the supplied light palette rather than a global default", () => {
    const style = createCodeMirrorHighlightStyle(lightHighlightColors);

    expect(style.specs[0].color).toBe(lightHighlightColors.keyword);
    expect(style.specs[5].color).toBe(lightHighlightColors.comment);
    expect(style.specs[9].color).toBe(lightHighlightColors.string);
    expect(style.specs[11].color).toBe(lightHighlightColors.number);
  });
});

describe("syntax theme options", () => {
  it("contains exactly one labeled option for each theme id", () => {
    expect(SYNTAX_THEME_OPTIONS.map((option) => option.id)).toEqual([...SYNTAX_THEME_IDS]);
    expect(SYNTAX_THEME_OPTIONS.map((option) => option.label)).toEqual([
      "GitHub",
      "Catppuccin",
      "Dracula",
      "Tokyo Night",
      "One",
      "Nord",
      "Gruvbox",
      "Solarized",
    ]);
  });

  it("returns independent complete palettes for non-GitHub themes", () => {
    for (const id of SYNTAX_THEME_IDS.filter((themeId) => themeId !== "github")) {
      const colors = resolveSyntaxColors(id, "dark");
      const lightColors = resolveSyntaxColors(id, "light");

      expect(colors).not.toBe(lightColors);
      expect(Object.keys(colors).sort()).toEqual(Object.keys(lightColors).sort());
    }
  });
});
