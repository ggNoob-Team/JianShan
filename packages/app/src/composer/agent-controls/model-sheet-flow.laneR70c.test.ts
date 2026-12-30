import { describe, expect, it } from "vitest";
import { resolveAgentSheetEscape } from "./model-sheet-flow";

describe("agent sheet escape recovery", () => {
  it.each([
    [{ kind: "home" as const }, "query", "close" as const],
    [{ kind: "model" as const }, "query", "clearQuery" as const],
    [{ kind: "model" as const }, "", "home" as const],
    [{ kind: "select" as const, controlId: "mode" }, "", "home" as const],
  ])("undoes sheet state in order", (page, query, expected) => {
    expect(resolveAgentSheetEscape({ page, query })).toBe(expected);
  });
});
