import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, writeFile, rm, lstat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { repo, InputError, versionCode, plan, supportsDispatch } from "./plan.mjs";

const run = promisify(execFile);
export function fingerprint(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
export async function command(cwd, bin, args, description, options = {}) {
  try {
    const { stdout } = await run(bin, args, {
      cwd,
      timeout: 90000,
      maxBuffer: 8 * 1024 * 1024,
      ...options,
    });
    return stdout.trimEnd();
  } catch (error) {
    const reason = error.killed ? "超时" : `退出码 ${error.code ?? "未知"}`;
    throw new InputError(`${description}失败（${reason}），请检查主机依赖和权限`);
  }
}
export const git = (cwd, ...args) => command(cwd, "git", args, `Git ${args[0]}`);
const unsafe =
  /(^|\/)(\.env(\..*)?|\.npmrc|\.netrc|id_rsa|id_ed25519|signing\.json|.*\.(?:p12|key|pem|jks|keystore)|.*(?:credentials|secrets?|apiclient|private).*\.json)$/i;
// Compare both committed trees (including deleted paths). Unknown paths, changes to
// dependencies and changes to native build inputs must always count as product changes.
const releaseOnly = new Set([
  "docs/manual-packaging.md",
  "scripts/ci-workflow.test.mjs",
  "scripts/sync-release-notes-from-changelog.test.mjs",
]);
const mobileUnrelated = new Set([
  ".github/workflows/desktop-release.yml",
  "scripts/github-release.mjs",
  "scripts/sync-release-notes-from-changelog.mjs",
]);
function affectsProduct(path, key) {
  if (releaseOnly.has(path) || path.startsWith("scripts/release-console/")) return false;
  if (["harmony", "apk", "notes"].includes(key))
    return !mobileUnrelated.has(path) && !/^plugins\/[^/]+\/paseo-plugin\.json$/.test(path);
  return true;
}
export async function compareBuildSources(root, tagSha, main, selected) {
  if (![tagSha, main].every((sha) => typeof sha === "string" && /^[a-f0-9]{40}$/.test(sha)))
    throw new InputError("无法核对重试提交");
  try {
    await git(root, "merge-base", "--is-ancestor", tagSha, main);
    const names = await git(
      root,
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--ignore-submodules=none",
      "--name-only",
      "-z",
      tagSha,
      main,
      "--",
    );
    const paths = names.split("\0").filter(Boolean);
    const changed = Object.fromEntries(
      selected.map((key) => [key, paths.filter((path) => affectsProduct(path, key)).length]),
    );
    return { comparable: true, count: paths.length, changed };
  } catch {
    return { comparable: false };
  }
}
export async function inspectGit(root, main) {
  if (!/^[0-9a-f]{40}$/.test(main)) throw new InputError("无效的 main 提交");
  const branch = await git(root, "branch", "--show-current");
  const head = await git(root, "rev-parse", "HEAD");
  const origin = await git(root, "remote", "get-url", "--push", "origin");
  if (
    ![
      `git@github.com:${repo}.git`,
      `https://github.com/${repo}.git`,
      `https://github.com/${repo}`,
    ].includes(origin)
  )
    throw new InputError("origin 与指定发布仓库不符");
  try {
    await git(root, "cat-file", "-e", main + "^{commit}");
  } catch {
    await git(root, "fetch", "--no-tags", "origin", "main");
  }
  const [behind, ahead] = (
    await git(root, "rev-list", "--left-right", "--count", `${main}...${head}`)
  )
    .split(/\s+/)
    .map(Number);
  const commits = await git(root, "log", "--format=%h %s", `${main}..${head}`);
  const changes = (await git(root, "status", "--porcelain=v1", "--no-renames", "-z", "-uall"))
    .split("\0")
    .filter(Boolean);
  const paths = changes.map((item) => item.slice(3));
  const blocked = paths.filter((f) => unsafe.test(f));
  const canPush =
    branch === "main" &&
    !behind &&
    !blocked.length &&
    changes.every((x) => !x.slice(0, 2).includes("U"));
  let tree = "";
  if (canPush && changes.length) {
    const temp = await mkdtemp(join(tmpdir(), "qdl-index-"));
    try {
      const env = { ...process.env, GIT_INDEX_FILE: join(temp, "index") };
      for (const args of [["read-tree", head], ["add", "-A", "--", "."], ["write-tree"]])
        tree = await command(root, "git", args, "生成待发布变更快照", { env });
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
  const status = { branch, head, behind, ahead, commits, changes, blocked, canPush };
  return { ...status, stamp: fingerprint({ main, tree, status }) };
}

async function edit(root, file, change) {
  const path = join(root, file);
  if (!(await lstat(path)).isFile()) throw new InputError(`版本文件异常：${file}`);
  const text = await readFile(path, "utf8");
  await writeFile(path, change(text));
}
export async function stamp(root, tag, notes) {
  const code = versionCode(tag),
    version = tag.slice(1);
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const lock = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
  if (versionCode("v" + pkg.version) > code) throw new InputError("不能回退 main 的版本号");
  lock.version = version;
  for (const path of ["", ...pkg.workspaces]) {
    if (path && !/^(?:packages\/[\w-]+|plugins)$/.test(path))
      throw new InputError("未知工作区目录");
    await edit(root, join(path, "package.json"), (text) => {
      const manifest = JSON.parse(text),
        entry = lock.packages[path];
      if (!entry) throw new InputError(`锁文件缺少工作区 ${path}`);
      manifest.version = entry.version = version;
      for (const section of [
        "dependencies",
        "optionalDependencies",
        "peerDependencies",
        "devDependencies",
      ]) {
        for (const name of Object.keys(manifest[section] ?? {})) {
          if (!path || !name.startsWith("@getpaseo/") || name === manifest.name) continue;
          const range = manifest.private ? "*" : version;
          manifest[section][name] = range;
          if (entry[section]?.[name]) entry[section][name] = range;
        }
      }
      return JSON.stringify(manifest, null, 2) + "\n";
    });
  }
  await writeFile(join(root, "package-lock.json"), JSON.stringify(lock, null, 2) + "\n");
  await edit(root, "packages/harmony/AppScope/app.json5", (s) =>
    s
      .replace(/versionCode:\s*\d+/, `versionCode: ${code}`)
      .replace(/versionName:\s*"[^"]+"/, `versionName: "${version}"`),
  );
  if (notes) {
    const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
    const block = `## ${version} - ${day}\n\n${notes.trim()}\n\n`;
    for (const [filename, lang] of [
      ["CHANGELOG.md", "ENGLISH"],
      ["CHANGELOG.zh-CN.md", "CHINESE"],
    ]) {
      await edit(root, filename, (text) =>
        text.includes(`\n## ${version} -`)
          ? text
          : text.replace(/^# .+\n+/, (title) => title + block),
      );
      const prefix = `const ${lang}_RELEASE_NOTES = \``;
      await edit(root, "packages/app/src/changelog/internal/bundled-release-notes.ts", (s) =>
        s.includes(prefix + `## ${version} -`)
          ? s
          : s.replace(prefix, () => prefix + block.replace(/[\\`$]/g, "\\$&")),
      );
    }
  }
}
export async function worktree(root, sha, action) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new InputError("无效的提交编号");
  const dir = await mkdtemp(join(tmpdir(), "qdl-main-"));
  try {
    await git(root, "worktree", "add", "--detach", dir, sha);
    if ((await git(dir, "rev-parse", "HEAD")) !== sha) throw new InputError("工作区提交不匹配");
    return await action(dir);
  } finally {
    await git(root, "worktree", "remove", "--force", dir).catch(() =>
      rm(dir, { recursive: true, force: true }),
    );
  }
}
async function checkSelection(root, options) {
  const { main, tag, selected, mode, stamp: approved, existing, notes } = options;
  const tasks = plan({ tag, selected, sha: main });
  const local = await inspectGit(root, main);
  if (local.stamp !== approved) throw new InputError("代码已变化，请重新预检");
  const localMode = mode === "push";
  if (!["remote", "push"].includes(mode) || (localMode && !local.canPush))
    throw new InputError("本地分支不能直接推送，请先处理变更");
  if (existing && ((localMode && (local.ahead || local.changes.length)) || notes))
    throw new InputError("原标签不能指向新代码，请换新版本号");
  const base = localMode ? local.head : main;
  const at = async (file) =>
    localMode ? readFile(join(root, file), "utf8") : git(root, "show", `${base}:${file}`);
  for (const task of tasks) {
    if (
      task.inputs?.approved_sha &&
      !supportsDispatch(task, await at(`.github/workflows/${task.file}`))
    )
      throw new InputError("main 尚未包含发布校验流程，请先提交并推送工作流变更");
  }
  if (
    selected.includes("notes") &&
    !notes &&
    !(await at("CHANGELOG.md")).includes(`## ${tag.slice(1)} -`)
  )
    throw new InputError("缺少该版本的更新日志，请填写版本说明");
  return { base, localMode, local, at };
}
async function confirmRefs(root, main, tag, existing, at) {
  const refs = await git(
    root,
    "ls-remote",
    "origin",
    "refs/heads/main",
    `refs/tags/${tag}`,
    `refs/tags/${tag}^{}`,
  );
  if (!refs.includes(`${main}\trefs/heads/main`))
    throw new InputError("远端 main 已更新，请重新预检");
  if (existing) {
    const revision =
      refs.split("\n").find((line) => line.endsWith("^{}")) ??
      refs.split("\n").find((line) => line.endsWith("/" + tag));
    if (
      revision?.split("\t")[0] !== main ||
      JSON.parse(await at("package.json")).version !== tag.slice(1)
    )
      throw new InputError("已有标签指向不同提交或版本，请使用新版本号");
    return { sha: main };
  }
  if (refs.includes(`refs/tags/${tag}`)) throw new InputError("发布标签已出现，重新预检后再操作");
}
async function commitSelection(root, options, { base, localMode, local }) {
  const { main, tag, stamp: approved } = options;
  let source = base;
  if (localMode && local.changes.length) {
    await git(root, "add", "-A", "--", ".");
    // Recheck the content, including newly appearing untracked files, before making a commit.
    const tree = await git(root, "write-tree");
    const { stamp: _ignored, ...status } = local;
    if (
      fingerprint({ main, tree, status }) !== approved ||
      (await git(root, "rev-parse", "HEAD")) !== base
    )
      throw new InputError("暂存内容已变化，请重新核对");
    source = await git(
      root,
      "commit-tree",
      tree,
      "-p",
      base,
      "-m",
      `chore: include reviewed changes for ${tag}`,
    );
    await git(root, "update-ref", "refs/heads/main", source, base);
  }
  return source;
}
async function fastForward(root, source, sha, { localMode, local }) {
  if (
    localMode ||
    (!local.ahead && !local.behind && !local.changes.length && local.branch === "main")
  ) {
    if (
      (await git(root, "rev-parse", "HEAD")) === source &&
      (await git(root, "branch", "--show-current")) === "main"
    )
      await git(root, "merge", "--ff-only", sha).catch(() => {});
  }
}
export async function prepareGit(root, options) {
  const { main, tag, existing, notes } = options;
  const selection = await checkSelection(root, options);
  const unchanged = await confirmRefs(root, main, tag, existing, selection.at);
  if (unchanged) return unchanged;
  const source = await commitSelection(root, options, selection);
  const sha = await worktree(root, source, async (dir) => {
    await stamp(dir, tag, notes);
    await git(dir, "add", "-u");
    const tree = await git(dir, "write-tree");
    if (tree === (await git(dir, "rev-parse", "HEAD^{tree}"))) return source;
    return git(dir, "commit-tree", tree, "-p", source, "-m", `chore(release): prepare ${tag}`);
  });
  await git(root, "merge-base", "--is-ancestor", main, sha);
  await git(
    root,
    "push",
    "--atomic",
    `--force-with-lease=refs/heads/main:${main}`,
    "origin",
    `${sha}:refs/heads/main`,
    `${sha}:refs/tags/${tag}`,
  );
  await fastForward(root, source, sha, selection);
  return { sha };
}
