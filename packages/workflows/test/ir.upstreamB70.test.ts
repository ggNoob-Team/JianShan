import { describe, expect, test } from "vitest";
import { validateAgainstSchema } from "../src/internal/json-schema.js";
import { parseDurationMs } from "../src/internal/duration.js";
import { parseExpression, parseTemplateExpression } from "../src/internal/expression.js";
import { WorkflowValidationError, validateWorkflowIR, type WorkflowIR } from "../src/ir.js";
import type { JsonSchema } from "../src/ir.js";
import { defineWorkflow, step, terminal } from "../src/dsl.js";

describe("official workflow IR and static validation upstream B70", () => {
  test("parses supported durations and rejects malformed or unsafe values", () => {
    expect(parseDurationMs("250ms")).toBe(250);
    expect(parseDurationMs("3m")).toBe(180_000);
    expect(parseDurationMs(2_500.9)).toBe(2_500);
    expect(() => parseDurationMs("0s")).toThrowError(/positive duration/);
    expect(() => parseDurationMs("1w", "cooldown")).toThrowError(/cooldown/);
    expect(() => parseDurationMs(Number.POSITIVE_INFINITY)).toThrowError(/positive finite/);
  });

  test("validates IR errors with actionable paths and preserves guarded cycles", () => {
    const guarded = defineWorkflow({
      id: "guarded",
      on: { "local.start": {} },
      initial: "loop",
      steps: {
        loop: step.agent({
          prompt: "retry",
          maxLoops: 2,
          on: { retry: "loop", max_loops_exceeded: terminal.failed("limit") },
        }),
      },
    });
    expect(validateWorkflowIR(JSON.parse(JSON.stringify(guarded)))).toEqual(guarded);

    const loop = guarded.states.loop;
    if (loop.kind !== "agent") throw new Error("Expected an agent loop state");
    const bad: WorkflowIR = {
      ...guarded,
      states: { ...guarded.states, loop: { ...loop, on: { retry: { next: "ghost" } } } },
    };
    expect(() => validateWorkflowIR(bad)).toThrowError(WorkflowValidationError);
    try {
      validateWorkflowIR(bad);
      throw new Error("expected validation to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(WorkflowValidationError);
      if (!(error instanceof WorkflowValidationError)) throw error;
      expect(error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: expect.stringContaining("loop") }),
        ]),
      );
    }
  });

  test("parses expressions and reports schema validation locations", () => {
    expect(parseExpression("steps.loop.attempts == 2")).toEqual({
      kind: "binary",
      operator: "==",
      left: { kind: "path", path: { namespace: "steps", stepId: "loop", field: "attempts" } },
      right: { kind: "literal", value: 2 },
    });
    expect(parseTemplateExpression("build-${{ inputs.branch }}")).toEqual({
      kind: "template",
      parts: ["build-", { kind: "path", path: { namespace: "inputs", name: "branch" } }],
    });

    const schema: JsonSchema = {
      type: "object",
      required: ["branch"],
      properties: { branch: { type: "string" }, count: { type: "integer" } },
      additionalProperties: false,
    };
    expect(validateAgainstSchema(schema, { branch: "main", count: 2 })).toEqual({ ok: true });
    expect(validateAgainstSchema(schema, { count: "two" })).toEqual({
      ok: false,
      errors: ["value must have required property 'branch'", "value/count must be integer"],
    });
  });
});
