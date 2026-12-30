import { describe, expect, it } from "vitest";

import {
  compareMatchScores,
  fuzzyPolicyForToken,
  matchRanges,
  scoreMatch,
  scorePathMatch,
  scoreTextFields,
  tokenizeQuery,
} from "./search/text-match.js";

describe("search protocol ranking branches", () => {
  it("ranks exact, whole-word, prefix, word-start, substring, and absent matches", () => {
    expect(scoreMatch("", "anything")).toEqual({ tier: 0, offset: 0 });
    expect(scoreMatch("Case", "case")).toEqual({ tier: 0, offset: 0 });
    expect(scoreMatch("cat", "a catapult cat")).toEqual({ tier: 1, offset: 11 });
    expect(scoreMatch("cat", "catapult")).toEqual({ tier: 2, offset: 0 });
    expect(scoreMatch("cat", "a catapult")).toEqual({ tier: 3, offset: 2 });
    expect(scoreMatch("cat", "bobcat")).toEqual({ tier: 4, offset: 3 });
    expect(scoreMatch("abc", "a-b-c", { subsequence: true })).toEqual({
      tier: 5,
      offset: 0,
      spread: 5,
    });
    expect(scoreMatch("abc", "a-b-c", { subsequence: false })).toBeNull();
    expect(scoreMatch("cat", "dog")).toBeNull();
    expect(compareMatchScores({ tier: 1, offset: 3 }, { tier: 1, offset: 4 })).toBeLessThan(0);
    expect(
      compareMatchScores({ tier: 1, offset: 3, spread: 2 }, { tier: 1, offset: 3, spread: 4 }),
    ).toBeLessThan(0);
  });

  it("supports typo policy, transposition, and bounded fuzzy matching", () => {
    expect(fuzzyPolicyForToken("cat")).toBeNull();
    expect(fuzzyPolicyForToken("teh")).toBeNull();
    expect(fuzzyPolicyForToken("tehm")).toEqual({ maxEdits: 1, transpositionsOnly: true });
    expect(fuzzyPolicyForToken("config")).toEqual({ maxEdits: 1, transpositionsOnly: false });
    expect(fuzzyPolicyForToken("configuration")).toEqual({
      maxEdits: 2,
      transpositionsOnly: false,
    });
    const transposed = scoreMatch("tehm", "theming", { fuzzy: fuzzyPolicyForToken("tehm") });
    expect(transposed).toEqual({ tier: 6, offset: 0, spread: 1 });
    expect(
      scoreMatch("configuratiom", "configuration", { fuzzy: fuzzyPolicyForToken("configuratiom") }),
    ).toEqual({ tier: 6, offset: 0, spread: 1 });
    expect(
      scoreMatch("zzzz", "configuration", { fuzzy: { maxEdits: 1, transpositionsOnly: false } }),
    ).toBeNull();
    expect(
      scoreMatch("ab", "zzz", { fuzzy: { maxEdits: 2, transpositionsOnly: false } }),
    ).toBeNull();
  });

  it("matches compact paths, computes ranges, and aggregates text fields", () => {
    expect(scorePathMatch("srcapp", "src/app.ts")).toEqual({ tier: 5, offset: 0, spread: 7 });
    expect(scorePathMatch("zzz", "src/app.ts")).toBeNull();
    expect(matchRanges("case", "Case", { tier: 0, offset: 0 })).toEqual([{ start: 0, length: 4 }]);
    expect(matchRanges("cat", "bobcat", { tier: 4, offset: 3 })).toEqual([{ start: 3, length: 3 }]);
    expect(matchRanges("abc", "a b c", { tier: 5, offset: 0, spread: 5 })).toEqual([
      { start: 0, length: 1 },
      { start: 2, length: 1 },
      { start: 4, length: 1 },
    ]);
    expect(matchRanges("config", "configuration", { tier: 6, offset: 0, spread: 1 })).toEqual([
      { start: 0, length: 13 },
    ]);
    expect(matchRanges("", "anything", { tier: 0, offset: 0 })).toEqual([]);
    expect(tokenizeQuery("  Foo\tBAR  ")).toEqual(["foo", "bar"]);
    expect(scoreTextFields("foo bar", ["A Foo", "bar value"])).toEqual({
      tier: 2,
      offset: 2,
      spread: 6,
    });
    expect(scoreTextFields("foo missing", ["A Foo", "bar value"])).toBeNull();
    expect(scoreTextFields("labdes", ["Label as Design"], { subsequence: false })).toBeNull();
    expect(scoreTextFields("lab des", ["Label as Design"], { subsequence: true })).not.toBeNull();
  });
});
