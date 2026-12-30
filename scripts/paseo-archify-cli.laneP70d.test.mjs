import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import pathModule from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import { startPreview } from "../skills/paseo-archify/bin/preview.mjs";

const repositoryRoot = pathModule.resolve(pathModule.dirname(fileURLToPath(import.meta.url)), "..");
const archifyPath = pathModule.join(repositoryRoot, "skills/paseo-archify/bin/archify.mjs");
const examplesRoot = pathModule.join(repositoryRoot, "skills/paseo-archify/examples");
const fixtures = {
  workflow: pathModule.join(examplesRoot, "release-delivery.workflow.json"),
  sequence: pathModule.join(examplesRoot, "cache-miss-request.sequence.json"),
  lifecycle: pathModule.join(examplesRoot, "agent-run.lifecycle.json"),
  dataflow: pathModule.join(examplesRoot, "product-analytics.dataflow.json"),
  architecture: pathModule.join(examplesRoot, "web-app.architecture.json"),
};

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

async function waitForPreviewVerification(preview) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const state = preview.state();
    if (state.status === "verified") return state;
    if (state.status === "needs-fix") {
      throw new Error(`Preview failed: ${state.failure?.message || "unknown preview failure"}`);
    }
    await sleep(25);
  }
  throw new Error(`Preview did not verify after ${preview.state().generation} generation(s)`);
}

test("offline CLI renders every diagram family and check accepts each artifact", () => {
  const directory = mkdtempSync(pathModule.join(tmpdir(), "paseo-archify-cli-laneP70d-"));
  try {
    for (const [type, input] of Object.entries(fixtures).filter(
      ([name]) => name !== "architecture",
    )) {
      const output = pathModule.join(directory, `${type}.html`);
      const render = runArchify(["render", type, input, output], directory);
      assert.equal(render.status, 0, `${type} render failed: ${render.stderr}`);
      const html = readFileSync(output, "utf8");
      assert.equal((html.match(/<svg\b/g) || []).length, 1);
      const fixtureTitle = JSON.parse(readFileSync(input, "utf8")).meta.title;
      const renderedTitle = html.match(
        /<title id="archify-diagram-title">([\s\S]*?)<\/title>/,
      )?.[1];
      assert.equal(renderedTitle, fixtureTitle);

      const check = runArchify(["check", output], directory);
      assert.equal(check.status, 0, `${type} check failed: ${check.stderr}`);
      const checkReceipt = JSON.parse(check.stdout);
      assert.equal(checkReceipt.ok, true);
      assert.equal(
        checkReceipt.checks.every((entry) => entry.ok),
        true,
      );
      assert.equal(
        checkReceipt.checks.some((entry) => entry.name === "single_svg"),
        true,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("CLI validation reports checks and layout receipts for real offline fixtures", () => {
  const directory = mkdtempSync(pathModule.join(tmpdir(), "paseo-archify-validate-laneP70d-"));
  try {
    for (const type of ["workflow", "sequence", "lifecycle", "dataflow"]) {
      const validation = runArchify(["validate", type, fixtures[type], "--json"], directory);
      assert.equal(validation.status, 0, `${type} validation failed: ${validation.stderr}`);
      const report = JSON.parse(validation.stdout);
      assert.deepEqual(
        { ok: report.ok, command: report.command, type: report.type },
        { ok: true, command: "validate", type },
      );
      assert.equal(
        report.checks.some((entry) => entry.name === "single_svg" && entry.ok),
        true,
      );
      assert.equal(report.composition.status, "pass");
    }

    const workflowLayout = runArchify(
      ["validate", "workflow", fixtures.workflow, "--layout-json"],
      directory,
    );
    assert.equal(workflowLayout.status, 0, workflowLayout.stderr);
    const workflowReceipt = JSON.parse(workflowLayout.stdout);
    assert.equal(workflowReceipt.contract, "fixed-v1");
    assert.equal(workflowReceipt.nodes.length >= 2, true);
    assert.equal(workflowReceipt.edges.length >= 1, true);
    assert.equal(Array.isArray(workflowReceipt.requiredViewBox), true);

    const architectureLayout = runArchify(
      ["validate", "architecture", fixtures.architecture, "--layout-json"],
      directory,
    );
    assert.equal(architectureLayout.status, 0, architectureLayout.stderr);
    const architectureReceipt = JSON.parse(architectureLayout.stdout);
    assert.deepEqual(
      {
        ok: architectureReceipt.ok,
        diagram_type: architectureReceipt.diagram_type,
        layout: architectureReceipt.layout.mode,
      },
      { ok: true, diagram_type: "architecture", layout: "free" },
    );
    assert.equal(architectureReceipt.components.length, 10);
    assert.equal(architectureReceipt.connections.length, 9);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("preview serves its status shell and verified artifact, then stops cleanly", async () => {
  const directory = mkdtempSync(pathModule.join(tmpdir(), "paseo-archify-preview-laneP70d-"));
  let preview;
  try {
    const output = pathModule.join(directory, "preview.html");
    preview = await startPreview({
      type: "workflow",
      input: fixtures.workflow,
      output,
      cwd: directory,
      open: false,
      watch: false,
      debounceMs: 0,
      pollMs: 500,
      stopGraceMs: 100,
      stopKillMs: 100,
    });
    const verified = await waitForPreviewVerification(preview);
    assert.equal(verified.status, "verified");
    assert.equal(verified.generation, 1);

    const shell = await fetch(preview.url).then(async (response) => {
      assert.equal(response.status, 200);
      return response.text();
    });
    assert.match(shell, /Archify Live Preview/);
    assert.match(shell, /id="artifact"/);

    const state = await fetch(`${preview.url}state`).then(async (response) => {
      assert.equal(response.status, 200);
      return response.json();
    });
    assert.deepEqual(
      { status: state.status, generation: state.generation, failure: state.failure },
      { status: "verified", generation: 1, failure: null },
    );

    const artifact = await fetch(`${preview.url}artifact.html`).then(async (response) => {
      assert.equal(response.status, 200);
      return response.text();
    });
    assert.equal((artifact.match(/<svg\b/g) || []).length, 1);
    const previewTitle = JSON.parse(readFileSync(fixtures.workflow, "utf8")).meta.title;
    const previewArtifactTitle = artifact.match(
      /<title id="archify-diagram-title">([\s\S]*?)<\/title>/,
    )?.[1];
    assert.equal(previewArtifactTitle, previewTitle);
  } finally {
    if (preview) await preview.stop({ force: true });
    rmSync(directory, { recursive: true, force: true });
  }
});

test("CLI errors preserve actionable validation and command contracts", () => {
  const directory = mkdtempSync(pathModule.join(tmpdir(), "paseo-archify-errors-laneP70d-"));
  try {
    const malformed = writeJson(directory, "malformed.workflow.json", {
      schema_version: 2,
      diagram_type: "workflow",
      meta: { title: "Malformed" },
      lanes: [{ id: "main", label: "Main" }],
      nodes: [{ id: "start", lane: "main", col: 0, type: "frontend" }],
      edges: [],
    });
    const validation = runArchify(["validate", "workflow", malformed, "--json"], directory);
    assert.notEqual(validation.status, 0);
    const failure = JSON.parse(validation.stdout);
    assert.deepEqual(
      {
        ok: failure.ok,
        command: failure.command,
        stage: failure.stage,
        diagnostic: failure.diagnostics[0].code,
      },
      { ok: false, command: "validate", stage: "render", diagnostic: "schema/required" },
    );

    const unsupportedLayout = runArchify(
      ["validate", "sequence", fixtures.sequence, "--layout-json"],
      directory,
    );
    assert.notEqual(unsupportedLayout.status, 0);
    assert.match(
      unsupportedLayout.stderr,
      /--layout-json is currently supported for architecture and workflow diagrams only/,
    );

    const missingCheck = runArchify(
      ["check", pathModule.join(directory, "missing.html")],
      directory,
    );
    assert.notEqual(missingCheck.status, 0);
    const missingReceipt = JSON.parse(missingCheck.stderr);
    assert.equal(missingReceipt.ok, false);
    assert.equal(missingReceipt.checks[0].name, "file_readable");
    assert.equal(missingReceipt.checks[0].ok, false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
