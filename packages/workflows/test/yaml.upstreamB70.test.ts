import { describe, expect, test } from "vitest";
import { defineTrigger, expr, ref, tpl } from "../src/dsl.js";
import { compileWorkflowYaml, WorkflowYamlError } from "../src/yaml.js";

const sharedYaml = `
name: offline-review
on:
  local.push:
    filters:
      branch: main
max_runtime: 2h
run:
  target:
    daemon: local
    cwd: /tmp/repository
    worktree:
      mode: branch-off
      base: main
      newBranch: review-\${{ paseo.execution.id }}
  agent:
    provider: codex
    model: gpt-5
    mode: plan
  continuation:
    mode: new
  prompt: "Review \${{ event.local.commit }}"
`;

describe("official workflow YAML compiler upstream B70", () => {
  test("compiles YAML and DSL into the same validated IR with durations and expressions", () => {
    const yaml = compileWorkflowYaml(sharedYaml);
    const dsl = defineTrigger({
      name: "offline-review",
      on: { "local.push": { filters: { branch: "main" } } },
      maxRuntime: "2h",
      run: {
        target: {
          daemon: "local",
          cwd: "/tmp/repository",
          worktree: {
            mode: "branch-off",
            base: "main",
            newBranch: tpl`review-${expr.executionId()}`,
          },
        },
        agent: { provider: "codex", model: "gpt-5", mode: "plan" },
        continuation: { mode: "new" },
        prompt: tpl`Review ${ref("event.local.commit")}`,
      },
    });

    expect(yaml).toEqual(dsl);
    expect(yaml.maxRuntimeMs).toBe(7_200_000);
    const runState = yaml.states.run;
    if (!runState || runState.kind !== "agent") throw new Error("Expected an agent run state");
    expect(runState.prompt).toEqual({
      kind: "template",
      parts: ["Review ", { kind: "path", path: { namespace: "event", path: ["local", "commit"] } }],
    });
  });

  test("reports YAML syntax and semantic errors with stable paths", () => {
    expect(() => compileWorkflowYaml("id: [broken")).toThrowError(WorkflowYamlError);
    expect(() => compileWorkflowYaml("id: bad\non: {}\nrun: {}\nmax_runtime: nope\n")).toThrowError(
      /max_runtime: .*positive duration/,
    );
    expect(() =>
      compileWorkflowYaml(`
        id: bad-transition
        on: { local.push: {} }
        initial: first
        states:
          first:
            kind: agent
            prompt: hello
            on: { ok: missing }
      `),
    ).toThrowError(/unknown transition target|missing/i);
  });

  test("compiles terminal and sleep states while preserving error transitions", () => {
    const ir = compileWorkflowYaml(`
      id: lifecycle
      enabled: false
      on: { local.start: {} }
      initial: wait
      states:
        wait:
          kind: sleep
          duration: 15m
          on:
            done: finish
        finish:
          kind: agent
          prompt: finish
          on:
            ok: { terminal: done, reason: complete }
            failed: { terminal: failed, reason: agent_failed }
    `);

    expect(ir.enabled).toBe(false);
    expect(ir.states.wait).toMatchObject({ kind: "sleep", durationMs: 900_000 });
    expect(ir.states.finish).toMatchObject({
      kind: "agent",
      on: {
        ok: { terminal: "done", reason: "complete" },
        failed: { terminal: "failed", reason: "agent_failed" },
      },
    });
  });
});
