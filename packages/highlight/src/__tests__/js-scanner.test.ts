import { describe, expect, it } from "vitest";
import { findClosingBrace } from "../js-scanner.js";

describe("findClosingBrace", () => {
  it.each([
    ["a plain expression", "value } tail", 0, 6],
    ["nested braces", "{ inner: { value: 1 } } tail", 1, 22],
    ["double-quoted strings", '"}" }', 0, 4],
    ["single-quoted strings with escapes", "'\\'}' }", 0, 6],
    ["line comments", "// }\nvalue }", 0, 11],
    ["block comments", "/* } */ value }", 0, 14],
    ["regular expressions and character classes", "/[}]\\/]/g }", 0, 10],
    ["template strings", "`text ${value}` }", 0, 16],
  ])("skips %s and returns the outer closing brace", (_name, text, start, expected) => {
    expect(findClosingBrace(text, start)).toBe(expected);
  });

  it("does not treat an unmatched opening brace as a closing boundary", () => {
    expect(findClosingBrace("value {", 0)).toBe(-1);
  });

  it("supports a predicate for selecting a later closing brace", () => {
    expect(findClosingBrace("value } tail }", 0, (position) => position > 6)).toBe(13);
  });

  it("honors an existing nesting level", () => {
    expect(findClosingBrace("ignored } then }", 0, undefined, 1)).toBe(8);
  });

  it("leaves a closing brace inside a template substitution alone", () => {
    expect(findClosingBrace("`text ${`}`} tail }", 0)).toBe(-1);
  });
});
