import { describe, expect, it } from "vitest";
import { render, renderError, toCommandError } from "./render.js";

const schema = {
  idField: "id" as const,
  columns: [
    { header: "ID", field: "id" as const },
    { header: "VALUE", field: "value" as const },
  ],
};

describe("CLI output behavior", () => {
  const result = {
    type: "list" as const,
    data: [
      { id: "one", value: "hello" },
      { id: "two", value: "world" },
    ],
    schema,
  };

  it("renders human tables, JSON, YAML, and quiet ids", () => {
    expect(render(result, { noColor: true })).toContain("ID");
    expect(JSON.parse(render(result, { format: "json" }))).toEqual(result.data);
    expect(render(result, { format: "yaml" })).toContain("value: hello");
    expect(render(result, { quiet: true })).toBe("one\ntwo");
  });

  it("materializes structured errors and keeps user-facing details", () => {
    expect(
      toCommandError({ code: "BAD_INPUT", message: "Invalid value", details: "Use --help" }),
    ).toEqual({ code: "BAD_INPUT", message: "Invalid value", details: "Use --help" });
    expect(toCommandError(new Error("boom"))).toMatchObject({
      code: "UNKNOWN_ERROR",
      message: "boom",
    });
    expect(
      renderError(
        { code: "BAD_INPUT", message: "Invalid value", details: "Use --help" },
        { noColor: true },
      ),
    ).toBe("Error: Invalid value\nUse --help");
    expect(
      JSON.parse(renderError({ code: "BAD_INPUT", message: "Invalid value" }, { format: "json" })),
    ).toEqual({ error: { code: "BAD_INPUT", message: "Invalid value" } });
  });
});
