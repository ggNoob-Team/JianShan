import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  gridLayout,
  resolveComponentPos,
  validateGridPlacement,
} from "../skills/paseo-archify/renderers/architecture/grid.mjs";
import {
  loadDiagram,
  validateGuidedViews,
  validateRelationshipIds,
} from "../skills/paseo-archify/renderers/shared/cli.mjs";
import { validateSchema } from "../skills/paseo-archify/renderers/shared/validator.mjs";

function rendererDir(name) {
  return fileURLToPath(new URL(`../skills/paseo-archify/renderers/${name}/`, import.meta.url));
}

function fixture(diagramType, renderer, example) {
  return loadDiagram({
    rendererDir: rendererDir(renderer),
    diagramType,
    defaultExample: example,
    argv: [process.execPath, "fixture-test"],
  }).diagram;
}

test("architecture fixtures preserve free placement and grid placement diagnostics", () => {
  const architecture = fixture("architecture", "architecture", "web-app.architecture.json");

  assert.equal(architecture.diagram_type, "architecture");
  assert.equal(architecture.components.length, 10);
  assert.equal(gridLayout(architecture), null);

  const grid = gridLayout({ layout: { mode: "grid", cols: 2 } });
  assert.deepEqual(resolveComponentPos({ row: 1, col: 1 }, grid), [200, 184]);

  const problems = [];
  validateGridPlacement(
    {
      layout: { mode: "grid" },
      components: [
        { id: "first", row: 0, col: 0 },
        { id: "second", row: 0, col: 0 },
        { id: "missing" },
      ],
    },
    grid,
    problems,
  );
  assert.deepEqual(problems, [
    'Components "first" and "second" share grid cell row 0 col 0.',
    'Component "missing" needs pos [x,y] or grid row/col when layout.mode is "grid".',
  ]);
});

test("sequence fixtures validate message identity and report duplicate IDs", () => {
  const sequence = fixture("sequence", "sequence", "cache-miss-request.sequence.json");

  assert.equal(sequence.diagram_type, "sequence");
  assert.equal(sequence.participants.length, 7);
  assert.equal(sequence.messages.length, 12);
  assert.equal(validateSchema("sequence", sequence), undefined);
  assert.doesNotThrow(() => validateRelationshipIds("sequence", sequence));

  const duplicate = {
    ...sequence,
    messages: [sequence.messages[0], { ...sequence.messages[1], id: sequence.messages[0].id }],
  };
  assert.throws(
    () => validateRelationshipIds("sequence", duplicate),
    (error) => {
      assert.equal(error.archifyDiagnostics[0].code, "relationship/duplicate-id");
      assert.equal(error.archifyDiagnostics[0].subject.collection, "messages");
      assert.match(error.message, /duplicates relationship id/);
      return true;
    },
  );
});

test("lifecycle fixtures keep guided-view focus inside the state catalog", () => {
  const lifecycle = fixture("lifecycle", "lifecycle", "agent-run.lifecycle.json");

  assert.equal(lifecycle.diagram_type, "lifecycle");
  assert.equal(lifecycle.states.length, 10);
  assert.equal(lifecycle.transitions.length, 6);
  assert.doesNotThrow(() => validateGuidedViews("lifecycle", lifecycle));

  const invalid = {
    ...lifecycle,
    meta: {
      ...lifecycle.meta,
      views: [{ id: "broken", label: "Broken", focus: ["does-not-exist"] }],
    },
  };
  assert.throws(
    () => validateGuidedViews("lifecycle", invalid),
    (error) => {
      assert.equal(error.archifyDiagnostics[0].code, "guided-view/invalid");
      assert.equal(error.archifyDiagnostics[0].subject.collection, "meta.views");
      assert.match(error.message, /references unknown semantic id/);
      return true;
    },
  );
});

test("dataflow fixtures validate stage and flow contracts", () => {
  const dataflow = fixture("dataflow", "dataflow", "product-analytics.dataflow.json");

  assert.equal(dataflow.diagram_type, "dataflow");
  assert.equal(dataflow.stages.length, 5);
  assert.equal(dataflow.nodes.length, 10);
  assert.equal(dataflow.flows.length, 10);
  assert.equal(validateSchema("dataflow", dataflow), undefined);
  assert.doesNotThrow(() => validateRelationshipIds("dataflow", dataflow));

  const malformed = {
    ...dataflow,
    flows: [{ ...dataflow.flows[0], from: "missing.node" }],
  };
  assert.throws(
    () => validateSchema("dataflow", malformed),
    (error) => {
      assert.equal(error.archifyDiagnostics[0].code, "schema/pattern");
      assert.equal(error.archifyDiagnostics[0].subject.path, "/flows/0/from");
      return true;
    },
  );
});
