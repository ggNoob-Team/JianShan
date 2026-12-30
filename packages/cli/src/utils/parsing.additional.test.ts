import { describe, expect, it } from "vitest";
import { parseDuration } from "./duration.js";
import { isSameOrDescendantPath } from "./paths.js";
import { resolveProviderAndModel } from "./provider-model.js";
import { getErrorMessage } from "./errors.js";

describe("CLI parsing utilities", () => {
  it("parses compound durations and rejects malformed input", () => {
    expect(parseDuration("2h30m")).toBe(9_000_000);
    expect(parseDuration("90")).toBe(90_000);
    expect(() => parseDuration("5 minutes")).toThrow("Invalid duration format");
  });

  it("resolves provider/model shorthand and reports conflicts", () => {
    expect(resolveProviderAndModel({ provider: " codex/gpt-5 " })).toEqual({
      provider: "codex",
      model: "gpt-5",
    });
    expect(resolveProviderAndModel({ provider: "codex", model: "gpt-5" })).toEqual({
      provider: "codex",
      model: "gpt-5",
    });
    expect(() => resolveProviderAndModel({})).toThrow(
      expect.objectContaining({ code: "MISSING_PROVIDER" }),
    );
    expect(() => resolveProviderAndModel({ provider: "codex/gpt-5", model: "other" })).toThrow(
      expect.objectContaining({ code: "CONFLICTING_MODEL_OPTIONS" }),
    );
  });

  it("handles Windows path casing and unknown thrown values", () => {
    expect(isSameOrDescendantPath("C:\\Repo", "c:/repo/src")).toBe(true);
    expect(isSameOrDescendantPath("/repo", "/repository")).toBe(false);
    expect(getErrorMessage(new Error("failed"))).toBe("failed");
    expect(getErrorMessage("failed")).toBe("failed");
  });
});
