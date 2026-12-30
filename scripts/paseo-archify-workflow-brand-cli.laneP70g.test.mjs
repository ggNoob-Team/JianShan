import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import pathModule from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import test from "node:test";
import {
  brandLabelFitWidth,
  brandMarkFor,
  brandMetadataFor,
  brandTopRailProblem,
  findBrandMark,
  isPrivateBrandAddress,
  listBrandMarks,
  prepareDiagramBrandMarks,
  renderBrandMark,
} from "../skills/paseo-archify/renderers/shared/brand-marks.mjs";
import {
  animateAttr,
  focusEdgeAttrs,
  focusNodeAttrs,
  focusNodeTitle,
  loadDiagram,
  svgAccessibleText,
  svgRootAttrs,
  validateGuidedViews,
  validateRelationshipIds,
} from "../skills/paseo-archify/renderers/shared/cli.mjs";
import { compileWorkflow } from "../skills/paseo-archify/renderers/workflow/workflow-compiler.mjs";

const repositoryRoot = pathModule.resolve(pathModule.dirname(fileURLToPath(import.meta.url)), "..");
const workflowExamplePath = pathModule.join(
  repositoryRoot,
  "skills/paseo-archify/examples/agent-tool-call.workflow.json",
);
const workflowRendererDir = pathModule.join(
  repositoryRoot,
  "skills/paseo-archify/renderers/workflow",
);

function cloneWorkflow() {
  return JSON.parse(readFileSync(workflowExamplePath, "utf8"));
}

test("workflow compiler renders nested lanes, branches, routes, and Chinese accessibility text", () => {
  const workflow = cloneWorkflow();
  const compiled = compileWorkflow({ workflow, qualityProfile: "showcase" });
  assert.equal(compiled.ok, true);
  assert.equal(compiled.receipt.contract, "readable-v2");
  assert.equal(compiled.receipt.nodes.length, workflow.nodes.length);
  assert.equal(compiled.receipt.edges.length, workflow.edges.length);
  assert.equal(compiled.receipt.nodes.filter((node) => node.lane === "policy").length, 3);
  assert.equal(
    compiled.receipt.edges.some((edge) => edge.id === "approval-denied"),
    true,
  );
  assert.equal(
    compiled.receipt.edges.some((edge) => edge.id === "external-reply" && edge.points.length > 3),
    true,
  );
  assert.equal(compiled.receipt.viewBox[0] >= 700, true);
  assert.equal(compiled.receipt.viewBox[1] >= 240, true);
  assert.equal(compiled.svg.includes('data-composition-frame-kind="group"'), true);
  assert.equal(compiled.svg.includes('data-animate="edge"'), true);

  const chinese = {
    ...workflow,
    meta: {
      ...workflow.meta,
      locale: "zh-CN",
      title: "代理工具调用流程",
      subtitle: "从请求到结果",
    },
  };
  const localized = compileWorkflow({ workflow: chinese, qualityProfile: "standard" });
  assert.equal(localized.ok, true);
  assert.equal(localized.svg.includes('lang="zh-CN"'), true);
  assert.equal(localized.svg.includes("代理工具调用流程"), true);
  assert.equal(localized.svg.includes("从请求到结果"), true);
});

test("workflow compiler returns precise failures for graph, semantics, and readable layout contracts", () => {
  const source = cloneWorkflow();

  const unknownLane = cloneWorkflow();
  unknownLane.nodes = unknownLane.nodes.map((node, index) =>
    index === 0 ? { ...node, lane: "missing-lane" } : node,
  );
  const unknownLaneResult = compileWorkflow({ workflow: unknownLane });
  assert.equal(unknownLaneResult.ok, false);
  assert.equal(
    unknownLaneResult.diagnostics.some((entry) => /unknown lane/i.test(entry.message)),
    true,
  );

  const invalidRoute = cloneWorkflow();
  invalidRoute.edges = [{ ...invalidRoute.edges[0], route: "diagonal" }];
  const invalidRouteResult = compileWorkflow({ workflow: invalidRoute });
  assert.equal(invalidRouteResult.ok, false);
  assert.equal(invalidRouteResult.diagnostics[0].code, "schema/enum");
  assert.equal(invalidRouteResult.diagnostics[0].subject.path, "/edges/0/route");

  const semanticFailure = {
    ...source,
    semanticChecks: {
      allowedRoots: ["user"],
      allowedTerminals: ["final"],
      requiredEdges: [{ from: "user", to: "final" }],
      requiredPaths: [{ from: "final", to: "user" }],
    },
  };
  const semanticResult = compileWorkflow({ workflow: semanticFailure });
  assert.equal(semanticResult.ok, false);
  assert.equal(
    semanticResult.diagnostics.some((entry) => entry.code === "workflow/required-edge"),
    true,
  );
  assert.equal(
    semanticResult.diagnostics.some((entry) => entry.code === "workflow/required-path"),
    true,
  );
  assert.equal(
    semanticResult.diagnostics.every((entry) => entry.code.startsWith("workflow/")),
    true,
  );

  const cramped = cloneWorkflow();
  cramped.meta = { ...cramped.meta, viewBox: [700, 240] };
  const crampedResult = compileWorkflow({ workflow: cramped, qualityProfile: "showcase" });
  assert.equal(crampedResult.ok, false);
  assert.equal(
    crampedResult.diagnostics.some((entry) => entry.code === "workflow/viewbox-capacity"),
    true,
  );
});

test("brand marks resolve built-ins and domains without network, render accessible marks, and reject unknown IDs", async () => {
  const airtable = findBrandMark("AIR TABLE");
  const aliyun = findBrandMark("aliyun");
  const domain = findBrandMark("https://console.alibabacloud.com/path");
  assert.equal(airtable.id, "airtable");
  assert.equal(aliyun.id, "alibaba-cloud");
  assert.equal(domain.id, "alibaba-cloud");
  assert.equal(findBrandMark("not-a-real-brand"), null);
  assert.equal(
    listBrandMarks("cloud").some((mark) => mark.id === "alibaba-cloud"),
    true,
  );
  assert.equal(listBrandMarks("airtable").length, 1);

  assert.equal(isPrivateBrandAddress("127.0.0.1"), true);
  assert.equal(isPrivateBrandAddress("192.0.2.1"), true);
  assert.equal(isPrivateBrandAddress("::1"), true);
  assert.equal(isPrivateBrandAddress("2001:db8::1"), true);
  assert.equal(isPrivateBrandAddress("not-an-ip"), true);
  assert.equal(isPrivateBrandAddress("8.8.8.8"), false);

  const node = { id: "provider", label: "Provider", brand: "airtable" };
  await prepareDiagramBrandMarks("workflow", { nodes: [node] });
  assert.equal(brandMarkFor(node).id, "airtable");
  assert.deepEqual(brandMetadataFor(node), {
    brand: "Airtable",
    brandId: "airtable",
    brandStatus: "preset",
    brandSource: "https://airtable.com/newsroom",
  });
  assert.equal(brandLabelFitWidth(node, 120), 72);
  assert.equal(brandTopRailProblem(node, 120, 7), null);
  assert.match(
    brandTopRailProblem({ ...node, label: "A very long provider label" }, 80, 7),
    /brand top rail leaves/,
  );
  assert.match(renderBrandMark(node, { x: 4, y: 8, size: 20 }), /data-brand-mark="airtable"/);
  assert.equal(renderBrandMark({ id: "plain" }, { x: 0, y: 0 }), "");

  await assert.rejects(
    () =>
      prepareDiagramBrandMarks("workflow", {
        nodes: [{ id: "unknown", brand: "not-a-real-brand" }],
      }),
    (error) => {
      assert.equal(error.archifyDiagnostics[0].code, "brand/unknown");
      assert.match(error.message, /not-a-real-brand/);
      return true;
    },
  );
});

test("CLI helpers load real fixtures and expose multilingual, focus, and validation contracts", () => {
  const directory = mkdtempSync(pathModule.join(tmpdir(), "paseo-archify-cli-laneP70g-"));
  try {
    const fixturePath = pathModule.join(directory, "workflow.json");
    writeFileSync(fixturePath, JSON.stringify(cloneWorkflow(), null, 2));
    const outputPath = pathModule.join(directory, "workflow.html");
    const loaded = loadDiagram({
      rendererDir: workflowRendererDir,
      diagramType: "workflow",
      defaultExample: "agent-tool-call.workflow.json",
      argv: [process.execPath, "fixture", fixturePath, outputPath],
    });
    assert.equal(loaded.diagram.meta.title, "Agent Tool Call Workflow");
    assert.equal(loaded.diagram.nodes.length, 12);
    assert.match(loaded.template, /Archify/);
    assert.equal(loaded.outPath.endsWith("workflow.html"), true);

    const previousQualityProfile = process.env.ARCHIFY_QUALITY_PROFILE;
    process.env.ARCHIFY_QUALITY_PROFILE = "showcase";
    try {
      assert.equal(
        svgRootAttrs({
          locale: "zh-CN",
          animation: "trace",
          visual_preset: "blueprint",
          quality_profile: "showcase",
        }),
        'role="img" lang="zh-CN" aria-labelledby="archify-diagram-title archify-diagram-description" data-animation="trace" data-preset="blueprint" data-quality-profile="showcase"',
      );
    } finally {
      if (previousQualityProfile === undefined) delete process.env.ARCHIFY_QUALITY_PROFILE;
      else process.env.ARCHIFY_QUALITY_PROFILE = previousQualityProfile;
    }
    assert.match(
      svgAccessibleText({ locale: "zh-CN", title: "流程", subtitle: "说明" }, "workflow"),
      /流程/,
    );
    assert.match(animateAttr({ animation: "trace" }, "node", 15), /--step:12/);
    assert.equal(animateAttr({ animation: "none" }, "node", 2), "");
    assert.match(
      focusNodeAttrs("planner", "计划器", { kind: "backend", tag: "safe" }, "zh-CN"),
      /data-node-id="planner"/,
    );
    assert.match(focusNodeTitle("计划器", { context: "运行时" }), /运行时/);
    assert.match(
      focusEdgeAttrs("planner", "router", "路由", "edge-key", "edge-id"),
      /data-edge-id="edge-id"/,
    );

    assert.throws(
      () =>
        validateRelationshipIds("workflow", {
          nodes: [],
          edges: [
            { id: "same", from: "a", to: "b" },
            { id: "same", from: "b", to: "c" },
          ],
        }),
      (error) => {
        assert.equal(error.archifyDiagnostics[0].code, "relationship/duplicate-id");
        assert.equal(error.archifyDiagnostics[0].subject.collection, "edges");
        return true;
      },
    );
    assert.throws(
      () =>
        validateGuidedViews("workflow", {
          nodes: [{ id: "known" }],
          meta: { views: [{ id: "view", focus: ["known", "known", "missing"] }] },
        }),
      (error) => {
        assert.equal(error.archifyDiagnostics[0].code, "guided-view/invalid");
        assert.equal(error.archifyDiagnostics.length, 2);
        assert.equal(error.archifyDiagnostics[1].subject.collection, "meta.views");
        assert.match(error.archifyDiagnostics[1].message, /\/meta\/views\/0\/focus\/2/);
        return true;
      },
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
