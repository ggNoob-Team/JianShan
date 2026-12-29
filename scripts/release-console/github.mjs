import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { createReadStream, createWriteStream, openAsBlob } from "node:fs";
import { mkdtemp, rm, stat, copyFile, rename, writeFile, readFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { repo, origin, tagPattern, verifyAssets, InputError } from "./plan.mjs";

const root = `https://api.github.com/repos/${repo}`;
const execute = promisify(execFile);
const files = { windows: "desktop-windows", macos: "desktop-macos-arm64" };
export async function digest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}
async function extract(zip, member, path) {
  const child = spawn("unzip", ["-p", zip, member], {
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 120000,
  });
  const completed = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => (code === 0 ? resolve() : reject(new Error("安装包解压失败"))));
  });
  let size = 0;
  child.stdout.on("data", (chunk) => {
    size += chunk.length;
    if (size > 1024 ** 3) child.kill();
  });
  await Promise.all([completed, pipeline(child.stdout, createWriteStream(path, { flags: "wx" }))]);
}
// A transient network failure after an upload must not re-submit that upload.
async function fetchRead(url, options) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15000) });
      if (response.status < 500 || attempt === 2) return response;
      await response.body?.cancel();
    } catch (error) {
      if (attempt === 2) throw error;
    }
    await delay((attempt + 1) * 1000);
  }
}
async function publishApk({ path, tag, sha256, size, name }) {
  const dir = process.env.APK_DIR;
  const version = tag.slice(1);
  const filename = `paseo-${version}-android-arm64-v8a.apk`;
  const url = `https://github.com/${repo}/releases/download/${tag}/${name}`;
  const entry = {
    version,
    name: filename,
    sha256,
    sizeBytes: size,
    sizeLabel: `${Math.ceil(size / 1048576)}M`,
    publishedAt: new Date().toISOString(),
    downloadPath: `/apk/${filename}`,
    siteDownloadUrl: `${origin}/apk/${filename}`,
    fixedDownloadPath: "/apk/paseo-latest.apk",
    fixedDownloadUrl: `${origin}/apk/paseo-latest.apk`,
    downloadUrl: url,
    githubDownloadUrl: url,
  };
  const staging = await mkdtemp(join(dir, ".stage-"));
  try {
    const history = JSON.parse(await readFile(join(dir, "history.json"), "utf8"));
    for (const file of [filename, "paseo-latest.apk"]) await copyFile(path, join(staging, file));
    await writeFile(
      join(staging, "history.json"),
      JSON.stringify(
        [entry, ...history.filter((e) => e.version !== version && e.sha256 !== sha256)].slice(
          0,
          20,
        ),
      ),
    );
    await writeFile(join(staging, "latest.json"), JSON.stringify(entry));
    for (const file of [filename, "paseo-latest.apk", "history.json", "latest.json"]) {
      await chmod(join(staging, file), 0o644);
      await rename(join(staging, file), join(dir, file));
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  const live = await fetchRead(`${origin}/apk/latest.json?check=${Date.now()}`);
  if (!live.ok || (await live.json()).sha256 !== sha256) throw new Error("门户 APK 摘要未同步");
}

export function github(token) {
  async function request(
    path,
    { data, body, upload: isUpload = false, timeout = 20000, optional = false, method } = {},
  ) {
    const httpMethod = method ?? (data || body ? "POST" : "GET");
    const transport = httpMethod === "GET" && timeout <= 20000 ? fetchRead : fetch;
    const response = await transport(
      (isUpload ? `https://uploads.github.com/repos/${repo}` : root) + path,
      {
        method: httpMethod,
        headers: {
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2026-03-10",
          ...(body ? { "Content-Type": "application/octet-stream" } : {}),
          ...(data ? { "Content-Type": "application/json" } : {}),
        },
        body: body ?? JSON.stringify(data),
        signal: AbortSignal.timeout(timeout),
        redirect: httpMethod === "GET" ? "follow" : "error",
      },
    );
    if (optional && response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub HTTP ${response.status} · ${path.split("?")[0]}`);
    return response;
  }
  async function api(path, opts) {
    const result = await request(path, opts);
    return result && result.status !== 204 ? result.json() : null;
  }
  async function inspect(tag) {
    const [main, tags, releases, pulls] = await Promise.all([
      api("/commits/main"),
      allPages("/tags"),
      allPages("/releases"),
      api("/pulls?state=open&base=main&per_page=100"),
    ]);
    const manifest = await api(`/contents/package.json?ref=${main.sha}`);
    const version = JSON.parse(Buffer.from(manifest.content, "base64")).version;
    const current = releases.find((r) => r.tag_name === tag);
    if (current?.prerelease || current?.draft)
      throw new InputError("已有草稿或预发布版本，请先核对 GitHub Release");
    return {
      main: main.sha,
      version,
      existing: tags.find((t) => t.name === tag)?.commit.sha ?? null,
      release: current?.id ?? null,
      assets: current?.assets.map((a) => [a.name, a.id]) ?? [],
      pulls: pulls.map((p) => `#${p.number} ${p.title}`),
    };
  }
  async function source(tag, sha) {
    const [main, revision] = await Promise.all([api("/commits/main"), api(`/commits/${tag}`)]);
    if (main.sha !== sha || revision.sha !== sha)
      throw new InputError("main 或版本标签已变化，已停止派发。请重新检查");
  }
  async function allPages(path, field) {
    const entries = [];
    for (let page = 1; ; page++) {
      const result = await api(`${path}?per_page=100&page=${page}`);
      const values = field ? result[field] : result;
      entries.push(...values);
      if (values.length < 100) return entries;
    }
  }
  async function snapshot() {
    const [tags, commits, releases, runs, branches] = await Promise.all([
      allPages("/tags"),
      api("/commits?sha=main&per_page=20"),
      allPages("/releases"),
      allPages("/actions/runs", "workflow_runs"),
      allPages("/branches"),
    ]);
    return {
      at: Date.now(),
      tags: tags
        .filter((t) => tagPattern.test(t.name))
        .map((t) => ({ tag: t.name, sha: t.commit.sha })),
      branches: branches.map((b) => ({ name: b.name, sha: b.commit.sha })),
      commits: commits.map((c) => ({
        sha: c.sha,
        message: c.commit.message.split("\n")[0],
        author: c.commit.author.name,
        time: c.commit.author.date,
      })),
      releases: releases.map((r) => ({
        tag: r.tag_name,
        draft: r.draft,
        pre: r.prerelease,
        time: r.published_at ?? r.created_at,
        assets: r.assets
          .filter((a) => a.state === "uploaded" && a.size > 0)
          .map((a) => ({ name: a.name, size: a.size, downloads: a.download_count })),
      })),
      runs: runs.map((r) => ({
        id: r.id,
        name: r.name,
        ref: r.head_branch ?? "—",
        sha: r.head_sha,
        status: r.conclusion ?? r.status,
        time: r.created_at,
        updated: r.updated_at,
        file: r.path.split("/").pop(),
      })),
    };
  }
  async function release(tag) {
    return api(`/releases/tags/${tag}`, { optional: true });
  }
  async function artifact(runId, name, path) {
    const item = (await api(`/actions/runs/${runId}/artifacts`)).artifacts.find(
      (a) => a.name === name && !a.expired,
    );
    if (!item?.digest)
      throw new InputError("未找到本次运行的可核验安装包，请检查 Actions 产物或保留期限");
    const response = await request(`/actions/artifacts/${item.id}/zip`, { timeout: 600000 });
    await pipeline(response.body, createWriteStream(path, { flags: "wx" }));
    if (`sha256:${await digest(path)}` !== item.digest) throw new Error("构建归档 SHA-256 不一致");
  }
  async function upload(task, paths) {
    const { tag, key, sha } = task;
    const prepared = [];
    for (const [name, path] of paths) {
      const size = (await stat(path)).size;
      if (size < 1024 * 1024) throw new Error("安装包大小异常");
      prepared.push({ name, path, size, tag, sha256: await digest(path) });
    }
    await source(tag, sha);
    let target = await release(tag);
    if (target?.draft || target?.prerelease)
      throw new InputError("已有草稿或预发布版，请先核对 Release");
    const created = !target;
    if (created)
      target = await api("/releases", {
        data: { tag_name: tag, name: `QianDaoLake ${tag}`, draft: true },
      });
    for (const file of prepared) {
      const old = target.assets.find((a) => a.name === file.name);
      if (old?.digest === `sha256:${file.sha256}`) continue;
      if (
        old &&
        (!task.overwrite || !task.assets?.some(([name, id]) => name === old.name && id === old.id))
      )
        throw new InputError("附件变化或未经覆盖确认，停止替换");
      const staged = old ? `${file.name}.upload-${file.sha256.slice(0, 12)}` : file.name;
      const result = await api(`/releases/${target.id}/assets?name=${encodeURIComponent(staged)}`, {
        body: await openAsBlob(file.path),
        upload: true,
        timeout: 600000,
      });
      if (result.digest !== `sha256:${file.sha256}`) throw new Error("上传后的 SHA-256 不一致");
      if (old) {
        await api(`/releases/assets/${old.id}`, { method: "DELETE" });
        await api(`/releases/assets/${result.id}`, { method: "PATCH", data: { name: file.name } });
      }
    }
    if (created) await api(`/releases/${target.id}`, { data: { draft: false }, method: "PATCH" });
    verifyAssets(key, await release(tag), tag);
    if (key === "apk") await publishApk(prepared[0]);
  }
  async function uploadInstallers(task) {
    const { key, tag, runId } = task;
    const version = tag.slice(1);
    const dir = await mkdtemp(join(tmpdir(), "qdl-release-"));
    try {
      const zip = join(dir, "build.zip");
      await artifact(runId, files[key], zip);
      const names =
        key === "windows"
          ? ["", "-x64", "-arm64"].map((arch) => `Paseo-Setup-${version}${arch}.exe`)
          : [`Paseo-${version}-arm64.dmg`];
      const members = (await execute("unzip", ["-Z1", zip])).stdout.trim().split("\n");
      for (const name of names) {
        if (members.filter((m) => m === name).length !== 1)
          throw new Error(`归档中未找到唯一的 ${name}`);
        await extract(zip, name, join(dir, name));
      }
      await upload(
        task,
        names.map((name) => [name, join(dir, name)]),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  async function verify(task) {
    const { key, tag } = task;
    if (Object.hasOwn(files, key)) {
      await uploadInstallers(task);
      return "已核对单端安装包 · 未变更升级清单";
    }
    if (key === "desktop" || key === "notes") {
      let current = await release(tag);
      if (key === "notes" && !task.existing) {
        const draft =
          current ?? (await api("/releases?per_page=50")).find((r) => r.tag_name === tag);
        if (draft?.draft && !draft.assets.length && draft.body?.includes(`## ${tag.slice(1)} -`)) {
          await source(tag, task.sha);
          current = await api(`/releases/${draft.id}`, { data: { draft: false }, method: "PATCH" });
        }
      }
      if (!current) throw new Error("没有公开的 Release");
      verifyAssets(key, current, tag);
      return key === "desktop" ? "双端安装包及两份更新清单齐全" : "已核对版本标题";
    }
    const jobs = (await api(`/actions/runs/${task.runId}/jobs`)).jobs;
    const expected = {
      web: "Build and deploy to Cloudflare Pages",
      npm: "Verify GitHub Packages publication",
    }[key];
    if (
      !jobs.some(
        (j) =>
          j.conclusion === "success" &&
          (j.name === expected ||
            j.steps?.some((s) => s.name === expected && s.conclusion === "success")),
      )
    )
      throw new Error("未检测到成功的发布步骤");
    if (key === "web") {
      const page = await fetchRead("https://paseo-app-8wq.pages.dev/");
      if (!page.ok || !(await page.text()).includes("<html")) throw new Error("Web 访问校验失败");
      return "部署步骤成功 · Web 可访问";
    }
    return "已核对 GitHub Packages 全部 7 个包的版本和 SHA-512";
  }
  async function changes(sha) {
    const commit = await api(`/commits/${sha}?per_page=100`);
    return {
      message: commit.commit.message,
      files: commit.files.map((f) => ({
        name: f.filename,
        status: f.status,
        added: f.additions,
        removed: f.deletions,
      })),
      stats: commit.stats,
    };
  }
  return {
    source,
    inspect,
    artifact,
    upload,
    snapshot,
    changes,
    verify,
    run: (id) => api(`/actions/runs/${id}`),
    dispatch: async (task) => {
      await source(task.tag, task.sha);
      if (task.key === "desktop") {
        const current = await release(task.tag);
        if (
          current &&
          (!task.overwrite ||
            current.assets.some(
              (a) => !task.assets.some(([name, id]) => name === a.name && id === a.id),
            ))
        )
          throw new InputError("桌面附件已更新，请重新确认");
      }
      const result = await api(`/actions/workflows/${task.file}/dispatches`, {
        data: { ref: task.ref, inputs: task.inputs },
      });
      if (!Number.isSafeInteger(result?.workflow_run_id))
        throw new Error("未返回运行编号，请核对 Actions，勿重复派发");
      return result.workflow_run_id;
    },
  };
}
