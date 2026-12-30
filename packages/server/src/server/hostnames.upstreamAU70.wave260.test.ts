import { describe, expect, test } from "vitest";

import { isHostnameAllowed, mergeHostnames, parseHostnamesEnv } from "./hostnames.js";

describe("hostnames upstream AU Wave260", () => {
  test.each([
    [undefined, undefined],
    ["", undefined],
    ["   ", undefined],
    [" TRUE ", true],
    ["localhost, .example.com, example.com", ["localhost", ".example.com", "example.com"]],
    ["example.com, , EXAMPLE.com", ["example.com", "EXAMPLE.com"]],
  ] as const)("parses hostnames env %j", (raw, expected) => {
    expect(parseHostnamesEnv(raw)).toEqual(expected);
  });

  test("merges arrays with trim/dedup and short-circuits on an unrestricted value", () => {
    expect(
      mergeHostnames([undefined, [" example.com ", "example.com", ""], ["api.example.com"]]),
    ).toEqual(["example.com", "api.example.com"]);
    expect(mergeHostnames([["example.com"], true, ["never-returned"]])).toBe(true);
    expect(mergeHostnames([undefined, []])).toEqual([]);
  });

  test.each([
    ["localhost", undefined, true],
    ["api.localhost:6767", undefined, true],
    ["127.0.0.1:6767", undefined, true],
    ["[::1]:6767", undefined, true],
    ["[2001:db8::1]", undefined, true],
    ["example.com", undefined, false],
  ] as const)("applies default host policy to %s", (host, config, expected) => {
    expect(isHostnameAllowed(host, config)).toBe(expected);
  });

  test.each([
    ["anything.example", true, true],
    ["[2001:db8::1]:443", true, true],
    ["", true, false],
    [undefined, true, false],
  ] as const)("handles unrestricted host configuration for %s", (host, config, expected) => {
    expect(isHostnameAllowed(host, config)).toBe(expected);
  });

  test.each([
    ["example.com", ["example.com"], true],
    ["EXAMPLE.COM:443", ["example.com"], true],
    ["api.example.com", [".example.com"], true],
    ["example.com", [".example.com"], true],
    ["badexample.com", [".example.com"], false],
    ["example.com.evil", [".example.com"], false],
    ["api.example.com", ["example.com"], false],
  ] as const)(
    "matches explicit host patterns at domain boundaries: %s with %j",
    (host, config, expected) => {
      expect(isHostnameAllowed(host, Array.from(config))).toBe(expected);
    },
  );

  test.each([
    ["[::1", ["::1"], false],
    ["example.com:bad", ["example.com"], true],
    ["[2001:db8::1]:8443", ["2001:db8::1"], true],
    ["  api.example.com:3000  ", [".example.com"], true],
  ] as const)(
    "normalizes host headers without widening domain matches: %s with %j",
    (host, config, expected) => {
      expect(isHostnameAllowed(host, Array.from(config))).toBe(expected);
    },
  );

  test("does not allow empty explicit patterns or malformed host headers", () => {
    expect(isHostnameAllowed("example.com", ["", "   "])).toBe(false);
    expect(isHostnameAllowed("[example.com", ["example.com"])).toBe(false);
    expect(isHostnameAllowed(undefined, ["example.com"])).toBe(false);
  });
});
