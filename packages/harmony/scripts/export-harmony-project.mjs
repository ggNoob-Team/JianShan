#!/usr/bin/env node
/**
 * Packages packages/harmony as a self-contained project for DevEco Studio, so a
 * Windows/Mac machine can build it and run it on the HarmonyOS emulator.
 *
 * DevEco brings its own HarmonyOS SDK, so the exported copy switches runtimeOS
 * to "HarmonyOS" (also what AGC automatic signing needs) and pins
 * compatibleSdkVersion to 12, which any emulator image from API 12 up can
 * install. The repo copy stays on OpenHarmony for the local smoke build.
 *
 * See docs/harmonyos.md.
 */
import { spawnSync } from "node:child_process";
import { cp, mkdir, readFile, rm, stat, writeFile, chmod } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  COMMAND_LINE_TOOLS,
  REPO_ROOT,
  buildPaths,
  readNativeVersion,
  setField,
  stageProject,
} from "./harmony-project.mjs";

const DEFAULT_API = "26.0.0";
const COMPATIBLE_API = 12;

function fail(message) {
  process.stderr.write(`\n[harmony:export] ${message}\n`);
  process.exit(1);
}

function log(message) {
  process.stdout.write(`[harmony:export] ${message}\n`);
}

function relative(target) {
  return path.relative(REPO_ROOT, target);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", shell: false, ...options });
  if (result.error) {
    fail(`failed to run ${command}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(`${command} exited with code ${result.status}`);
  }
}

function parseArgs(argv) {
  const options = { dev: false, api: DEFAULT_API, out: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dev") {
      options.dev = true;
    } else if (arg === "--api") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) {
        fail("--api needs a value, for example --api 20 or --api 26.0.0");
      }
      options.api = value;
      index += 1;
    } else if (arg === "--out") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) {
        fail("--out needs a path");
      }
      options.out = value;
      index += 1;
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }
  return options;
}

/** hvigor wants a bare number below API 26 and a dotted string from API 26 on. */
function formatApiVersion(value) {
  return /^\d+$/.test(value) ? value : `"${value}"`;
}

/**
 * A DevEco project carries its own hvigor wrapper. The command-line-tools install
 * ships the same three files, just with the wrapper JS sitting next to the shell
 * script instead of under hvigor/.
 */
async function addHvigorWrapper(projectDir) {
  const binDir = path.join(COMMAND_LINE_TOOLS, "hvigor", "bin");
  const sources = {
    shell: path.join(binDir, "hvigorw"),
    bat: path.join(binDir, "hvigorw.bat"),
    wrapper: path.join(binDir, "hvigorw.js"),
  };
  for (const file of Object.values(sources)) {
    if (!existsSync(file)) {
      fail(`missing ${file}; point PASEO_HARMONY_CLT at a command-line-tools install`);
    }
  }
  const shellText = (await readFile(sources.shell, "utf8"))
    .replaceAll("${HVIGOR_APP_HOME}/hvigorw.js", "${HVIGOR_APP_HOME}/hvigor/hvigor-wrapper.js")
    .replace("Couldn't find hvigorw.js in", "Couldn't find hvigor/hvigor-wrapper.js in");
  const batText = (await readFile(sources.bat, "utf8")).replace(
    "%DIRNAME%\\hvigorw.js",
    "%DIRNAME%\\hvigor\\hvigor-wrapper.js",
  );
  const shellTarget = path.join(projectDir, "hvigorw");
  await writeFile(shellTarget, shellText);
  await chmod(shellTarget, 0o755);
  await writeFile(path.join(projectDir, "hvigorw.bat"), batText);
  await mkdir(path.join(projectDir, "hvigor"), { recursive: true });
  await cp(sources.wrapper, path.join(projectDir, "hvigor", "hvigor-wrapper.js"));
  log("added hvigor wrapper (hvigorw, hvigorw.bat, hvigor/hvigor-wrapper.js)");
}

async function writeDevecoBuildProfile(projectDir, api) {
  const target = path.join(projectDir, "build-profile.json5");
  let text = await readFile(target, "utf8");
  text = setField(text, "compileSdkVersion", formatApiVersion(api));
  text = setField(text, "compatibleSdkVersion", String(COMPATIBLE_API));
  text = setField(text, "targetSdkVersion", formatApiVersion(api));
  text = setField(text, "runtimeOS", '"HarmonyOS"');
  await writeFile(target, text);
  log(`export profile: runtimeOS HarmonyOS, compile/target ${api}, compatible ${COMPATIBLE_API}`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const { buildDir } = buildPaths(options.dev);
  const nativeVersion = await readNativeVersion();
  const prefix = options.dev ? "paseo-harmony-dev" : "paseo-harmony";
  const name = `${prefix}-${nativeVersion.appVersion}`;
  const stagingRoot = path.join(buildDir, "export");
  const projectDir = path.join(stagingRoot, name);
  const zipPath = options.out ? path.resolve(options.out) : path.join(buildDir, `${name}.zip`);
  const output = path.relative(buildDir, zipPath);
  const outside = path.isAbsolute(output) || output.startsWith("..");
  if (options.dev && (outside || !output.endsWith(".zip"))) {
    fail(`--out must be a .zip inside ${relative(buildDir)}`);
  }
  await stageProject({ projectDir, dev: options.dev, nativeVersion });
  await addHvigorWrapper(projectDir);
  await writeDevecoBuildProfile(projectDir, options.api);

  await mkdir(path.dirname(zipPath), { recursive: true });
  await rm(zipPath, { force: true });
  run("zip", ["-r", "-q", zipPath, path.basename(projectDir), "-x", "*.DS_Store"], {
    cwd: stagingRoot,
  });

  const size = (await stat(zipPath)).size;
  log(`exported ${relative(zipPath)} (${(size / 1024 / 1024).toFixed(1)} MiB)`);
  log("next: copy it to the DevEco machine, unzip, then File > Open the folder");
  if (options.api === DEFAULT_API) {
    log("if that machine's SDK Manager has no API 26, re-run with --api <highest available>");
  }
}

await main();
