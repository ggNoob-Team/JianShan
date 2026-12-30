/** @vitest-environment jsdom */

import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { HighlightToken } from "@getpaseo/highlight/themes";
import type { HighlightEngine } from "./highlight-cache";

const highlightState = vi.hoisted(() => {
  let engine: HighlightEngine | undefined;
  let tokenize = (code: string): HighlightToken[][] =>
    code.split("\n").map((text) => [{ text, style: "keyword" }]);
  return {
    getEngine: () => engine,
    setEngine: (next: HighlightEngine | undefined) => {
      engine = next;
    },
    tokenize: (code: string) => tokenize(code),
    setTokenize: (next: (code: string) => HighlightToken[][]) => {
      tokenize = next;
    },
  };
});
function testEngine(supported: boolean): HighlightEngine {
  return {
    highlightCode: vi.fn<HighlightEngine["highlightCode"]>(),
    highlightCodeInSteps: vi.fn<HighlightEngine["highlightCodeInSteps"]>(),
    isLanguageSupported: () => supported,
    getLanguageForFile: vi.fn<HighlightEngine["getLanguageForFile"]>(),
    createCodeMirrorHighlightStyle: vi.fn<HighlightEngine["createCodeMirrorHighlightStyle"]>(),
  };
}

vi.mock("@/utils/highlight-cache", () => ({
  MAX_HIGHLIGHT_CHARS: 100_000,
  useHighlightEngine: () => highlightState.getEngine(),
  tokenizeToLines: (code: string) => highlightState.tokenize(code),
}));

import { diffLinePrefix, useHighlightedDiffLines } from "./diff-highlight";
import type { DiffLine } from "@/utils/tool-call-parsers";

const line = (
  type: DiffLine["type"],
  content: string,
  segments?: DiffLine["segments"],
): DiffLine => ({
  type,
  content,
  ...(segments ? { segments } : {}),
});

afterEach(() => {
  highlightState.setEngine(undefined);
});

describe("diff highlight upstream behavior", () => {
  test("maps every diff line kind to its visible prefix", () => {
    expect(diffLinePrefix(line("add", "+new"))).toBe("+");
    expect(diffLinePrefix(line("remove", "-old"))).toBe("-");
    expect(diffLinePrefix(line("context", " same"))).toBe(" ");
    expect(diffLinePrefix(line("header", "@@"))).toBe("");
  });

  test("highlights old and new sides independently and preserves changed segments", () => {
    highlightState.setEngine(testEngine(true));
    const lines = [
      line("remove", "-const old", [
        { text: "const", changed: true },
        { text: " old", changed: false },
      ]),
      line("add", "+const new", [
        { text: "const", changed: false },
        { text: " new", changed: true },
      ]),
      line("context", " const same"),
      line("header", "@@"),
    ];
    const { result } = renderHook(() => useHighlightedDiffLines(lines, "file.ts"));
    const highlighted = result.current;
    expect(
      highlighted[0]?.tokens?.map((token) => ({ text: token.text, changed: token.changed })),
    ).toEqual([
      { text: "const", changed: true },
      { text: " old", changed: false },
    ]);
    expect(
      highlighted[1]?.tokens?.map((token) => ({ text: token.text, changed: token.changed })),
    ).toEqual([
      { text: "const", changed: false },
      { text: " new", changed: true },
    ]);
    expect(highlighted[2]?.tokens?.[0]?.text).toBe("const same");
    expect(highlighted[3]).toBe(lines[3]);
  });

  test("returns original lines for unsupported files and recovers when the engine becomes ready", () => {
    const lines = [line("add", "+const value = true;")];
    highlightState.setEngine(testEngine(false));
    const { result, rerender } = renderHook(() => useHighlightedDiffLines(lines, "file.unknown"));
    expect(result.current).toBe(lines);

    highlightState.setEngine(testEngine(true));
    rerender();
    expect(result.current).not.toBe(lines);
    expect(result.current[0]?.tokens?.[0]?.text).toBe("const value = true;");
  });

  test("highlights a fitting side while leaving an oversized side plain", () => {
    const huge = "x".repeat(100_001);
    const lines = [line("remove", `-${huge}`), line("add", "+const ok = true;")];
    highlightState.setEngine(testEngine(true));
    const { result } = renderHook(() => useHighlightedDiffLines(lines, "file.ts"));
    expect(result.current[0]).toBe(lines[0]);
    expect(result.current[1]?.tokens?.[0]?.text).toBe("const ok = true;");
  });
});
