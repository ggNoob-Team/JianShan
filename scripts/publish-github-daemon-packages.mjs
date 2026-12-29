import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { githubDaemonNames } from "./pack-github-daemon-packages.mjs";
import { compareReleaseVersions, parseReleaseVersion } from "./release-version-utils.mjs";
import { isMainModule } from "./is-main-module.mjs";

const registry = "https://npm.pkg.github.com";
const cli = "@ggnoob-team/paseo";
function integrity(bytes) {
  return "sha512-" + createHash("sha512").update(bytes).digest("base64");
}

export function readPackages(directory, version) {
  parseReleaseVersion(version);
  return githubDaemonNames.map((name) => {
    const path = join(directory, `${name.slice(1).replace("/", "-")}-${version}.tgz`);
    return { name, version, path, integrity: integrity(readFileSync(path)) };
  });
}

async function get(url) {
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${process.env.NODE_AUTH_TOKEN}`,
      "Cache-Control": "no-cache",
    },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok)
    throw new Error(`GitHub Packages HTTP ${res.status}，无法核实已有包，请检查仓库的包访问权限`);
  return res;
}
async function metadata(name) {
  const res = await get(`${registry}/${name.replace("/", "%2f")}`);
  const data = await res.json();
  if (
    data.name !== name ||
    !data.versions ||
    typeof data.versions !== "object" ||
    Array.isArray(data.versions)
  )
    throw new Error(`无效的 GitHub Packages 元数据：${name}`);
  return data;
}
async function lookupRemote({ name, version }) {
  const { versions } = await metadata(name);
  if (!Object.hasOwn(versions, version)) return null;
  const dist = versions[version]?.dist;
  if (dist?.integrity?.startsWith("sha512-")) return dist.integrity;
  // Some GitHub packuments expose only shasum. Verify the actual tarball in that case.
  if (!dist?.tarball || new URL(dist.tarball).origin !== registry)
    throw new Error(`无法核对 ${name}@${version} 的 SHA-512`);
  const res = await get(dist.tarball);
  return integrity(Buffer.from(await res.arrayBuffer()));
}
function npm(args) {
  try {
    execFileSync("npm", [...args, "--registry", registry], {
      encoding: "utf8",
      stdio: ["ignore", "inherit", "pipe"],
    });
  } catch (error) {
    if (error.stderr) process.stderr.write(error.stderr);
    throw error;
  }
}
function matches(pkg, actual) {
  if (actual === null) return false;
  if (actual !== pkg.integrity)
    throw new Error(
      `${pkg.name}@${pkg.version} 已存在且 SHA-512 不一致，请使用新版本号。不会删除或覆盖已有包。`,
    );
  return true;
}
async function verifyOne(pkg, lookup, attempts) {
  for (let i = 0; i < attempts; i++) {
    if (i) await delay(2000);
    if (matches(pkg, await lookup(pkg))) return;
  }
  throw new Error(`未找到可验证的 ${pkg.name}@${pkg.version}，请检查 GitHub Packages 后再重试`);
}
export async function publishMissing(packages, { lookup, publish }) {
  // A conflict on the last package must not leave six newly published dependencies.
  const missing = [];
  for (const pkg of packages) {
    if (!matches(pkg, await lookup(pkg))) missing.push(pkg);
    else process.stdout.write(`Reusing verified ${pkg.name}@${pkg.version}\n`);
  }
  for (const pkg of missing) {
    try {
      await publish(pkg);
    } catch (error) {
      if (!/\b(E409|EPUBLISHCONFLICT)\b/.test(error.stderr ?? "")) throw error;
      // Another producer may have won the race after preflight. Never retry the PUT.
      await verifyOne(pkg, lookup, 4);
    }
  }
}
export async function verifyPackages(packages, lookup, attempts = 1) {
  for (const pkg of packages) await verifyOne(pkg, lookup, attempts);
}
async function updateTags(version) {
  const tags = (await metadata(cli))["dist-tags"];
  if (!tags) throw new Error("无法核对 CLI dist-tags");
  for (const tag of parseReleaseVersion(version).isPrerelease
    ? ["archify"]
    : ["archify", "latest"]) {
    if (tags[tag] && compareReleaseVersions(tags[tag], version) >= 0) continue;
    npm(["dist-tag", "add", `${cli}@${version}`, tag]);
  }
}
if (isMainModule(import.meta.url)) {
  const [mode, directory, version] = process.argv.slice(2);
  const packages = readPackages(directory, version);
  if (mode === "publish") {
    await publishMissing(packages, {
      lookup: lookupRemote,
      publish: (pkg) => npm(["publish", pkg.path, "--tag", "archify"]),
    });
  } else if (mode === "verify") {
    await verifyPackages(packages, lookupRemote, 4);
    await updateTags(version);
  } else throw new Error("Expected publish or verify");
}
