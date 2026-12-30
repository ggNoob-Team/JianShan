import assert from "node:assert/strict";
import test from "node:test";
import { compileWorkflow } from "../skills/paseo-archify/renderers/workflow/workflow-compiler.mjs";
import { validateSchema } from "../skills/paseo-archify/renderers/shared/validator.mjs";

const workflow = {
  schema_version: 2,
  diagram_type: "workflow",
  meta: { title: "Small workflow" },
  lanes: [{ id: "main", label: "Main" }],
  nodes: [
    { id: "request", lane: "main", col: 0, type: "frontend", label: "Request" },
    { id: "result", lane: "main", col: 1, type: "backend", label: "Result" },
  ],
  edges: [{ from: "request", to: "result", label: "complete" }],
};

test("validates and compiles a small workflow through the real renderer", () => {
  assert.equal(validateSchema("workflow", workflow), undefined);

  const compiled = compileWorkflow({ workflow });

  assert.equal(compiled.ok, true);
  assert.match(compiled.svg, /<svg\b/);
  assert.equal(compiled.receipt.contract, "readable-v2");
  assert.equal(compiled.receipt.nodes.length, 2);
  assert.equal(compiled.receipt.edges.length, 1);
});

test("returns structured schema diagnostics for malformed workflow input", () => {
  const malformed = {
    ...workflow,
    nodes: [{ id: "request", lane: "main", col: 0, type: "frontend" }],
  };

  assert.throws(
    () => validateSchema("workflow", malformed),
    (error) => {
      assert.match(error.message, /schema validation failed/);
      assert.equal(error.archifyDiagnostics[0].code, "schema/required");
      assert.equal(error.archifyDiagnostics[0].subject.path, "/nodes/0");
      return true;
    },
  );
});
