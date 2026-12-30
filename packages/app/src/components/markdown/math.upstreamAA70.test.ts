import { describe, expect, it } from "vitest";
import {
  adaptMarkdownMath,
  findBlockMathSpans,
  matchClosedBracketMath,
  matchClosedDollarDisplayMath,
  matchClosedInlineMath,
  matchClosedParenMath,
  scanMarkdownMath,
} from "./math";

describe("merged Markdown math scanner boundaries", () => {
  it("returns exact inline ranges for dollar, parenthesized, and CJK-flanked math", () => {
    const source = String.raw`前文 $x+1$ 中间 \(y^2\) 结尾 $z$`;
    const ranges = scanMarkdownMath(source);
    expect(ranges.map(({ start, end }) => source.slice(start, end))).toEqual([
      "$x+1$",
      "\\(y^2\\)",
      "$z$",
    ]);
    expect(matchClosedInlineMath("$x+1$", 0)).toBe(5);
    expect(matchClosedParenMath(String.raw`\(y^2\)`, 0)).toBe(7);
  });

  it("handles adjacent inline spans without merging their exact ranges", () => {
    const source = String.raw`$a$/$b$ and \(c\) then \(d\)`;
    expect(scanMarkdownMath(source).map(({ start, end }) => source.slice(start, end))).toEqual([
      "$a$",
      "$b$",
      String.raw`\(c\)`,
      String.raw`\(d\)`,
    ]);
    expect(matchClosedParenMath(String.raw`\(c\)`, 0)).toBe(5);
    expect(matchClosedParenMath(String.raw`\(d\)`, 0)).toBe(5);
  });

  it("keeps currency suffixes and shell-like dollars outside math ranges", () => {
    const source = "$25/mo and $5k, then $HOME and $ ls -la";
    expect(scanMarkdownMath(source)).toEqual([]);
    expect(adaptMarkdownMath(source).source).toBe(
      String.raw`\$25/mo and \$5k, then \$HOME and \$ ls -la`,
    );
  });

  it("rejects empty delimiters and a display fence containing only whitespace", () => {
    expect(matchClosedInlineMath("$$", 0)).toBe(-1);
    expect(matchClosedDollarDisplayMath("$$\n  \n$$", 0)).toBe(-1);
    expect(matchClosedBracketMath(String.raw`\[   \]`, 0)).toBe(-1);
  });

  it("preserves escaped operators and converts only unescaped table pipes", () => {
    const source = "| 公式 |\n| --- |\n| $a\\|b|c$ |";
    const adapted = adaptMarkdownMath(source);
    expect(adapted.source).toContain(String.raw`$a\Vert b\vert c$`);
    expect(adapted.mathRanges.map(({ start, end }) => adapted.source.slice(start, end))).toEqual([
      String.raw`$a\Vert b\vert c$`,
    ]);
  });

  it("keeps block math inside a quoted list and excludes a later fenced dollar", () => {
    const source = "> - $$\n> x+y\n> $$\n\n```js\nconst x = $y$\n```";
    const spans = findBlockMathSpans(source);
    expect(spans).toEqual([
      { start: source.indexOf("$$"), end: source.indexOf("$$", source.indexOf("$$") + 2) + 2 },
    ]);
    expect(scanMarkdownMath(source)).toHaveLength(1);
  });

  it("rejects numeric citations and escaped delimiters while accepting multiline display math", () => {
    expect(matchClosedBracketMath("\\[1, 2\\]", 0)).toBe(-1);
    expect(matchClosedBracketMath("\\[x^2 + y^2\\]", 0)).toBe(13);
    expect(matchClosedDollarDisplayMath("$$x^2\n+y^2$$", 0)).toBe(12);
    expect(matchClosedInlineMath("\\$x$", 0)).toBe(-1);
    expect(scanMarkdownMath("literal \\$x\\$ and `\\(y\\)`")).toEqual([]);
  });

  it("keeps math out of code fences and recovers an unclosed block at the next complete source", () => {
    const fenced = ["```ts", "const value = $x$", "```", "", "$$", "a+b", "$$"].join("\n");
    const spans = findBlockMathSpans(fenced);
    expect(spans).toEqual([{ start: fenced.indexOf("$$"), end: fenced.length }]);

    const incomplete = "Before\n\n$$\nx^2";
    expect(findBlockMathSpans(incomplete)).toEqual([
      { start: incomplete.indexOf("$$"), end: Number.POSITIVE_INFINITY },
    ]);
    const recovered = `${incomplete}\n$$\nAfter`;
    expect(findBlockMathSpans(recovered)).toEqual([
      {
        start: recovered.indexOf("$$"),
        end: recovered.indexOf("$$", recovered.indexOf("$$") + 2) + 2,
      },
    ]);
  });

  it("adapts table pipes, internal dollars, and CJK spacing without changing non-math prose", () => {
    const source = "| 名称 | 公式 |\n| --- | --- |\n| 面积 | $a|b$ |\n\n公式$x=1$的值";
    const adapted = adaptMarkdownMath(source);
    expect(adapted.mathRanges.map(({ start, end }) => adapted.source.slice(start, end))).toEqual([
      String.raw`$a\vert b$`,
      "$x=1$",
    ]);
    expect(adapted.source).toContain("公式\u200A$x=1$\u200A的值");
    expect(adapted.source).toContain(String.raw`| 面积 | $a\vert b$ |`);
  });
});
