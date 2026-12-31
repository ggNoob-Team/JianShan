import {
  github,
  assertReleaseVersion,
  ReleaseVersionError,
  selectRelease,
  canPublishApkDraft,
} from "./release-console/github.mjs";
import { call, localServer, sendProgress } from "./release-console/transport.mjs";
import { installDependencies, buildStage } from "./release-console/build.mjs";
import { InputError } from "./release-console/plan.mjs";
import { installGlobal } from "./release-console/npm-install.mjs";
import { readPackages, publishMissing, verifyPackages } from "./publish-github-daemon-packages.mjs";
import { agentRequest } from "./release-console/requests.mjs";
import { compareBuildSources } from "./release-console/git.mjs";
import { approve, coordinator, retryReview } from "./release-console/coordinator.mjs";
import { harmonySigning, SigningFieldError } from "./release-console/harmony-signing.mjs";
import { hapStorage } from "./release-console/hap-storage.mjs";
import { harmonyAccount } from "./release-console/harmony-account.mjs";
import { agc, invitationWindow, reviewResult } from "./release-console/agc.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { relative as relativePath } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";

import {
  plan,
  checkRun,
  verifyAssets,
  targets,
  origin,
  supportsDispatch,
} from "./release-console/plan.mjs";
import {
  createHash,
  randomUUID,
  randomBytes,
  generateKeyPairSync,
  verify,
  constants,
} from "node:crypto";
import { store } from "./release-console/store.mjs";
import { application, initialize } from "./release-console/server.mjs";
import { PUBLISH_WORKSPACES } from "./publish-release-packages.mjs";

const repoRoot = new URL("../", import.meta.url);
const ciWorkflowPath = new URL(".github/workflows/ci.yml", repoRoot);
const dockerWorkflowPath = new URL(".github/workflows/docker.yml", repoRoot);
const dockerfilePath = new URL("docker/base/Dockerfile", repoRoot);
const nixWorkflowPath = new URL(".github/workflows/nix.yml", repoRoot);
const desktopPackagesWorkflowPath = new URL(".github/workflows/desktop-packages.yml", repoRoot);
const filtersPath = new URL(".github/ci-paths.yml", repoRoot);
const serverTsconfigPath = new URL("packages/server/tsconfig.server.json", repoRoot);
const desktopPackagePath = new URL("packages/desktop/package.json", repoRoot);

function loadWorkflowYaml(relativeWorkflowPath) {
  return JSON.parse(
    execFileSync(
      "ruby",
      [
        "-ryaml",
        "-rjson",
        "-e",
        "puts JSON.generate(YAML.safe_load_file(ARGV[0], aliases: true))",
        relativeWorkflowPath,
      ],
      { cwd: repoRoot, encoding: "utf8" },
    ),
  );
}

const gatedCiJobs = new Map([
  ["quality", { name: "quality", contracts: ["format", "quality", "relay", "sdk", "nix_hash"] }],
  ["sdk-tests-windows", { name: "sdk-tests (windows-latest)", contract: "sdk" }],
  ["typecheck", { name: "typecheck", contract: "quality" }],
  ["website-tests", { name: "website-tests", contract: "website" }],
  ["server-tests-ubuntu", { name: "server-tests (ubuntu-latest)", contracts: ["server", "hub"] }],
  ["server-tests-windows", { name: "server-tests (windows-latest)", contracts: ["server", "hub"] }],
  [
    "server-integration-windows",
    { name: "server-integration (windows-latest)", contract: "server" },
  ],
  [
    "server-tests-macos",
    { name: "server-tests (macos-latest, file observation)", contract: "server" },
  ],
  ["desktop-tests-ubuntu", { name: "desktop-tests (ubuntu-latest)", contract: "desktop" }],
  ["desktop-tests-windows", { name: "desktop-tests (windows-latest)", contract: "desktop" }],
  ["app-tests", { name: "app-tests", contract: "app" }],
  ["web-bundle", { name: "web-bundle", contract: "browser" }],
  ["playwright-1", { name: "playwright (shard 1/8)", contract: "browser" }],
  ["playwright-2", { name: "playwright (shard 2/8)", contract: "browser" }],
  ["playwright-3", { name: "playwright (shard 3/8)", contract: "browser" }],
  ["playwright-4", { name: "playwright (shard 4/8)", contract: "browser" }],
  ["playwright-5", { name: "playwright (shard 5/8)", contract: "browser" }],
  ["playwright-6", { name: "playwright (shard 6/8)", contract: "browser" }],
  ["playwright-7", { name: "playwright (shard 7/8)", contract: "browser" }],
  ["playwright-8", { name: "playwright (shard 8/8)", contract: "browser" }],
  ["cli-tests-1", { name: "cli-tests (shard 1/3)", contract: "cli" }],
  ["cli-tests-2", { name: "cli-tests (shard 2/3)", contract: "cli" }],
  ["cli-tests-3", { name: "cli-tests (shard 3/3)", contract: "cli" }],
]);

function jobBlocks(source) {
  const jobs = new Map();
  let currentJob;

  for (const line of (source.split("\njobs:\n")[1] ?? source).split("\n")) {
    const jobMatch = /^  ([a-z0-9_-]+):\s*$/.exec(line);
    if (jobMatch) {
      currentJob = jobMatch[1];
      jobs.set(currentJob, []);
      continue;
    }
    if (currentJob) jobs.get(currentJob).push(line);
  }
  return jobs;
}

function loadFilters(path) {
  const filters = {};
  let currentFilter;

  for (const line of readFileSync(path, "utf8").split("\n")) {
    const filterMatch = /^([a-z_]+):\s*$/.exec(line);
    if (filterMatch) {
      currentFilter = filterMatch[1];
      filters[currentFilter] = [];
      continue;
    }
    const patternMatch = /^  - "([^"]+)"\s*$/.exec(line);
    if (currentFilter && patternMatch) filters[currentFilter].push(patternMatch[1]);
  }
  return filters;
}

function filesUnder(relativeDirectory, predicate) {
  const directory = new URL(`${relativeDirectory}/`, repoRoot);
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      [relativeDirectory, relativePath(directory.pathname, entry.parentPath), entry.name]
        .filter(Boolean)
        .join("/")
        .replaceAll("\\", "/"),
    )
    .filter(predicate)
    .sort();
}

// Evaluates a workflow's own cancel-in-progress expression for a given trigger.
function cancelsInProgress(workflowPath, { ref, event = "push", inputs = {} }) {
  const source = readFileSync(workflowPath, "utf8");
  const expression = /^concurrency:\n  group: .+\n  cancel-in-progress: \$\{\{ (.+) \}\}$/m.exec(
    source,
  );
  assert.ok(expression, `${workflowPath.pathname} decides cancellation per run`);
  return runInNewContext(expression[1], {
    github: { ref, event_name: event },
    inputs,
    startsWith: (value, prefix) => value.startsWith(prefix),
  });
}

test("gated checks are statically named jobs with real job-level gating", () => {
  const workflowSource = readFileSync(ciWorkflowPath, "utf8");
  const jobs = jobBlocks(workflowSource);
  const trigger = workflowSource.split("jobs:", 1)[0];

  assert.match(trigger, /^\s+workflow_dispatch:\s*$/m);
  assert.doesNotMatch(workflowSource, /strategy:\s*\n\s+matrix:/);
  assert.doesNotMatch(workflowSource, /RUN_TESTS|Skip unaffected|No .* changes detected/);

  for (const [jobId, expected] of gatedCiJobs) {
    const job = jobs.get(jobId)?.join("\n");
    assert.ok(job, `missing static job ${jobId}`);
    assert.match(job, new RegExp(`^    name: ${expected.name.replace(/[()]/g, "\\$&")}$`, "m"));
    assert.match(job, /needs\.changes\.outputs\.full != 'false'/);
    for (const contract of expected.contracts ?? [expected.contract]) {
      assert.match(job, new RegExp(`needs\\.changes\\.outputs\\.${contract} != 'false'`));
    }
  }
});

test("CI injects OpenRouter as its only provider inference secret", () => {
  const source = readFileSync(ciWorkflowPath, "utf8");
  const providerSecrets = new Set(
    [...source.matchAll(/secrets\.([A-Z0-9_]+)/g)]
      .map((match) => match[1])
      .filter((name) => /ANTHROPIC|CLAUDE|OPENAI|OPENROUTER|CODEX|GEMINI/.test(name)),
  );
  assert.deepEqual([...providerSecrets], ["OPENROUTER_API_KEY"]);
});

test("superseded CI and packaging runs cancel everywhere except main", () => {
  assert.match(
    readFileSync(ciWorkflowPath, "utf8"),
    /^concurrency:\n  group: ci-\$\{\{ github\.workflow \}\}-\$\{\{ github\.ref \}\}$/m,
    "CI groups runs by ref",
  );
  for (const workflowPath of [ciWorkflowPath, dockerWorkflowPath, desktopPackagesWorkflowPath]) {
    const cancels = (ref) => cancelsInProgress(workflowPath, { ref });
    // A run cancelled mid-flight leaves CANCELLED checks, which paint the main commit red.
    assert.equal(cancels("refs/heads/main"), false, workflowPath.pathname);
    assert.equal(cancels("refs/pull/1/merge"), true, workflowPath.pathname);
    assert.equal(cancels("refs/heads/release/1.0"), true, workflowPath.pathname);
  }
  for (const workflowPath of [ciWorkflowPath, dockerWorkflowPath, nixWorkflowPath]) {
    const source = readFileSync(workflowPath, "utf8");
    assert.doesNotMatch(
      source,
      /\$\{\{\s*always\(\)/,
      "always() keeps jobs alive after concurrency cancellation; use !cancelled() for fail-open gating",
    );
  }
});

test("published npm packages declare and ship the repository license", () => {
  const rootManifest = JSON.parse(readFileSync(new URL("package.json", repoRoot), "utf8"));
  assert.match(rootManifest.scripts["release:publish"], /scripts\/publish-release-packages\.mjs/);
  const workspaceArgs = PUBLISH_WORKSPACES.map((workspace) => `--workspace=${workspace}`);
  const packed = JSON.parse(
    execFileSync("npm", ["pack", "--dry-run", "--ignore-scripts", "--json", ...workspaceArgs], {
      cwd: repoRoot,
      encoding: "utf8",
    }),
  );
  const manifests = new Map(
    rootManifest.workspaces.map((workspace) => {
      const directory = new URL(`${workspace}/`, repoRoot);
      const manifest = JSON.parse(readFileSync(new URL("package.json", directory), "utf8"));
      return [manifest.name, { directory, manifest }];
    }),
  );
  const licenses = packed.map(({ name, files }) => ({
    name,
    license: manifests.get(name).manifest.license,
    files: files.filter((file) => file.path === "LICENSE").map((file) => file.path),
  }));
  assert.deepEqual(
    licenses,
    PUBLISH_WORKSPACES.map((workspace) => ({
      name: workspace,
      license: "Apache-2.0",
      files: ["LICENSE"],
    })),
  );
  const repositoryLicense = readFileSync(new URL("LICENSE", repoRoot), "utf8");
  for (const { name } of packed) {
    const { directory } = manifests.get(name);
    assert.equal(readFileSync(new URL("LICENSE", directory), "utf8"), repositoryLicense, name);
  }
});

test("focused contracts stay inside existing required checks", () => {
  const jobs = jobBlocks(readFileSync(ciWorkflowPath, "utf8"));
  const changes = jobs.get("changes")?.join("\n") ?? "";
  const server = jobs.get("server-tests-ubuntu")?.join("\n") ?? "";
  const desktop = jobs.get("desktop-tests-ubuntu")?.join("\n") ?? "";

  assert.match(changes, /scripts\/daemon-launch-contract\.test\.mjs/);
  assert.doesNotMatch(changes, /Install dependencies|npm run build/);

  assert.match(server, /test:hub-cli-contract/);
  assert.match(server, /npm run test --workspace=@getpaseo\/server/);
  assert.ok(!jobs.has("hub-cli-contract"));

  assert.match(desktop, /PASEO_WEB_PLATFORM=electron npx expo export --platform web/);
  assert.match(desktop, /E2E_WEB_DIST_DIR: packages\/app\/dist/);
  assert.match(desktop, /test:e2e:renderer/);
  assert.match(desktop, /test:e2e:browser-tabs/);
  assert.match(desktop, /npm run test --workspace=@getpaseo\/desktop/);
  assert.ok(!jobs.has("desktop-browser-bridge"));
  assert.ok(!jobs.has("playwright-desktop"));
});

test("ordinary CI keeps app tests without prebuilding Android modules", () => {
  const source = readFileSync(ciWorkflowPath, "utf8");
  const app = jobBlocks(source).get("app-tests").join("\n");
  assert.match(app, /npm run build:app-deps/);
  assert.match(app, /npm run test --workspace=@getpaseo\/app/);
  assert.doesNotMatch(source, /test:android|expo prebuild|gradlew|actions\/setup-java/);
});

test("server builds exclude test utilities at every domain depth", () => {
  const tsconfig = JSON.parse(readFileSync(serverTsconfigPath, "utf8"));
  assert.ok(tsconfig.exclude.includes("src/server/**/test-utils/**"));
  assert.ok(!tsconfig.exclude.includes("src/server/test-utils/**"));
});

test("PR routing declares stable behavior ownership", () => {
  const filters = loadFilters(filtersPath);
  assert.deepEqual(filters, {
    routing: [".github/ci-paths.yml"],
    workspace: [
      ".mise.toml",
      ".tool-versions",
      "package.json",
      "package-lock.json",
      "patches/**",
      "scripts/**",
      "tsconfig.json",
      "tsconfig.base.json",
      "vitest.config.ts",
    ],
    ci: [".github/actions/**", ".github/workflows/ci.yml"],
    format: [
      ".agents/**/*.{cjs,css,html,js,json,jsonc,jsx,md,mjs,ts,tsx,yaml,yml}",
      ".github/**/*.{cjs,css,html,js,json,jsonc,jsx,md,mjs,ts,tsx,yaml,yml}",
      "**/*.{cjs,css,html,js,json,jsonc,jsx,md,mjs,ts,tsx,yaml,yml}",
      "packages/expo-two-way-audio/**",
    ],
    quality: ["**/*.{cjs,js,json,jsx,mjs,ts,tsx}", "packages/expo-two-way-audio/**"],
    hub: ["packages/cli/src/commands/hub/**", "packages/server/src/server/hub/**"],
    server: ["plugins/**", "packages/server/**", "packages/app/e2e/support/fixtures/recording.*"],
    desktop: [
      "packages/desktop/**",
      "packages/app/src/desktop/**",
      "packages/app/src/**/*.electron.{ts,tsx}",
      "packages/server/src/server/browser-tools/**",
      "packages/app/e2e/support/**",
      "packages/app/*config.{cjs,js,ts}",
      "packages/app/package.json",
    ],
    app: [
      "packages/app/**",
      "packages/expo-two-way-audio/**",
      "packages/react-native-enriched-markdown/**",
    ],
    sdk: [
      "packages/plugin/**",
      "plugin-examples/**",
      "public-docs/plugins/**",
      "skills/paseo-plugin/**",
      "packages/client/**",
      "packages/highlight/**",
      "packages/protocol/**",
      "packages/workflows/**",
    ],
    nix_hash: [
      "package-lock.json",
      "nix/**",
      "flake.lock",
      "scripts/fix-lockfile.mjs",
      "scripts/update-nix.sh",
    ],
    browser: [
      "packages/server/src/server/agent/provider-snapshot-manager.ts",
      "packages/server/src/server/session/provider/provider-catalog-session.ts",
      "packages/client/src/compat/normalize-provider-models.ts",
      "packages/protocol/src/client-capabilities.ts",
      "packages/server/src/server/agent/provider-registry.ts",
      "packages/server/src/server/agent/agent-sdk-types.ts",
      "packages/server/src/server/agent/providers/codex-app-server-agent.ts",
      "packages/server/src/server/agent/providers/claude/agent.ts",
      "packages/server/src/server/agent/plugin-provider.ts",
      "packages/server/src/server/plugins/{index,managed-source,plugin-process,plugin-process-protocol,runtime}.ts",
      "packages/server/src/executable-resolution/**",
      "packages/plugin/src/server/provider.ts",
      "packages/app/src/!(desktop)/**",
      "packages/app/e2e/browser/**",
      "packages/app/e2e/support/**",
      "packages/app/assets/**",
      "packages/app/public/**",
      "packages/app/index.ts",
      "packages/app/*config.{cjs,js,ts}",
      "packages/app/package.json",
      "packages/react-native-enriched-markdown/**",
    ],
    relay: ["packages/relay/**"],
    website: [
      "packages/website/**",
      "packages/protocol/**",
      "public-docs/**",
      "CHANGELOG.md",
      "CHANGELOG.zh-CN.md",
      "README*.md",
      "assets/brand/**",
      "packages/app/assets/images/editor-apps/finder.png",
    ],
    cli: ["packages/cli/**", "packages/server/**", "packages/plugin/**", "plugins/**"],
  });
});

test("cross-package invariants live in the suite that owns them", () => {
  const cliTests = filesUnder("packages/cli", (path) => path.endsWith(".test.ts"));
  assert.ok(cliTests.length > 0);
  for (const path of cliTests) {
    assert.doesNotMatch(
      readFileSync(new URL(path, repoRoot), "utf8"),
      /server\/src\/server\/test-utils/,
      path,
    );
  }

  const protocolWireCompatibility = new URL(
    "packages/protocol/src/messages.wire-compat.test.ts",
    repoRoot,
  );
  assert.match(readFileSync(protocolWireCompatibility, "utf8"), /wire schema compatibility/);
});

test("browser and desktop tests have exclusive, directory-owned suites", () => {
  const filters = loadFilters(filtersPath);
  const browserSpecs = filesUnder("packages/app/e2e", (path) => path.endsWith(".spec.ts"));
  const desktopSpecs = filesUnder("packages/desktop/e2e", (path) => path.endsWith(".spec.ts"));

  assert.ok(browserSpecs.length > 0);
  assert.ok(desktopSpecs.length > 0);
  assert.ok(browserSpecs.every((path) => path.startsWith("packages/app/e2e/browser/")));
  assert.ok(desktopSpecs.every((path) => path.startsWith("packages/desktop/e2e/")));

  const desktopPackage = JSON.parse(readFileSync(desktopPackagePath, "utf8"));
  assert.match(desktopPackage.scripts.test, /--exclude ["']e2e\/\*\*["']/);

  for (const path of browserSpecs) {
    assert.doesNotMatch(
      readFileSync(new URL(path, repoRoot), "utf8"),
      /paseoDesktop|injectDesktopBridge/,
    );
  }
  for (const path of desktopSpecs) {
    assert.ok(path.startsWith("packages/desktop/e2e/"));
  }

  const routingSource = readFileSync(filtersPath, "utf8");
  assert.doesNotMatch(routingSource, /desktop_bridge|playwright_desktop|browser-\*|browser-\*\//);
  assert.deepEqual(filters.desktop, [
    "packages/desktop/**",
    "packages/app/src/desktop/**",
    "packages/app/src/**/*.electron.{ts,tsx}",
    "packages/server/src/server/browser-tools/**",
    "packages/app/e2e/support/**",
    "packages/app/*config.{cjs,js,ts}",
    "packages/app/package.json",
  ]);
  assert.deepEqual(filters.browser, [
    "packages/server/src/server/agent/provider-snapshot-manager.ts",
    "packages/server/src/server/session/provider/provider-catalog-session.ts",
    "packages/client/src/compat/normalize-provider-models.ts",
    "packages/protocol/src/client-capabilities.ts",
    "packages/server/src/server/agent/provider-registry.ts",
    "packages/server/src/server/agent/agent-sdk-types.ts",
    "packages/server/src/server/agent/providers/codex-app-server-agent.ts",
    "packages/server/src/server/agent/providers/claude/agent.ts",
    "packages/server/src/server/agent/plugin-provider.ts",
    "packages/server/src/server/plugins/{index,managed-source,plugin-process,plugin-process-protocol,runtime}.ts",
    "packages/server/src/executable-resolution/**",
    "packages/plugin/src/server/provider.ts",
    "packages/app/src/!(desktop)/**",
    "packages/app/e2e/browser/**",
    "packages/app/e2e/support/**",
    "packages/app/assets/**",
    "packages/app/public/**",
    "packages/app/index.ts",
    "packages/app/*config.{cjs,js,ts}",
    "packages/app/package.json",
    "packages/react-native-enriched-markdown/**",
  ]);
});

test("Docker image installs the daemon closure traced from the lockfile tree", () => {
  const dockerfile = readFileSync(dockerfilePath, "utf8").replace(/\\\n/g, " ");
  const stages = dockerfile.split(/^FROM /m).slice(1);
  const finalStage = stages.at(-1);

  assert.doesNotMatch(dockerfile, /npm install\b/, "no install resolves dependencies afresh");
  assert.doesNotMatch(dockerfile, /npm pack\b|paseo-packs/, "no workspace tarballs");
  assert.match(dockerfile, /^RUN .*\bnpm ci\b/m, "dependencies come from package-lock.json");
  assert.match(
    dockerfile,
    /scripts\/trace-daemon\.mjs/,
    "the closure is traced like the Nix package",
  );
  const closureStage = stages.find((stage) => /\bAS closure\b/.test(stage.split("\n", 1)[0]));
  assert.ok(closureStage, "a closure stage assembles the runtime tree");
  assert.doesNotMatch(
    closureStage.split("\n", 1)[0],
    /--platform=\$BUILDPLATFORM/,
    "native packages resolve for the target architecture",
  );
  assert.doesNotMatch(finalStage, /\bnpm\b/, "the final stage never talks to the npm registry");
  assert.match(finalStage, /COPY --from=\S+ \/opt\/paseo \/opt\/paseo/);
  assert.match(finalStage, /\/usr\/local\/bin\/paseo\b/, "paseo is on PATH");
});

test("Docker checks build every published platform on a native runner without publishing", () => {
  const source = readFileSync(dockerWorkflowPath, "utf8");
  const jobs = jobBlocks(source);
  const build = jobs.get("build").join("\n");
  const publish = jobs.get("publish").join("\n");
  const platforms = /^  PLATFORMS: (.+)$/m.exec(source)[1].split(",");
  const buildTargets = [...build.matchAll(/- platform: (\S+)\s+runner: (\S+)/g)];
  assert.deepEqual(
    buildTargets.map(([, platform]) => platform),
    platforms,
  );
  for (const [, platform, runner] of buildTargets) {
    assert.equal(runner.endsWith("-arm"), platform === "linux/arm64");
  }
  assert.match(build, /runs-on: \$\{\{ matrix.runner \}\}/);
  assert.match(build, /platforms: \$\{\{ matrix.platform \}\}/);
  assert.match(build, /fail-fast: false/);
  assert.match(build, /push: false/);
  assert.doesNotMatch(build, /setup-qemu|packages: write|push: true/);
  assert.match(publish, /platforms: \$\{\{ env.PLATFORMS \}\}/);
  assert.match(publish, /push: true/);
});

test("manual Docker publishing is opt-in even when dispatched on a tag", () => {
  const docker = readFileSync(dockerWorkflowPath, "utf8");
  const workflow = loadWorkflowYaml(".github/workflows/docker.yml");
  const setup = workflow.jobs.setup.steps.find((step) => step.id === "values");
  const directory = mkdtempSync(join(tmpdir(), "fork-docker-check-"));
  try {
    const output = join(directory, "output");
    execFileSync("bash", ["-c", setup.run], {
      cwd: repoRoot,
      env: {
        PATH: process.env.PATH,
        REPO_OWNER: "ggNoob-Team",
        GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_REF: "refs/tags/v1.0.0",
        GITHUB_SHA: "0123456789abcdef",
        GITHUB_OUTPUT: output,
        INPUT_PASEO_VERSION: "1.0.0",
        INPUT_PUBLISH: "false",
        INPUT_PUBLISH_LATEST: "false",
      },
    });
    const values = readFileSync(output, "utf8");
    assert.match(values, /^publish=false$/m);
    assert.match(values, /^image=ghcr\.io\/ggnoob-team\/paseo$/m);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  assert.doesNotMatch(docker, /dorny\/paths-filter/);
  assert.match(
    docker,
    /group: docker-\$\{\{ github\.workflow \}\}-\$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.publish == 'true' && format\('publish-\{0\}', inputs\.paseo_version \|\| github\.run_id\) \|\| github\.ref \}\}/,
    "manual Docker release retries use their own concurrency group so main pushes never cancel them",
  );
  assert.equal(
    cancelsInProgress(dockerWorkflowPath, { ref: "refs/tags/v1.0.0" }),
    false,
    "tag publishes finish",
  );
  const dispatch = (publish) =>
    cancelsInProgress(dockerWorkflowPath, {
      ref: "refs/heads/release/1.0",
      event: "workflow_dispatch",
      inputs: { publish },
    });
  assert.equal(dispatch("true"), false, "manual publishes finish");
  assert.equal(dispatch("false"), true, "a newer manual check supersedes the running one");
});

test("manual desktop packaging keeps artifact smoke checks", () => {
  const source = readFileSync(desktopPackagesWorkflowPath, "utf8");
  assert.doesNotMatch(source, /dorny\/paths-filter/);
  for (const action of ["actions/checkout", "actions/setup-node", "actions/upload-artifact"]) {
    assert.match(source, new RegExp(`${action}@[0-9a-f]{40} # v\\d+\\.\\d+\\.\\d+`));
  }
});

test("stable iOS releases upload once and distribute to external testers before App Store review", () => {
  const source = readFileSync(
    new URL("packages/app/.eas/workflows/release-mobile.yml", repoRoot),
    "utf8",
  );
  const jobs = jobBlocks(source);
  const uploads = [...jobs.entries()].filter(
    ([, lines]) =>
      lines.some((line) => /^    type: (submit|testflight)$/.test(line)) &&
      lines.some((line) => line.includes("needs.build_ios.outputs.build_id")),
  );
  assert.equal(uploads.length, 1, "the iOS binary must be uploaded exactly once");
  const [distributionId, distributionLines] = uploads[0];
  const distribution = distributionLines.join("\n");
  assert.match(distribution, /^    type: testflight$/m);
  assert.match(distribution, /external_groups:\s*\n\s+- Paseo Beta/);
  assert.match(distribution, /^      submit_beta_review: true$/m);
  assert.match(distribution, /^      wait_processing_timeout_seconds: 3600$/m);

  const review = jobs.get("submit_ios_for_review").join("\n");
  assert.match(review, new RegExp(`needs: \\[build_ios, ${distributionId}\\]`));
  assert.match(review, /APP_VERSION="\$\{\{ needs\.build_ios\.outputs\.app_version \}\}"/);
  assert.match(
    review,
    /APP_BUILD_VERSION="\$\{\{ needs\.build_ios\.outputs\.app_build_version \}\}"/,
  );
  assert.match(review, /REPLACE_IN_REVIEW="false"/);
  assert.match(review, /bundle exec fastlane ios submit_review/);
});

test("iOS App Store review queue EAS workflows and Fastlane lanes stay wired and tested", () => {
  const resubmit = readFileSync(
    new URL("packages/app/.eas/workflows/resubmit-ios-review.yml", repoRoot),
    "utf8",
  );
  assert.match(
    resubmit,
    /replace_in_review:\s*\n\s+type: boolean\s*\n\s+required: false\s*\n\s+default: false/,
  );
  assert.match(resubmit, /export REPLACE_IN_REVIEW="\$\{\{ inputs\.replace_in_review \}\}"/);
  assert.match(resubmit, /bundle exec fastlane ios submit_review/);

  const status = readFileSync(
    new URL("packages/app/.eas/workflows/ios-review-status.yml", repoRoot),
    "utf8",
  );
  assert.match(status, /^  workflow_dispatch: \{\}$/m);
  assert.match(status, /bundle exec fastlane ios review_status/);

  const cancel = readFileSync(
    new URL("packages/app/.eas/workflows/cancel-ios-review.yml", repoRoot),
    "utf8",
  );
  assert.match(cancel, /expected_version:\s*\n\s+type: string\s*\n\s+required: false/);
  assert.match(cancel, /export EXPECTED_VERSION="\$\{\{ inputs\.expected_version \}\}"/);
  assert.match(cancel, /bundle exec fastlane ios cancel_review/);

  // Validate all EAS workflow YAML files with Ruby's built-in Psych YAML parser,
  // check Ruby syntax on Fastlane files, and run the Ruby unit test suite.
  for (const easWorkflowPath of [
    "packages/app/.eas/workflows/release-mobile.yml",
    "packages/app/.eas/workflows/nightly-ios.yml",
    "packages/app/.eas/workflows/resubmit-ios-review.yml",
    "packages/app/.eas/workflows/ios-review-status.yml",
    "packages/app/.eas/workflows/cancel-ios-review.yml",
  ]) {
    const parsed = loadWorkflowYaml(easWorkflowPath);
    assert.ok(
      parsed && typeof parsed === "object" && parsed.jobs && typeof parsed.jobs === "object",
      `Invalid YAML: ${easWorkflowPath}`,
    );
  }

  for (const rubyFile of [
    "packages/app/fastlane/Fastfile",
    "packages/app/fastlane/ios_review.rb",
    "packages/app/fastlane/ios_review_test.rb",
  ]) {
    const syntax = spawnSync("ruby", ["-c", rubyFile], { cwd: repoRoot, encoding: "utf8" });
    assert.equal(syntax.status, 0, syntax.stderr || syntax.stdout);
  }

  const unitTests = spawnSync("ruby", ["packages/app/fastlane/ios_review_test.rb"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  assert.equal(unitTests.status, 0, `${unitTests.stdout}\n${unitTests.stderr}`);
});

test("website tests run in their own website-gated job without blocking typecheck", () => {
  const jobs = jobBlocks(readFileSync(ciWorkflowPath, "utf8"));
  const typecheck = jobs.get("typecheck").join("\n");
  const website = jobs.get("website-tests").join("\n");

  assert.match(typecheck, /^    runs-on: ubuntu-latest$/m);
  assert.doesNotMatch(typecheck, /playwright|website-browser-debs|packages\/website/);

  assert.match(website, /^    runs-on: ubuntu-24\.04$/m);
  assert.match(website, /run: npm run build:protocol$/m);
  assert.match(website, /run: npx vitest run packages\/website\/src --bail=1$/m);
  assert.match(website, /npx playwright install --with-deps chromium webkit/);
  assert.match(website, /run: npm run test:e2e --workspace=@getpaseo\/website$/m);
  assert.match(website, /name: website-playwright-results/);
});

test("eight Playwright shards share three-worker coverage", () => {
  const source = readFileSync(ciWorkflowPath, "utf8");
  const jobs = jobBlocks(source);
  assert.equal(jobs.size, 24);
  const webBundle = jobs.get("web-bundle")?.join("\n") ?? "";
  assert.match(webBundle, /^    needs: changes$/m);
  assert.match(
    webBundle,
    /cd packages\/app && PASEO_WEB_PROFILING=1 npx expo export --platform web/,
  );
  assert.match(webBundle, /name: e2e-build-outputs/);
  for (let shard = 1; shard <= 8; shard++) {
    const job = jobs.get(`playwright-${shard}`).join("\n");
    assert.match(job, /^    needs: \[changes, web-bundle\]$/m);
    assert.doesNotMatch(
      job,
      /needs\.web-bundle\.result == 'success'/,
      "required Playwright checks must fail rather than skip when web-bundle fails",
    );
    assert.match(job, new RegExp(`PLAYWRIGHT_SHARD: "${shard}/8"`));
    assert.match(job, new RegExp(`PLAYWRIGHT_ARTIFACT: "${shard}"`));
    assert.match(
      job,
      shard === 1 ? /steps: &playwright_test_steps/ : /steps: \*playwright_test_steps/,
    );
  }
  const shared = jobs.get("playwright-1").join("\n");
  assert.match(shared, /if: \$\{\{ needs\.web-bundle\.result != 'success' \}\}/);
  assert.match(shared, /E2E_WORKERS: "3"/);
  assert.match(shared, /E2E_WEB_DIST_DIR: packages\/app\/dist/);
  const weights = /PWTEST_SHARD_WEIGHTS: "([\d:]+)"/.exec(shared)[1].split(":").map(Number);
  assert.equal(weights.length, 8);
  assert.ok(weights.every((weight) => weight > 0));
  assert.match(shared, /npm run test:e2e --workspace=@getpaseo\/app -- --shard=/);

  // No fan-in result job: a gate needs its own runner and under contention it
  // queued 8m08s behind the last shard. Required checks name the shards directly.
  assert.equal(jobs.has("playwright"), false);
});

test("quality preserves commands and routes each domain independently after failures", () => {
  const jobs = jobBlocks(readFileSync(ciWorkflowPath, "utf8"));
  const quality = jobs.get("quality").join("\n");
  assert.doesNotMatch(quality, /^\s+continue-on-error:/m);
  const commands = {
    format: ["npm run format:check"],
    quality: [
      "npm exec --no -- lockfile-lint --path package-lock.json --type npm --allowed-hosts npm --allowed-urls https://github.com/getpaseo/zod-aot/releases/download/v0.21.9-paseo.1/zod-aot-0.21.9-paseo.1.tgz --validate-https --validate-integrity",
      "npm run lint",
      "node --test scripts/oxlint/paseo-plugin.test.mjs",
    ],
    relay: ["npm run build:relay", "npm run test --workspace=@getpaseo/relay"],
    sdk: [
      "npm run build:relay && npm run build:client",
      "npm run build:plugin",
      "npm run test --workspace=@getpaseo/plugin",
      "npm run test --workspace=@getpaseo/protocol",
      "npm run test --workspace=@getpaseo/client",
      "npm run test --workspace=@getpaseo/highlight",
      "npm run build:workflows",
      "npm run test --workspace=@getpaseo/workflows",
      "npm run typecheck:examples --workspace=@getpaseo/client",
    ],
    nix_hash: ["./scripts/update-nix.sh --check"],
  };
  const checks = [...quality.matchAll(/        if: \$\{\{ (.+) \}\}\n        run: (.+)/g)];
  assert.deepEqual(
    checks.map(([, , command]) => command),
    Object.values(commands).flat(),
  );
  const domains = Object.keys(commands);
  function accepts(expression, outputs, { cancelled = false, installed = true } = {}) {
    // Prior checks have failed: success() is false. Explicit !cancelled() must
    // override Actions' default success condition so later domains still run.
    assert.match(expression, /!cancelled\(\)/);
    return runInNewContext(expression, {
      needs: { changes: { outputs } },
      steps: { install: { outcome: installed ? "success" : "failure" } },
      cancelled: () => cancelled,
      success: () => false,
    });
  }
  const disabled = { full: "false", ...Object.fromEntries(domains.map((key) => [key, "false"])) };
  const jobCondition = /    if: \$\{\{ (.+) \}\}/.exec(quality)[1];
  assert.equal(accepts(jobCondition, disabled), false);
  for (const selected of domains) {
    const outputs = { ...disabled, [selected]: "true" };
    assert.equal(accepts(jobCondition, outputs), true);
    for (const [, expression, command] of checks) {
      assert.equal(accepts(expression, outputs), commands[selected].includes(command), command);
    }
  }
  for (const [, expression] of checks) {
    assert.equal(accepts(expression, { ...disabled, full: "true" }), true);
    assert.equal(accepts(expression, {}), true, "missing routing outputs fail open");
    assert.equal(accepts(expression, {}, { cancelled: true }), false);
    assert.equal(accepts(expression, {}, { installed: false }), false);
  }
  assert.equal(accepts(jobCondition, {}, { cancelled: true }), false);
});

test("plugin SDK tests run on real Windows", () => {
  const sdk = jobBlocks(readFileSync(ciWorkflowPath, "utf8")).get("sdk-tests-windows").join("\n");
  assert.match(sdk, /^    runs-on: windows-latest$/m);
  assert.match(sdk, /run: npm run test --workspace=@getpaseo\/plugin$/m);
  assert.doesNotMatch(sdk, /continue-on-error/);
});

test("Windows units and integration run independently with complete routed coverage", () => {
  const source = readFileSync(ciWorkflowPath, "utf8");
  const jobs = jobBlocks(source);
  const ubuntu = jobs.get("server-tests-ubuntu").join("\n");
  const windows = jobs.get("server-tests-windows").join("\n");
  const integration = jobs.get("server-integration-windows").join("\n");
  assert.match(ubuntu, /run: npm run test --workspace=@getpaseo\/server/);
  assert.match(windows, /run: npm run test:unit --workspace=@getpaseo\/server -- --shard=2\/2/);
  assert.doesNotMatch(windows, /run: npm run test(?: |:integration)/);
  assert.match(integration, /run: npm run test:unit --workspace=@getpaseo\/server -- --shard=1\/2/);
  assert.match(integration, /run: npm run test:integration --workspace=@getpaseo\/server/);
  assert.doesNotMatch(integration, /server_plugin_tests|server_hub_contract/);
  for (const job of [windows, integration]) {
    assert.match(job, /^    needs: changes$/m, "both phases become eligible independently");
    assert.match(job, /^    runs-on: windows-latest$/m);
    assert.doesNotMatch(job, /continue-on-error|maxWorkers|--exclude/);
    for (const step of [
      "server_capacity",
      "server_checkout",
      "server_node",
      "server_fetch",
      "server_install",
      "server_agent_clis",
      "server_build",
    ]) {
      assert.match(ubuntu, new RegExp(`&${step}\\b`));
      assert.match(job, new RegExp(`- \\*${step}\\b`));
    }
    assert.match(job, /env: \*server_test_env/);
  }
  assert.match(windows, /- \*server_plugin_tests/);
  assert.match(windows, /- \*server_hub_contract/);
  assert.match(ubuntu, /run: npm run test --workspace=@getpaseo\/builtin-plugins/);
  assert.match(ubuntu, /run: npm run test:hub-cli-contract --workspace=@getpaseo\/server/);

  const scripts = JSON.parse(
    readFileSync(new URL("packages/server/package.json", repoRoot), "utf8"),
  ).scripts;
  assert.equal(scripts.test, "npm run test:unit && npm run test:integration");
  assert.equal(scripts["test:unit"], 'vitest run --fileParallelism --exclude "**/*.e2e.test.ts"');
  const invocations = scripts["test:integration"].split(" && ");
  // Each vitest start costs about half a minute on Windows, so the
  // name-filtered files share one invocation and one combined filter.
  assert.equal(invocations.length, 2);
  assert.ok(invocations.every((command) => command.startsWith("vitest run --fileParallelism ")));
  assert.doesNotMatch(invocations[0], / -t /);
  assert.equal(
    invocations[1],
    'vitest run --fileParallelism src/server/agent/providers/omp/history.e2e.test.ts src/server/daemon-e2e/git-operations.e2e.test.ts src/server/session.create-agent-worktree-autoarchive.e2e.test.ts src/server/agent/providers/opencode-bridge.local.e2e.test.ts src/server/daemon-e2e/relay-transport.e2e.test.ts src/server/agent/agent-mcp.e2e.test.ts src/server/plugins/agent-tools.e2e.test.ts -t "agent MCP protocol negotiation|merges into|creates a worktree and auto-archives both|versioned runtime|oversized attachments|connected hosts|password-protected daemon refuses|replays selected OMP history|changes the launch wrap|negotiates protected endpoint security"',
  );
  const serverConfig = readFileSync(new URL("packages/server/vitest.config.ts", repoRoot), "utf8");
  assert.doesNotMatch(serverConfig, /maxWorkers:\s*1\b/);

  function condition(job) {
    return /    if: \$\{\{ (.+) \}\}/.exec(job)[1];
  }
  function selected(expression, outputs, cancelled = false) {
    return runInNewContext(expression, {
      needs: { changes: { outputs } },
      cancelled: () => cancelled,
    });
  }
  const unitCondition = condition(windows);
  const integrationCondition = condition(integration);
  const unitStep =
    /      - name: Run server unit tests \(shard 2\/2\)\n        if: \$\{\{ (.+) \}\}/.exec(
      windows,
    )[1];
  const hubStep =
    /      - &server_hub_contract\n        name: Run Hub CLI\/daemon contract\n        if: \$\{\{ (.+) \}\}/.exec(
      ubuntu,
    )[1];
  const pluginStep =
    /      - &server_plugin_tests\n        name: Run built-in plugin tests\n        if: \$\{\{ (.+) \}\}/.exec(
      ubuntu,
    )[1];
  for (const [outputs, units, integrations, hub] of [
    [{ full: "true", server: "false", hub: "false" }, true, true, false],
    [{ full: "false", server: "true", hub: "false" }, true, true, false],
    [{ full: "false", server: "false", hub: "true" }, true, false, true],
    [{ full: "false", server: "false", hub: "false" }, false, false, false],
    [{}, true, true, false],
  ]) {
    assert.equal(selected(unitCondition, outputs), units);
    assert.equal(selected(integrationCondition, outputs), integrations);
    assert.equal(selected(unitStep, outputs), integrations);
    assert.equal(selected(pluginStep, outputs), integrations);
    assert.equal(selected(hubStep, outputs), hub);
    assert.equal(selected(unitCondition, outputs, true), false);
    assert.equal(selected(integrationCondition, outputs, true), false);
  }
});

test("desktop packaging validates the built plugin manifests before exporting the renderer", () => {
  const { scripts } = JSON.parse(readFileSync(new URL("package.json", repoRoot), "utf8"));
  const build = scripts["build:desktop"];
  const server = build.indexOf("build:clean --workspace=@getpaseo/server");
  const check = build.indexOf("node scripts/validate-desktop-plugins.mjs &&");
  assert.ok(server >= 0 && server < check && check < build.indexOf("expo export"));
});

test("desktop release creates release-manifests before entering it and uses the xcrun retry script", () => {
  const workflow = readFileSync(new URL(".github/workflows/desktop-release.yml", repoRoot), "utf8");
  assert.match(workflow, /scripts\/macos-xcrun-retry\.sh/);
  assert.match(workflow, /mkdir -p release-manifests\s*\n\s+cd release-manifests/);
});

test("desktop release defaults to an 18-hour rollout", () => {
  const workflow = readFileSync(new URL(".github/workflows/desktop-release.yml", repoRoot), "utf8");
  const manualRunDefault = /\n {6}rollout_hours:\n(?: {8}.*\n)*? {8}default: "(\d+)"/.exec(
    workflow,
  );
  const rolloutFallback =
    /\n {2}ROLLOUT_HOURS: \$\{\{.*inputs\.rollout_hours \|\| '(\d+)' \}\}/.exec(workflow);

  assert.equal(manualRunDefault?.[1], "18");
  assert.equal(rolloutFallback?.[1], "18");
});

test("macOS release xcrun wrapper retries transient stapling and notarization failures without rebuilding", async (t) => {
  const wrapperSource = readFileSync(new URL("scripts/macos-xcrun-retry.sh", repoRoot), "utf8");
  const networkLostError =
    'Error Domain=NSURLErrorDomain Code=-1005 "The network connection was lost."';
  const notaryTimeoutWithId =
    'Error: HTTPError(statusCode: nil, error: Error Domain=NSURLErrorDomain Code=-1001 "The request timed out." UserInfo={NSErrorFailingURLStringKey=https://appstoreconnect.apple.com/notary/v2/submissions/ee2872f3-65d9-49f7-b2b5-adcdfe2db6ba?})';
  const notaryOfflineWithId =
    'Error: HTTPError(statusCode: nil, error: Error Domain=NSURLErrorDomain Code=-1009 "The Internet connection appears to be offline." UserInfo={NSErrorFailingURLStringKey=https://appstoreconnect.apple.com/notary/v2/submissions/ee2872f3-65d9-49f7-b2b5-adcdfe2db6ba?})';
  const notaryUploadTimeout =
    'Error: HTTPError(statusCode: nil, error: Error Domain=NSURLErrorDomain Code=-1001 "The request timed out.")';
  const acceptedJson = JSON.stringify({
    id: "ee2872f3-65d9-49f7-b2b5-adcdfe2db6ba",
    message: "Successfully received submission info",
    status: "Accepted",
  });
  const invalidJson = JSON.stringify({
    id: "ee2872f3-65d9-49f7-b2b5-adcdfe2db6ba",
    message: "Submission invalid",
    status: "Invalid",
  });

  const cases = [
    {
      name: "stapler success",
      steps: [{ code: 0, output: "stapled" }],
      args: ["stapler", "staple", "-v", "Paseo signed.app"],
      expected: 0,
      expectedCalls: [["stapler", "staple", "-v", "Paseo signed.app"]],
      expectPattern: /stapled/,
    },
    {
      name: "stapler transient then success",
      steps: [
        { code: 68, output: networkLostError },
        { code: 0, output: "stapled" },
      ],
      args: ["stapler", "staple", "-v", "Paseo signed.app"],
      expected: 0,
      expectedCalls: [
        ["stapler", "staple", "-v", "Paseo signed.app"],
        ["stapler", "staple", "-v", "Paseo signed.app"],
      ],
      expectPattern: /stapled/,
    },
    {
      name: "stapler exhausted network retries",
      steps: [
        { code: 68, output: networkLostError },
        { code: 68, output: networkLostError },
        { code: 68, output: networkLostError },
        { code: 68, output: networkLostError },
      ],
      args: ["stapler", "staple", "-v", "Paseo signed.app"],
      expected: 68,
      expectedCalls: Array.from({ length: 4 }, () => [
        "stapler",
        "staple",
        "-v",
        "Paseo signed.app",
      ]),
      expectPattern: /network connection was lost/,
    },
    {
      name: "stapler non-network error is not retried",
      steps: [{ code: 68, output: "ticket not found" }],
      args: ["stapler", "staple", "-v", "Paseo signed.app"],
      expected: 68,
      expectedCalls: [["stapler", "staple", "-v", "Paseo signed.app"]],
      expectPattern: /ticket not found/,
    },
    {
      name: "notarytool switches to wait when polling fails after upload and emits clean JSON",
      steps: [
        { code: 1, output: notaryTimeoutWithId },
        { code: 1, output: notaryOfflineWithId },
        { code: 0, output: acceptedJson },
      ],
      args: [
        "notarytool",
        "submit",
        "/tmp/Paseo.zip",
        "--apple-id",
        "id",
        "--password",
        "pw",
        "--team-id",
        "team",
        "--wait",
        "--output-format",
        "json",
      ],
      expected: 0,
      expectedCalls: [
        [
          "notarytool",
          "submit",
          "/tmp/Paseo.zip",
          "--apple-id",
          "id",
          "--password",
          "pw",
          "--team-id",
          "team",
          "--wait",
          "--output-format",
          "json",
        ],
        [
          "notarytool",
          "wait",
          "ee2872f3-65d9-49f7-b2b5-adcdfe2db6ba",
          "--apple-id",
          "id",
          "--password",
          "pw",
          "--team-id",
          "team",
          "--output-format",
          "json",
        ],
        [
          "notarytool",
          "wait",
          "ee2872f3-65d9-49f7-b2b5-adcdfe2db6ba",
          "--apple-id",
          "id",
          "--password",
          "pw",
          "--team-id",
          "team",
          "--output-format",
          "json",
        ],
      ],
      expectCleanJson: true,
    },
    {
      name: "notarytool retries submit when upload fails before submission ID exists",
      steps: [
        { code: 1, output: notaryUploadTimeout },
        { code: 0, output: acceptedJson },
      ],
      args: [
        "notarytool",
        "submit",
        "/tmp/Paseo.zip",
        "--apple-id",
        "id",
        "--wait",
        "--output-format",
        "json",
      ],
      expected: 0,
      expectedCalls: [
        [
          "notarytool",
          "submit",
          "/tmp/Paseo.zip",
          "--apple-id",
          "id",
          "--wait",
          "--output-format",
          "json",
        ],
        [
          "notarytool",
          "submit",
          "/tmp/Paseo.zip",
          "--apple-id",
          "id",
          "--wait",
          "--output-format",
          "json",
        ],
      ],
      expectCleanJson: true,
    },
    {
      name: "notarytool deterministic Invalid rejection is never retried",
      steps: [{ code: 0, output: invalidJson }],
      args: [
        "notarytool",
        "submit",
        "/tmp/Paseo.zip",
        "--apple-id",
        "id",
        "--wait",
        "--output-format",
        "json",
      ],
      expected: 0,
      expectedCalls: [
        [
          "notarytool",
          "submit",
          "/tmp/Paseo.zip",
          "--apple-id",
          "id",
          "--wait",
          "--output-format",
          "json",
        ],
      ],
      expectCleanJson: true,
    },
    {
      name: "notarytool bad credentials error is never retried",
      steps: [{ code: 1, output: "Error: HTTP status code: 401. Invalid credentials." }],
      args: [
        "notarytool",
        "submit",
        "/tmp/Paseo.zip",
        "--apple-id",
        "id",
        "--wait",
        "--output-format",
        "json",
      ],
      expected: 1,
      expectedCalls: [
        [
          "notarytool",
          "submit",
          "/tmp/Paseo.zip",
          "--apple-id",
          "id",
          "--wait",
          "--output-format",
          "json",
        ],
      ],
      expectPattern: /Invalid credentials/,
    },
  ];
  for (const scenario of cases) {
    await t.test(scenario.name, () => {
      const directory = mkdtempSync(join(tmpdir(), "xcrun-retry-"));
      try {
        const statePath = join(directory, "state.json");
        const realXcrun = join(directory, "real-xcrun");
        const wrapperPath = join(directory, "xcrun");
        writeFileSync(wrapperPath, wrapperSource, { mode: 0o755 });
        writeFileSync(join(directory, "sleep"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
        writeFileSync(statePath, JSON.stringify({ steps: scenario.steps, calls: [] }));
        writeFileSync(
          realXcrun,
          `#!/usr/bin/env node
const fs = require("node:fs");
const state = JSON.parse(fs.readFileSync(process.env.XCRUN_STATE, "utf8"));
state.calls.push(process.argv.slice(2));
const next = state.steps.shift();
fs.writeFileSync(process.env.XCRUN_STATE, JSON.stringify(state));
if (!next) process.exit(99);
process.stdout.write(next.output + "\\n");
process.exit(next.code);
`,
          { mode: 0o755 },
        );
        const result = spawnSync("bash", [wrapperPath, ...scenario.args], {
          encoding: "utf8",
          env: {
            ...process.env,
            PASEO_REAL_XCRUN: realXcrun,
            XCRUN_STATE: statePath,
            PATH: `${directory}:${process.env.PATH}`,
          },
          timeout: 5000,
        });
        assert.equal(result.status, scenario.expected, result.stdout + result.stderr);
        const state = JSON.parse(readFileSync(statePath, "utf8"));
        assert.deepEqual(state.calls, scenario.expectedCalls);
        if (scenario.expectCleanJson) {
          // @electron/notarize merges stdout and stderr before calling JSON.parse.
          const parsed = JSON.parse((result.stdout + result.stderr).trim());
          assert.equal(parsed.id, "ee2872f3-65d9-49f7-b2b5-adcdfe2db6ba");
        }
        if (scenario.expectPattern) {
          assert.match(result.stdout + result.stderr, scenario.expectPattern);
        }
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });
  }
});

// GitHub retires macOS 14 on 2026-11-02; brownouts already reject these jobs.
test("workflows avoid retired macOS 14 runners", () => {
  for (const path of filesUnder(".github/workflows", (candidate) => /\.ya?ml$/.test(candidate))) {
    assert.doesNotMatch(
      readFileSync(new URL(path, repoRoot), "utf8"),
      /macos-14(?:-large|-xlarge)?\b/,
      path,
    );
  }
});

test("macOS jobs use latest runners while preserving release architectures", () => {
  for (const [workflow, jobId] of [
    [ciWorkflowPath, "server-tests-macos"],
    [nixWorkflowPath, "build-desktop-darwin"],
  ]) {
    assert.match(
      jobBlocks(readFileSync(workflow, "utf8")).get(jobId).join("\n"),
      /^    runs-on: macos-latest$/m,
    );
  }
  const release = readFileSync(new URL(".github/workflows/desktop-release.yml", repoRoot), "utf8");
  assert.match(release, /runner: macos-latest\n\s+electron_arch: arm64/);
  assert.doesNotMatch(release, /electron_arch: x64|publish-linux/);
});

test("Nix desktop packaging resolves the workspace-local builder", () => {
  const source = readFileSync(new URL("nix/desktop-package.nix", repoRoot), "utf8");
  assert.match(source, /Applications\/QianDaoLake\.app\/Contents\/MacOS\/QianDaoLake/);
  assert.match(source, /desktopName = "QianDaoLake";/);
  assert.match(source, /startupWMClass = "QianDaoLake";/);
  const invocation = source.match(/^\s+([^\n]*electron-builder) \\\n/m)?.[1];
  assert.ok(invocation, "Nix invokes the desktop packaging tool");
  const directory = mkdtempSync(join(tmpdir(), "nix-builder-resolution-"));
  try {
    const desktop = join(directory, "packages/desktop");
    mkdirSync(join(desktop, "node_modules/.bin"), { recursive: true });
    mkdirSync(join(desktop, "node_modules/electron-builder"));
    writeFileSync(
      join(desktop, "node_modules/electron-builder/package.json"),
      JSON.stringify({
        name: "electron-builder",
        version: "1.0.0",
        bin: { "electron-builder": "../.bin/electron-builder" },
      }),
    );
    writeFileSync(
      join(directory, "package.json"),
      JSON.stringify({ private: true, workspaces: ["packages/desktop"] }),
    );
    writeFileSync(
      join(desktop, "package.json"),
      JSON.stringify({
        name: "desktop-fixture",
        private: true,
        devDependencies: { "electron-builder": "1.0.0" },
      }),
    );
    writeFileSync(
      join(desktop, "node_modules/.bin/electron-builder"),
      '#!/bin/sh\nprintf "workspace-builder\\n"\n',
      { mode: 0o755 },
    );
    const result = spawnSync("sh", ["-c", `${invocation} --version`], {
      cwd: desktop,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), "workspace-builder");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("GitHub Actions are pinned to full commit SHAs", () => {
  for (const path of filesUnder(".github/workflows", (candidate) => candidate.endsWith(".yml"))) {
    const source = readFileSync(new URL(path, repoRoot), "utf8");
    for (const match of source.matchAll(/^\s*(?:-\s*)?uses:\s*(\S+)/gm)) {
      if (match[1].startsWith("./")) continue;
      assert.match(match[1], /@[0-9a-f]{40}$/, `${path}: ${match[1]}`);
    }
  }
});

test("the fork publishes only its daemon tarballs to GitHub Packages after install checks", () => {
  const workflow = readFileSync(
    new URL(".github/workflows/publish-daemon-npm.yml", repoRoot),
    "utf8",
  );
  assert.match(workflow, /scope: "@ggnoob-team"/);
  assert.match(workflow, /node scripts\/pack-github-daemon-packages\.mjs/);
  assert.match(
    workflow,
    /daemon-launch-contract\.test\.mjs[\s\S]*node scripts\/publish-github-daemon-packages\.mjs publish[\s\S]*node scripts\/publish-github-daemon-packages\.mjs verify/,
  );
  assert.doesNotMatch(
    workflow,
    /publish-release-packages|registry\.npmjs\.org|overwrite|\bDELETE\b/,
  );
});

test("daemon publication checks every tarball before filling gaps, and verifies matching retries without republishing", async (t) => {
  const { packages, lookup, publish, published, remote } = registryFixture(t);
  for (const pkg of packages) remote.set(pkg.name, pkg.integrity);
  remote.delete(packages[1].name);
  remote.delete(packages[5].name);
  const last = packages.at(-1);
  remote.set(last.name, "sha512-different");
  await assert.rejects(publishMissing(packages, { lookup, publish }), /paseo@1.2.3.*新版本号/);
  assert.deepEqual(published, []);
  remote.set(last.name, last.integrity);
  await publishMissing(packages, { lookup, publish });
  assert.deepEqual(published, [packages[1].name, packages[5].name]);
  await publishMissing(packages, { lookup, publish });
  assert.equal(published.length, 2);
  await verifyPackages(packages, lookup);
  remote.delete(last.name);
  await assert.rejects(verifyPackages(packages, lookup), /未找到/);
});

test("a concurrent GitHub Packages E409 is only recoverable for identical bytes", async (t) => {
  const { packages, lookup, remote } = registryFixture(t);
  const attempts = [];
  async function conflict(pkg) {
    attempts.push(pkg.name);
    remote.set(pkg.name, pkg === packages[0] ? pkg.integrity : "sha512-other");
    throw Object.assign(new Error("npm error code E409"), { stderr: "npm error code E409" });
  }
  await assert.rejects(
    publishMissing(packages, { lookup, publish: conflict }),
    /paseo-relay@1.2.3.*新版本号/,
  );
  assert.deepEqual(attempts, [packages[0].name, packages[1].name]);
  await assert.rejects(
    publishMissing(packages, {
      lookup: async () => {
        throw new Error("HTTP 403");
      },
      publish: conflict,
    }),
    /403/,
  );
  assert.equal(attempts.length, 2);
});

test("an npm retry never requests registry deletion even when desktop asset replacement was approved", () => {
  const [task] = plan({
    sha: "a".repeat(40),
    tag: "v1.2.3",
    selected: ["npm", "windows"],
    overwrite: true,
  });
  assert.deepEqual(task.inputs, {
    version: "1.2.3",
    publish: "true",
    approved_sha: "a".repeat(40),
  });
  assert.equal(supportsDispatch(task, "approved_sha:\n      overwrite:"), false);
  assert.equal(
    supportsDispatch(
      task,
      readFileSync(new URL(".github/workflows/publish-daemon-npm.yml", repoRoot), "utf8"),
    ),
    true,
  );
});

function registryFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "qdl-package-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const version = "1.2.3";
  for (const suffix of ["-highlight", "-relay", "-protocol", "-client", "-plugin", "-server", ""]) {
    writeFileSync(
      join(dir, `ggnoob-team-paseo${suffix}-${version}.tgz`),
      `sample tarball ${suffix}`,
    );
  }
  const packages = readPackages(dir, version);
  assert.equal(packages.length, 7);
  const remote = new Map();
  const published = [];
  return {
    packages,
    remote,
    published,
    lookup: async (pkg) => remote.get(pkg.name) ?? null,
    publish: async (pkg) => {
      published.push(pkg.name);
      remote.set(pkg.name, pkg.integrity);
    },
  };
}

test("release workflows attest binaries and publish separate checksums", () => {
  for (const [file, checksum] of [
    ["desktop-release.yml", "SHA256SUMS-desktop"],
    ["android-apk-release.yml", "SHA256SUMS-android.txt"],
  ]) {
    const workflow = readFileSync(new URL(`.github/workflows/${file}`, repoRoot), "utf8");
    assert.match(workflow, /attestations: write/);
    assert.match(workflow, /id-token: write/);
    assert.match(workflow, /actions\/attest-build-provenance@[a-f0-9]{40}\s+# /);
    assert.ok(workflow.includes(checksum));
    assert.match(workflow, /sha256/i);
  }
});

test("each desktop release job attests and checksums its uploaded assets", () => {
  const workflow = readFileSync(new URL(".github/workflows/desktop-release.yml", repoRoot), "utf8");
  const jobs = jobBlocks(workflow);
  for (const [job, suffix] of [
    ["publish-macos", "macos-"],
    ["publish-windows", "windows"],
  ]) {
    const source = jobs.get(job).join("\n");
    assert.match(source, /id-token: write/);
    assert.match(source, /attestations: write/);
    assert.match(source, /actions\/attest-build-provenance@[a-f0-9]{40}/);
    assert.ok(source.includes(`SHA256SUMS-desktop-${suffix}`));
    assert.match(source, /release-checksums\.mjs/);
    assert.match(source, /upload-release-assets\.mjs/);
  }
  for (const extension of ["dmg", "zip", "exe"]) {
    assert.ok(workflow.includes(`release/*.${extension}`));
  }
});

test("release attestation jobs require checkout to match the workflow commit", () => {
  for (const [file, names] of [
    ["desktop-release.yml", ["publish-macos", "publish-windows"]],
    ["android-apk-release.yml", ["publish-android-apk"]],
  ]) {
    const jobs = jobBlocks(readFileSync(new URL(`.github/workflows/${file}`, repoRoot), "utf8"));
    for (const name of names) {
      const job = jobs.get(name).join("\n");
      assert.match(job, /git rev-parse HEAD/);
      assert.match(job, /GITHUB_SHA/);
      assert.ok(job.indexOf("git rev-parse HEAD") < job.indexOf("attest-build-provenance"));
    }
  }
});

test("android release jobs check out the explicit tag ref and verify it before running release scripts", () => {
  const workflowSource = readFileSync(
    new URL(".github/workflows/android-apk-release.yml", repoRoot),
    "utf8",
  );
  const jobs = jobBlocks(workflowSource);
  const ensureRelease = jobs.get("ensure-release").join("\n");
  assert.match(
    ensureRelease,
    /^\s+ref: \$\{\{ startsWith\(env\.SOURCE_TAG, 'refs\/tags\/'\) && env\.SOURCE_TAG \|\| format\('refs\/tags\/\{0\}', env\.SOURCE_TAG\) \}\}$/m,
    "ensure-release",
  );
  const publishAndroid = jobs.get("publish-android-apk").join("\n");
  assert.match(publishAndroid, /^\s+ref: \$\{\{ env\.CHECKOUT_REF \}\}$/m, "publish-android-apk");
  assert.match(
    workflowSource,
    /^\s+CHECKOUT_REF: \$\{\{ github\.event_name == 'workflow_dispatch' && \(github\.event\.inputs\.checkout_ref \|\| \(startsWith\(github\.event\.inputs\.tag, 'refs\/tags\/'\) && github\.event\.inputs\.tag \|\| format\('refs\/tags\/\{0\}', github\.event\.inputs\.tag\)\)\) \|\| github\.ref \}\}$/m,
  );

  const verifyStep = ensureRelease.indexOf("Verify checkout is the release tag");
  assert.ok(verifyStep >= 0, "ensure-release verifies the checkout");
  const verifyScript = ensureRelease.slice(
    verifyStep,
    ensureRelease.indexOf("- name:", verifyStep + 1),
  );
  assert.match(verifyScript, /git rev-parse HEAD/);
  assert.ok(verifyScript.includes('git rev-parse "refs/tags/${SOURCE_TAG#refs/tags/}^{commit}"'));
  assert.ok(verifyStep < ensureRelease.indexOf("emit-release-env.mjs"));
});

test("CI runs release checksum tests", () => {
  const ci = readFileSync(ciWorkflowPath, "utf8");
  assert.match(ci, /Validate CI contracts\n\s*run:.*scripts\/release-checksums\.test\.mjs/);
});

test("desktop rollout validates the release tag before changing manifests", () => {
  const jobs = jobBlocks(
    readFileSync(new URL(".github/workflows/desktop-release.yml", repoRoot), "utf8"),
  );
  for (const name of ["publish-macos", "publish-windows", "finalize-rollout"]) {
    const source = jobs.get(name).join("\n");
    assert.match(source, /git rev-parse.*SOURCE_TAG/);
    assert.ok(
      source.indexOf("git rev-parse") <
        (name === "finalize-rollout"
          ? source.indexOf("gh release delete-asset")
          : source.indexOf("attest-build-provenance")),
    );
  }
});

test("desktop attestation runs after release asset upload", () => {
  const jobs = jobBlocks(
    readFileSync(new URL(".github/workflows/desktop-release.yml", repoRoot), "utf8"),
  );
  for (const name of ["publish-macos", "publish-windows"]) {
    const source = jobs.get(name).join("\n");
    assert.ok(
      source.indexOf("upload-release-assets.mjs") < source.indexOf("attest-build-provenance"),
    );
    assert.match(source, /SOURCE_TAG#refs\/tags\//);
  }
});

test("no Nix workflow can write to the repository or self-heal the hash", () => {
  assert.equal(
    existsSync(new URL(".github/workflows/nix-update-hash.yml", repoRoot)),
    false,
    ".github/workflows/nix-update-hash.yml must not exist",
  );

  const nixWorkflows = [];
  for (const path of filesUnder(".github/workflows", (candidate) => /\.ya?ml$/.test(candidate))) {
    const source = readFileSync(new URL(path, repoRoot), "utf8");
    if (!/\bnix build\b/.test(source)) continue;
    nixWorkflows.push(path);

    const topLevel = source.split(/\njobs:\r?\n/, 1)[0];
    const permBlock = topLevel.match(/^permissions:\s*\n((?:[ \t]+[^\n]+\n?)*)/m);
    assert.ok(permBlock, `${path} must declare top-level permissions`);
    const permLines = permBlock[1]
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    assert.deepEqual(permLines, ["contents: read"], `${path} must have contents: read only`);
    assert.doesNotMatch(source, /^[ \t]+permissions:/m, `${path} must not override permissions`);
    assert.doesNotMatch(source, /actions\/create-github-app-token/, path);
    assert.doesNotMatch(source, /\bgit\s+push\b/, path);
  }
  assert.ok(nixWorkflows.length > 0, "expected at least one Nix build workflow");

  const nixWorkflow = readFileSync(nixWorkflowPath, "utf8");
  assert.doesNotMatch(nixWorkflow, /update-nix\.sh|fix-lockfile\.mjs|actions\/setup-node/);
});

test("ci.yml verifies nix/npm-deps.hash when Nix inputs change", () => {
  const ci = readFileSync(ciWorkflowPath, "utf8");
  const quality = jobBlocks(ci).get("quality").join("\n");
  assert.match(quality, /uses: cachix\/install-nix-action@[0-9a-f]{40}/);
  assert.match(quality, /run: \.\/scripts\/update-nix\.sh --check$/m);
  const nixInstallStep = quality.match(
    /- name: Install Nix\n\s+if: \$\{\{ (.+) \}\}\n\s+uses: cachix\/install-nix-action/,
  );
  assert.ok(nixInstallStep, "quality installs Nix for nix_hash");
  assert.match(nixInstallStep[1], /needs\.changes\.outputs\.nix_hash != 'false'/);
});

test("every installable lockfile entry can be fetched by Nix", () => {
  const lockfile = JSON.parse(readFileSync(new URL("package-lock.json", repoRoot), "utf8"));
  const incomplete = [];
  for (const [key, entry] of Object.entries(lockfile.packages ?? {})) {
    if (!key.includes("node_modules/") || entry.link || entry.inBundle) continue;
    const hasHttpUrl = typeof entry.resolved === "string" && /^https?:\/\//.test(entry.resolved);
    const hasIntegrity = typeof entry.integrity === "string" && entry.integrity.length > 0;
    if (!hasHttpUrl || !hasIntegrity) {
      incomplete.push(key);
    }
  }
  assert.equal(
    incomplete.length,
    0,
    `package-lock.json entries cannot be fetched by Nix (${incomplete.join(", ")}). Run: node scripts/fix-lockfile.mjs`,
  );
});

test("update-nix.sh --check reports the exact expected hash when stale without mutating the lockfile", () => {
  const scriptSource = readFileSync(new URL("scripts/update-nix.sh", repoRoot), "utf8");
  const directory = mkdtempSync(join(tmpdir(), "update-nix-check-"));
  try {
    mkdirSync(join(directory, "scripts"), { recursive: true });
    mkdirSync(join(directory, "nix"), { recursive: true });
    mkdirSync(join(directory, "bin"), { recursive: true });

    writeFileSync(join(directory, "scripts/update-nix.sh"), scriptSource, { mode: 0o755 });
    writeFileSync(
      join(directory, "scripts/fix-lockfile.mjs"),
      'throw new Error("fix-lockfile.mjs must not run in --check mode");\n',
    );
    writeFileSync(
      join(directory, "flake.lock"),
      JSON.stringify({
        nodes: { nixpkgs: { locked: { owner: "NixOS", repo: "nixpkgs", rev: "abc" } } },
      }),
    );
    const lockContent = JSON.stringify({ lockfileVersion: 3, packages: {} }) + "\n";
    writeFileSync(join(directory, "package-lock.json"), lockContent);
    writeFileSync(join(directory, "bin/nix"), '#!/bin/sh\nprintf "sha256-expectedHash123=\\n"\n', {
      mode: 0o755,
    });

    const env = { ...process.env, PATH: `${join(directory, "bin")}:${process.env.PATH}` };
    const scriptPath = join(directory, "scripts/update-nix.sh");

    writeFileSync(join(directory, "nix/npm-deps.hash"), "sha256-staleHash000=\n");
    const stale = spawnSync("bash", [scriptPath, "--check"], { encoding: "utf8", env });
    assert.notEqual(stale.status, 0);
    assert.match(stale.stdout + stale.stderr, /sha256-staleHash000=/);
    assert.match(stale.stdout + stale.stderr, /sha256-expectedHash123=/);
    assert.match(stale.stdout + stale.stderr, /\.\/scripts\/update-nix\.sh/);
    assert.equal(readFileSync(join(directory, "package-lock.json"), "utf8"), lockContent);

    writeFileSync(join(directory, "nix/npm-deps.hash"), "sha256-expectedHash123=\n");
    const fresh = spawnSync("bash", [scriptPath, "--check"], { encoding: "utf8", env });
    assert.equal(fresh.status, 0, fresh.stdout + fresh.stderr);
    assert.equal(readFileSync(join(directory, "package-lock.json"), "utf8"), lockContent);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Nightly iOS keeps the retry lane and gives ASC processing a 60-minute budget", () => {
  const easNightlyParsed = loadWorkflowYaml("packages/app/.eas/workflows/nightly-ios.yml");
  assert.equal(easNightlyParsed.jobs.distribute_ios.params.wait_processing_timeout_seconds, 3600);
  assert.ok(easNightlyParsed.jobs.check_review.outputs.status);
  assert.ok(easNightlyParsed.jobs.check_review.outputs.target_build_number);
  assert.equal(easNightlyParsed.jobs.check_review.outputs.should_build, undefined);
  assert.equal(easNightlyParsed.jobs.check_review.outputs.should_distribute_existing, undefined);

  const distributeExisting = easNightlyParsed.jobs.distribute_existing_ios;
  assert.ok(distributeExisting, "nightly-ios.yml defines distribute_existing_ios recovery job");
  assert.deepEqual(distributeExisting.needs, ["check_review"]);
  assert.equal(
    distributeExisting.env?.APP_BUILD_VERSION,
    "${{ needs.check_review.outputs.target_build_number }}",
  );
  assert.equal(distributeExisting.env?.TESTFLIGHT_CHANGELOG, "${{ inputs.changelog }}");
  const distributeRunStep = distributeExisting.steps.find((step) =>
    step.run?.includes("distribute_existing_nightly_build"),
  );
  assert.ok(distributeRunStep, "distribute_existing_ios invokes Fastlane recovery lane");
  assert.doesNotMatch(distributeRunStep.run, /\$\{\{\s*inputs\.changelog\s*\}\}/);

  const verifyJob = easNightlyParsed.jobs.verify_beta_state;
  assert.deepEqual(verifyJob.after, [
    "check_review",
    "build_ios",
    "distribute_ios",
    "distribute_existing_ios",
  ]);
  assert.equal(verifyJob.needs, undefined);
  for (const [jobId, job] of Object.entries(easNightlyParsed.jobs)) {
    if (typeof job.if === "string") {
      assert.ok(
        job.if.length <= 250,
        `EAS workflow job ${jobId} if condition exceeds 250-char schema limit (${job.if.length})`,
      );
    }
  }
});

test("release console dispatches only selected targets at the approved revision", () => {
  const source = { tag: "v1.2.3", sha: "a".repeat(40) };
  const keys = Object.keys(targets);
  assert.equal(keys.includes("docker"), false);
  assert.throws(() => plan({ ...source, selected: ["web", "docker"] }), /请选择有效的发布项/);
  for (let mask = 1; mask < 2 ** keys.length; mask++) {
    const selected = keys.filter((_, i) => mask & (1 << i));
    const tasks = plan({ ...source, selected });
    assert.deepEqual(
      tasks.flatMap((t) => (t.key === "desktop" ? ["windows", "macos"] : [t.key])).sort(),
      selected.sort(),
    );
    for (const task of tasks) {
      assert.equal(task.tag, source.tag);
      if (["harmony", "apk"].includes(task.key)) {
        assert.equal(task.file, undefined);
        assert.equal(task.local, true);
        continue;
      }
      assert.equal(task.ref, "main");
      assert.equal(task.inputs.approved_sha ?? task.inputs.checkout_ref, source.sha);
      const workflow = readFileSync(new URL(`.github/workflows/${task.file}`, repoRoot), "utf8");
      for (const key of Object.keys(task.inputs))
        assert.match(workflow, new RegExp(`^      ${key}:`, "m"));
      if (task.file === "desktop-release.yml") {
        assert.equal(task.inputs.publish, String(task.key === "desktop"));
        assert.equal(task.inputs.platform, task.key === "desktop" ? "all" : task.key);
      }
    }
  }
  for (const selected of [[], ["web", "web"], ["__proto__"], ["unlisted"], ["web", "ios"]])
    assert.throws(() => plan({ ...source, selected }));
  assert.throws(() => plan({ ...source, tag: "main", selected: ["web"] }));
});

test("release console never treats a dispatch or another revision as a successful publication", () => {
  const task = { runId: 2, sha: "a".repeat(40), file: "deploy-app.yml" };
  const run = {
    id: 2,
    head_sha: task.sha,
    path: ".github/workflows/deploy-app.yml",
    status: "completed",
    conclusion: "success",
    event: "workflow_dispatch",
  };
  assert.equal(checkRun(task, run), true);
  assert.equal(checkRun(task, { ...run, status: "queued" }), false);
  for (const change of [
    { id: 3 },
    { head_sha: "b".repeat(40) },
    { conclusion: "failure" },
    { conclusion: "cancelled" },
    { path: "other" },
  ])
    assert.throws(() => checkRun(task, { ...run, ...change }));
  const release = {
    tag_name: "v1.2.3",
    assets: [{ name: "paseo-1.2.3-arm64.apk", size: 23, state: "uploaded" }],
  };
  verifyAssets("apk", release, "v1.2.3");
  assert.throws(() => verifyAssets("desktop", release, "v1.2.3"));
  assert.throws(() => verifyAssets("apk", { ...release, draft: true }, "v1.2.3"));
  assert.throws(() => verifyAssets("apk", release, "v1.2.4"));
});

const reviewed = { proof: "checked", mode: "remote" };
function simulated(instances = []) {
  return {
    inspect: async ({ tag, selected }) => ({
      tag,
      selected,
      proof: reviewed.proof,
      remote: { main: "a".repeat(40), version: "0.1.0", assets: [], pulls: [] },
      local: { stamp: "initial", canPush: true, changes: [] },
      instances,
    }),
    prepare: async () => "a".repeat(40),
  };
}
test("release console persists batches, binds exact run IDs, isolates failures and never retries ambiguous dispatch", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "release-test-"));
  const path = join(dir, "db");
  const input = {
    ...reviewed,
    tag: "v1.0.0",
    sha: "a".repeat(40),
    confirm: "v1.0.0",
    batch: randomUUID(),
    selected: ["web", "npm", "windows"],
  };
  const sent = [];
  const remote = {
    source: async () => {},
    dispatch: async (task) => {
      sent.push(task);
      if (task.key === "windows") throw new Error("timeout");
      return sent.length;
    },
    run: async (id) => ({
      id,
      head_sha: input.sha,
      event: "workflow_dispatch",
      status: "completed",
      conclusion: "success",
      path: `.github/workflows/${sent[id - 1].file}`,
    }),
    verify: async (task) => {
      if (task.key === "npm") throw new Error("registry unavailable");
      return "ok";
    },
  };
  let db = store(path, remote, simulated());
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true });
  });
  await db.enqueue(input);
  await db.enqueue(input);
  await assert.rejects(db.enqueue({ ...input, batch: randomUUID() }));
  await db.tick();
  await db.tick();
  assert.deepEqual(
    db.history().map((x) => x.state),
    ["unknown", "running", "running", "success"],
  );
  db.close();
  db = store(path, remote, simulated());
  await db.tick();
  await db.tick();
  assert.deepEqual(
    sent.map((task) => task.key),
    ["web", "npm", "windows"],
  );
  assert.deepEqual(
    db.history().map((x) => x.state),
    ["unknown", "failure", "success", "success"],
  );
  assert.deepEqual(
    db.events(2).map((x) => x.state),
    ["queued", "dispatching", "running", "checking", "success"],
  );
  assert.match(db.history()[1].detail, /registry unavailable/);
});

test("release console surfaces an Actions wait and follows the same run after approval", async (t) => {
  const input = {
    ...reviewed,
    tag: "v1.0.0",
    sha: "a".repeat(40),
    confirm: "v1.0.0",
    batch: randomUUID(),
    selected: ["web"],
  };
  const run = {
    id: 17,
    head_sha: input.sha,
    event: "workflow_dispatch",
    status: "waiting",
    path: ".github/workflows/deploy-app.yml",
  };
  const db = store(
    ":memory:",
    {
      source: async () => {},
      dispatch: async () => run.id,
      run: async () => run,
      verify: async () => "ok",
    },
    simulated(),
  );
  t.after(() => db.close());
  await db.enqueue(input);
  await db.tick();
  await db.tick();
  await db.tick();
  const [waiting] = db.history();
  assert.equal(waiting.state, "waiting");
  assert.equal(waiting.runId, 17);
  assert.match(waiting.detail, /查看等待原因/);
  await assert.rejects(db.enqueue({ ...input, batch: randomUUID() }), /已有任务执行中/);
  run.status = "completed";
  run.conclusion = "success";
  await db.tick();
  assert.deepEqual(
    db.events(waiting.id).map((event) => event.state),
    ["queued", "dispatching", "running", "waiting", "checking", "success"],
  );
});

test("release console requires login, same origin and confirmation, revokes old sessions after a password change", async (t) => {
  const remote = {
    snapshot: async () => ({ at: Date.now(), tags: [] }),
    source: async () => {},
    dispatch: async () => 101,
  };
  const db = store(":memory:", remote, simulated());
  const password = randomUUID();
  await initialize(db, password);
  const { server } = application(db, remote);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    db.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = "";
  function request(path, body, site = origin) {
    return fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", origin: site, "X-QDL": "1", cookie },
      body: JSON.stringify(body),
    });
  }
  assert.equal((await request("/state")).status, 401);
  assert.equal((await request("/publish", {})).status, 401);
  for (const path of ["/apk/review", "/apk/finish", "/notes/recheck"])
    assert.equal((await request(path, { id: 1 })).status, 401);
  assert.equal(
    (await request("/login", { username: "release-admin", password: "wrong" })).status,
    401,
  );
  const login = await request("/login", { username: "release-admin", password });
  assert.equal(login.status, 200);
  const header = login.headers.get("set-cookie");
  assert.match(header, /HttpOnly; Secure; SameSite=Strict/);
  cookie = header.split(";")[0];
  assert.equal((await request("/state")).status, 200);
  const input = {
    ...reviewed,
    tag: "v1.0.0",
    sha: "a".repeat(40),
    batch: randomUUID(),
    selected: ["web"],
  };
  assert.equal((await request("/publish", input, "https://example.org")).status, 400);
  assert.equal((await request("/publish", input)).status, 400);
  assert.equal(
    (await request("/publish", { ...input, selected: ["docker"], confirm: input.tag })).status,
    400,
  );
  assert.equal(db.history().length, 0);
  assert.equal((await request("/publish", { ...input, confirm: input.tag })).status, 202);
  assert.equal(db.history()[0].target, "web");
  assert.equal(
    (
      await request("/record", {
        target: "harmony",
        tag: "v1.0.1",
        state: "review",
        detail: "invitation",
      })
    ).status,
    201,
  );
  assert.equal(db.history()[0].state, "review");
  assert.equal((await request("/password", { password, next: randomUUID() })).status, 200);
  assert.equal((await request("/state")).status, 401);
});

test("release approval binds main, overwrite, selected targets and the local snapshot", async () => {
  const tag = "v1.0.0";
  const check = await simulated().inspect({ tag, selected: ["web"] });
  assert.throws(() => approve({ ...reviewed, proof: "old" }, check), /重新预检/);
  assert.throws(() => approve({ ...reviewed, install: ["root"] }, check), /安装用户/);
  assert.throws(() => approve(reviewed, { ...check, blocked: "AGC 未授权" }), /AGC 未授权/);
  check.remote.existing = "b".repeat(40);
  assert.throws(() => approve({ ...reviewed, confirmOverwrite: tag }, check), /禁止移动/);
  check.remote.existing = check.remote.main;
  check.remote.version = "1.0.0";
  assert.throws(() => approve(reviewed, check), /单独确认/);
  assert.equal(approve({ ...reviewed, confirmOverwrite: tag }, check).overwrite, true);
  check.local.changes = [" M app.js"];
  assert.throws(
    () => approve({ ...reviewed, mode: "push", confirmOverwrite: tag }, check),
    /禁止移动/,
  );
});
test("MCP only submits proposals, never grants approval or starts the worker", async (t) => {
  const db = store(":memory:", {}, simulated());
  t.after(() => db.close());
  const proposal = await agentRequest(db, "release_create", {
    tag: "v1.0.0",
    selected: ["apk", "npm"],
    install: ["root"],
  });
  assert.equal(proposal.state, "approval");
  assert.equal(db.drafts().length, 1);
  await assert.rejects(agentRequest(db, "publish", {}), /不允许/);
  await assert.rejects(agentRequest(db, "release_create", { tag: "v1.0.0", selected: ["docker"] }));
  await db.tick();
  assert.deepEqual(db.history(), []);
});
function harmonyFixture(t, appids = [{ key: "QianDaoLake", value: "1234567890123456789" }]) {
  const dir = mkdtempSync(join(tmpdir(), "harmony-config-"));
  const path = join(dir, "test.sqlite");
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const account = {
    key_id: "qa-key-987654321",
    sub_account: "1000987654321",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
    token_uri: "https://example.invalid/token",
  };
  const calls = [];
  const config = {
    key: randomBytes(32),
    request: async (url, options) => {
      assert.equal(url.origin, "https://connect-api.cloud.huawei.com");
      assert.equal(options.redirect, "error");
      const [header, payload, signature] = options.headers.Authorization.slice(
        "Bearer ".length,
      ).split(".");
      assert.equal(JSON.parse(Buffer.from(header, "base64url")).kid, account.key_id);
      assert.equal(JSON.parse(Buffer.from(payload, "base64url")).iss, account.sub_account);
      assert.equal(
        verify(
          "sha256",
          Buffer.from(`${header}.${payload}`),
          { key: publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 },
          Buffer.from(signature, "base64url"),
        ),
        true,
      );
      calls.push([options.method, url.pathname]);
      if (url.pathname === "/api/publish/v2/appid-list") {
        assert.equal(url.searchParams.get("packageName"), "sh.paseo.app");
        assert.equal(url.searchParams.has("appId"), false);
        assert.equal(url.searchParams.get("packageTypes"), "7");
        return Response.json({
          ret: { code: 0 },
          appids,
        });
      }
      assert.equal(options.headers.appId, "1234567890123456789");
      if (url.pathname === "/api/publish/v3/version/brief-info/list")
        return Response.json({
          ret: { code: 0 },
          versionList: [{ packageList: [{ versionCode: 14009, versionName: "0.14.9" }] }],
        });
      assert.equal(url.pathname, "/api/app-test/v1/test-group/list");
      assert.equal(url.searchParams.get("groupType"), "0");
      return Response.json({
        rtnCode: 0,
        groups: [
          { groupId: "group-1", groupName: "原测试组", groupType: 0, addedTestersNum: 12 },
          { groupId: "internal", groupName: "内部", groupType: 1 },
        ],
      });
    },
  };
  const open = () => store(path, {}, simulated(), config);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { account, open, calls, path, config };
}

test("Harmony service account discovery is read-only and encrypted settings survive a restart without exposing keys", async (t) => {
  const { account, open, calls, path } = harmonyFixture(t);
  let db = open();
  t.after(() => db.close());
  const input = { revision: null, account };
  assert.deepEqual(db.harmony.status(), { configured: false, revision: null });
  const result = await db.harmony.check(input);
  assert.equal(result.appId, "1234567890123456789");
  assert.deepEqual(result.groups, [{ groupId: "group-1", groupName: "原测试组" }]);
  assert.equal(db.harmony.status().configured, false);
  assert.deepEqual(calls, [
    ["GET", "/api/publish/v2/appid-list"],
    ["POST", "/api/publish/v3/version/brief-info/list"],
    ["GET", "/api/app-test/v1/test-group/list"],
  ]);
  const save = { ...input, appId: result.appId, groupId: "group-1" };
  const saved = await db.harmony.save(save);
  assert.equal(saved.configured, true);
  assert.equal(saved.groupName, "原测试组");
  assert.deepEqual(db.history(), []);
  db.close();
  db = open();
  assert.deepEqual(db.harmony.status(), saved);
  const recheck = await db.harmony.check({ revision: saved.revision });
  assert.equal(recheck.appId, result.appId);
  const exposed = JSON.stringify({
    result,
    saved,
    recheck,
    db: readFileSync(path).toString("latin1"),
  });
  for (const field of [
    account.key_id,
    account.sub_account,
    "PRIVATE KEY",
    "Bearer ",
    account.private_key.split("\n")[1],
  ])
    assert.equal(exposed.includes(field), false);
  await assert.rejects(db.harmony.save(save), /已变化/);
  assert.throws(() => db.harmony.remove({ revision: saved.revision }), /确认/);
  assert.equal(
    db.harmony.remove({ revision: saved.revision, confirm: saved.appId }).configured,
    false,
  );
  assert.equal(db.harmony.status().configured, false);
});

test("Harmony uses the App ID from the bundle-scoped query, not the display name, and rejects ambiguous matches", async (t) => {
  const appId = "1234567890123456789";
  const pairs = [
    { key: "千岛湖", value: appId },
    { key: "QianDaoLake", value: appId },
  ];
  const { account, open, calls } = harmonyFixture(t, pairs);
  const db = open();
  t.after(() => db.close());
  const input = { revision: null, account };
  assert.equal((await db.harmony.check(input)).appId, appId);
  pairs.push({ key: "另一应用", value: "9876543210" });
  await assert.rejects(db.harmony.check(input), /多个 App ID/);
  await assert.rejects(db.harmony.check({ ...input, appId: "123" }), /不属于/);
  assert.equal((await db.harmony.check({ ...input, appId })).appId, appId);
  pairs.length = 0;
  await assert.rejects(db.harmony.check({ ...input, appId }), /未返回/);
  pairs.push({ key: "千岛湖", value: 123 });
  await assert.rejects(db.harmony.check(input), /格式/);
  assert.equal(calls.filter(([, path]) => path.endsWith("/test-group/list")).length, 2);
  assert.equal(db.harmony.status().configured, false);
});

test("Harmony rejects malformed credentials, unrelated apps, stale groups and revoked access without replacing the saved account", async (t) => {
  const { account, open, config, calls } = harmonyFixture(t);
  const db = open();
  t.after(() => db.close());
  const input = { revision: null, account, appId: "1234567890123456789", groupId: "group-1" };
  await assert.rejects(
    db.harmony.check({ ...input, account: { client_id: "123", client_secret: "invalid" } }),
    /Service Account/,
  );
  await assert.rejects(
    db.harmony.check({ ...input, account: { ...account, private_key: "invalid" } }),
    /私钥/,
  );
  assert.equal(calls.length, 0);
  await assert.rejects(db.harmony.save({ ...input, appId: "123" }), /sh.paseo.app/);
  await assert.rejects(db.harmony.save({ ...input, groupId: "internal" }), /群组/);
  const saved = await db.harmony.save(input);
  const next = { ...input, revision: saved.revision };
  config.request = async () => new Response("private error", { status: 403 });
  await assert.rejects(db.harmony.save(next), /403/);
  assert.deepEqual(db.harmony.status(), saved);
  assert.deepEqual(db.history(), []);
});

test("only the logged-in portal can manage Harmony credentials; no key is returned or exposed through MCP", async (t) => {
  const { open, account, calls } = harmonyFixture(t);
  const db = open();
  const password = randomUUID();
  await initialize(db, password);
  const { server } = application(db, { snapshot: async () => ({ at: Date.now(), tags: [] }) });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    db.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = "";
  const request = (path, body, site = origin) =>
    fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", origin: site, "X-QDL": "1", cookie },
      body: JSON.stringify(body),
    });
  const input = { revision: null, account, appId: "1234567890123456789", groupId: "group-1" };
  assert.match(await (await request("/harmony")).text(), /id="login"/);
  assert.equal((await request("/harmony/status")).status, 401);
  assert.equal((await request("/harmony/signing")).status, 401);
  assert.equal((await request("/harmony/hap/1")).status, 401);
  assert.equal((await request("/harmony/signing/save", {})).status, 401);
  assert.equal((await request("/harmony/save", input)).status, 401);
  assert.equal(calls.length, 0);
  const login = await request("/login", { username: "release-admin", password });
  cookie = login.headers.get("set-cookie").split(";")[0];
  const page = await (await request("/harmony")).text();
  assert.match(page, /id="harmonyForm"/);
  assert.match(page, /id="signForm"/);
  assert.equal((await request("/harmony/signing/save", {}, "https://example.org")).status, 400);
  assert.equal((await request("/harmony/signing/save", {})).status, 400);
  assert.deepEqual(await (await request("/harmony/signing")).json(), {
    configured: false,
    revision: null,
  });
  assert.equal((await request("/harmony/check", input, "https://example.org")).status, 400);
  assert.equal((await request("/harmony/check", input)).status, 200);
  const saved = await request("/harmony/save", input);
  assert.equal(saved.status, 200);
  assert.match(saved.headers.get("cache-control"), /no-store/);
  const status = await (await request("/harmony/status")).json();
  assert.equal(status.configured, true);
  assert.deepEqual(await saved.json(), status);
  const state = await (await request("/state")).text();
  const responses = JSON.stringify({
    state,
    status,
    logs: await agentRequest(db, "release_logs", {}),
  });
  for (const field of [account.key_id, account.sub_account, "PRIVATE KEY", "Bearer "])
    assert.equal(responses.includes(field), false);
  await assert.rejects(agentRequest(db, "harmony/save", input), /不允许/);
  assert.equal(
    (await request("/harmony/remove", { revision: status.revision, confirm: status.appId })).status,
    200,
  );
  assert.equal((await (await request("/harmony/status")).json()).configured, false);
});

test("Harmony preflight uses the saved group and refuses stale release plans or a missing encryption key", async (t) => {
  const { account, config } = harmonyFixture(t);
  let value,
    busy = false;
  const storage = {
    get: () => value,
    put: (_key, next) => {
      value = next;
    },
    busy: () => busy,
  };
  const manager = harmonyAccount(storage, config);
  const input = { revision: null, account, appId: "1234567890123456789", groupId: "group-1" };
  assert.throws(() => manager.client(), /未授权/);
  await assert.rejects(harmonyAccount(storage, {}).save(input), /加密密钥/);
  await assert.rejects(
    manager.save(input, () => false),
    /登录已过期/,
  );
  assert.equal(manager.status().configured, false);
  const saved = await manager.save(input);
  const approved = await manager.client().check("v0.14.10");
  assert.deepEqual(approved, {
    appId: input.appId,
    groupId: "group-1",
    groupName: "原测试组",
    revision: saved.revision,
  });
  await assert.rejects(manager.client().check("v0.14.9"), /更高/);
  busy = true;
  await assert.rejects(manager.save({ ...input, revision: saved.revision }), /上传鸿蒙/);
  assert.throws(
    () => manager.remove({ revision: saved.revision, confirm: input.appId }),
    /上传鸿蒙/,
  );
  busy = false;
  await manager.save({ ...input, revision: saved.revision });
  await assert.rejects(manager.client().submit({ tag: "v0.14.10", group: approved }), /已变化/);
  assert.throws(() => harmonyAccount(storage, { key: randomBytes(32) }).status(), /无法解密/);
});

test("local APK and HarmonyOS skip Actions; submission stays in review until AGC confirms activation", async (t) => {
  const built = [];
  const ops = {
    ...simulated(),
    build: async (task) => {
      built.push(task.key);
      return task.key === "harmony" ? { versionId: "123" } : null;
    },
    review: async () => reviewResult(4),
  };
  const db = store(":memory:", {}, ops);
  t.after(() => db.close());
  await db.enqueue({
    ...reviewed,
    tag: "v1.0.0",
    confirm: "v1.0.0",
    batch: randomUUID(),
    selected: ["apk", "harmony"],
    portal: true,
  });
  for (let n = 0; n < 5; n++) await db.tick();
  assert.deepEqual(built, ["apk", "harmony"]);
  assert.deepEqual(db.downloads(), { apk: "v1.0.0" });
  assert.deepEqual(
    db.history().map((r) => r.state),
    ["review", "success", "success"],
  );
  assert.equal(reviewResult(3)[0], "review");
  assert.equal(reviewResult(1)[0], "failure");
  assert.equal(reviewResult(0)[0], "success");
});
test("global npm refreshes stale ETARGET metadata once without switching registry, files or prefix", async () => {
  const opts = {
    user: "agent",
    npm: "/opt/node/bin/npm",
    prefix: "/opt/node",
    dir: "/temp",
    files: ["/temp/server.tgz", "/temp/cli.tgz"],
    env: { PATH: "/opt/node/bin" },
  };
  const calls = [];
  const missing = Object.assign(new Error("private stderr"), {
    code: 1,
    stderr:
      "npm error code ETARGET\nnpm error notarget No matching version found for @anthropic-ai/claude-agent-sdk@0.3.354.\nnpm error more private stderr",
  });
  await installGlobal(opts, async (bin, args, options) => {
    calls.push(args);
    assert.equal(bin, opts.npm);
    assert.equal(options.cwd, opts.dir);
    assert.equal(options.env, opts.env);
    if (calls.length === 1) throw missing;
  });
  assert.equal(calls.length, 2);
  for (const args of calls) {
    assert.deepEqual(args.slice(0, 4), ["install", "-g", "--prefix", opts.prefix]);
    assert.deepEqual(args.slice(-2), opts.files);
    assert.equal(
      args.some((a) => a.startsWith("--registry")),
      false,
    );
  }
  assert(calls[1].includes("--prefer-online"));
  assert(!calls[1].includes("--prefer-offline"));
  let retries = 0;
  await assert.rejects(
    installGlobal(opts, async () => {
      retries++;
      throw missing;
    }),
    (e) =>
      e instanceof InputError &&
      e.message.includes("ETARGET") &&
      e.message.includes("@anthropic-ai/claude-agent-sdk@0.3.354") &&
      !e.message.includes("private"),
  );
  assert.equal(retries, 2);
});

test("global npm does not replay unrelated failures or print private logs", async () => {
  const opts = {
    user: "agent",
    npm: "/node/npm",
    prefix: "/node",
    dir: "/tmp",
    files: ["file.tgz"],
    env: {},
  };
  for (const code of ["EACCES", "ENOSPC", "E401", "EINTEGRITY", "ECONNRESET"]) {
    let attempts = 0;
    await assert.rejects(
      installGlobal(opts, async () => {
        attempts++;
        throw Object.assign(new Error("secret"), {
          code: 1,
          stderr: `npm error code ${code}\nnpm error https://secret@invalid/`,
        });
      }),
      (e) => e instanceof InputError && e.message.includes(code) && !e.message.includes("secret"),
    );
    assert.equal(attempts, 1);
  }
});

test("npm installation verifies the run, applies other users first and separately gates the primary daemon", async (t) => {
  const applied = [];
  const ops = {
    ...simulated([
      { user: "primary", primary: true, port: 6767 },
      { user: "second", primary: false, port: 6773 },
    ]),
    apply: async (task, instance, confirmed) => {
      applied.push([task.runId, instance.user, confirmed]);
      return "verified";
    },
  };
  const db = store(
    ":memory:",
    {
      dispatch: async () => 23,
      run: async (id) => ({
        id,
        head_sha: "a".repeat(40),
        event: "workflow_dispatch",
        status: "completed",
        conclusion: "success",
        path: ".github/workflows/publish-daemon-npm.yml",
      }),
      verify: async () => "verified",
    },
    ops,
  );
  t.after(() => db.close());
  await db.enqueue({
    ...reviewed,
    tag: "v1.0.0",
    confirm: "v1.0.0",
    batch: randomUUID(),
    selected: ["npm"],
    install: ["primary", "second"],
  });
  for (let n = 0; n < 6; n++) await db.tick();
  assert.deepEqual(applied, [[23, "second", false]]);
  const [primary] = db.history();
  assert.equal(primary.state, "approval");
  assert.throws(() => db.decide({ id: primary.id, confirm: "yes" }));
  db.decide({ id: primary.id, confirm: "primary@v1.0.0" });
  await db.tick();
  await db.tick();
  assert.deepEqual(applied, [
    [23, "second", false],
    [23, "primary", true],
  ]);
  assert.equal(db.history()[0].state, "success");
});

test("local builds report their own stages and run while desktop is pending", async (t) => {
  const jobs = [];
  const started = [];
  let done = false;
  const db = store(
    ":memory:",
    {
      dispatch: async (task) => {
        jobs.push(task.key);
        return 21;
      },
      run: async () => ({
        id: 21,
        event: "workflow_dispatch",
        head_sha: "a".repeat(40),
        status: done ? "completed" : "in_progress",
        conclusion: "success",
        path: ".github/workflows/desktop-release.yml",
      }),
      verify: async () => "双端发布完成",
    },
    {
      ...simulated(),
      build: async (task, report, wait) => {
        started.push(task.key);
        report("下载依赖");
        report("检查签名");
        if (task.key === "apk") {
          await wait();
          return null;
        }
        return { versionId: "test" };
      },
    },
  );
  t.after(() => db.close());
  await db.enqueue({
    ...reviewed,
    tag: "v1.0.0",
    confirm: "v1.0.0",
    batch: randomUUID(),
    selected: ["windows", "macos", "apk", "harmony"],
  });
  await db.tick();
  await db.tick();
  await db.tick();
  assert.deepEqual(started, ["apk", "harmony"]);
  assert.deepEqual(jobs, ["desktop"]);
  const waiting = db.history().find((r) => r.target === "apk");
  assert.equal(waiting.state, "running");
  assert.match(waiting.detail, /等待桌面/);
  assert.equal(db.history().find((r) => r.target === "harmony").state, "review");
  done = true;
  await db.tick();
  await db.tick();
  const apk = db.history().find((r) => r.target === "apk");
  assert.equal(apk.state, "success");
  assert.deepEqual(
    db
      .events(apk.id)
      .slice(-4)
      .map((e) => e.detail),
    ["下载依赖", "检查签名", waiting.detail, "本机构建完成 · GitHub 与门户 APK 摘要核对通过"],
  );
});

test("local build stages travel separately from the binary and a failure after progress stays an error", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qdl-stage-"));
  const socket = join(dir, "test.sock");
  const seen = [];
  const server = localServer(async (op, input, res) => {
    sendProgress(res, "编译 · Gradle");
    if (input.fail) throw new InputError("签名失败");
    res.end(Buffer.from([0, 255, 13, 10]));
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const opts = { save: join(dir, "apk"), progress: (msg) => seen.push(msg) };
  await call(socket, "build", {}, opts);
  assert.deepEqual(readFileSync(opts.save), Buffer.from([0, 255, 13, 10]));
  await assert.rejects(call(socket, "build", { fail: true }, opts), /签名失败/);
  assert.deepEqual(seen, ["编译 · Gradle", "编译 · Gradle"]);
});

test("targeted installs skip Apple assets, preserve Android math, and restore the pinned manifest on failure", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qdl-install-scope-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "package.json");
  const original = '{"name":"test"}\n';
  writeFileSync(file, original);
  await assert.rejects(
    installDependencies(dir, async (bin, args) => {
      assert.equal(bin, "npm");
      assert.equal(args[0], "ci");
      assert.deepEqual(JSON.parse(readFileSync(file))["enriched-markdown"], {
        enableMath: false,
        enableCodeHighlight: false,
      });
      throw new Error("ci failed");
    }),
    /ci failed/,
  );
  assert.equal(readFileSync(file, "utf8"), original);
  assert.equal(buildStage("> Task :app:minifyReleaseWithR8"), "Gradle · 压缩与优化");
  assert.equal(buildStage("password=secret"), undefined);
});

test("APK retries reuse only the exact automated draft and never auto-publish unrelated assets", () => {
  const tag = "v0.14.10",
    sha = "a".repeat(40);
  const draft = {
    id: 42,
    tag_name: tag,
    name: `QianDaoLake ${tag}`,
    target_commitish: "main",
    draft: true,
    prerelease: false,
    assets: [],
    author: { login: "github-actions[bot]" },
  };
  const temporary = { ...draft, tag_name: "untagged-dupe" };
  assert.equal(selectRelease([temporary, draft], tag, sha), draft);
  assert.equal(selectRelease([temporary], tag, sha), temporary);
  assert.equal(selectRelease([{ ...temporary, draft: false }], tag, sha), null);
  assert.equal(selectRelease([{ ...temporary, name: `Other ${tag}` }], tag, sha), null);
  assert.throws(() => selectRelease([temporary, temporary], tag, sha), /多个/);
  assert.throws(() => selectRelease([{ ...temporary, prerelease: true }], tag, sha), /预发布/);
  assert.throws(
    () => selectRelease([{ ...temporary, author: { login: "other" } }], tag, sha),
    /草稿/,
  );
  assert.throws(() => selectRelease([draft, draft], tag, sha), /多个/);
  assert.throws(
    () => selectRelease([{ ...draft, target_commitish: "unrelated" }], tag, sha),
    /草稿/,
  );
  assert.throws(() => selectRelease([{ ...draft, author: { login: "other" } }], tag, sha), /草稿/);
  const task = { key: "apk", tag, releaseId: 42, publishDraft: true };
  const apk = { name: "paseo-0.14.10-arm64.apk", state: "uploaded", size: 100 };
  const staged = { ...draft, assets: [apk] };
  assert.equal(canPublishApkDraft(task, staged), true);
  assert.equal(canPublishApkDraft({ ...task, desktopSelected: true }, staged), false);
  const own = { ...draft, target_commitish: sha, author: { login: "console" } };
  assert.equal(selectRelease([own], tag, sha, "console"), own);
  assert.throws(
    () => selectRelease([{ ...own, target_commitish: "main" }], tag, sha, "console"),
    /草稿/,
  );
  assert.equal(canPublishApkDraft({ ...task, releaseId: 44 }, staged), false);
  assert.equal(canPublishApkDraft({ ...task, publishDraft: false }, staged), false);
  assert.equal(
    canPublishApkDraft(task, { ...staged, assets: [apk, { name: "partial.exe" }] }),
    false,
  );
});

test("the console verifies notes on an untagged draft and reuses only the reviewed APK, never republishing after a portal failure", async (t) => {
  const tag = "v1.0.0";
  const sha = "a".repeat(40);
  const bytes = Buffer.alloc(1024 * 1024, 7);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const asset = {
    name: "paseo-1.0.0-arm64.apk",
    id: 9,
    state: "uploaded",
    size: bytes.length,
    digest: `sha256:${sha256}`,
  };
  const draft = {
    id: 42,
    tag_name: "untagged-abc",
    name: `QianDaoLake ${tag}`,
    target_commitish: "main",
    draft: true,
    prerelease: false,
    author: { login: "github-actions[bot]" },
    assets: [asset],
    body: "## 1.0.0 - 2026-12-31\n\n- feature",
    html_url: "https://github.com/ggNoob-Team/JianShan/releases/tag/untagged-abc",
  };
  const dir = mkdtempSync(join(tmpdir(), "qdl-draft-"));
  const original = process.env.APK_DIR;
  process.env.APK_DIR = dir;
  t.after(() => {
    if (original === undefined) delete process.env.APK_DIR;
    else process.env.APK_DIR = original;
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, "history.json"), "[]");
  writeFileSync(join(dir, "latest.json"), JSON.stringify({ version: "0.1.0" }));
  const apk = join(dir, "build.apk");
  writeFileSync(apk, bytes);
  let stale = true;
  let changeDuringDownload = false;
  let corrupt = false;
  let revision = sha;
  const writes = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const path = new URL(url).pathname.split("/JianShan").at(-1);
    if (options.method === "PATCH") {
      assert.equal(path, "/releases/42");
      const payload = JSON.parse(options.body);
      writes.push(payload);
      Object.assign(draft, payload);
      return Response.json(draft);
    }
    assert.equal(options.method ?? "GET", "GET");
    if (path === "/commits/main" || path === `/commits/${tag}`)
      return Response.json({ sha: revision });
    if (path === `/git/ref/tags/${tag}`) return Response.json({ object: { type: "commit", sha } });
    if (path === "/releases") return Response.json([draft]);
    if (path === "/releases/42" || path === `/releases/tags/${tag}`) return Response.json(draft);
    if (path === "/releases/assets/9") {
      assert.equal(options.headers.Accept, "application/octet-stream");
      if (changeDuringDownload) draft.body += "\n- changed";
      return new Response(corrupt ? Buffer.alloc(bytes.length) : bytes);
    }
    if (path === "/apk/latest.json") return Response.json({ sha256: stale ? "stale" : sha256 });
    throw new Error(`Unexpected call: ${path}`);
  });
  const api = github("test");
  const task = {
    id: 3,
    key: "apk",
    sha,
    tag,
    releaseId: 42,
    desktopSelected: true,
    requireNotes: true,
  };
  const notes = { ...task, key: "notes" };
  assert.deepEqual(await api.verify(notes), { draft: 42 });
  await assert.rejects(api.verify({ ...notes, releaseId: 43 }), /更换/);
  const receipt = await api.upload(task, [[asset.name, apk]]);
  assert.deepEqual(receipt, { draft: 42, assetId: 9, size: bytes.length, sha256 });
  const review = () => api.reviewApk(task, receipt);
  const published = [];
  const finish = (proof) =>
    api.finishApk(
      task,
      receipt,
      proof,
      () => {},
      (matched) => published.push(matched),
    );
  const before = await review();
  assert.equal(before.slug, "untagged-abc");
  assert.equal(before.blocked, "");
  draft.assets.push({ name: "partial.exe" });
  await assert.rejects(finish(before.proof), /其他附件/);
  draft.assets.pop();
  revision = "b".repeat(40);
  await assert.rejects(finish(before.proof), /main/);
  revision = sha;
  asset.id++;
  await assert.rejects(finish(before.proof), /回执/);
  asset.id--;
  corrupt = true;
  await assert.rejects(finish(before.proof), /摘要/);
  corrupt = false;
  changeDuringDownload = true;
  await assert.rejects(finish(before.proof), /已变化/);
  changeDuringDownload = false;
  assert.deepEqual(writes, []);
  assert.equal(existsSync(join(dir, "paseo-latest.apk")), false);
  await assert.rejects(finish((await review()).proof), /门户 APK/);
  assert.equal((await review()).draft, false);
  stale = false;
  assert.deepEqual(published, [true]);
  await finish((await review()).proof);
  assert.deepEqual(published, [true, true]);
  assert.deepEqual(writes, [{ draft: false, tag_name: tag, make_latest: "false" }]);
  assert.deepEqual(readFileSync(join(dir, "paseo-latest.apk")), bytes);
  assert.equal(JSON.parse(readFileSync(join(dir, "history.json"))).length, 1);
});

test("correcting a false notes failure preserves the audit trail; APK approval neither rebuilds nor redispatches", async (t) => {
  const tag = "v1.0.0";
  const proof = "f".repeat(64);
  const run = {
    id: 8,
    head_sha: "a".repeat(40),
    path: ".github/workflows/release-notes-sync.yml",
    event: "workflow_dispatch",
    status: "completed",
    conclusion: "success",
  };
  let dispatches = 0;
  let builds = 0;
  let complete;
  const db = store(
    ":memory:",
    {
      dispatch: async () => {
        dispatches++;
        return run.id;
      },
      run: async () => run,
      verify: async () => {
        throw new Error("没有公开的 Release");
      },
      readNotes: async (task) => {
        assert.equal(task.releaseId, 42);
        return { id: 42, draft: true };
      },
      reviewApk: async () => ({ proof }),
      finishApk: async (_task, _receipt, _proof, _progress, onPublic) =>
        new Promise((resolve) => {
          complete = () => {
            onPublic(true);
            resolve();
          };
        }),
    },
    {
      ...simulated(),
      build: async () => {
        builds++;
        return { draft: 42, assetId: 9 };
      },
    },
  );
  t.after(() => db.close());
  await db.enqueue({
    ...reviewed,
    tag,
    confirm: tag,
    selected: ["apk", "notes"],
    batch: randomUUID(),
    notes: "feature",
  });
  for (let n = 0; n < 5; n++) await db.tick();
  const [notes, apk] = db.history();
  assert.equal(notes.state, "failure");
  run.conclusion = "failure";
  await assert.rejects(db.recheckNotes(notes.id), /Actions/);
  run.conclusion = "success";
  assert.equal((await db.recheckNotes(notes.id)).state, "pending");
  assert.deepEqual(
    db
      .events(notes.id)
      .slice(-2)
      .map((x) => x.state),
    ["failure", "pending"],
  );
  assert.equal((await db.reviewApk(apk.id)).proof, proof);
  const approval = { id: apk.id, confirm: tag, proof };
  assert.throws(() => db.finishApk({ ...approval, confirm: "" }), /确认/);
  assert.throws(() => db.finishApk({ ...approval, id: notes.id }), /回执/);
  db.finishApk(approval);
  assert.throws(() => db.finishApk(approval));
  await db.tick();
  assert.deepEqual(db.downloads(), {});
  complete();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    db.history().map((row) => row.state),
    ["success", "success", "success"],
  );
  assert.deepEqual(db.downloads(), { apk: tag });
  assert.equal(dispatches, 1);
  assert.equal(builds, 1);
});

test("signing uploads are encrypted independently, revision checked and never returned to the client", async () => {
  const key = randomBytes(32);
  let encoded;
  let busy = false;
  const storage = {
    get: () => encoded,
    put: (_key, value) => {
      encoded = value;
    },
    busy: () => busy,
  };
  const options = {
    key,
    verifySigning: async (material) => {
      if (material.keyAlias !== "private-alias") throw new InputError("签名校验失败");
      return { expiresAt: Date.now() + 3600000, signAlg: "SHA256withECDSA", fingerprint: "test" };
    },
  };
  const sig = harmonySigning(storage, options);
  const input = {
    revision: null,
    p12: randomBytes(9000).toString("base64"),
    cer: "YWJj",
    p7b: "YWJj",
    keyAlias: "private-alias",
    keystorePwd: randomUUID(),
    keyPwd: randomUUID(),
  };
  await assert.rejects(sig.save({ ...input, cer: "not_base64" }), /cer/);
  await assert.rejects(sig.save({ ...input, p7b: Buffer.alloc(131073).toString("base64") }), /p7b/);
  await assert.rejects(
    sig.save(input, () => false),
    /过期/,
  );
  assert.equal(encoded, undefined);
  const saved = await sig.save(input);
  assert(saved.configured);
  for (const value of [input.p12, input.keystorePwd, input.keyPwd, input.keyAlias]) {
    assert(!encoded.includes(value));
    assert(!JSON.stringify(saved).includes(value));
  }
  assert.deepEqual(harmonySigning(storage, options).status(), saved);
  assert.throws(() => harmonyAccount(storage, options).status(), /无法解密/);
  await assert.rejects(sig.save(input), /已变化/);
  await assert.rejects(
    sig.save({ ...input, revision: saved.revision, keyAlias: "wrong" }),
    /校验失败/,
  );
  assert.deepEqual(sig.status(), saved);
  assert.throws(() => sig.sign("old-revision"), /已变化/);
  busy = true;
  assert.throws(
    () => sig.remove({ revision: saved.revision, confirm: "sh.paseo.app" }),
    /暂不可修改/,
  );
  busy = false;
  assert.throws(() => sig.remove({ revision: saved.revision, confirm: "wrong" }), /确认/);
  assert.equal(sig.remove({ revision: saved.revision, confirm: "sh.paseo.app" }).configured, false);
});

test("unsigned HAP explicitly skips credentials, tagging and AGC while signed builds use exactly the approved revision", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qdl-hap-"));
  const socket = join(dir, "test.sock");
  const main = "a".repeat(40),
    tag = "v0.14.10";
  const calls = [];
  const server = localServer(async (op, task, res) => {
    if (op === "inspect") return { stamp: "x", canPush: true, changes: [] };
    if (op !== "build") throw new InputError("unexpected worker op");
    calls.push(task.hapOnly ? "hap" : "app");
    res.end("unsigned archive");
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const gh = {
    inspect: async () => ({ version: "0.14.10", main }),
    checkMain: async (sha) => assert.equal(sha, main),
    source: async () => {},
  };
  const signing = {
    status: () => ({ revision: null, configured: false }),
    sign: async (revision, path) => {
      assert.equal(revision, "signed-revision");
      assert.equal(readFileSync(join(path, "unsigned.app"), "utf8"), "unsigned archive");
      calls.push("sign");
      return "signed.app";
    },
  };
  const client = () => ({
    check: async () => {
      calls.push("check");
      return { groupId: "test" };
    },
    submit: async (_task, file) => {
      assert.equal(file, "signed.app");
      calls.push("submit");
      return { versionId: "1" };
    },
  });
  const haps = hapStorage(join(dir, "haps"));
  const ops = coordinator(gh, client, signing, haps, socket);
  const spec = { tag, selected: ["harmony"] };
  assert.match((await ops.inspect(spec)).blocked, /未检测到/);
  await assert.rejects(ops.inspect({ ...spec, hapOnly: true, tag: "v0.14.11" }), /当前版本/);
  const check = await ops.inspect({ ...spec, hapOnly: true });
  const approved = approve({ proof: check.proof, mode: "remote" }, check);
  assert.equal(approved.preview, true);
  assert.equal(await ops.prepare(approved), main);
  assert.throws(() => approve({ proof: check.proof, mode: "push" }, check), /远端 main/);
  const task = { key: "harmony", id: 1, tag, sha: main, hapOnly: true, preview: true };
  const receipt = await ops.build(task, () => {});
  assert.match(receipt.hap, /^[a-f0-9]{64}$/);
  assert.deepEqual(calls, ["hap"]);
  const first = haps.lookup(1, tag);
  assert.match(first.name, /unsigned.hap$/);
  assert.equal(readFileSync(first.path, "utf8"), "unsigned archive");
  for (const id of [2, 3, 4]) await haps.save(id, first.path);
  assert.equal(haps.lookup(1, tag), null);
  assert.equal(
    (await ops.inspect({ ...spec, selected: ["web", "harmony"], hapOnly: true })).preview,
    false,
  );
  signing.status = () => ({ revision: "signed-revision", configured: true });
  const signed = await ops.inspect(spec);
  assert.notEqual(signed.proof, check.proof);
  await ops.build(
    { ...task, hapOnly: false, preview: false, signingRevision: signed.signature.revision },
    () => {},
  );
  assert.deepEqual(calls, ["hap", "check", "app", "sign", "submit"]);
});

test("three-file signing only reuses credentials bound to the exact keystore and prefers saved overrides", async () => {
  const bytes = randomBytes(96);
  const files = { p12: bytes.toString("base64"), cer: "YWJj", p7b: "YWJj" };
  const localSigning = {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    keyAlias: "from-host",
    keystorePwd: randomUUID(),
    keyPwd: randomUUID(),
  };
  let value;
  const verified = [];
  const signing = harmonySigning(
    {
      get: () => value,
      put: (_k, v) => {
        value = v;
      },
      busy: () => false,
    },
    {
      key: randomBytes(32),
      localSigning,
      verifySigning: async (material) => {
        verified.push(material);
        if (!material.keystorePwd) throw new InputError("missing password");
        return { expiresAt: Date.now() + 60000, signAlg: "SHA256withECDSA", fingerprint: "public" };
      },
    },
  );
  const first = await signing.save({ ...files, revision: null });
  assert.equal(first.configured, true);
  assert.equal(verified[0].keyAlias, localSigning.keyAlias);
  assert.equal(verified[0].keyPwd, localSigning.keyPwd);
  assert.equal(verified[0].keystorePwd, localSigning.keystorePwd);
  const replacement = randomUUID();
  const second = await signing.save({
    ...files,
    revision: first.revision,
    keystorePwd: replacement,
  });
  assert.equal(verified[1].keyPwd, replacement);
  const saved = await signing.save({ ...files, revision: second.revision });
  assert.equal(verified[2].keystorePwd, replacement);
  assert.equal(verified[2].keyPwd, replacement);
  await assert.rejects(
    signing.save({ ...files, revision: saved.revision, p12: "Zm9v" }),
    /missing password/,
  );
  assert.equal(verified[3].keyAlias, "");
  assert.equal(verified[3].keystorePwd, "");
  assert.equal(verified[3].keyPwd, "");
  assert.deepEqual(signing.status(), saved);
  for (const secret of [
    localSigning.keyAlias,
    localSigning.keystorePwd,
    localSigning.keyPwd,
    replacement,
  ])
    assert(!JSON.stringify(saved).includes(secret));
});

test("signing follow-up sends only the missing fields and cannot swap files, sessions or revisions", async (t) => {
  const password = randomUUID();
  const db = store(":memory:", {}, simulated(), {
    key: randomBytes(32),
    verifySigning: async (material) => {
      if (!material.keystorePwd) throw new SigningFieldError("keystorePwd", "请输入密钥库密码");
      if (material.keyPwd !== "separate") throw new SigningFieldError("keyPwd", "请输入密钥密码");
      assert.equal(material.p12, files.p12);
      return { fingerprint: "example", expiresAt: Date.now() + 60000, signAlg: "SHA256withECDSA" };
    },
  });
  await initialize(db, password);
  const { server } = application(db, {});
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    db.close();
  });
  const post = async (path, body, cookie = "") => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-QDL": "1", origin, cookie },
      body: JSON.stringify(body),
    });
    return {
      code: response.status,
      cookie: response.headers.get("set-cookie")?.split(";")[0],
      body: await response.json(),
    };
  };
  const login = () => post("login", { username: "release-admin", password });
  const a = await login(),
    b = await login();
  const files = {
    revision: null,
    p12: randomBytes(18000).toString("base64"),
    cer: "YWJj",
    p7b: "YWJj",
  };
  const first = await post("harmony/signing/save", files, a.cookie);
  assert.equal(first.body.field, "keystorePwd");
  assert.equal(typeof first.body.uploadId, "string");
  const complete = "harmony/signing/complete";
  const data = { uploadId: first.body.uploadId, keystorePwd: randomUUID() };
  assert.equal((await post(complete, data)).code, 401);
  assert.equal((await post(complete, data, b.cookie)).code, 410);
  assert.equal((await post(complete, { ...data, p12: "YmFk" }, a.cookie)).code, 400);
  const more = await post(complete, data, a.cookie);
  assert.equal(more.body.field, "keyPwd");
  assert.equal(more.body.uploadId, data.uploadId);
  assert.equal(db.signing.status().configured, false);
  assert.equal(db.get("harmony:signing"), undefined);
  const finish = { ...data, keyPwd: "separate" };
  const saved = await post(complete, finish, a.cookie);
  assert.equal(saved.code, 200);
  assert.equal(saved.body.configured, true);
  assert.equal((await post(complete, finish, a.cookie)).code, 410);
  const stale = await post(
    "harmony/signing/save",
    { ...files, p12: "Zm9v", revision: saved.body.revision },
    a.cookie,
  );
  assert.equal(stale.body.field, "keystorePwd");
  await post(
    "harmony/signing/remove",
    { revision: saved.body.revision, confirm: "sh.paseo.app" },
    b.cookie,
  );
  assert.equal(
    (await post(complete, { ...finish, uploadId: stale.body.uploadId }, a.cookie)).code,
    410,
  );
  for (const secret of [data.keystorePwd, files.p12])
    assert(!JSON.stringify([first, more, saved]).includes(secret));
});

test("preflight offers an unused main version without moving a stale draft, reusing its tag or advancing a valid retry", () => {
  const main = "a".repeat(40),
    old = "b".repeat(40),
    tag = "v0.14.10";
  const tags = [{ name: tag, commit: { sha: old } }];
  const releases = [{ id: 502187390, tag_name: tag, draft: true, name: `QianDaoLake ${tag}` }];
  const input = { tag, main, version: "0.14.10", tags, releases };
  const check = (overrides = {}) => assertReleaseVersion({ ...input, ...overrides });
  const matches = (suggestedTag) => (error) =>
    error instanceof ReleaseVersionError &&
    error.suggestedTag === suggestedTag &&
    error.message.includes(suggestedTag);
  assert.throws(() => check(), matches("v0.14.11"));
  assert.throws(() => check({ releases: [] }), matches("v0.14.11"));
  assert.throws(() => check({ tags: [] }), matches("v0.14.11"));
  assert.throws(
    () =>
      check({
        tags: [...tags, { name: "v0.14.11", commit: { sha: old } }],
        releases: [
          ...releases,
          { tag_name: "v0.14.12", draft: true },
          { tag_name: "untagged-duplicate", draft: true, name: "Paseo v0.14.13" },
        ],
      }),
    matches("v0.14.14"),
  );
  assert.throws(() => check({ tag: "v0.14.9" }), matches("v0.14.11"));
  assert.throws(() => check({ version: "0.14.999" }), matches("v0.15.0"));
  assert.doesNotThrow(() => check({ main: old }));
  assert.doesNotThrow(() => check({ tag: "v0.14.11" }));
  assert.equal(tags[0].commit.sha, old);
  assert.equal(releases[0].draft, true);
});

test("retry checks every changed path, including deletions, and only offers failed unchanged destinations", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qdl-retry-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "test");
  git("config", "user.email", "release@example.org");
  git("config", "commit.gpgsign", "false");
  const commit = () => {
    git("add", "-A");
    git("commit", "-qm", "changes");
    return git("rev-parse", "HEAD");
  };
  const file = join(dir, "app.ts");
  writeFileSync(file, "app");
  const tagSha = commit();
  for (const path of ["scripts/release-console", "plugins/example"])
    mkdirSync(join(dir, path), { recursive: true });
  writeFileSync(join(dir, "scripts/release-console/client.js"), "console");
  writeFileSync(join(dir, "plugins/example/paseo-plugin.json"), "{}");
  const main = commit();
  const tag = "v0.14.10",
    selected = ["harmony", "apk", "web", "windows", "macos"];
  const delta = await compareBuildSources(dir, tagSha, main, selected);
  assert.equal(delta.count, 2);
  const rows = ["web", "harmony", "apk", "desktop"].map((target, id) => ({
    id,
    tag,
    sha: tagSha,
    target,
    state: target === "web" ? "success" : "failure",
    batch: "old",
  }));
  const remote = { main, existing: tagSha, version: "0.14.10", suggestedTag: "v0.14.11" };
  const review = retryReview(tag, selected, remote, delta, rows);
  assert.deepEqual(review.eligible, ["harmony", "apk"]);
  assert.equal(review.items.find((i) => i.key === "windows").changed, 1);
  assert.equal(review.items.find((i) => i.key === "harmony").changed, 0);
  assert.deepEqual(retryReview(tag, selected, remote, delta, []).eligible, []);
  assert.deepEqual(
    retryReview(tag, selected, remote, delta, [{ ...rows[1], id: 99, state: "review" }, ...rows])
      .eligible,
    ["apk"],
  );
  rmSync(file);
  const changed = commit();
  const unsafe = await compareBuildSources(dir, tagSha, changed, selected);
  assert.deepEqual(retryReview(tag, selected, remote, unsafe, rows).eligible, []);
  assert.equal((await compareBuildSources(dir, changed, tagSha, selected)).comparable, false);
});

test("a same-version retry needs explicit approval of both pins and never prepares, updates or moves a tag", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qdl-retry-preview-")),
    socket = join(dir, "worker.sock");
  const main = "b".repeat(40),
    existing = "a".repeat(40),
    tag = "v0.14.10";
  const calls = [];
  const worker = localServer(async (op, input) => {
    calls.push(op);
    assert.equal(op, "inspect");
    assert.equal(input.tagSha, existing);
    return {
      changes: [],
      branch: "main",
      missing: [],
      canPush: true,
      delta: { comparable: true, count: 5, changed: { harmony: 0 } },
    };
  });
  await new Promise((resolve) => worker.listen(socket, resolve));
  t.after(() => {
    worker.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const gh = {
    inspect: async () => ({
      main,
      existing,
      version: "0.14.10",
      suggestedTag: "v0.14.11",
      draft: true,
    }),
    source: async (...args) => calls.push(args),
  };
  const history = [
    { id: 13, tag, sha: existing, target: "harmony", state: "failure", batch: "past" },
  ];
  const ops = coordinator(
    gh,
    () => ({ check: async () => ({ groupId: "group" }) }),
    { status: () => ({ configured: true, revision: "key" }) },
    null,
    socket,
    () => history,
  );
  const check = await ops.inspect({ tag, selected: ["harmony"] });
  assert.deepEqual(check.retry.eligible, ["harmony"]);
  const input = { proof: check.proof, confirmOverwrite: tag, mode: "remote" };
  assert.throws(() => approve(input, check), /确认/);
  assert.throws(() => approve({ ...input, mode: "push", confirmRetry: existing }, check), /远端/);
  const spec = approve({ ...input, confirmRetry: existing, retryTagSha: "untrusted" }, check);
  assert.equal(spec.retryTagSha, existing);
  assert.equal(await ops.prepare(spec), main);
  assert.deepEqual(calls, ["inspect", [tag, main, existing]]);
  history[0].state = "success";
  await assert.rejects(ops.inspect({ tag, selected: ["harmony"] }), ReleaseVersionError);
});

test("invitation window uses two Beijing calendar months and clamps the last day of February", () => {
  const start = Date.parse("2026-12-30T15:30:15.671+08:00");
  assert.deepEqual(invitationWindow(start), {
    startTime: Math.floor(start / 1000) * 1000,
    endTime: Date.parse("2027-02-28T23:59:59+08:00"),
  });
  const next = Date.parse("2027-12-29T16:30:00Z");
  assert.equal(invitationWindow(next).endTime, Date.parse("2028-02-29T23:59:59+08:00"));
});

function invitationFixture(t) {
  const { account, path } = harmonyFixture(t);
  const signed = path + ".app";
  writeFileSync(signed, "fixture");
  const versionId = "2116797709934449920",
    groupId = "group-1",
    pkgId = "pkg123",
    tag = "v0.14.11";
  const draft = { versionId, releaseType: 6, testType: 3, state: 7 };
  const info = {
    appInfo: { releaseState: 7, versionId, onshelfSelfDetect: 0 },
    openTestInfo: {
      testDesc: "QianDaoLake " + tag,
      testTaskInfo: { groupInfos: [{ groupId, bind: 0 }] },
    },
  };
  const state = {
    signed,
    draft,
    info,
    tag,
    versions: [draft],
    writes: [],
    versionId,
    groupId,
    pkgId,
  };
  const ok = (payload) => Response.json({ ret: { code: 0 }, ...payload });
  const request = async (url, options) => {
    const body = options.body && JSON.parse(options.body);
    const endpoint = url.pathname.split("/").at(-1);
    if (url.pathname.endsWith("brief-info/list")) return ok({ versionList: state.versions });
    if (endpoint === "app-info") return ok(state.info);
    if (url.pathname.endsWith("test-group/list"))
      return ok({ groups: [{ groupId, groupName: "原群组", groupType: 0 }] });
    if (endpoint === "for-obs")
      return ok({
        urlInfo: {
          url: "https://example.invalid/upload",
          objectId: "object",
          headers: {},
          method: "PUT",
        },
      });
    if (endpoint === "status") return ok({ pkgStateList: [{ pkgId, successStatus: 0 }] });
    state.writes.push([options.method, endpoint, body]);
    if (endpoint === "pkg") return ok({ pkgVersion: [pkgId] });
    if (endpoint === "version" && options.method === "POST") return ok({ versionId });
    if (endpoint === "version" && options.method === "PUT") {
      if (state.rejectUpdate)
        return ok({ ret: { code: 203489281, msg: "startTime invalid: private details" } });
      state.info.openTestInfo = body.openTestInfo;
      draft.packageList = [{ versionName: "0.14.11", versionCode: 14011, packageId: pkgId }];
      state.versions = [draft];
      return ok({});
    }
    if (endpoint === "submit") return ok({});
    throw new Error("Unexpected request");
  };
  const records = new Map();
  state.client = agc(
    {
      account,
      appId: "1234",
      groupId,
      revision: "one",
      drafts: { get: (k) => records.get(k), put: (k, v) => records.set(k, v) },
    },
    request,
    async () => new Response(null, { status: 200 }),
  );
  return state;
}

test("Harmony retry keeps the approved invitation draft, sends the required fields, and submits once", async (t) => {
  const x = invitationFixture(t);
  const group = await x.client.check(x.tag);
  assert.equal(group.draftVersionId, x.versionId);
  const result = await x.client.submit({ group, tag: x.tag }, x.signed, () => {});
  assert.equal(result.versionId, x.versionId);
  assert.deepEqual(
    x.writes.map((r) => r.slice(0, 2)),
    [
      ["POST", "pkg"],
      ["PUT", "version"],
      ["POST", "submit"],
    ],
  );
  const { versionId, pkgId, openTestInfo } = x.writes[1][2];
  assert.equal(versionId, x.versionId);
  assert.equal(pkgId, x.pkgId);
  assert(openTestInfo.startTime > 0 && openTestInfo.endTime > openTestInfo.startTime);
  assert.deepEqual(openTestInfo.testTaskInfo, {
    groupInfos: [{ groupId: x.groupId, groupName: "原群组", bind: 1 }],
    needShareLink: 1,
    needNotify: 1,
    displayArea: "1",
  });
  assert.equal(x.writes[2][2].versionId, x.versionId);
  x.draft.state = 4;
  await assert.rejects(x.client.check(x.tag), /相同或更高/);
});

test("Harmony refuses unrelated, ambiguous or changed drafts and does not submit after validation failure", async (t) => {
  const x = invitationFixture(t);
  const group = await x.client.check(x.tag);
  x.versions = [];
  await assert.rejects(
    x.client.submit({ group, tag: x.tag }, x.signed, () => {}),
    /已变化/,
  );
  x.versions = [x.draft, x.draft];
  await assert.rejects(x.client.check(x.tag), /多个/);
  x.versions = [x.draft];
  x.info.openTestInfo.testDesc = "Other version";
  await assert.rejects(x.client.check(x.tag), /草稿/);
  x.info.openTestInfo.testDesc = "QianDaoLake " + x.tag;
  x.info.openTestInfo.testTaskInfo.groupInfos = [{ groupId: "unapproved", bind: 1 }];
  await assert.rejects(x.client.check(x.tag), /群组/);
  assert.equal(x.writes.length, 0);
  x.versions = [];
  x.rejectUpdate = true;
  const fresh = await x.client.check(x.tag);
  await assert.rejects(
    x.client.submit({ group: fresh, tag: x.tag }, x.signed, () => {}),
    (e) =>
      e.message.includes("203489281") &&
      e.message.includes("字段校验") &&
      !e.message.includes("private details") &&
      !e.message.includes("权限"),
  );
  assert.deepEqual(
    x.writes.map((r) => r.slice(0, 2)),
    [
      ["POST", "version"],
      ["POST", "pkg"],
      ["PUT", "version"],
    ],
  );
});

test("Harmony explicitly disables store self-check at creation, keeps tester notifications and can retry the resulting draft", async (t) => {
  const x = invitationFixture(t);
  x.versions = [];
  x.rejectUpdate = true;
  const group = await x.client.check(x.tag);
  await assert.rejects(
    x.client.submit({ tag: x.tag, group, onshelfSelfDetect: 1 }, x.signed, () => {}),
    /203489281/,
  );
  assert.deepEqual(x.writes[0], [
    "POST",
    "version",
    { releaseType: 6, testType: 3, testDesc: "QianDaoLake " + x.tag, onshelfSelfDetect: 0 },
  ]);
  assert.equal(x.writes[2][2].openTestInfo.testTaskInfo.needNotify, 1);
  delete x.info.appInfo.onshelfSelfDetect;
  x.versions = [x.draft];
  assert.equal((await x.client.check(x.tag)).draftVersionId, x.versionId);
  x.info.appInfo.onshelfSelfDetect = 1;
  await assert.rejects(x.client.check(x.tag), /自检/);
});

test("Harmony never submits an old draft with unknown or enabled store self-check", async (t) => {
  const x = invitationFixture(t);
  const group = await x.client.check(x.tag);
  delete x.info.appInfo.onshelfSelfDetect;
  await assert.rejects(x.client.check(x.tag), /自检/);
  x.info.appInfo.onshelfSelfDetect = 1;
  await assert.rejects(
    x.client.submit({ tag: x.tag, group }, x.signed, () => {}),
    /自检/,
  );
  assert.deepEqual(x.writes, []);
});
