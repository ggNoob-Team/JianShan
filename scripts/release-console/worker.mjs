import { homedir } from "node:os";
import { join } from "node:path";
import { createReadStream } from "node:fs";
import { access, readFile, statfs, mkdtemp, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { tmpdir } from "node:os";
import { command, git, inspectGit, prepareGit, compareBuildSources } from "./git.mjs";
import { InputError, versionCode, plan, supportsDispatch } from "./plan.mjs";
import { runner, installDependencies, androidGrammars } from "./build.mjs";
import { localServer, sendProgress } from "./transport.mjs";
const root = process.env.RELEASE_CHECKOUT;
const sdk = join(homedir(), ".paseo-harmony/sdk-release-26");
const tools = join(homedir(), "Android/Sdk/build-tools/36.0.0");
const jdk = join(homedir(), "jdk/jdk-17.0.20.1+1");
const hvigor = join(homedir(), ".paseo-harmony/command-line-tools/bin/hvigorw");
const harmonyJdk = join(homedir(), "jdk/jdk-21.0.12.1+1");
async function harmonyApp(dir, run, version, code, hapOnly) {
  const project = join(dir, "packages/harmony");
  await run("npm", ["run", "harmony:web"], "鸿蒙 · 导出 Web 资源");
  await run("npm", ["run", "harmony:verify"], "鸿蒙 · 校验 Web 资源");
  await run(
    hvigor,
    [
      "assembleApp",
      "--mode",
      "project",
      "-p",
      "product=default",
      "-p",
      "buildMode=release",
      "--no-daemon",
    ],
    hapOnly ? "鸿蒙 · 组装未签名 HAP" : "鸿蒙 · 组装 APP",
    { cwd: project },
  );
  const output = join(project, "build/outputs/default");
  const { summary } = JSON.parse(await readFile(join(output, "pack.info"), "utf8"));
  if (
    summary.app.version.name !== version ||
    summary.app.version.code !== code ||
    summary.app.bundleName !== "sh.paseo.app" ||
    !summary.modules.length ||
    summary.modules.some((m) => m.apiVersion.releaseType !== "Release")
  )
    throw new InputError("鸿蒙包名、版本或正式 SDK 不符");
  if (!hapOnly) return join(output, "harmony-default-unsigned.app");
  const hap = join(project, "entry/build/default/outputs/default/entry-default-unsigned.hap");
  const { app } = JSON.parse(
    await command(dir, "unzip", ["-p", hap, "module.json"], "检查 HAP 元数据"),
  );
  if (
    app.bundleName !== "sh.paseo.app" ||
    app.versionName !== version ||
    app.versionCode !== code ||
    app.apiReleaseType !== "Release"
  )
    throw new InputError("HAP 包名、版本或 SDK 不符");
  return hap;
}
async function buildApk(run, dir, version) {
  const args = [
    "scripts/build-android-apk.sh",
    "--architectures",
    "arm64-v8a",
    "--version",
    version,
    "--no-publish",
    "--workers",
    "2",
    "--no-daemon",
    "--output-dir",
    dir,
  ];
  try {
    await run("bash", args, "Android · 优先使用本地 Gradle 缓存", {
      minutes: 45,
      extraEnv: { QDL_GRADLE_OFFLINE: "1" },
    });
  } catch (error) {
    if (!error.message.includes("离线缓存缺失")) throw error;
    await run("bash", [...args, "--skip-deps"], "Android · 补充 Gradle 依赖并构建", {
      minutes: 45,
    });
  }
}
async function checkBuild(keys) {
  const stats = await statfs(tmpdir());
  if (stats.bavail * stats.bsize < 14 * 1024 ** 3)
    throw new InputError("本机临时盘剩余空间不足 14 GiB");
  if (keys.includes("apk"))
    await Promise.all(
      [join(jdk, "bin/java"), join(tools, "aapt"), join(tools, "apksigner")].map((p) => access(p)),
    ).catch(() => {
      throw new InputError("缺少 JDK 17 或 Android SDK 36");
    });
  if (keys.includes("harmony")) {
    await Promise.all([hvigor, join(harmonyJdk, "bin/java")].map((p) => access(p))).catch(() => {
      throw new InputError("未配置鸿蒙 Release SDK、hvigor 或 JDK 21");
    });
  }
}
async function build({ key, sha, tag, hapOnly, preview, retryTagSha }, res) {
  const version = tag.slice(1),
    code = versionCode(tag);
  if (!["apk", "harmony"].includes(key) || !/^[0-9a-f]{40}$/.test(sha))
    throw new InputError("未知本机构建目标");
  const progress = (message) => sendProgress(res, message);
  progress("核对构建环境和远端提交");
  await checkBuild([key]);
  if (retryTagSha) {
    const comparison = await compareBuildSources(root, retryTagSha, sha, [key]);
    if (!comparison.comparable || comparison.changed[key] !== 0)
      throw new InputError("无法确认打包源代码一致，已停止重试");
  }
  const refs = await git(
    root,
    "ls-remote",
    "origin",
    "refs/heads/main",
    `refs/tags/${tag}`,
    `refs/tags/${tag}^{}`,
  );
  if (
    !refs.includes(`${sha}\trefs/heads/main`) ||
    (!(key === "harmony" && hapOnly === true && preview === true) &&
      !refs
        .split("\n")
        .some(
          (line) =>
            line === `${retryTagSha ?? sha}\trefs/tags/${tag}` ||
            line === `${retryTagSha ?? sha}\trefs/tags/${tag}^{}`,
        ))
  )
    throw new InputError("本机构建前 main 或标签已变化");
  const dir = await mkdtemp(join(tmpdir(), "qdl-build-"));
  try {
    // The checkout has its own hooks, index and node_modules; Expo may regenerate android/.
    await git(root, "clone", "--shared", "--no-checkout", root, dir);
    await git(dir, "checkout", "--detach", sha);
    if (
      JSON.parse(await readFile(join(dir, "packages/app/package.json"), "utf8")).version !== version
    )
      throw new InputError("客户端版本不匹配");
    const java = key === "apk" ? jdk : harmonyJdk;
    const env = {
      ...process.env,
      CI: "1",
      LEFTHOOK: "0",
      JAVA_HOME: java,
      PATH: join(java, "bin") + ":" + process.env.PATH,
      OHOS_BASE_SDK_HOME: sdk,
      DEVECO_SDK_HOME: sdk,
      ANDROID_HOME: join(homedir(), "Android/Sdk"),
    };
    const run = runner(dir, env, progress);
    await installDependencies(dir, run);
    let path;
    if (key === "apk") {
      await androidGrammars(dir, run, progress);
      await buildApk(run, dir, version);
      path = join(dir, `paseo-${version}-android-arm64-v8a.apk`);
      await run(join(tools, "apksigner"), ["verify", path], "APK 签名校验");
      progress("校验 APK 版本、包名和架构");
      const info = await command(
        dir,
        join(tools, "aapt"),
        ["dump", "badging", path],
        "APK 元数据检查",
        { env },
      );
      if (
        !info.includes("package: name='sh.paseo'") ||
        !info.includes(`versionName='${version}'`) ||
        !info.includes(`versionCode='${code}'`) ||
        !info.includes("native-code: 'arm64-v8a'")
      )
        throw new InputError("APK 内部版本或架构不匹配");
    } else {
      path = await harmonyApp(dir, run, version, code, hapOnly);
    }
    if (key === "apk") progress("签名校验通过，正在传输产物");
    else progress(hapOnly ? "传输未签名 HAP" : "传输待签名 APP");
    await pipeline(createReadStream(path), res);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const busy = new Set();
localServer(async (op, input, res) => {
  if (op === "inspect") {
    if (input.selected?.some((k) => ["apk", "harmony"].includes(k)))
      await checkBuild(input.selected);
    const local = await inspectGit(root, input.main);
    const missing = [];
    for (const task of plan({ tag: input.tag, selected: input.selected, sha: input.main })) {
      if (
        task.inputs?.approved_sha &&
        !supportsDispatch(
          task,
          await git(root, "show", `${input.main}:.github/workflows/${task.file}`),
        )
      )
        missing.push(task.file);
    }
    const taggedDrafts =
      input.selected.some((key) => ["windows", "macos", "notes"].includes(key)) &&
      (await git(root, "show", `${input.main}:scripts/github-release.mjs`)).includes(
        "findTaggedDraft",
      );
    const delta =
      input.tagSha && input.tagSha !== input.main
        ? await compareBuildSources(root, input.tagSha, input.main, input.selected)
        : null;
    return { ...local, missing, taggedDrafts, delta };
  }
  const slot = op === "build" ? input.key : op;
  if (busy.has(slot)) throw new InputError("此渠道已有构建，请稍后再试");
  busy.add(slot);
  try {
    if (op === "prepare") return await prepareGit(root, input);
    if (op === "build") return await build(input, res);
    throw new InputError("不支持的本机操作");
  } finally {
    busy.delete(slot);
  }
}).listen({ fd: 3 });
