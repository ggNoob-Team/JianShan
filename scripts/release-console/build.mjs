import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { InputError } from "./plan.mjs";

// Never forward arbitrary command lines, package output or signing credentials to the ledger.
const stages = [
  [/building app dependencies/, "编译应用依赖"],
  [/generating Android project/, "生成 Android 工程"],
  [/building APK for/, "Gradle · 解析依赖"],
  [/^> Task :app:mergeReleaseNativeLibs/, "Gradle · 合并原生库"],
  [/^> Task :app:createBundleReleaseJsAndAssets/, "Metro · 打包 JavaScript 与资源"],
  [/^> Task :app:compileReleaseKotlin/, "Gradle · 编译 Kotlin"],
  [/^> Task :app:minifyReleaseWithR8/, "Gradle · 压缩与优化"],
  [/^> Task :app:packageRelease/, "Gradle · 生成安装包"],
  [/^> Task :app:assembleRelease/, "Gradle · 编译完成"],
  [/^Exported: dist/, "Web 资源导出完成"],
];
export function buildStage(line) {
  return stages.find(([pattern]) => pattern.test(line))?.[1];
}
function failureHint(output) {
  const dependency = output.match(/Could not (?:resolve|download) ([\w.-]+:[\w.-]+:[\w.-]+)/)?.[1];
  if (/No cached version|No cached resource/.test(output)) return "离线缓存缺失";
  if (/Network is unreachable|Could not (?:GET|HEAD)|ETIMEDOUT|ECONNRESET/.test(output))
    return `依赖下载失败${dependency ? " · " + dependency : ""}，请检查网络和仓库连接`;
  if (output.includes("ENOSPC")) return "构建盘空间不足";
  const task = output.match(/Execution failed for task '([:\w.-]+)'/)?.[1];
  if (task) return `Gradle 任务 ${task} 失败`;
  const code = output.match(/(?:npm error code |error )(TS\d+|E[A-Z0-9_]+)/)?.[1];
  return code ?? "请检查构建环境及依赖";
}
function terminate(child, signal) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch (e) {
    if (e.code !== "ESRCH") throw e;
  }
}
export function runner(dir, env, progress) {
  return async function run(
    bin,
    args,
    step,
    { minutes = 15, extraEnv = {}, cwd = dir, secret = false } = {},
  ) {
    progress(step);
    // Linux workers own a separate process group per command. npm can leave a downloader behind.
    const child = spawn(bin, args, {
      cwd,
      env: { ...env, ...extraEnv },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "",
      expired = false,
      force;
    const timeout = setTimeout(() => {
      expired = true;
      terminate(child, "SIGTERM");
      force = setTimeout(() => terminate(child, "SIGKILL"), 5000);
    }, minutes * 60000);
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on("line", (line) => {
        if (secret) return;
        output = (output + line + "\n").slice(-65536);
        const stage = buildStage(line);
        if (stage) progress(stage);
      });
    }
    try {
      const code = await new Promise((resolve, reject) => {
        child.once("error", () =>
          reject(new InputError(`${step}：无法启动 ${bin.split("/").pop()}`)),
        );
        child.once("close", resolve);
      });
      if (expired) throw new InputError(`${step}超时（${minutes} 分钟），已停止本步骤`);
      if (code !== 0)
        throw new InputError(
          `${step}失败（${code}）· ${secret ? "请检查签名证书、Profile 和密钥是否匹配" : failureHint(output)}`,
        );
      return output;
    } finally {
      clearTimeout(timeout);
      clearTimeout(force);
    }
  };
}
export async function installDependencies(dir, run) {
  // Use the library's install-only opt-out even when rebuilding a tag that predates this worker.
  // Android reads packages/app/package.json, not this temporary root setting, when compiling math.
  const path = join(dir, "package.json");
  const original = await readFile(path);
  const pkg = JSON.parse(original);
  pkg["enriched-markdown"] = { enableMath: false, enableCodeHighlight: false };
  try {
    await writeFile(path, JSON.stringify(pkg));
    await run(
      "npm",
      [
        "ci",
        "--prefer-offline",
        "--no-audit",
        "--no-fund",
        "--fetch-retries=2",
        "--fetch-timeout=90000",
      ],
      "安装依赖 · 跳过 iOS 资源",
      { minutes: 12 },
    );
  } finally {
    await writeFile(path, original);
  }
}
export async function androidGrammars(dir, run, progress) {
  const pkg = join(dir, "packages/react-native-enriched-markdown");
  const script = join(pkg, "vendor-grammars.mjs");
  const manifest = join(pkg, "cpp/highlight/grammar-versions.json");
  const pins = await readFile(manifest);
  const hash = createHash("sha256")
    .update(pins)
    .update(await readFile(script))
    .digest("hex");
  const cache = join(tmpdir(), "qdl-grammars-" + hash);
  if (!(await stat(cache).catch(() => null))) {
    const stage = await mkdtemp(join(tmpdir(), "qdl-grammar-stage-"));
    try {
      const { runtime } = JSON.parse(pins);
      if (!/^v\d+\.\d+\.\d+$/.test(runtime.ref)) throw new InputError("不支持的 Tree-sitter 版本");
      const tar = join(stage, "runtime.tar.gz");
      await run(
        "curl",
        [
          "--fail",
          "--silent",
          "--show-error",
          "--location",
          "--proto",
          "=https",
          "--connect-timeout",
          "10",
          "--max-time",
          "120",
          "--retry",
          "2",
          "-o",
          tar,
          `https://codeload.github.com/tree-sitter/tree-sitter/tar.gz/refs/tags/${runtime.ref}`,
        ],
        "下载 Tree-sitter 运行库",
        { minutes: 7 },
      );
      if (
        createHash("sha256")
          .update(await readFile(tar))
          .digest("hex") !== runtime.sha256
      )
        throw new InputError("Tree-sitter 运行库 SHA-256 不匹配");
      const lib = "tree-sitter-" + runtime.ref.slice(1) + "/lib";
      await run("tar", ["-xzf", tar, "-C", stage, lib], "解压 Tree-sitter 运行库");
      const out = join(stage, "vendor");
      await run(
        "node",
        [
          script,
          "--from-npm",
          "--vendor-dir",
          out,
          "--manifest",
          manifest,
          "--runtime-src",
          join(stage, lib),
        ],
        "下载并核对代码高亮语法",
        { minutes: 7, cwd: pkg },
      );
      await rename(out, cache);
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
  progress("恢复 Android 代码高亮缓存");
  const vendor = join(pkg, "cpp/highlight/vendor");
  await mkdir(vendor, { recursive: true });
  for (const part of ["tree-sitter", "grammars"])
    await cp(join(cache, part), join(vendor, part), { recursive: true });
}
