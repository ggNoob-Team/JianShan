import { execFileSync, fork, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createReadStream, existsSync } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import lockfile from "proper-lockfile";
import { z } from "zod";
import {
  buildPaths,
  COMMAND_LINE_TOOLS,
  DEV_BUNDLE_NAME,
  readNativeVersion,
  REPO_ROOT,
  TOOLS_HOME,
} from "../../packages/harmony/scripts/harmony-project.mjs";
import { gateway } from "./hot.mjs";

const jobs = join(REPO_ROOT, ".dev/mcp-dev");
const macDir = join(REPO_ROOT, "packages/desktop/release-dev");
const { buildDir, projectDir } = buildPaths(true);
const lockOptions = { stale: 60_000 };

function git(...args) {
  return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8", timeout: 10000 }).trim();
}

async function latestMacTag() {
  const portal = await readFile(join(REPO_ROOT, "docs/webview/index.html"), "utf8");
  const files = existsSync(macDir) ? await readdir(macDir) : [];
  const tags = [...[portal, ...files].join("\n").matchAll(/-DEV(\d{3,6})-arm64\.dmg/g)];
  return Math.max(0, ...tags.map((match) => Number(match[1])));
}

export async function checkDev() {
  const { appVersion, androidVersionCode } = await readNativeVersion();
  const signing = process.env.PASEO_HARMONY_DEV_SIGNING_DIR ?? join(TOOLS_HOME, "signing-dev");
  const desktop = JSON.parse(
    await readFile(join(REPO_ROOT, "packages/desktop/package.json"), "utf8"),
  );
  return {
    checkout: REPO_ROOT,
    branch: git("branch", "--show-current") || null,
    commit: git("rev-parse", "HEAD"),
    dirty: Boolean(git("status", "--porcelain")),
    gateway,
    harmony: {
      bundleName: DEV_BUNDLE_NAME,
      version: appVersion,
      versionCode: androidVersionCode,
      hvigor: existsSync(join(COMMAND_LINE_TOOLS, "bin/hvigorw")),
      devSigningFile: existsSync(join(signing, "signing.json")),
    },
    macos: {
      version: desktop.version,
      supported: process.platform === "darwin" && process.arch === "arm64",
      latestLocalBuildNumber: await latestMacTag(),
    },
  };
}

async function describe(file) {
  const info = await lstat(file);
  if (!info.isFile() || !info.size) throw new Error(`产物无效：${basename(file)}`);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return { path: file, bytes: info.size, sha256: hash.digest("hex") };
}

async function save(path, value) {
  await writeFile(`${path}.tmp`, JSON.stringify(value), { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}

async function runBuild(job, dir) {
  const status = join(dir, "status.json");
  const log = await open(job.log, "wx", 0o600);
  // Only the fixed build commands below write to this private log. MCP stdout is JSON-RPC.
  async function step(command, args, env = {}) {
    job.step = [command, ...args].join(" ");
    await save(status, job);
    const child = spawn(command, args, {
      cwd: REPO_ROOT,
      env: { ...process.env, ...env },
      stdio: ["ignore", log.fd, log.fd],
    });
    const [code, signal] = await once(child, "close");
    if (code !== 0) throw new Error(`命令失败 (${signal ?? code})，请在本机查看构建日志`);
  }
  async function archive(source) {
    const file = join(dir, basename(source));
    await copyFile(source, file);
    return describe(file);
  }
  try {
    if (job.target === "harmony") {
      await step("npm", ["run", "harmony:dev", ...(job.sign ? [] : ["--", "--skip-sign"])]);
      await step("npm", ["run", "harmony:dev", "--", "--verify-assets"]);
      await step("npm", ["run", "harmony:export:dev"]);
      // The Dev project is recreated for every build; outputs/hap can contain older signed files.
      const output = join(projectDir, "entry/build/default/outputs/default");
      const suffix = job.sign ? "-signed.hap" : "-unsigned.hap";
      const haps = (await readdir(output)).filter((file) => file.endsWith(suffix));
      if (haps.length !== 1) throw new Error("未找到本次构建对应签名模式的唯一 HAP");
      return [
        await archive(join(output, haps[0])),
        await archive(join(buildDir, `paseo-harmony-dev-${job.source.harmony.version}.zip`)),
      ];
    }
    const app = join(macDir, "mac-arm64/QianDaoLake Dev.app");
    const image = join(
      macDir,
      `QianDaoLake-Dev-${job.source.macos.version}-${job.buildTag}-arm64.dmg`,
    );
    await step("npm", ["run", "build:desktop:dev"], {
      QDL_DEV_BUILD_TAG: job.buildTag,
      EXPO_PUBLIC_PASEO_DEV_COMMIT: job.source.commit,
    });
    const plist = join(app, "Contents/Info.plist");
    function value(field) {
      return execFileSync("/usr/libexec/PlistBuddy", ["-c", `Print :${field}`, plist], {
        encoding: "utf8",
      }).trim();
    }
    if (
      value("CFBundleIdentifier") !== "sh.paseo.desktop.dev" ||
      value("CFBundleShortVersionString") !== `${job.source.macos.version}-${job.buildTag}`
    )
      throw new Error("开发版应用标识或版本不匹配");
    await step("codesign", ["--verify", "--deep", "--strict", app]);
    await step("hdiutil", ["verify", image]);
    return [await archive(image)];
  } finally {
    await log.close();
  }
}

// A client can close stdio immediately after receiving the job ID. The worker owns
// the lock and writes the terminal state even if the MCP process goes away.
export function startBuild(input) {
  return new Promise((resolve, reject) => {
    const child = fork(new URL("./worker.mjs", import.meta.url), [JSON.stringify(input)], {
      detached: true,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      execArgv: [],
      cwd: REPO_ROOT,
    });
    child.once("error", reject);
    child.once("exit", () => reject(new Error("Dev 构建进程启动失败，请检查 dev_build_status")));
    child.once("message", (message) => {
      child.disconnect();
      child.unref();
      if (message.error) reject(new Error(message.error));
      else resolve(message);
    });
  });
}

export async function build({ target, sign, buildTag }, started) {
  if (target === "harmony" && buildTag !== undefined) throw new Error("鸿蒙不接受 macOS 编号");
  if (target === "macos" && (!buildTag || sign !== undefined))
    throw new Error("macOS 需要 buildTag，不接受 sign");
  await mkdir(jobs, { recursive: true, mode: 0o700 });
  // Both platforms overwrite packages/app/dist. Serialize even across MCP clients.
  const release = await lockfile.lock(jobs, lockOptions).catch((error) => {
    if (error.code === "ELOCKED") throw new Error("此工作区已有 Dev 构建，请查询 dev_build_status");
    throw error;
  });
  try {
    const source = await checkDev();
    if (target === "macos") {
      if (!source.macos.supported) throw new Error("请在 Apple Silicon Mac 运行此工具");
      if (Number(buildTag.slice(3)) <= source.macos.latestLocalBuildNumber)
        throw new Error("请递增 DEV 编号");
    } else if (sign && !source.harmony.devSigningFile) throw new Error("没有独立鸿蒙 Dev 签名配置");
    const id = randomUUID();
    const dir = join(jobs, id);
    await mkdir(dir, { mode: 0o700 });
    const job = {
      id,
      target,
      source,
      ...(target === "harmony" ? { sign: sign ?? false } : { buildTag }),
      state: "running",
      startedAt: Date.now(),
      log: join(dir, "build.log"),
    };
    const status = join(dir, "status.json");
    await save(status, job);
    await save(join(jobs, "latest.json"), id);
    started({ id, target, state: job.state });
    try {
      const artifacts = await runBuild(job, dir);
      await save(status, { ...job, state: "success", finishedAt: Date.now(), artifacts });
    } catch (error) {
      await save(status, {
        ...job,
        state: "failure",
        finishedAt: Date.now(),
        error: error.message,
      });
    }
  } finally {
    await release();
  }
}

export async function buildStatus(id) {
  if (!existsSync(join(jobs, "latest.json"))) throw new Error("此工作区尚无 Dev 构建记录");
  const latest = z.uuid().parse(JSON.parse(await readFile(join(jobs, "latest.json"), "utf8")));
  const job = JSON.parse(await readFile(join(jobs, id ?? latest, "status.json"), "utf8"));
  if (job.id !== (id ?? latest)) throw new Error("构建记录 ID 不匹配");
  if (
    job.state === "running" &&
    (job.id !== latest || !(await lockfile.check(jobs, lockOptions)))
  ) {
    return { ...job, state: "interrupted" };
  }
  return job;
}

export async function verifyArtifacts(id) {
  const job = await buildStatus(id);
  if (job.state !== "success") throw new Error(`构建状态为 ${job.state}，尚无可用产物`);
  const artifacts = [];
  for (const saved of job.artifacts) {
    const actual = await describe(join(jobs, job.id, basename(saved.path)));
    if (actual.sha256 !== saved.sha256) throw new Error(`产物校验失败：${basename(saved.path)}`);
    artifacts.push(actual);
  }
  return { id: job.id, target: job.target, artifacts };
}
