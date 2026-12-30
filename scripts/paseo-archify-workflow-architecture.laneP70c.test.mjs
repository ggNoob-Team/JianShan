import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import pathModule from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { compileWorkflow } from "../skills/paseo-archify/renderers/workflow/workflow-compiler.mjs";
import {
  annotateArchitectureSideSvg,
  architectureDeltaChangeRows,
  buildDeltaSvg,
  compareArchitecture,
  extractArchitectureSvg,
  extractArtifactCss,
  renderArchitectureDeltaHtml,
  validateArchitectureDeltaHtml,
} from "../skills/paseo-archify/delta/architecture-delta.mjs";

const repositoryRoot = pathModule.resolve(pathModule.dirname(fileURLToPath(import.meta.url)), "..");
const archifyPath = pathModule.join(repositoryRoot, "skills/paseo-archify/bin/archify.mjs");
const architectureExamplePath = pathModule.join(
  repositoryRoot,
  "skills/paseo-archify/examples/web-app.architecture.json",
);
const baseArchitecturePath = pathModule.join(
  repositoryRoot,
  "skills/paseo-archify/examples/checkout-platform.base.architecture.json",
);
const headArchitecturePath = pathModule.join(
  repositoryRoot,
  "skills/paseo-archify/examples/checkout-platform.head.architecture.json",
);

function runArchify(args, cwd) {
  return spawnSync(process.execPath, [archifyPath, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ARCHIFY_QUALITY_PROFILE: "standard" },
  });
}

function writeJson(directory, name, value) {
  const filePath = pathModule.join(directory, name);
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
  return filePath;
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

const readableWorkflow = {
  schema_version: 2,
  diagram_type: "workflow",
  meta: {
    title: "Two-lane delivery",
    visual_preset: "signal-flow",
    legend: { mode: "auto" },
  },
  lanes: [
    { id: "delivery", label: "Delivery" },
    { id: "recovery", label: "Recovery", variant: "exception" },
  ],
  phases: [{ id: "execution", label: "Execution", fromCol: 0, toCol: 1 }],
  groups: [{ id: "main-group", label: "Main path", lane: "delivery", fromCol: 0, toCol: 1 }],
  nodes: [
    {
      id: "commit",
      lane: "delivery",
      col: 0,
      type: "frontend",
      label: "Commit",
      sublabel: "authored change",
    },
    { id: "release", lane: "delivery", col: 1, type: "backend", label: "Release", tag: "verified" },
    { id: "rollback", lane: "recovery", col: 0, type: "security", label: "Rollback" },
    { id: "restore", lane: "recovery", col: 1, type: "database", label: "Restore" },
  ],
  edges: [
    { id: "commit-release", from: "commit", to: "release", label: "promote", variant: "emphasis" },
    {
      id: "rollback-restore",
      from: "rollback",
      to: "restore",
      label: "recover",
      route: "straight",
    },
  ],
  mainPath: ["commit", "release"],
  semanticChecks: {
    allowedRoots: ["commit", "rollback"],
    allowedTerminals: ["release", "restore"],
    requiredEdges: [{ from: "commit", to: "release" }],
    requiredPaths: [{ from: "rollback", to: "restore" }],
  },
};

test("workflow compiler lays out multiple lanes and reports legacy capacity fixes", () => {
  const compiled = compileWorkflow({ workflow: readableWorkflow });
  assert.equal(compiled.ok, true);
  assert.equal(compiled.receipt.contract, "readable-v2");
  assert.equal(compiled.receipt.nodes.length, readableWorkflow.nodes.length);
  assert.equal(compiled.receipt.edges.length, readableWorkflow.edges.length);
  assert.ok(compiled.receipt.viewBox[0] >= 700);
  assert.match(compiled.svg, /data-node-id="commit"/);
  assert.match(compiled.svg, /data-composition-frame-kind="exception-lane"/);

  const legacy = {
    ...readableWorkflow,
    schema_version: 1,
    meta: { title: "Legacy capacity" },
    phases: undefined,
    groups: undefined,
    mainPath: undefined,
    semanticChecks: undefined,
    lanes: [{ id: "main", label: "Main" }],
    nodes: [
      { id: "wide-a", lane: "main", col: 0, type: "frontend", label: "Wide A", width: 120 },
      { id: "wide-b", lane: "main", col: 1, type: "backend", label: "Wide B", width: 120 },
    ],
    edges: [{ id: "wide-edge", from: "wide-a", to: "wide-b", route: "straight", label: "direct" }],
  };
  const failed = compileWorkflow({ workflow: legacy });
  assert.equal(failed.ok, false);
  assert.equal(failed.diagnostics[0].code, "workflow/column-capacity");
  assert.equal(failed.diagnostics[0].subject.from, "wide-a");
  assert.equal(failed.diagnostics[0].subject.to, "wide-b");
  assert.equal(
    failed.diagnostics[0].supportedFixes.includes("migrate this workflow to schema_version 2"),
    true,
  );
});

test("workflow compiler rejects malformed graph input with structured diagnostics", () => {
  const malformed = {
    ...readableWorkflow,
    nodes: [{ id: "commit", lane: "delivery", col: 0, type: "frontend" }],
  };
  const result = compileWorkflow({ workflow: malformed });
  assert.equal(result.ok, false);
  assert.equal(result.diagnostics[0].code, "schema/required");
  assert.equal(result.diagnostics[0].subject.path, "/nodes/0");
  assert.equal(result.receipt.contract, "readable-v2");
  assert.equal(result.receipt.diagnostics[0].code, "schema/required");
});

test("architecture renderer writes free and grid layouts and rejects duplicate grid cells", () => {
  const directory = mkdtempSync(pathModule.join(tmpdir(), "paseo-archify-laneP70c-"));
  try {
    const freeOutput = pathModule.join(directory, "free.html");
    const freeResult = runArchify(
      ["render", "architecture", architectureExamplePath, freeOutput],
      directory,
    );
    assert.equal(freeResult.status, 0, freeResult.stderr);
    const freeHtml = readFileSync(freeOutput, "utf8");
    assert.match(freeHtml, /<svg viewBox="0 0 /);
    assert.match(freeHtml, /data-node-id="users"/);
    assert.match(freeHtml, /data-edge-from="users"/);
    assert.match(freeHtml, /AWS Region: us-west-2/);

    const gridFixture = {
      schema_version: 1,
      diagram_type: "architecture",
      meta: { title: "Grid fixture", visual_preset: "blueprint" },
      layout: { mode: "grid", cols: 2, gapX: 24, gapY: 32 },
      components: [
        { id: "browser", type: "external", label: "Browser", row: 0, col: 0 },
        { id: "api", type: "backend", label: "API", row: 0, col: 1 },
        { id: "store", type: "database", label: "Store", row: 1, col: 1 },
      ],
      connections: [
        { id: "browser-api", from: "browser", to: "api", label: "HTTPS" },
        {
          id: "api-store",
          from: "api",
          to: "store",
          label: "SQL",
          variant: "security",
          labelDy: 24,
        },
      ],
    };
    const gridInput = writeJson(directory, "grid.json", gridFixture);
    const gridOutput = pathModule.join(directory, "grid.html");
    const gridResult = runArchify(["render", "architecture", gridInput, gridOutput], directory);
    assert.equal(gridResult.status, 0, gridResult.stderr);
    const gridHtml = readFileSync(gridOutput, "utf8");
    assert.match(gridHtml, /<title>Grid fixture Diagram<\/title>/);
    assert.match(gridHtml, /data-node-id="browser"/);
    assert.match(gridHtml, /data-node-id="store"/);
    assert.match(gridHtml, /data-edge-from="api"/);

    const invalidInput = writeJson(directory, "invalid-grid.json", {
      ...gridFixture,
      components: [
        gridFixture.components[0],
        { ...gridFixture.components[1], row: 0, col: 0 },
        gridFixture.components[2],
      ],
    });
    const invalidResult = runArchify(
      ["render", "architecture", invalidInput, pathModule.join(directory, "invalid.html")],
      directory,
    );
    assert.notEqual(invalidResult.status, 0);
    assert.match(`${invalidResult.stderr}\n${invalidResult.stdout}`, /share grid cell row 0 col 0/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("architecture delta compares rendered snapshots and validates the review artifact", () => {
  const directory = mkdtempSync(pathModule.join(tmpdir(), "paseo-archify-delta-laneP70c-"));
  try {
    const base = readJson(baseArchitecturePath);
    const head = readJson(headArchitecturePath);
    const baseOutput = pathModule.join(directory, "base.html");
    const headOutput = pathModule.join(directory, "head.html");
    const baseResult = runArchify(
      ["render", "architecture", baseArchitecturePath, baseOutput],
      directory,
    );
    const headResult = runArchify(
      ["render", "architecture", headArchitecturePath, headOutput],
      directory,
    );
    assert.equal(baseResult.status, 0, baseResult.stderr);
    assert.equal(headResult.status, 0, headResult.stderr);

    const receipt = compareArchitecture(base, head, {
      baseVerified: false,
      headVerified: false,
      baseBytes: readFileSync(baseArchitecturePath).byteLength,
      headBytes: readFileSync(headArchitecturePath).byteLength,
    });
    assert.equal(receipt.ok, true);
    assert.equal(receipt.completeness, "complete");
    assert.equal(receipt.proofLevel, "authored");
    assert.equal(receipt.summary.components.added, 1);
    assert.equal(receipt.summary.components.changed >= 1, true);
    assert.equal(receipt.summary.presentationChanged, true);
    assert.equal(
      receipt.changes.components.some(
        (change) => change.id === "fraud" && change.status === "added",
      ),
      true,
    );
    assert.equal(
      receipt.changes.connections.some(
        (change) => change.id === "fraud-check" && change.status === "added",
      ),
      true,
    );

    const baseHtml = readFileSync(baseOutput, "utf8");
    const headHtml = readFileSync(headOutput, "utf8");
    const baseSvg = annotateArchitectureSideSvg(extractArchitectureSvg(baseHtml), receipt, "base");
    const headSvg = annotateArchitectureSideSvg(extractArchitectureSvg(headHtml), receipt, "head");
    const deltaSvg = buildDeltaSvg(
      extractArchitectureSvg(baseHtml),
      extractArchitectureSvg(headHtml),
      receipt,
    );
    const artifact = renderArchitectureDeltaHtml({
      receipt,
      baseSvg,
      deltaSvg,
      headSvg,
      baseHtml,
      headHtml,
      artifactCss: extractArtifactCss(headHtml),
    });
    const rows = architectureDeltaChangeRows(receipt);
    assert.equal(
      rows.length,
      receipt.changes.components.length +
        receipt.changes.connections.length +
        receipt.changes.boundaries.length,
    );
    assert.match(artifact, /data-view="delta"/);
    assert.match(artifact, /data-change-key="component:fraud"/);
    assert.match(artifact, /data-change-key="relationship:fraud-check"/);
    assert.deepEqual(validateArchitectureDeltaHtml(artifact, receipt), {
      ok: true,
      checksPassed: 10,
      checkCount: 10,
    });

    assert.throws(
      () =>
        compareArchitecture(
          { ...base, components: [{ ...base.components[0], id: "only-base" }] },
          head,
        ),
      (error) => {
        assert.equal(error.code, "delta/no-shared-component-id");
        assert.match(error.message, /share no component id/);
        return true;
      },
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
