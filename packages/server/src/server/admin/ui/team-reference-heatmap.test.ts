import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const uiDir = path.dirname(fileURLToPath(import.meta.url));

function readUiAsset(name: string): string {
  return readFileSync(path.join(uiDir, name), "utf8");
}

describe("team reference heatmap tooltip", () => {
  test("renders the exact time and duration inside every heat cell", () => {
    const script = readUiAsset("team-reference.js");

    expect(() => new Function(script)).not.toThrow();
    expect(script).toContain('class="personal-heat-tooltip${tooltipAlign}"');
    expect(script).toContain('role="tooltip"');
    expect(script).toContain("${escapeHtml(label)}");
  });

  test("reveals the tooltip on hover and keyboard focus with edge alignment", () => {
    const stylesheet = readUiAsset("team-reference.css");

    expect(stylesheet).toContain(
      ".team-reference-page .personal-heat-cell:hover > .personal-heat-tooltip",
    );
    expect(stylesheet).toContain(
      ".team-reference-page .personal-heat-cell:focus-visible > .personal-heat-tooltip",
    );
    expect(stylesheet).toContain(".personal-heat-tooltip.align-start");
    expect(stylesheet).toContain(".personal-heat-tooltip.align-end");
  });

  test("defaults the date range to today only", () => {
    const script = readUiAsset("team-reference.js");

    expect(script).toContain("return { start: today, end: today };");
  });
});
