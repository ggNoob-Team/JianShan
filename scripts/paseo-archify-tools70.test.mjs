import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  SCENARIO_RECIPES,
  detectGuideLanguage,
  formatScenarioList,
  formatScenarioRecommendation,
  listScenarioRecipes,
  publicGuideData,
  recommendScenario,
  startPromptsFor,
} from "../skills/paseo-archify/recipes/scenarios.mjs";
import {
  migrateWorkflowDocument,
  serializeMigratedWorkflow,
} from "../skills/paseo-archify/migrations/workflow-v2.mjs";
import {
  createHorizontalRankMapper,
  createMappedWorkflowCandidate,
  intrinsicWorkflow,
  mapExplicitCoordinates,
  planningWorkflow,
} from "../skills/paseo-archify/renderers/workflow/workflow-migration-geometry.mjs";
import {
  boundaryBox,
  componentBox,
  connectionPath,
} from "../skills/paseo-archify/renderers/shared/layout-report.mjs";
import {
  escapeHtml,
  formatMessage,
  localizeTemplate,
  resolveLocale,
  translateCount,
  translateMessage,
  viewerCatalog,
} from "../skills/paseo-archify/renderers/shared/i18n.mjs";
import {
  availableNodeTextWidth,
  fittedNodeFontSize,
  minimumNodeTextWidth,
} from "../skills/paseo-archify/renderers/shared/text-fit.mjs";
import {
  anchor,
  defaultFromSide,
  defaultToSide,
  labelPoint,
  normalizeRoutePoints,
  polylinePath,
  rectsOverlap,
  roundedPath,
  routeHonorsEndpointSides,
  routePointsValue,
  segmentIntersectsRect,
  segmentRectClearance,
  segmentRectIntersectionLength,
  variantAccent,
} from "../skills/paseo-archify/renderers/shared/geometry.mjs";
import { isMainModule } from "./is-main-module.mjs";
import {
  computeNextReleaseVersion,
  formatReleaseVersion,
  normalizeReleaseTag,
  parseReleaseVersion,
} from "./release-version-utils.mjs";
import { validateDesktopManifests } from "./validate-desktop-manifests.mjs";

const workflow = {
  schema_version: 2,
  diagram_type: "workflow",
  meta: { title: "Migration fixture" },
  lanes: [{ id: "main", label: "Main" }],
  nodes: [
    { id: "request", lane: "main", col: 0, type: "frontend", label: "Request" },
    { id: "result", lane: "main", col: 1, type: "backend", label: "Result" },
  ],
  edges: [{ id: "complete", from: "request", to: "result", label: "complete" }],
};

test("serializes layout reports with rounded coordinates and optional fields", () => {
  assert.deepEqual(
    componentBox({
      id: "node",
      type: "backend",
      label: "Node",
      x: 10.6,
      y: 20.4,
      width: 120,
      height: 48,
      row: 1,
      col: 2,
      pos: [10.6, 20.4],
    }),
    {
      id: "node",
      type: "backend",
      label: "Node",
      x: 11,
      y: 20,
      width: 120,
      height: 48,
      row: 1,
      col: 2,
      pos: [11, 20],
    },
  );
  assert.deepEqual(
    boundaryBox({
      kind: "trust",
      label: "Private",
      x: 1.6,
      y: 2.4,
      width: 300.5,
      height: 100.5,
      wraps: true,
    }),
    {
      kind: "trust",
      label: "Private",
      x: 2,
      y: 2,
      width: 301,
      height: 101,
      wraps: true,
    },
  );
  assert.deepEqual(
    connectionPath(
      { from: "a", to: "b", label: undefined, variant: undefined, route: undefined },
      {
        points: [
          [1.4, 2.6],
          [30.5, 40.4],
        ],
      },
      [15.2, 21.8],
    ),
    {
      from: "a",
      to: "b",
      label: null,
      variant: "default",
      route: "auto",
      points: [
        [1, 3],
        [31, 40],
      ],
      labelAt: [15, 22],
    },
  );
});

test("scenario recipes choose localized recommendations and preserve prompt contracts", () => {
  assert.equal(detectGuideLanguage("show the API"), "en");
  assert.equal(detectGuideLanguage("展示数据血缘"), "zh");

  const exact = recommendScenario("data-lineage");
  assert.equal(exact.recommendation.id, "data-lineage");
  assert.equal(exact.confidence, "high");
  assert.deepEqual(exact.matchedSignals, ["data-lineage"]);
  assert.match(formatScenarioRecommendation(exact), /^Recommendation: Data lineage  \[dataflow\]/);

  const chinese = recommendScenario("数据血缘和数仓", { lang: "zh" });
  assert.equal(chinese.lang, "zh");
  assert.equal(chinese.recommendation.title, "数据血缘");
  assert.match(formatScenarioRecommendation(chinese), /^推荐: 数据血缘  \[dataflow\]/);

  const fallback = recommendScenario("");
  assert.equal(fallback.confidence, "low");
  assert.equal(fallback.recommendation.id, SCENARIO_RECIPES[0].id);
  const recipesEn = listScenarioRecipes("en");
  const recipesZh = listScenarioRecipes("zh");
  assert.equal(recipesEn.length, SCENARIO_RECIPES.length);
  assert.equal(recipesZh.length, recipesEn.length);
  assert.equal(recipesZh[0].title, "系统总览");

  const formattedEn = formatScenarioList("en");
  const formattedZh = formatScenarioList("zh");
  assert.equal(formattedEn.includes(`Archify scenario recipes (${recipesEn.length})`), true);
  assert.equal(formattedZh.includes(`Archify 场景配方（${recipesZh.length}）`), true);
  const listedEn = formattedEn.split("\n").filter((line) => line.includes("  ["));
  const listedZh = formattedZh.split("\n").filter((line) => line.includes("  ["));
  assert.deepEqual(
    listedEn,
    recipesEn.map((recipe) => `${recipe.id}  [${recipe.type}]  ${recipe.title}`),
  );
  assert.deepEqual(
    listedZh,
    recipesZh.map((recipe) => `${recipe.id}  [${recipe.type}]  ${recipe.title}`),
  );

  const architecturePrompts = startPromptsFor(
    SCENARIO_RECIPES.find((recipe) => recipe.id === "system-overview"),
    "en",
  );
  assert.match(architecturePrompts.repositoryPrompt, /^Analyze this repository/);
  const workflowPrompts = startPromptsFor(
    SCENARIO_RECIPES.find((recipe) => recipe.id === "agent-tool-call"),
    "zh",
  );
  assert.match(workflowPrompts.repositoryPrompt, /^先检查这个仓库/);
  assert.throws(
    () => startPromptsFor(SCENARIO_RECIPES.find((recipe) => recipe.id === "data-lineage")),
    /Scenario recipe "data-lineage" does not define a en start prompt/,
  );

  const guide = publicGuideData();
  assert.equal(guide.length, SCENARIO_RECIPES.length);
  assert.equal(guide[0].signals[0][0], "system overview");
});

test("workflow migration geometry maps authored pins without mutating the source", () => {
  const source = {
    schema_version: 1,
    diagram_type: "workflow",
    meta: { title: "Legacy" },
    lanes: [{ id: "main", label: "Main" }],
    nodes: [
      { id: "a", lane: "main", col: 0, type: "frontend", label: "A" },
      { id: "b", lane: "main", col: 1, type: "backend", label: "B" },
    ],
    edges: [
      {
        id: "ab",
        from: "a",
        to: "b",
        via: [
          [100, 20],
          [200, 30],
        ],
        labelAt: [150, 25],
        channelX: 180,
        route: "via",
      },
    ],
    mainPath: ["a", "b"],
  };
  const intrinsic = intrinsicWorkflow({ ...source, meta: { ...source.meta, viewBox: [900, 300] } });
  assert.equal(intrinsic.schema_version, 2);
  assert.equal(intrinsic.meta.viewBox, undefined);

  const planned = planningWorkflow(source);
  assert.equal(planned.schema_version, 2);
  assert.deepEqual(planned.edges, []);
  assert.equal(planned.mainPath, undefined);

  const mapX = createHorizontalRankMapper([0, 100, 200], [0, 120, 240]);
  assert.equal(mapX(-20), -24);
  assert.equal(mapX(50), 60);
  assert.equal(mapX(220), 264);
  assert.throws(() => createHorizontalRankMapper([0], [0]), /matching finite column arrays/);
  assert.throws(() => createHorizontalRankMapper([0, 0], [0, 1]), /strictly increasing columns/);
  assert.throws(() => mapX(Number.NaN), /finite x coordinate/);

  const mutable = JSON.parse(JSON.stringify(source));
  const changed = mapExplicitCoordinates(mutable, mapX);
  assert.deepEqual(
    changed.map(({ path: changedPath }) => changedPath),
    ["/edges/0/via/0/0", "/edges/0/via/1/0", "/edges/0/labelAt/0", "/edges/0/channelX"],
  );
  assert.deepEqual(source.edges[0].via[0], [100, 20]);
  assert.equal(mutable.edges[0].via[0][0], 120);

  const candidate = createMappedWorkflowCandidate(source, [0, 100], [0, 120]);
  assert.equal(candidate.document.schema_version, 2);
  assert.notEqual(candidate.document, source);
  assert.equal(candidate.changedCoordinates.length, 4);
});

test("workflow migration returns actionable outcomes for invalid, current, and unsupported documents", () => {
  const current = migrateWorkflowDocument(workflow);
  assert.equal(current.ok, true);
  assert.equal(current.fromSchemaVersion, 2);
  assert.deepEqual(current.document, workflow);
  assert.deepEqual(current.oldRequiredViewBox, current.newRequiredViewBox);

  const malformed = migrateWorkflowDocument({ ...workflow, meta: {} });
  assert.equal(malformed.ok, false);
  assert.equal(malformed.preExistingDiagnostics[0].code, "schema/required");

  const unsupported = migrateWorkflowDocument({ ...workflow, schema_version: 3 });
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.migrationDiagnostics.length, 0);
  assert.equal(unsupported.preExistingDiagnostics[0].subject.path, "/schema_version");

  const primitive = migrateWorkflowDocument(null);
  assert.equal(primitive.migrationDiagnostics[0].code, "migration/source-document");
  assert.equal(
    serializeMigratedWorkflow({ schema_version: 2, diagram_type: "workflow" }),
    '{\n  "schema_version": 2,\n  "diagram_type": "workflow"\n}\n',
  );
});

test("shared i18n and text fitting stay deterministic across locales and edge cases", () => {
  assert.equal(resolveLocale("fr"), "en");
  assert.equal(resolveLocale("zh-CN"), "zh-CN");
  assert.equal(
    escapeHtml(`<a title="x">'&</a>`),
    "&lt;a title=&quot;x&quot;&gt;&#39;&amp;&lt;/a&gt;",
  );
  assert.equal(formatMessage("Hello {name}, {missing}", { name: "Ada" }), "Hello Ada, {missing}");
  assert.equal(translateMessage("zh-CN", "page.title", { title: "系统" }), "系统");
  assert.equal(translateCount("en", "viewer.guided.chapter.stop", 1), "1 stop");
  assert.equal(translateCount("zh-CN", "viewer.guided.chapter.stop", 2), "2 个停靠点");
  assert.throws(() => translateMessage("en", "missing.key"), /Missing Archify i18n message/);
  assert.equal(
    localizeTemplate("<span>{{i18n:viewer.common.close}}</span>", "en"),
    "<span>Close</span>",
  );
  assert.ok(Object.hasOwn(viewerCatalog("en"), "viewer.common.close"));

  assert.equal(availableNodeTextWidth(100), 92);
  assert.equal(minimumNodeTextWidth("AB", 7), 8.4);
  assert.equal(fittedNodeFontSize("short", 100, 9, 6), 9);
  assert.equal(fittedNodeFontSize("a very long node label", 40, 9, 6), 6);
});

test("geometry helpers preserve route semantics and report measurable collisions", () => {
  const rect = { x: 10, y: 10, width: 20, height: 20 };
  assert.equal(rectsOverlap(rect, { x: 25, y: 15, width: 10, height: 10 }), true);
  assert.equal(rectsOverlap(rect, { x: 30, y: 10, width: 10, height: 10 }), false);
  assert.equal(rectsOverlap({ ...rect, x: Number.NaN }, rect), false);
  assert.equal(segmentIntersectsRect({ start: [0, 20], end: [40, 20] }, rect), true);
  assert.equal(segmentIntersectsRect({ start: [0, 0], end: [5, 5] }, rect), false);
  assert.equal(segmentRectClearance({ start: [0, 0], end: [0, 30] }, rect), 10);
  assert.equal(segmentRectClearance(null, rect), null);
  assert.equal(segmentRectIntersectionLength({ start: [0, 20], end: [40, 20] }, rect), 20);
  assert.equal(segmentRectIntersectionLength({ start: [0, 0], end: [0, 0] }, rect), 0);

  assert.deepEqual(
    normalizeRoutePoints([
      [0, 0],
      [0, 0],
      [10, 0],
      [10, 0],
      [10, 10],
    ]),
    [
      [0, 0],
      [10, 0],
      [10, 10],
    ],
  );
  const box = { x: 10, y: 20, width: 30, height: 40, cx: 25, cy: 40 };
  assert.deepEqual(anchor(box, "right"), [40, 40]);
  assert.deepEqual(anchor(box, "bottom"), [25, 60]);
  assert.equal(defaultFromSide({ cx: 20, cy: 20 }, { cx: 10, cy: 20 }), "left");
  assert.equal(defaultToSide({ cx: 20, cy: 20 }, { cx: 20, cy: 30 }), "top");
  assert.equal(
    routeHonorsEndpointSides(
      [
        [40, 30],
        [50, 30],
        [80, 30],
      ],
      "right",
      "left",
    ),
    true,
  );
  assert.equal(
    polylinePath([
      [0, 0],
      [10, 5],
    ]),
    "M 0 0 L 10 5",
  );
  assert.equal(
    routePointsValue([
      [0, 0],
      [Number.NaN, 4],
      [10, 5],
    ]),
    "0,0;10,5",
  );
  assert.match(
    roundedPath(
      [
        [0, 0],
        [10, 0],
        [10, 10],
      ],
      3,
    ),
    /Q 10 0/,
  );
  assert.deepEqual(
    labelPoint({ labelDx: 2, labelDy: 3 }, [
      [0, 0],
      [10, 10],
    ]),
    [7, -7],
  );
  assert.equal(variantAccent("security"), "t-security");
  assert.equal(variantAccent("dashed", { dashed: "custom" }), "custom");
});

test("pure root scripts validate release metadata and desktop manifests", () => {
  assert.equal(isMainModule("file:///tmp/tool.mjs", "/tmp/tool.mjs"), true);
  assert.equal(isMainModule("file:///tmp/tool.mjs", "/tmp/other.mjs"), false);
  assert.equal(isMainModule("file:///tmp/tool.mjs", undefined), false);
  assert.deepEqual(parseReleaseVersion(" 1.2.3-beta.4 ").betaNumber, 4);
  assert.equal(formatReleaseVersion({ major: 1, minor: 2, patch: 3 }), "1.2.3");
  assert.equal(normalizeReleaseTag("refs/tags/desktop-macos-v1.2.3"), "v1.2.3");
  assert.equal(computeNextReleaseVersion("1.2.3", "patch"), "1.2.4");
  assert.throws(() => parseReleaseVersion("1.2"), /Unsupported release version/);

  const dir = mkdtempSync(path.join(tmpdir(), "paseo-tools70-"));
  try {
    const manifest = path.join(dir, "latest-mac.yml");
    writeFileSync(
      manifest,
      [
        "version: 1.2.3",
        "releaseDate: '2026-12-28T00:00:00.000Z'",
        "rolloutHours: 24",
        "minimumSystemVersion: 22.0.0",
        "files: []",
        "",
      ].join("\n"),
    );
    assert.doesNotThrow(() =>
      validateDesktopManifests(
        {
          releaseDate: "2026-12-28T00:00:00.000Z",
          rolloutHours: 24,
        },
        [manifest],
      ),
    );
    assert.throws(
      () => validateDesktopManifests({ rolloutHours: -1 }, [manifest]),
      /non-negative rolloutHours/,
    );
    assert.throws(
      () =>
        validateDesktopManifests(
          {
            releaseDate: "2026-12-29T00:00:00.000Z",
            rolloutHours: 24,
          },
          [manifest],
        ),
      /releaseDate/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
