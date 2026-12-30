import { describe, expect, it } from "vitest";
import { readManualTrigger, isRunnable, type ManualTrigger } from "./manual-trigger.js";
import { assertDeclared, encodeInvocation, missingInputs, parseInputFlags } from "./inputs.js";

function trigger(
  format: "single_run" | "workflow_v2" | "legacy_multistep",
  yaml: string,
  enabled = true,
) {
  return { id: "trigger-deploy", name: "deploy", enabled, format, yaml };
}

describe("official Hub manual trigger input contract", () => {
  it("reads workflow v2 inputs, strips null choices, and reports runnable state", () => {
    const parsed = readManualTrigger(
      trigger(
        "workflow_v2",
        `version: 2
name: deploy
on:
  manual.run: {}
inputs:
  environment:
    type: string
    required: true
    choices: [staging, production, null]
  replicas:
    type: number
    default: 1
states: {}
`,
      ),
    );

    expect(parsed).toEqual({
      name: "deploy",
      enabled: true,
      manual: true,
      inputs: [
        { name: "environment", type: "string", required: true, choices: ["staging", "production"] },
        { name: "replicas", type: "number", default: 1 },
      ],
    });
    expect(isRunnable(parsed!)).toBe(true);
  });

  it("supports legacy manual triggers and keeps disabled triggers unrunnable", () => {
    const parsed = readManualTrigger(
      trigger(
        "legacy_multistep",
        `legacy_multistep:
  trigger:
    on: manual.run
    inputs:
      region:
        type: string
`,
        false,
      ),
    );

    expect(parsed).toEqual({
      name: "deploy",
      enabled: false,
      manual: true,
      inputs: [{ name: "region", type: "string" }],
    });
    expect(isRunnable(parsed!)).toBe(false);
  });

  it("turns malformed or unsupported trigger documents into an unavailable trigger", () => {
    expect(readManualTrigger(trigger("single_run", "not: [valid"))).toBeNull();
    expect(readManualTrigger(trigger("single_run", "on:\n  schedule: {}\ninputs: {}\n"))).toEqual({
      name: "deploy",
      enabled: true,
      manual: false,
      inputs: [],
    });
  });

  it("validates input names, values, unknown declarations, and missing required inputs", () => {
    expect(parseInputFlags(["environment=staging", "replicas=3"])).toEqual([
      { name: "environment", value: "staging" },
      { name: "replicas", value: "3" },
    ]);
    expect(encodeInvocation([{ name: "environment", value: "staging" }], "ship it")).toBe(
      "environment=staging ship it",
    );
    expect(() => parseInputFlags(["Bad Name=staging"])).toThrow(
      "Input names are lowercase letters",
    );
    expect(() => parseInputFlags(["environment=two words"])).toThrow("cannot contain spaces");

    const declared: ManualTrigger = {
      name: "deploy",
      enabled: true,
      manual: true,
      inputs: [
        { name: "environment", type: "string", required: true },
        { name: "replicas", type: "number", required: true },
      ],
    };
    expect(() => assertDeclared(declared, [{ name: "unknown", value: "x" }])).toThrow(
      'Trigger "deploy" has no input "unknown".',
    );
    expect(
      missingInputs(declared, [{ name: "environment", value: "staging" }], "replicas=2"),
    ).toEqual([]);
    expect(missingInputs(declared, [], "ship it")).toEqual([
      { name: "environment", type: "string", required: true },
      { name: "replicas", type: "number", required: true },
    ]);
  });
});
