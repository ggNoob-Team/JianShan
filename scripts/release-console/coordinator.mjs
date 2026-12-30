import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReleaseVersionError } from "./github.mjs";
import { InputError, plan, versionCode, targets } from "./plan.mjs";
import { fingerprint } from "./git.mjs";
import { call } from "./transport.mjs";

async function inspectUsers() {
  const names = Object.keys(JSON.parse(await readFile("/etc/qdl-release/users.json", "utf8")));
  return Promise.all(
    names.map(async (user) => {
      try {
        const instance = await call(`/run/qdl-install-${user}.sock`, "inspect");
        if (
          instance.user !== user ||
          !Number.isInteger(instance.pid) ||
          !Number.isInteger(instance.port)
        )
          throw new InputError("实例校验失败");
        instance.primary = user === "workspace" || instance.port === 6767 || instance.primary;
        return instance;
      } catch {
        return { user, error: "无法验证全局 CLI 或运行实例，请先检查服务" };
      }
    }),
  );
}
function belongsTo(target, key) {
  return target === key || (target === "desktop" && ["windows", "macos"].includes(key));
}
export function retryReview(tag, selected, remote, delta, history) {
  const rows = history.filter((r) => r.tag === tag && r.batch !== "manual" && r.state !== "built");
  const items = selected.map((key) => {
    const attempts = rows.filter((r) => belongsTo(r.target, key));
    const last = attempts[0];
    const changed = delta?.comparable ? delta.changed[key] : null;
    const failed =
      last?.state === "failure" &&
      [remote.existing, remote.main].includes(last.sha) &&
      attempts.some((r) => r.sha === remote.existing && r.state === "failure");
    const completed = attempts.some((r) =>
      ["success", "review", "pending", "unknown"].includes(r.state),
    );
    return {
      key,
      changed,
      last: last?.state ?? null,
      id: last?.id ?? null,
      canRetry: failed && !completed && changed === 0,
    };
  });
  return {
    items,
    count: delta?.count ?? null,
    eligible: items.filter((item) => item.canRetry).map((item) => item.key),
  };
}
function checkRetry(tag, selected, remote, local, history) {
  if (!remote.existing) return null;
  const same = remote.existing === remote.main;
  const delta = same
    ? { comparable: true, count: 0, changed: Object.fromEntries(selected.map((key) => [key, 0])) }
    : local.delta;
  const review = retryReview(tag, selected, remote, delta, history());
  if (same || review.eligible.length === selected.length) return review;
  const summary = review.items.map(({ key, changed, last, canRetry }) => {
    const label = targets[key][0];
    if (canRetry) return `${label}：上次失败，源码未变，可重试`;
    if (last === "success") return `${label}：已成功，无需补发`;
    if (changed === null) return `${label}：无法核对源码`;
    if (changed) return `${label}：涉及 ${changed} 个文件变更`;
    return `${label}：没有可安全重试的失败记录`;
  });
  throw new ReleaseVersionError(
    `${tag} 指向 ${remote.existing.slice(0, 9)}，main 为 ${remote.main.slice(0, 9)}。${summary.join("；")}。`,
    remote.suggestedTag,
    review.eligible,
  );
}
export function coordinator(
  gh,
  agc,
  signing,
  haps,
  worker = "/run/qdl-worker.sock",
  history = () => [],
) {
  async function checkHarmony(tag, selected, hapOnly) {
    let group = null,
      blocked = "";
    const signature = selected.includes("harmony") ? signing.status() : null;
    if (signature && !hapOnly && !signature.configured)
      blocked = "未检测到可用的鸿蒙签名。请上传签名文件，或重新勾选鸿蒙并选择仅打未签名 HAP。";
    if (signature && !hapOnly && !blocked) {
      try {
        group = await agc().check(tag);
      } catch (error) {
        blocked = error instanceof InputError ? error.message : "华为授权检查失败，请重试";
      }
    }
    return { group, blocked, signature };
  }
  async function inspect({ tag, selected, hapOnly = false }) {
    plan({ tag, sha: "0".repeat(40), selected });
    if (typeof hapOnly !== "boolean" || (hapOnly && !selected.includes("harmony")))
      throw new InputError("仅勾选鸿蒙时可选择 HAP 模式");
    const preview = hapOnly && selected.length === 1;
    const remote = await gh.inspect(tag, preview, true);
    if (preview && remote.version !== tag.slice(1))
      throw new InputError(`单独打 HAP 使用远端 main 当前版本 ${remote.version}，请修改版本号。`);
    const local = await call(worker, "inspect", {
      main: remote.main,
      tag,
      selected,
      tagSha: remote.existing,
    });
    const retry = checkRetry(tag, selected, remote, local, history);
    if (
      remote.draft &&
      (selected.includes("notes") ||
        (selected.includes("windows") && selected.includes("macos"))) &&
      !local.taggedDrafts
    )
      throw new InputError(
        "远端 main 的工作流无法识别现有草稿。请先单独处理 Android，或更新工作流后用新版本发布。",
      );
    const { group, blocked, signature } = await checkHarmony(tag, selected, hapOnly);
    const instances = selected.includes("npm") ? await inspectUsers() : [];
    const evidence = {
      tag,
      selected,
      remote,
      retry,
      local,
      instances,
      group,
      blocked,
      hapOnly,
      preview,
      signature,
    };
    return { ...evidence, proof: fingerprint(evidence) };
  }
  async function prepare(options) {
    if (options.preview) {
      await gh.checkMain(options.main);
      return options.main;
    }
    if (options.retryTagSha) {
      await gh.source(options.tag, options.main, options.retryTagSha);
      return options.main;
    }
    const result = await call(worker, "prepare", options, { timeout: 240000 });
    if (!/^[a-f\d]{40}$/.test(result.sha)) throw new InputError("未获取新版本提交，请核对远端");
    await gh.source(options.tag, result.sha);
    return result.sha;
  }
  async function build(task, progress, beforeUpload) {
    const dir = await mkdtemp(join(tmpdir(), "qdl-local-"));
    try {
      const path = join(dir, task.key === "harmony" && !task.hapOnly ? "unsigned.app" : "bundle");
      const checkSource = () =>
        task.preview ? gh.checkMain(task.sha) : gh.source(task.tag, task.sha, task.retryTagSha);
      await checkSource();
      await call(worker, "build", task, {
        save: path,
        timeout: 8000000,
        progress: (message) =>
          progress(message, /校验|元数据|核对签名/.test(message) ? "checking" : "running"),
      });
      await checkSource();
      if (task.key === "harmony") {
        if (task.hapOnly) {
          progress("核对未签名 HAP，保存到后台", "checking");
          return await haps.save(task.id, path);
        }
        const signed = await signing.sign(task.signingRevision, dir, progress);
        await checkSource();
        return await agc().submit(task, signed, progress);
      }
      if (task.key === "apk" && task.desktopSelected) await beforeUpload();
      progress("本机构建与签名检查完成，正在上传", "checking");
      return await gh.upload(task, [[`paseo-${task.tag.slice(1)}-arm64.apk`, path]], progress);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  async function apply(task, instance, approved) {
    if (instance.primary && !approved) throw new InputError("主服务重启需要再次确认");
    const dir = await mkdtemp(join(tmpdir(), "qdl-packages-"));
    try {
      const zip = join(dir, "packages.zip");
      await gh.artifact(task.runId, "paseo-github-package", zip);
      await gh.source(task.tag, task.sha, task.retryTagSha);
      const live = await call(
        `/run/qdl-install-${instance.user}.sock`,
        `install/${task.tag}/${instance.pid}/${approved ? "confirmed" : "normal"}`,
        {},
        { upload: zip, timeout: 1500000 },
      );
      if (
        live.version !== task.tag.slice(1) ||
        live.user !== instance.user ||
        live.pid === instance.pid ||
        live.port !== instance.port
      )
        throw new InputError("服务版本、进程或端口校验失败");
      return `${live.user} · ${live.version} · ${live.port} 健康检查通过`;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  return {
    inspect,
    users: inspectUsers,
    prepare,
    build,
    apply,
    review: async (receipt, tag) => agc().status(receipt, tag),
  };
}
function checkPreview(mode, notes, tag, version) {
  if (mode !== "remote" || notes || tag !== `v${version}`)
    throw new InputError("单独打 HAP 只使用远端 main 当前版本");
}
function confirmRetry({ remote, tag, selected, retry }, mode, notes, input) {
  if (
    !retry ||
    remote.version !== tag.slice(1) ||
    selected.some((key) => !retry.eligible.includes(key))
  )
    throw new InputError("禁止移动旧标签，请使用新版本");
  if (mode !== "remote" || notes)
    throw new InputError("补发只能使用已核对的远端 main，不能提交本地修改");
  if (input.confirmRetry !== remote.existing) throw new InputError("请确认所选渠道使用原版本重试");
}
function checkVersion(check, mode, notes, input) {
  const { remote, tag, local, selected, preview } = check;
  if (preview) return checkPreview(mode, notes, tag, remote.version);
  if (remote.existing && remote.existing !== remote.main) confirmRetry(check, mode, notes, input);
  if (
    remote.existing &&
    ((mode === "push" && (local.ahead || local.changes.length)) ||
      notes ||
      remote.version !== tag.slice(1))
  )
    throw new InputError("旧标签与拟发布的 main 代码不同。禁止移动标签，请输入新版本号");
  if (!remote.existing && versionCode(tag) <= versionCode("v" + remote.version))
    throw new InputError("新版本必须高于 main 当前版本");
  if (!remote.existing && selected.includes("notes") && !notes.trim())
    throw new InputError("勾选发布说明时请填写本次更新内容");
  if (mode === "remote" && local.missing?.length)
    throw new InputError("远端缺少本次发布流程更新。请先推送工作流，或选择提交本机变更。");
  if (remote.existing && input.confirmOverwrite !== tag)
    throw new InputError("请单独确认同版本的处理范围");
}
function approveDraft(remote, selected, input) {
  return (
    remote.draft === true &&
    selected.includes("apk") &&
    !selected.some((key) => ["windows", "macos"].includes(key)) &&
    input.publishDraft === remote.release
  );
}
export function approve(input, check) {
  const { remote, local, selected, tag, instances, group, blocked } = check;
  const { mode, notes = "", install = [], portal = false } = input;
  if (check.proof !== input.proof || !input.proof)
    throw new InputError("代码、版本、目标或服务已变化，请重新预检");
  if (blocked) throw new InputError(blocked);
  if (!["push", "remote"].includes(mode) || (mode === "push" && !local.canPush))
    throw new InputError("请选择可用的 main 来源");
  if (typeof notes !== "string" || notes.length > 2500 || typeof portal !== "boolean")
    throw new InputError("更新日志最多 2500 字");
  checkVersion(check, mode, notes, input);
  if (
    !Array.isArray(install) ||
    new Set(install).size !== install.length ||
    install.some(
      (user) => !selected.includes("npm") || !instances.some((i) => i.user === user && !i.error),
    )
  )
    throw new InputError("安装用户与已核对的 Daemon 不一致");
  const users = instances
    .filter((i) => install.includes(i.user))
    .sort(
      (a, b) =>
        Number(a.primary) - Number(b.primary) || Number(a.port === 6767) - Number(b.port === 6767),
    );
  return {
    tag,
    selected,
    main: remote.main,
    mode,
    stamp: local.stamp,
    retryTagSha: remote.existing && remote.existing !== remote.main ? remote.existing : undefined,
    hapOnly: check.hapOnly === true,
    preview: check.preview === true,
    signingRevision: check.signature?.revision,
    existing: !!remote.existing,
    overwrite: !!remote.existing,
    releaseId: remote.release,
    publishDraft: approveDraft(remote, selected, input),
    assets: remote.assets,
    group,
    notes: notes.trim(),
    users,
    portal,
  };
}
