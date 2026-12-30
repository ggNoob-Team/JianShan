#!/usr/bin/env node
/**
 * Builds the HarmonyOS hap for the Paseo web app.
 *
 * The Dev edition builds under build/dev/. --dev only
 * signs from signing-dev or an explicit
 * PASEO_HARMONY_DEV_SIGNING_DIR. Signing stays outside the hvigor project.
 *
 * Toolchain and signing material live outside the repo in $HOME/.paseo-harmony
 * (override with PASEO_HARMONY_HOME). See docs/harmonyos.md.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readdirSync } from "node:fs";
import { cp, lstat, mkdir, readFile, readdir, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  COMMAND_LINE_TOOLS,
  DEV_BUNDLE_NAME,
  HARMONY_DIR,
  REPO_ROOT,
  TOOLS_HOME,
  WEB_SOURCE,
  buildPaths,
  devAssetSources,
  readNativeVersion,
  stageProject,
  stampManifest,
  syncWebAssets,
} from "./harmony-project.mjs";

function fail(message) {
  process.stderr.write(`\n[harmony] ${message}\n`);
  process.exit(1);
}

function log(message) {
  process.stdout.write(`[harmony] ${message}\n`);
}

function run(command, args, options = {}) {
  log(`$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    stdio: "inherit",
    shell: false,
    ...options,
  });
  if (result.error) {
    fail(`failed to run ${command}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(`${command} exited with code ${result.status}`);
  }
}

function parseArgs(argv) {
  const options = {
    dev: false,
    assetsOnly: false,
    verifyAssets: false,
    installOnly: false,
    skipWeb: false,
    skipSign: false,
    install: false,
    buildMode: "debug",
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dev") {
      options.dev = true;
    } else if (arg === "--verify-assets") {
      options.verifyAssets = true;
    } else if (arg === "--assets-only") {
      options.assetsOnly = true;
    } else if (arg === "--install-only") {
      options.installOnly = true;
    } else if (arg === "--skip-web") {
      options.skipWeb = true;
    } else if (arg === "--skip-sign") {
      options.skipSign = true;
    } else if (arg === "--install") {
      options.install = true;
    } else if (arg === "--release") {
      options.buildMode = "release";
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }
  return options;
}

function exportWebApp() {
  const env = { ...process.env, PASEO_WEB_PLATFORM: "web" };
  const daemonEndpoint = process.env.PASEO_HARMONY_DAEMON?.trim();
  if (daemonEndpoint) {
    // Inlined at bundle time by Metro, exactly like the Android dev build.
    // See docs/android.md and packages/app/src/runtime/host-runtime.ts.
    env.EXPO_PUBLIC_LOCAL_DAEMON = daemonEndpoint;
    log(`baking EXPO_PUBLIC_LOCAL_DAEMON=${daemonEndpoint}`);
  }
  run("npm", ["run", "build:web", "--workspace=@getpaseo/app"], { cwd: REPO_ROOT, env });
}

/**
 * Guards the two ways the shell can silently show a blank screen: assets that
 * never made it into rawfile, and root-absolute URLs in index.html that do not
 * resolve under resource://rawfile/.
 */
function collectRootAbsoluteUrls(text) {
  const urls = new Set();
  for (const match of text.matchAll(/["'(](\/[A-Za-z0-9._~!$&*+,;=:@%/@-]+)["')]/g)) {
    const url = match[1];
    if (
      url.startsWith("/assets/") ||
      url.startsWith("/_expo/") ||
      url === "/manifest.json" ||
      url === "/favicon.ico" ||
      url === "/apple-touch-icon.png" ||
      url === "/pwa-icon-192.png" ||
      url === "/pwa-icon-512.png"
    ) {
      urls.add(url);
    }
  }
  return urls;
}

async function verifyWebAssets({ webTarget, dev }) {
  if (!existsSync(webTarget)) {
    fail(
      `missing ${path.relative(REPO_ROOT, webTarget)}; run --assets-only${dev ? " --dev" : ""} first`,
    );
  }
  const referenced = new Set();
  const indexHtmlPath = path.join(webTarget, "index.html");
  const html = await readFile(indexHtmlPath, "utf8");
  for (const url of collectRootAbsoluteUrls(html)) {
    referenced.add(url);
  }
  // Metro still emits root-absolute asset URLs inside the bundles, so index.html
  // alone is not enough: every "/assets/..." string in the JS has to resolve too.
  const jsDir = path.join(webTarget, "_expo", "static", "js", "web");
  if (existsSync(jsDir)) {
    for (const name of await readdir(jsDir)) {
      if (!name.endsWith(".js")) {
        continue;
      }
      const contents = await readFile(path.join(jsDir, name), "utf8");
      for (const url of collectRootAbsoluteUrls(contents)) {
        referenced.add(url);
      }
    }
  }
  const missing = [];
  for (const url of referenced) {
    const target = path.join(webTarget, url.slice(1));
    if (!existsSync(target)) {
      missing.push(url);
    }
  }
  if (missing.length > 0) {
    fail(`index.html references files that are not in rawfile:\n  ${missing.join("\n  ")}`);
  }
  log(`verified ${referenced.size} root-absolute URL(s) from index.html resolve inside rawfile`);
  log(`rawfile size: ${await directorySize(webTarget)} bytes`);
  await compareWithDist({ webTarget, dev });
}

/** Relative path -> sha256 for every file under dir, sorted for stable diffs. */
async function hashTree(dir) {
  const hashes = new Map();
  const walk = async (current, prefix) => {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = path.join(current, entry.name);
      const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        await walk(absolute, relative);
      } else if (entry.isFile()) {
        hashes.set(relative, await sha256(absolute));
      }
    }
  };
  await walk(dir, "");
  return hashes;
}

function sha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(filePath)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * Rawfile must match dist plus, only for Dev, the scanner resources.
 * A mismatch means the sync dropped or mangled assets, which shows up on device
 * as a blank screen or a 404 that is very hard to read.
 */
async function compareWithDist({ webTarget, dev }) {
  if (!dev && !existsSync(WEB_SOURCE)) {
    log("no packages/app/dist to compare against; skipping the dist hash check");
    return;
  }
  const sources = dev ? [WEB_SOURCE, ...devAssetSources()] : [WEB_SOURCE];
  const [expected, rawfile] = await Promise.all([hashTree(WEB_SOURCE), hashTree(webTarget)]);
  for (const source of sources.slice(1)) {
    for (const [relative, digest] of await hashTree(source)) {
      if (expected.has(relative)) {
        fail(`duplicate rawfile path: ${relative}`);
      }
      expected.set(relative, digest);
    }
  }
  const description = sources.map((source) => path.relative(REPO_ROOT, source)).join(" + ");
  const mismatched = [];
  for (const [relative, digest] of expected) {
    const other = rawfile.get(relative);
    if (other === undefined) {
      mismatched.push(`${relative}: missing from rawfile`);
    } else if (other !== digest) {
      mismatched.push(`${relative}: content differs`);
    }
  }
  for (const relative of rawfile.keys()) {
    if (!expected.has(relative)) {
      mismatched.push(`${relative}: extra file in rawfile`);
    }
  }
  if (mismatched.length > 0) {
    fail(
      `rawfile is not in sync with ${description}:\n  ${mismatched.join("\n  ")}\n` +
        `Run --assets-only${dev ? " --dev" : ""}.`,
    );
  }
  log(`rawfile matches ${description} (${expected.size} files, sha256)`);
}

async function directorySize(dir) {
  let total = 0;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await directorySize(entryPath);
    } else {
      total += (await stat(entryPath)).size;
    }
  }
  return total;
}

function resolveHvigorw() {
  const executable = process.platform === "win32" ? "hvigorw.bat" : "hvigorw";
  const candidates = [
    path.join(COMMAND_LINE_TOOLS, "bin", executable),
    path.join(HARMONY_DIR, executable),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) {
    fail(
      [
        `hvigorw not found. Looked in:`,
        ...candidates.map((candidate) => `  - ${candidate}`),
        ``,
        `Install the HarmonyOS command line tools into ${COMMAND_LINE_TOOLS}`,
        `or point PASEO_HARMONY_CLT at an existing install. See docs/harmonyos.md.`,
      ].join("\n"),
    );
  }
  return found;
}

function resolveSdkHome() {
  const candidates = [
    process.env.DEVECO_SDK_HOME,
    process.env.HOS_SDK_HOME,
    path.join(COMMAND_LINE_TOOLS, "sdk"),
    path.join(TOOLS_HOME, "sdk"),
  ].filter((candidate) => typeof candidate === "string" && candidate.length > 0);
  const found = candidates.find((candidate) => existsSync(candidate) && hasSdkPayload(candidate));
  if (!found) {
    fail(
      [
        `HarmonyOS SDK not found. Looked in:`,
        ...candidates.map((candidate) => `  - ${candidate}`),
        ``,
        `Put the SDK under ${path.join(TOOLS_HOME, "sdk")} or set DEVECO_SDK_HOME.`,
        `See docs/harmonyos.md for the download steps.`,
      ].join("\n"),
    );
  }
  return found;
}

function hasSdkPayload(dir) {
  try {
    return readdirSync(dir).some((entry) => !entry.startsWith("."));
  } catch {
    return false;
  }
}

function buildHap({ buildMode, hvigorw, sdkHome, projectDir }) {
  run(
    hvigorw,
    [
      "assembleHap",
      "--mode",
      "module",
      "-p",
      "product=default",
      "-p",
      `buildMode=${buildMode}`,
      "--no-daemon",
    ],
    {
      cwd: projectDir,
      // HarmonyOS products resolve DEVECO_SDK_HOME; OpenHarmony products
      // resolve OHOS_BASE_SDK_HOME. Set both so either runtimeOS works.
      env: { ...process.env, DEVECO_SDK_HOME: sdkHome, OHOS_BASE_SDK_HOME: sdkHome },
    },
  );
}

async function findLatestHap(outputs, { unsignedOnly = false } = {}) {
  if (!existsSync(outputs)) {
    return null;
  }
  const entries = await readdir(outputs);
  const haps = entries.filter((entry) => entry.endsWith(unsignedOnly ? "-unsigned.hap" : ".hap"));
  if (haps.length === 0) {
    return null;
  }
  const withStats = await Promise.all(
    haps.map(async (name) => {
      const filePath = path.join(outputs, name);
      const info = await stat(filePath);
      return { filePath, mtimeMs: info.mtimeMs };
    }),
  );
  withStats.sort((left, right) => right.mtimeMs - left.mtimeMs);
  return withStats[0].filePath;
}

function findSigningTool(sdkHome) {
  // hvigor expects the SDK at <sdkHome>/<platformVersion>/<component>; the
  // toolchain version dir changes with every SDK (26.0.0 today), so look it up.
  const candidates = [];
  try {
    for (const entry of readdirSync(sdkHome, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      candidates.push(
        path.join(sdkHome, entry.name, "toolchains", "lib", "hap-sign-tool.jar"),
        path.join(sdkHome, entry.name, "openharmony", "toolchains", "lib", "hap-sign-tool.jar"),
      );
    }
  } catch {
    // fall through to the static candidates below
  }
  candidates.push(
    path.join(sdkHome, "default", "openharmony", "toolchains", "lib", "hap-sign-tool.jar"),
    path.join(sdkHome, "toolchains", "lib", "hap-sign-tool.jar"),
  );
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function isWithin(root, file) {
  const relative = path.relative(root, file);
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

async function readSigningConfig(dev) {
  const stableDir = path.join(TOOLS_HOME, "signing");
  const devDir = process.env.PASEO_HARMONY_DEV_SIGNING_DIR ?? path.join(TOOLS_HOME, "signing-dev");
  const directory = dev ? devDir : stableDir;
  if (!directory || !existsSync(path.join(directory, "signing.json"))) {
    return null;
  }
  const root = await realpath(directory);
  const configPath = path.join(root, "signing.json");
  const stableDirs = [stableDir, path.join(os.homedir(), ".paseo-harmony/signing")];
  if (dev) {
    const overlapsStable = stableDirs.some((dir) => isWithin(dir, root) || isWithin(root, dir));
    if (overlapsStable || !(await lstat(configPath)).isFile()) {
      fail("Dev signing requires a separate directory with its own signing.json");
    }
  }
  // A copied signing.json may still reference the release keystore. Check the
  // resolved paths (including symlinks) without opening the signing material.
  async function resolveFile(file) {
    const resolved = await realpath(path.resolve(root, file));
    if (!isWithin(root, resolved)) {
      fail("Dev signing files must be inside the dedicated Dev signing directory");
    }
    return resolved;
  }
  const text = await readFile(configPath, "utf8");
  let material;
  try {
    material = JSON.parse(text);
  } catch {
    // JSON.parse errors may echo a fragment of the input.
    fail("Invalid signing.json");
  }
  const files = ["keystoreFile", "appCertFile", "profileFile"];
  const required = [...files, "keyAlias", "keystorePwd", "keyPwd"];
  if (required.some((key) => typeof material?.[key] !== "string")) {
    fail("Invalid or incomplete signing.json");
  }
  if (dev) {
    for (const key of files) {
      material[key] = await resolveFile(material[key]);
    }
  }
  return material;
}

async function signHap({ hapPath, sdkHome, dev }) {
  const material = await readSigningConfig(dev);
  if (!material) {
    log(`no ${dev ? "Dev " : ""}signing.json; leaving the hap unsigned`);
    return hapPath;
  }
  const signingTool = findSigningTool(sdkHome);
  if (!signingTool) {
    fail(`hap-sign-tool.jar not found under ${sdkHome}; cannot sign`);
  }
  const signedPath = hapPath.replace(/\.hap$/, "-signed.hap");
  const args = [
    "-jar",
    signingTool,
    "sign-app",
    "-mode",
    "localSign",
    "-keyAlias",
    material.keyAlias,
    "-signAlg",
    material.signAlg ?? "SHA256withECDSA",
    "-keystoreFile",
    material.keystoreFile,
    "-keystorePwd",
    material.keystorePwd,
    "-keyPwd",
    material.keyPwd,
    "-appCertFile",
    material.appCertFile,
    "-profileFile",
    material.profileFile,
    "-inFile",
    hapPath,
    "-outFile",
    signedPath,
  ];
  // JDK 21.0.0 rejects hvigor's zip64 headers ("Invalid CEN header (invalid
  // zip64 extra data field size)"); 17.0.10+ and 21.0.1+ read them. Point
  // PASEO_HARMONY_JAVA at a working JRE when the default java is affected.
  // Never log signing arguments or let the tool echo them on failure.
  if (args.some((arg) => typeof arg !== "string" || arg.includes("\0"))) {
    fail("Invalid signing arguments");
  }
  const result = spawnSync(process.env.PASEO_HARMONY_JAVA ?? "java", args, { stdio: "ignore" });
  if (result.error || result.status !== 0) {
    fail("hap-sign-tool failed; check the JRE and signing configuration");
  }
  return signedPath;
}

function resolveHdc() {
  const candidates = [path.join(COMMAND_LINE_TOOLS, "bin", "hdc")];
  try {
    for (const entry of readdirSync(path.join(TOOLS_HOME, "sdk"), {
      withFileTypes: true,
    })) {
      if (entry.isDirectory()) {
        candidates.push(path.join(TOOLS_HOME, "sdk", entry.name, "toolchains", "hdc"));
      }
    }
  } catch {
    // no SDK dir; fall back to PATH
  }
  return candidates.find((candidate) => existsSync(candidate)) ?? "hdc";
}

function installHap(hapPath) {
  const hdc = resolveHdc();
  log(`$ ${hdc} install -r ${hapPath}`);
  const result = spawnSync(hdc, ["install", "-r", hapPath], {
    encoding: "utf8",
    shell: false,
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) {
    fail(`failed to run ${hdc}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(`${hdc} exited with code ${result.status}`);
  }
  // hdc can exit 0 after "Connect server failed", so its process status alone
  // is not sufficient proof that the package reached the device.
  if (!/install bundle successfully/i.test(`${result.stdout}\n${result.stderr}`)) {
    fail("hdc did not confirm that the package was installed");
  }
}

async function publishHap(hapPath, hapDir) {
  await mkdir(hapDir, { recursive: true });
  const target = path.join(hapDir, path.basename(hapPath));
  await cp(hapPath, target);
  log(`hap: ${target}`);
  return target;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const { dev } = options;
  const { projectDir, hapDir, webTarget } = buildPaths(dev);
  const outputPath = "entry/build/default/outputs/default";
  const stableOutputs = path.join(HARMONY_DIR, outputPath);

  if (options.verifyAssets) {
    await verifyWebAssets({ webTarget, dev });
    return;
  }

  if (options.installOnly) {
    // Only Dev replaces its scratch project during --assets-only.
    const outputs = dev ? hapDir : stableOutputs;
    const existing = await findLatestHap(outputs);
    if (!existing) {
      fail(`no built hap found in ${outputs}; build this edition first`);
    }
    installHap(existing);
    return;
  }

  if (!options.skipWeb) exportWebApp();
  const nativeVersion = await readNativeVersion();
  if (dev) {
    await stageProject({ projectDir, dev, nativeVersion });
  } else {
    await stampManifest({ projectDir, dev, nativeVersion });
    await syncWebAssets(projectDir);
  }
  log(`staged ${nativeVersion.appVersion} at ${projectDir}`);

  if (options.assetsOnly) {
    log("assets only: stopping before hvigor");
    return;
  }

  const sdkHome = resolveSdkHome();
  const hvigorw = resolveHvigorw();
  buildHap({ buildMode: options.buildMode, hvigorw, sdkHome, projectDir });

  const outputs = path.join(projectDir, outputPath);
  const hapPath = await findLatestHap(outputs, { unsignedOnly: true });
  if (!hapPath) {
    fail(`hvigor finished but no .hap was found under ${outputs}`);
  }
  let finalPath = hapPath;
  if (!options.skipSign) {
    finalPath = await signHap({ hapPath, sdkHome, dev });
  }
  finalPath = await publishHap(finalPath, hapDir);

  if (options.install) {
    installHap(finalPath);
  } else if (dev && finalPath.endsWith("-unsigned.hap")) {
    log(
      `Unsigned Dev HAP for emulator testing. For a phone, sign ${DEV_BUNDLE_NAME} or run npm run harmony:export:dev.`,
    );
  } else {
    log(`install with: hdc install -r ${finalPath}`);
  }
}

await main();
