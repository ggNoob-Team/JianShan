import { describe, expect, it } from "vitest";
import { getErrorMessage, getErrorMessageOr } from "./error-utils.js";

describe("error message helpers", () => {
  it("extracts messages from Error instances and strings", () => {
    expect(getErrorMessage(new Error("disk full"))).toBe("disk full");
    expect(getErrorMessage("connection lost")).toBe("connection lost");
    expect(getErrorMessageOr(new Error("disk full"), "fallback")).toBe("disk full");
    expect(getErrorMessageOr("connection lost", "fallback")).toBe("connection lost");
  });

  it.each([
    [null, "null"],
    [undefined, "undefined"],
    [42, "42"],
    [{ code: "E_FAIL" }, "[object Object]"],
  ])("stringifies unknown error %j", (error, expected) => {
    expect(getErrorMessage(error)).toBe(expected);
  });

  it("uses the fallback for empty and non-string unknown values", () => {
    expect(getErrorMessageOr("", "fallback")).toBe("fallback");
    expect(getErrorMessageOr(null, "fallback")).toBe("fallback");
    expect(getErrorMessageOr(undefined, "fallback")).toBe("fallback");
  });
});
