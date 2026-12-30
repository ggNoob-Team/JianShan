import { homedir } from "node:os";
import { join } from "node:path";
import { createReadStream } from "node:fs";
import { access, readFile, writeFile, statfs, mkdtemp, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { tmpdir } from "node:os";
import { command, git, inspectGit, prepareGit } from "./git.mjs";
import { InputError, versionCode, plan, supportsDispatch } from "./plan.mjs";
import { runner, installDependencies, androidGrammars } from "./build.mjs";
import { localServer, sendProgress } from "./transport.mjs";
const root = process.env.RELEASE_CHECKOUT;
const sdk = join(homedir(), ".paseo-harmony/sdk-release-26");
const tools = join(homedir(), "Android/Sdk/build-tools/36.0.0");
const jdk = join(homedir(), "jdk/jdk-17.0.20.1+1");
const signingTool = join(sdk, "26.0.0/toolchains/lib/hap-sign-tool.jar");
const hvigor = join(homedir(), ".paseo-harmony/command-line-tools/bin/hvigorw");
const harmonyJdk = join(homedir(), "jdk/jdk-21.0.12.1+1");
async function signingConfig() {
  const material = await readFile(join(homedir(), ".paseo-harmony/signing/signing.json"), "utf8")
    .then(JSON.parse)
    .catch(() => {
      throw new InputError("请先配置鸿蒙 signing.json");
    });
  for (const key of ["keystoreFile", "appCertFile", "profileFile"]) {
    if (
      !material[key] ||
      !(await access(material[key]).then(
        () => true,
        () => false,
      ))
    )
      throw new InputError(
        `鸿蒙签名文件缺失：${key}。请配置与原发布密钥匹配的 .p12、.cer 和 .p7b 后重试。`,
      );
  }
  return material;
}
async function harmonyApp(dir, run, version, code) {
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
    "鸿蒙 · 组装 APP",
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
  const material = await signingConfig();
  const path = join(dir, "QianDaoLake.app");
  const args = [
    "-jar",
    signingTool,
    "sign-app",
    "-mode",
    "localSign",
    "-signAlg",
    material.signAlg ?? "SHA256withECDSA",
    "-inFile",
    join(output, "harmony-default-unsigned.app"),
    "-outFile",
    path,
  ];
  for (const name of [
    "keyAlias",
    "keystoreFile",
    "keystorePwd",
    "keyPwd",
    "appCertFile",
    "profileFile",
  ])
    args.push("-" + name, material[name]);
  // Use a private Java argument file, never expose signing passwords in process listings or logs.
  const argFile = join(dir, ".sign-args");
  try {
    await writeFile(argFile, args.map((value) => JSON.stringify(value)).join("\n"), {
      flag: "wx",
      mode: 0o600,
    });
    await run("java", ["@" + argFile], "鸿蒙 · 签署 APP", { secret: true });
  } finally {
    await rm(argFile, { force: true });
  }
  const profile = join(dir, "profile.p7b");
  await run(
    "java",
    [
      "-jar",
      signingTool,
      "verify-app",
      "-inFile",
      path,
      "-outCertChain",
      join(dir, "chain.cer"),
      "-outProfile",
      profile,
    ],
    "鸿蒙 · APP 签名校验",
    { secret: true },
  );
  if (!(await readFile(profile)).equals(await readFile(material.profileFile)))
    throw new InputError("鸿蒙签名 Profile 不一致");
  return path;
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
    await Promise.all(
      [signingTool, hvigor, join(harmonyJdk, "bin/java")].map((p) => access(p)),
    ).catch(() => {
      throw new InputError("未配置鸿蒙 Release SDK、hvigor 或 JDK 21");
    });
    await signingConfig();
  }
}
async function build({ key, sha, tag }, res) {
  const version = tag.slice(1),
    code = versionCode(tag);
  if (!["apk", "harmony"].includes(key) || !/^[0-9a-f]{40}$/.test(sha))
    throw new InputError("未知本机构建目标");
  const progress = (message) => sendProgress(res, message);
  progress("核对构建环境和远端提交");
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
      path = await harmonyApp(dir, run, version, code);
    }
    progress("签名校验通过，正在传输产物");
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
    return { ...local, missing, taggedDrafts };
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
