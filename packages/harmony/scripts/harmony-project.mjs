import { createHash, X509Certificate } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { prepareScanner } from "./prepare-scanner.mjs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
export const HARMONY_DIR = fileURLToPath(new URL("../", import.meta.url));
export const REPO_ROOT = path.resolve(HARMONY_DIR, "../..");
const APP_DIR = path.join(REPO_ROOT, "packages/app");
export const WEB_SOURCE = path.join(APP_DIR, "dist");
export const TOOLS_HOME =
  process.env.PASEO_HARMONY_HOME ?? path.join(os.homedir(), ".paseo-harmony");
export const COMMAND_LINE_TOOLS =
  process.env.PASEO_HARMONY_CLT ?? path.join(TOOLS_HOME, "command-line-tools");

const MAIN = "entry/src/main";
const RAWFILE = `${MAIN}/resources/rawfile`;
const DEV_ASSETS = path.join(HARMONY_DIR, "dev/rawfile");
const SCANNER = path.join(HARMONY_DIR, "build/scanner");
export const DEV_BUNDLE_NAME = "sh.qiandao.app.dev";
const DEV_LABEL = "QianDaoLake Dev";
const ICONS = [
  "AppScope/resources/base/media/app_icon.png",
  `${MAIN}/resources/base/media/app_icon.png`,
];

// The scanner build owns build/scanner, not either Harmony staging directory.
export function devAssetSources() {
  return [DEV_ASSETS, SCANNER];
}

export function buildPaths(dev) {
  const buildDir = path.join(HARMONY_DIR, "build", dev ? "dev" : "");
  const projectDir = dev ? path.join(buildDir, "project") : HARMONY_DIR;
  const hapDir = path.join(buildDir, "outputs/hap");
  const webTarget = path.join(dev ? projectDir : HARMONY_DIR, RAWFILE);
  return { buildDir, projectDir, hapDir, webTarget };
}

export async function readNativeVersion() {
  const packageJson = JSON.parse(await readFile(path.join(APP_DIR, "package.json"), "utf8"));
  const { getNativeReleaseVersion } = require(path.join(APP_DIR, "native-release-version.js"));
  return getNativeReleaseVersion(packageJson.version);
}

export function setField(text, key, value) {
  // The project's JSON5 keys may be bare or quoted.
  const pattern = new RegExp(`(^[ \\t]*"?${key}"?\\s*:\\s*)[^,\\n]+`, "m");
  if (!pattern.test(text)) {
    throw new Error(`Missing JSON5 field: ${key}`);
  }
  return text.replace(pattern, (_, prefix) => prefix + value);
}

export async function stampManifest({ projectDir, dev, nativeVersion }) {
  const target = path.join(projectDir, "AppScope/app.json5");
  const stableBundle = process.env.PASEO_HARMONY_BUNDLE_NAME ?? "sh.paseo.app";
  const bundleName = dev ? DEV_BUNDLE_NAME : stableBundle;
  const original = await readFile(target, "utf8");
  let text = setField(original, "bundleName", JSON.stringify(bundleName));
  text = setField(text, "versionCode", String(nativeVersion.androidVersionCode));
  text = setField(text, "versionName", JSON.stringify(nativeVersion.appVersion));
  if (original !== text) await writeFile(target, text);
}

async function setDevLabel(root, key) {
  const file = path.join(root, "resources/base/element/string.json");
  const strings = JSON.parse(await readFile(file, "utf8"));
  const label = strings.string.find((entry) => entry.name === key);
  if (!label) {
    throw new Error(`Missing ${key} in ${file}`);
  }
  label.value = DEV_LABEL;
  await writeFile(file, `${JSON.stringify(strings, null, 2)}\n`);
}

// ArkTS needs the public trust anchor for WSS and the SPKI pin for HTTP.
// Bind both to the desktop endpoint at build time, including offline DevEco exports.
export async function sharedPreviewSource() {
  const { ip, port, certificateSha256 } = JSON.parse(
    await readFile(path.join(REPO_ROOT, "packages/desktop/src/features/dev-assets.json"), "utf8"),
  );
  const cert = new X509Certificate(await readFile(path.join(HARMONY_DIR, "dev/shared-assets.crt")));
  if (
    cert.checkIP(ip) !== ip ||
    cert.fingerprint256.replaceAll(":", "").toLowerCase() !== certificateSha256
  ) {
    throw new Error("Harmony Dev certificate does not match the shared desktop endpoint");
  }
  const pin = createHash("sha256")
    .update(cert.publicKey.export({ type: "spki", format: "der" }))
    .digest("base64");
  const profile = { ip, port, ca: cert.raw.toString("base64"), pin };
  return `import type { PreviewServer } from './dev-pairing';
export const SHARED_PREVIEW: PreviewServer = ${JSON.stringify(profile, null, 2)};
`;
}

async function configureDev(projectDir) {
  const main = path.join(projectDir, MAIN);
  // Keep Dev code outside the release module. The portal runs assembleApp
  // directly from entry/ after harmony:web, without staging a project.
  await cp(path.join(HARMONY_DIR, "dev/ets"), path.join(main, "ets"), { recursive: true });
  await writeFile(path.join(main, "ets/web/shared-preview.ets"), await sharedPreviewSource());
  const buildProfile = path.join(projectDir, "build-profile.json5");
  const profile = await readFile(buildProfile, "utf8");
  await writeFile(
    buildProfile,
    profile.replace("~/.paseo-harmony/signing.", "~/.paseo-harmony/signing-dev."),
  );
  await setDevLabel(path.join(projectDir, "AppScope"), "app_name");
  await setDevLabel(main, "EntryAbility_label");
  const pages = path.join(main, "resources/base/profile/main_pages.json");
  await writeFile(pages, `${JSON.stringify({ src: ["pages/Index", "pages/Dev"] }, null, 2)}\n`);
}

// Copy only project inputs. Neither hvigor scratch nor a previous edition's
// generated rawfile, IDE settings or signing files belong in a fresh project.
const PROJECT_INPUTS = [
  "AppScope",
  "hvigor/hvigor-config.json5",
  "hvigorfile.ts",
  "oh-package.json5",
  "entry/build-profile.json5",
  "entry/hvigorfile.ts",
  "entry/oh-package.json5",
  MAIN,
];

async function copySources(projectDir, dev) {
  const profile = await readFile(path.join(HARMONY_DIR, "build-profile.json5"), "utf8");
  if (!/"?signingConfigs"?\s*:\s*\[\s*\]/.test(profile)) {
    throw new Error(
      "Expected empty signingConfigs in build-profile.json5; sign outside the source project",
    );
  }
  await mkdir(projectDir, { recursive: true });
  await writeFile(path.join(projectDir, "build-profile.json5"), profile);
  function filter(file) {
    const relative = path.relative(HARMONY_DIR, file).split(path.sep).join("/");
    if (relative === RAWFILE || ICONS.includes(relative)) {
      return !dev;
    }
    const name = path.basename(file);
    if (/^(signing(-dev)?|signing\.json)$|\.(p12|pfx|cer|p7b|pem|key|jks)$/i.test(name)) {
      return false;
    }
    return true;
  }
  for (const input of PROJECT_INPUTS) {
    await cp(path.join(HARMONY_DIR, input), path.join(projectDir, input), {
      recursive: true,
      filter,
    });
  }
}

export async function syncWebAssets(projectDir) {
  if (!existsSync(path.join(WEB_SOURCE, "index.html"))) {
    throw new Error("Missing packages/app/dist/index.html; build the web app first");
  }
  const icon = process.env.PASEO_HARMONY_ICON ?? path.join(HARMONY_DIR, "assets/app_icon.png");
  for (const relative of ICONS) {
    const target = path.join(projectDir, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await cp(icon, target);
  }
  // Root-absolute URLs (/_expo/..., /assets/...) resolve at the rawfile root.
  const rawfile = path.join(projectDir, RAWFILE);
  await rm(rawfile, { recursive: true, force: true });
  await cp(WEB_SOURCE, rawfile, { recursive: true });
}

export async function stageProject({ projectDir, dev, nativeVersion }) {
  // Stable exports reuse the rawfile and icons generated in-place by harmony:web.
  if (!dev) {
    for (const file of [`${RAWFILE}/index.html`, ...ICONS]) {
      if (!existsSync(path.join(HARMONY_DIR, file))) {
        throw new Error(`Missing ${file}; run npm run harmony:web first`);
      }
    }
  }
  if (projectDir === HARMONY_DIR) throw new Error("Cannot stage over the release project");
  await rm(projectDir, { recursive: true, force: true });
  await copySources(projectDir, dev);
  await stampManifest({ projectDir, dev, nativeVersion });
  if (dev) {
    await configureDev(projectDir);
    await prepareScanner();
    await syncWebAssets(projectDir);
    // The scanner must not replace the web app's index.html or any other asset.
    const rawfile = path.join(projectDir, RAWFILE);
    for (const source of devAssetSources()) {
      await cp(source, rawfile, { recursive: true, force: false, errorOnExist: true });
    }
  }
}
