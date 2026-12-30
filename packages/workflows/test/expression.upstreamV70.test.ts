import { describe, expect, test } from "vitest";
import { defineWorkflow, expr, step, terminal } from "../src/dsl.js";
import {
  evaluateExpression,
  ExpressionSyntaxError,
  parseExpression,
  type ExpressionContext,
} from "../src/internal/expression.js";
import { validateWorkflowIR, WorkflowValidationError } from "../src/ir.js";

const context: ExpressionContext = {
  event: { payload: { enabled: true, attempts: 2 } },
  prompt: "run",
  inputs: { enabled: false },
  subject: { key: "subject-1", data: {} },
  steps: {},
  gate: { choice: "", note: "", actor: "" },
  values: {},
  executionId: "execution-1",
};

describe("workflow DSL expression upstream V70", () => {
  test("short-circuits nested boolean control flow without reading unavailable paths", () => {
    expect(evaluateExpression(parseExpression("false && event.missing.value"), context)).toBe(
      false,
    );
    expect(evaluateExpression(parseExpression("true || event.missing.value"), context)).toBe(true);
    expect(
      evaluateExpression(
        parseExpression("(event.payload.enabled && event.payload.attempts == 2) || inputs.enabled"),
        context,
      ),
    ).toBe(true);
  });

  test("reports expression syntax errors and workflow transition locations", () => {
    expect(() => parseExpression("event.payload[")).toThrowError(ExpressionSyntaxError);
    const workflow = defineWorkflow({
      id: "nested-control-flow",
      on: { "local.start": {} },
      initial: "retry",
      steps: {
        retry: step.agent({
          prompt: expr.prompt(),
          maxLoops: 2,
          on: {
            retry: "retry",
            ok: terminal.done("ok"),
            max_loops_exceeded: terminal.failed("limit"),
          },
        }),
      },
    });
    const retry = workflow.states.retry;
    if (retry.kind !== "agent") throw new Error("expected agent state");
    expect(() =>
      validateWorkflowIR({
        ...workflow,
        states: { ...workflow.states, retry: { ...retry, on: { retry: { next: "missing" } } } },
      }),
    ).toThrowError(WorkflowValidationError);
    try {
      validateWorkflowIR({
        ...workflow,
        states: { ...workflow.states, retry: { ...retry, on: { retry: { next: "missing" } } } },
      });
    } catch (error) {
      expect(error).toBeInstanceOf(WorkflowValidationError);
      if (error instanceof WorkflowValidationError) {
        expect(error.issues.map((issue) => issue.path)).toEqual(["states.retry.on.retry"]);
      }
    }
  });
});
