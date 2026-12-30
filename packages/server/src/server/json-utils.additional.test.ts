import { describe, expect, it } from "vitest";
import { ensureValidJson } from "./json-utils.js";

describe("JSON response normalization", () => {
  it("converts unsupported scalar values and dates into JSON-safe values", () => {
    expect(
      ensureValidJson({
        missing: undefined,
        fn: () => 1,
        symbol: Symbol("x"),
        big: 12n,
        date: new Date("2026-01-01T00:00:00.000Z"),
      }),
    ).toEqual({
      missing: null,
      fn: null,
      symbol: null,
      big: "12",
      date: "2026-01-01T00:00:00.000Z",
    });
  });

  it("preserves nested arrays and rejects circular structures", () => {
    expect(ensureValidJson([1, undefined, { ok: true }])).toEqual([1, null, { ok: true }]);
    const value: { self?: unknown } = {};
    value.self = value;
    expect(() => ensureValidJson(value)).toThrow("circular structure");
  });
});
