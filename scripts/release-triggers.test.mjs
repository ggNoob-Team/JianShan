// Parse GitHub Actions and EAS workflows without npm ci. All fork builds and releases are manual.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { nightlyReleaseTag } from "./nightly-release.mjs";

const repoRoot = new URL("../", import.meta.url);
const WORKFLOW_DIRECTORIES = [".github/workflows", "packages/app/.eas/workflows"];

function loadWorkflows() {
  const paths = WORKFLOW_DIRECTORIES.flatMap((directory) =>
    readdirSync(new URL(directory, repoRoot))
      .filter((name) => /\.ya?ml$/.test(name))
      .map((name) => `${directory}/${name}`),
  );
  const parsed = JSON.parse(
    execFileSync(
      "ruby",
      [
        "-ryaml",
        "-rjson",
        "-e",
        "puts JSON.generate(ARGV.to_h { |path| [path, YAML.safe_load_file(path, aliases: true)] })",
        ...paths,
      ],
      { cwd: repoRoot, encoding: "utf8" },
    ),
  );
  return new Map(Object.entries(parsed));
}

const workflows = loadWorkflows();

function triggersOf(workflow) {
  // Psych reads the bare `on` key as the boolean true.
  const triggers = workflow.on ?? workflow.true;
  if (typeof triggers === "string") {
    return { [triggers]: null };
  }
  if (Array.isArray(triggers)) {
    return Object.fromEntries(triggers.map((name) => [name, null]));
  }
  return triggers;
}

// Evaluates a workflow job's `if:` expression. Missing context reads as undefined,
// like GitHub's null, and upstream job results read from `needs`.
function evaluateJobIf(expression, context) {
  const source = expression
    .trim()
    .replace(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/, "$1")
    .replace(/\bneeds\.([\w-]+)/g, 'needs["$1"]')
    .replace(/\bafter\.([\w-]+)/g, 'after["$1"]')
    .replace(/([\w\]])\.(?=[A-Za-z_])/g, "$1?.");
  return runInNewContext(source, {
    always: () => true,
    cancelled: () => false,
    startsWith: (value, prefix) => String(value ?? "").startsWith(prefix),
    contains: (value, search) => String(value ?? "").includes(search),
    format: (template, ...args) =>
      String(template).replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)] ?? "")),
    needs: {},
    after: {},
    vars: {},
    inputs: {},
    ...context,
  });
}

function runningJobs(path, context) {
  const workflow = workflows.get(path);
  return Object.entries(workflow.jobs)
    .filter(([, job]) => job.if === undefined || evaluateJobIf(String(job.if), context))
    .map(([name]) => name);
}

const NIGHTLY_VERSION = "0.21.8-nightly.20261218.1";
const NIGHTLY_TAG = nightlyReleaseTag(NIGHTLY_VERSION);

test("GitHub Actions and EAS never run on push, tag, release or schedule", () => {
  for (const [path, workflow] of workflows) {
    assert.deepEqual(Object.keys(triggersOf(workflow)), ["workflow_dispatch"], path);
  }
  assert.equal(workflows.has(".github/workflows/nightly.yml"), false);
  assert.equal(workflows.has(".github/workflows/npm-release.yml"), false);
});

test("fork package and desktop workflows default to building artifacts without publishing", () => {
  for (const file of ["desktop-release.yml", "docker.yml", "publish-daemon-npm.yml"]) {
    const inputs = triggersOf(workflows.get(`.github/workflows/${file}`)).workflow_dispatch.inputs;
    assert.equal(inputs.publish.default, "false", file);
  }
});

test("manual mobile builds do not submit to stores or replace screenshots by default", () => {
  const path = "packages/app/.eas/workflows/release-mobile.yml";
  const defaults = triggersOf(workflows.get(path)).workflow_dispatch.inputs;
  assert.equal(defaults.publish.default, false);
  assert.equal(defaults.upload_screenshots.default, false);
  assert.deepEqual(runningJobs(path, {}), ["build_ios", "build_android"]);
  assert.deepEqual(runningJobs(path, { inputs: { publish: true } }), [
    "build_ios",
    "build_android",
    "distribute_ios",
    "submit_android",
    "submit_ios_for_review",
  ]);
  assert.ok(
    runningJobs(path, { inputs: { publish: true, upload_screenshots: true } }).includes(
      "upload_android_screenshots",
    ),
  );
});

test("nightly-ios.yml is workflow_dispatch-only and distributes to the Paseo Beta TestFlight group", () => {
  const path = "packages/app/.eas/workflows/nightly-ios.yml";
  const workflow = workflows.get(path);
  assert.deepEqual(Object.keys(triggersOf(workflow)), ["workflow_dispatch"]);
  assert.deepEqual(workflow.jobs.distribute_ios.params.external_groups, ["Paseo Beta"]);
  assert.equal(workflow.jobs.distribute_ios.params.wait_processing_timeout_seconds, 3600);
  // Fresh build path runs build_ios -> distribute_ios -> verify_beta_state (skipping distribute_existing_ios).
  const freshCheck = { status: "ready", target_build_number: "2026121801" };
  assert.deepEqual(
    runningJobs(path, {
      inputs: { check_only: false },
      needs: { check_review: { outputs: freshCheck } },
      after: {
        check_review: { status: "success", outputs: freshCheck },
        build_ios: { status: "success", outputs: { app_build_version: "2026121801" } },
        distribute_ios: { status: "success", outputs: {} },
        distribute_existing_ios: { status: "skipped", outputs: {} },
      },
    }),
    ["check_review", "build_ios", "distribute_ios", "verify_beta_state"],
  );

  // Idempotent retry when build already exists on ASC skips build_ios/distribute_ios and runs distribute_existing_ios -> verify_beta_state.
  const resumeCheck = {
    status: "ready_to_distribute",
    target_build_number: "2026121801",
  };
  assert.deepEqual(
    runningJobs(path, {
      inputs: { check_only: false },
      needs: { check_review: { outputs: resumeCheck } },
      after: {
        check_review: { status: "success", outputs: resumeCheck },
        build_ios: { status: "skipped", outputs: {} },
        distribute_ios: { status: "skipped", outputs: {} },
        distribute_existing_ios: { status: "success", outputs: {} },
      },
    }),
    ["check_review", "distribute_existing_ios", "verify_beta_state"],
  );

  // Failed distribution never runs verify_beta_state.
  assert.deepEqual(
    runningJobs(path, {
      inputs: { check_only: false },
      needs: { check_review: { outputs: resumeCheck } },
      after: {
        check_review: { status: "success", outputs: resumeCheck },
        build_ios: { status: "skipped", outputs: {} },
        distribute_ios: { status: "skipped", outputs: {} },
        distribute_existing_ios: { status: "failure", outputs: {} },
      },
    }),
    ["check_review", "distribute_existing_ios"],
  );

  // check_only runs only check_review even if check_review reports ready_to_distribute.
  assert.deepEqual(
    runningJobs(path, {
      inputs: { check_only: true },
      needs: { check_review: { outputs: resumeCheck } },
      after: {
        check_review: { status: "success", outputs: resumeCheck },
        build_ios: { status: "skipped", outputs: {} },
        distribute_ios: { status: "skipped", outputs: {} },
        distribute_existing_ios: { status: "skipped", outputs: {} },
      },
    }),
    ["check_review"],
  );
});

test("a Nightly Android APK dispatch skips ensure-release and builds only the APK artifact", () => {
  const path = ".github/workflows/android-apk-release.yml";
  const inputs = {
    tag: NIGHTLY_TAG,
    checkout_ref: "0123456789abcdef0123456789abcdef01234567",
    nightly_version: NIGHTLY_VERSION,
  };
  const github = {
    event_name: "workflow_dispatch",
    ref: "refs/heads/main",
    ref_name: "main",
    event: { inputs },
  };
  const needs = { "ensure-release": { result: "skipped" } };
  assert.deepEqual(runningJobs(path, { github, inputs, needs }), ["publish-android-apk"]);

  // A manual stable release still runs both jobs.
  const stableGithub = {
    event_name: "workflow_dispatch",
    ref: "refs/tags/v0.21.4",
    ref_name: "v0.21.4",
    event: { inputs: { tag: "v0.21.4" } },
  };
  assert.deepEqual(
    runningJobs(path, {
      github: stableGithub,
      needs: { "ensure-release": { result: "success" } },
    }),
    ["ensure-release", "publish-android-apk"],
  );
});

test("a Nightly desktop dispatch builds every platform without creating or finalizing a release", () => {
  const path = ".github/workflows/desktop-release.yml";
  const inputs = {
    tag: NIGHTLY_TAG,
    checkout_ref: "0123456789abcdef0123456789abcdef01234567",
    publish: "false",
    platform: "all",
    rollout_hours: "18",
    nightly_version: NIGHTLY_VERSION,
  };
  const github = {
    event_name: "workflow_dispatch",
    ref: "refs/heads/main",
    ref_name: "main",
    event: { inputs },
  };
  const needs = { "create-release": { result: "skipped" } };
  assert.deepEqual(runningJobs(path, { github, inputs, needs }), [
    "publish-macos",
    "publish-windows",
  ]);
  // Dispatching with publish=true still never creates or finalizes a GitHub release for a Nightly.
  const publishInputs = { ...inputs, publish: "true" };
  const publishGithub = { ...github, event: { inputs: publishInputs } };
  assert.deepEqual(
    runningJobs(path, { github: publishGithub, inputs: publishInputs, needs }).filter(
      (job) => job === "create-release" || job === "finalize-rollout",
    ),
    [],
  );
});

test("only an explicit manual desktop publication creates and finalizes a release", () => {
  const path = ".github/workflows/desktop-release.yml";
  for (const publish of ["false", "true"]) {
    const inputs = { tag: "v0.21.4", platform: "all", publish };
    const github = { event_name: "workflow_dispatch", event: { inputs } };
    const needs = { "create-release": { result: publish === "true" ? "success" : "skipped" } };
    const jobs = runningJobs(path, { github, inputs, needs });
    const builds = ["publish-macos", "publish-windows"];
    assert.deepEqual(
      jobs,
      publish === "true" ? ["create-release", ...builds, "finalize-rollout"] : builds,
    );
  }
});
