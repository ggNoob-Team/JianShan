import { homedir } from "node:os";
import { join } from "node:path";
import { createReadStream } from "node:fs";
import { access, readFile, statfs, mkdtemp, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { tmpdir } from "node:os";
import { command, git, inspectGit, prepareGit } from "./git.mjs";
import { InputError, versionCode, plan, supportsDispatch } from "./plan.mjs";
import { localServer } from "./transport.mjs";
const root = process.env.RELEASE_CHECKOUT;
const sdk = join(homedir(), ".paseo-harmony/sdk-release-26");
const tools = join(homedir(), "Android/Sdk/build-tools/36.0.0");
const jdk = join(homedir(), "jdk/jdk-17.0.20.1+1");
const archive = join(sdk, "26.0.0/toolchains/lib/app_packing_tool.jar");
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
  if (keys.includes("harmony"))
    await Promise.all(
      [archive, join(homedir(), ".paseo-harmony/signing/signing.json")].map((p) => access(p)),
    ).catch(() => {
      throw new InputError("未配置鸿蒙 Release SDK 或发布签名");
    });
}
async function build({ key, sha, tag }, res) {
  const version = tag.slice(1),
    code = versionCode(tag);
  if (!["apk", "harmony"].includes(key) || !/^[0-9a-f]{40}$/.test(sha))
    throw new InputError("未知本机构建目标");
  await checkBuild([key]);
  const refs = await git(
    root,
    "ls-remote",
    "origin",
    "refs/heads/main",
    `refs/tags/${tag}`,
    `refs/tags/${tag}^{}`,
  );
  if (!refs.includes(`${sha}\trefs/heads/main`) || !refs.includes(`${sha}\trefs/tags/${tag}`))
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
    const env = {
      ...process.env,
      CI: "1",
      LEFTHOOK: "0",
      JAVA_HOME: jdk,
      DEVECO_SDK_HOME: sdk,
      ANDROID_HOME: join(homedir(), "Android/Sdk"),
    };
    const run = (bin, args, step) =>
      command(dir, bin, args, step, { env, timeout: 3600000, maxBuffer: 64 * 1024 ** 2 });
    await run("npm", ["ci", "--prefer-offline", "--no-audit", "--no-fund"], "安装构建依赖");
    let path;
    if (key === "apk") {
      await run(
        "bash",
        [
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
        ],
        "Android 本地构建",
      );
      path = join(dir, `paseo-${version}-android-arm64-v8a.apk`);
      await run(join(tools, "apksigner"), ["verify", path], "APK 签名校验");
      const info = await run(join(tools, "aapt"), ["dump", "badging", path], "APK 元数据检查");
      if (
        !info.includes(`versionName='${version}'`) ||
        !info.includes(`versionCode='${code}'`) ||
        !info.includes("native-code: 'arm64-v8a'")
      )
        throw new InputError("APK 内部版本或架构不匹配");
    } else {
      await run("npm", ["run", "harmony:build", "--", "--release"], "鸿蒙构建与签名");
      const out = join(dir, "packages/harmony/entry/build/default/outputs/default");
      const info = join(out, "pack.info"),
        hap = join(out, "entry-default-unsigned-signed.hap");
      const { summary } = JSON.parse(await readFile(info, "utf8"));
      if (
        summary.app.version.name !== version ||
        summary.app.bundleName !== "sh.paseo.app" ||
        summary.modules.some((m) => m.apiVersion.releaseType !== "Release")
      )
        throw new InputError("鸿蒙包名、版本或正式 SDK 不符");
      await run(
        "java",
        [
          "-jar",
          join(sdk, "26.0.0/toolchains/lib/hap-sign-tool.jar"),
          "verify-app",
          "-inFile",
          hap,
          "-outCertChain",
          join(dir, "chain.cer"),
          "-outProfile",
          join(dir, "profile.p7b"),
        ],
        "HAP 签名校验",
      );
      path = join(dir, "QianDaoLake.app");
      await run(
        "java",
        [
          "-jar",
          archive,
          "--mode",
          "app",
          "--hap-path",
          hap,
          "--pack-info-path",
          info,
          "--out-path",
          path,
          "--force",
          "true",
        ],
        "生成 AGC APP",
      );
    }
    await pipeline(createReadStream(path), res);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
let busy = false;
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
    return { ...local, missing };
  }
  if (busy) throw new InputError("本机正在构建，请稍后再试");
  busy = true;
  try {
    if (op === "prepare") return await prepareGit(root, input);
    if (op === "build") return await build(input, res);
    throw new InputError("不支持的本机操作");
  } finally {
    busy = false;
  }
}).listen({ fd: 3 });
