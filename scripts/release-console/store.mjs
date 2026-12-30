import { harmonySigning } from "./harmony-signing.mjs";
import { hapStorage } from "./hap-storage.mjs";
import { harmonyAccount } from "./harmony-account.mjs";
import { randomUUID } from "node:crypto";
import { coordinator, approve } from "./coordinator.mjs";
import { DatabaseSync } from "node:sqlite";
import { InputError, checkRun, manual, plan, targets } from "./plan.mjs";

export function store(path, github, dependencies, harmonyOptions) {
  const db = new DatabaseSync(path);
  const uploadWaiters = new Map();
  db.exec(`PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS ledger(id INTEGER PRIMARY KEY, batch TEXT NOT NULL, tag TEXT NOT NULL, sha TEXT NOT NULL, target TEXT NOT NULL, state TEXT NOT NULL, detail TEXT NOT NULL, runId INTEGER, created INTEGER NOT NULL, updated INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, task INTEGER NOT NULL, state TEXT NOT NULL, detail TEXT NOT NULL, time INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS config(key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
  function get(key) {
    return db.prepare("SELECT value FROM config WHERE key=?").get(key)?.value;
  }
  function put(key, value) {
    db.prepare("INSERT OR REPLACE INTO config VALUES(?,?)").run(key, value);
  }
  function atomic(action) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      db.exec("COMMIT");
      return result;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  function add({ batch, tag, sha, target, state, detail }) {
    const now = Date.now();
    const { lastInsertRowid: id } = db
      .prepare(
        "INSERT INTO ledger(batch,tag,sha,target,state,detail,created,updated) VALUES(?,?,?,?,?,?,?,?)",
      )
      .run(batch, tag, sha, target, state, detail, now, now);
    db.prepare("INSERT INTO events(task,state,detail,time) VALUES(?,?,?,?)").run(
      id,
      state,
      detail,
      now,
    );
    return id;
  }
  function update(row, state, detail, runId = row.runId) {
    if (row.state === state && row.detail === detail && row.runId === runId) return;
    atomic(() => {
      const now = Date.now();
      db.prepare("UPDATE ledger SET state=?,detail=?,updated=?,runId=? WHERE id=?").run(
        state,
        detail,
        now,
        runId,
        row.id,
      );
      db.prepare("INSERT INTO events(task,state,detail,time) VALUES(?,?,?,?)").run(
        row.id,
        state,
        detail,
        now,
      );
    });
    Object.assign(row, { state, detail, runId });
    if (
      ["desktop", "windows", "macos"].includes(row.target) &&
      uploadWaiters.has(row.batch) &&
      !active().some((other) => other.id === row.id)
    ) {
      uploadWaiters.get(row.batch)();
      uploadWaiters.delete(row.batch);
    }
  }
  const active = () =>
    db
      .prepare(
        "SELECT * FROM ledger WHERE state IN ('queued','dispatching','running','waiting','checking','approved','approval') ORDER BY id",
      )
      .all();
  const storage = {
    get,
    put,
    busy: () => active().some((row) => row.target === "prepare" || row.target === "harmony"),
  };
  const { client, ...harmony } = harmonyAccount(storage, harmonyOptions);
  const signing = harmonySigning(storage, harmonyOptions);
  const haps = hapStorage(harmonyOptions?.hapDir);
  const ops =
    dependencies ?? coordinator(github, client, signing, haps, harmonyOptions?.worker, history);
  for (const row of active()) {
    if (
      !row.target.startsWith("install:") &&
      !["desktop", "prepare"].includes(row.target) &&
      !Object.hasOwn(targets, row.target)
    ) {
      if (row.state === "queued") update(row, "cancelled", "该发布项已下线，未派发");
      else update(row, "unknown", "该发布项已下线，请在 Actions 核对之前的任务");
    } else if (row.state === "approved") update(row, "approval", "后台重启，请重新确认主服务操作");
    else if (
      ["dispatching", "checking"].includes(row.state) ||
      (row.state === "running" && !row.runId)
    )
      update(row, "unknown", "进程中断，需核对远程结果，未自动重发");
  }
  function history() {
    return db.prepare("SELECT * FROM ledger ORDER BY id DESC").all();
  }
  function events(id) {
    return db.prepare("SELECT * FROM events WHERE task=? ORDER BY id").all(id);
  }
  function record({ tag, target, state, detail }) {
    if (
      typeof tag !== "string" ||
      !/^v\d+\.\d+\.\d+(?:[-.][a-zA-Z0-9.-]+)?$/.test(tag) ||
      tag.length > 48 ||
      typeof target !== "string" ||
      ![...Object.keys(manual), ...Object.keys(targets), "desktop"].includes(target) ||
      !["pending", "review", "success", "failure", "cancelled", "unknown"].includes(state) ||
      typeof detail !== "string" ||
      !detail.trim() ||
      detail.length > 500
    )
      throw new InputError("请填写版本、渠道、状态和依据（最多 500 字）");
    return atomic(() =>
      add({ batch: "manual", tag, sha: "", target, state, detail: detail.trim() }),
    );
  }
  function drafts() {
    return JSON.parse(get("drafts") ?? "[]");
  }
  function dismiss(id) {
    put("drafts", JSON.stringify(drafts().filter((d) => d.id !== id)));
  }
  function propose({ tag, selected }) {
    plan({ tag, selected, sha: "0".repeat(40) });
    const draft = { id: randomUUID(), tag, selected, created: Date.now() };
    if (drafts().length >= 20) throw new InputError("待审批计划已满，请先在发布页处理");
    put("drafts", JSON.stringify([draft, ...drafts()]));
    return { id: draft.id, state: "approval", message: "仅创建计划，请登录发布页预检和确认" };
  }
  function downloads() {
    return JSON.parse(get("downloads") ?? "{}");
  }
  function publishLink(key, tag) {
    const links = downloads();
    for (const target of key === "desktop" ? ["windows", "macos"] : [key]) {
      if (["windows", "macos", "apk"].includes(target)) links[target] = tag;
    }
    put("downloads", JSON.stringify(links));
  }
  function options(batch) {
    return JSON.parse(get("plan:" + batch) ?? "null");
  }
  function decide({ id, confirm, skip }) {
    const row = active().find((item) => item.id === id && item.state === "approval");
    if (!row || !row.target.startsWith("install:")) throw new InputError("待确认任务已变化");
    const user = row.target.slice(8);
    if (skip === true) update(row, "cancelled", `${user} 已跳过，未安装或重启`);
    else {
      if (confirm !== `${user}@${row.tag}`) throw new InputError("请输入对应用户和版本，确认重启");
      update(row, "approved", `已授权升级并重启 ${user}`);
    }
  }
  async function enqueue(input) {
    const { tag, selected, confirm, batch } = input;
    if (
      confirm !== tag ||
      typeof batch !== "string" ||
      !/^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.test(batch)
    )
      throw new InputError("请重新核对发布版本");
    plan({ tag, selected, sha: "0".repeat(40) });
    if (options(batch)) return batch;
    if (active().length) throw new InputError("已有任务执行中，请等待结束");
    const spec = approve(input, await ops.inspect({ tag, selected, hapOnly: input.hapOnly }));
    return atomic(() => {
      if (options(batch)) return batch;
      if (spec.signingRevision !== undefined && signing.status().revision !== spec.signingRevision)
        throw new InputError("签名配置已变更，请重新预检。");
      if (active().length) throw new InputError("已有任务执行中，请等待结束");
      put("plan:" + batch, JSON.stringify(spec));
      if (input.draft) dismiss(input.draft);
      add({
        tag,
        sha: spec.main,
        batch,
        target: "prepare",
        state: "queued",
        detail: "已确认范围，等待准备版本",
      });
      return batch;
    });
  }
  async function prepare(row, spec) {
    const { batch, tag } = row;
    update(
      row,
      "dispatching",
      `准备 main · ${spec.mode === "push" ? "提交并推送已核对的本机变更" : "不含本机变更"} · ${tag}`,
    );
    const sha = await ops.prepare(spec);
    if (!/^[a-f0-9]{40}$/.test(sha)) throw new InputError("未核对到有效发布提交");
    const tasks = plan({ ...spec, sha });
    atomic(() => {
      db.prepare("UPDATE ledger SET sha=? WHERE id=?").run(sha, row.id);
      for (const task of tasks)
        add({
          tag,
          sha,
          batch,
          target: task.key,
          state: "queued",
          detail: "已锁定 main，等待发布",
        });
      for (const { user } of spec.users)
        add({
          tag,
          sha,
          batch,
          target: `install:${user}`,
          state: "queued",
          detail: `${user} · 等待 npm 核验`,
        });
    });
    let detail = spec.preview
      ? `已锁定远端 main ${sha}，未创建标签`
      : `main 与 ${tag} 已锁定到 ${sha}`;
    if (spec.retryTagSha)
      detail = `已确认所选发布内容未变，重试 main ${sha} · 保留 ${tag} → ${spec.retryTagSha}`;
    update(row, "success", detail);
  }
  const inFlight = new Set();
  // Compile in parallel, but let the desktop workflow finish writing the same Release first.
  function waitForDesktop(row) {
    if (
      !active().some(
        (other) =>
          other.batch === row.batch && ["desktop", "windows", "macos"].includes(other.target),
      )
    )
      return;
    update(row, "running", "APK 已验签，等待桌面流程结束后再上传至同一 Release");
    return new Promise((resolve) => uploadWaiters.set(row.batch, resolve));
  }
  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      for (const row of active()) {
        if (inFlight.has(row.id) || row.state === "approval") continue;
        if (
          row.target === "prepare" ||
          row.target.startsWith("install:") ||
          ["apk", "harmony"].includes(row.target)
        ) {
          inFlight.add(row.id);
          void advance(row).finally(() => inFlight.delete(row.id));
        } else await advance(row);
      }
      const now = Date.now();
      for (const row of db
        .prepare(
          "SELECT * FROM ledger WHERE target='harmony' AND state='review' AND batch!='manual'",
        )
        .all()) {
        const receipt = get("agc:" + row.id);
        if (!receipt || now - Number(get("polled:" + row.id) ?? 0) < 300000) continue;
        put("polled:" + row.id, String(now));
        const info = JSON.parse(receipt);
        try {
          const [state, message] = await ops.review(info, row.tag);
          update(row, state, `${message} · ${info.versionId}`);
        } catch {
          update(row, "review", `暂时无法核对 AGC 审核状态，将继续查询 · ${info.versionId}`);
        }
      }
    } finally {
      busy = false;
    }
  }
  async function install(row, prior, spec) {
    const { target: key, batch } = row;
    if (prior.some((other) => other.target === "npm" || other.target.startsWith("install:")))
      return;
    const npm = db.prepare("SELECT * FROM ledger WHERE batch=? AND target='npm'").get(batch);
    if (npm?.state !== "success" || !npm.runId) {
      update(row, "cancelled", "npm 尚未核验通过，未安装或重启");
      return;
    }
    const instance = spec.users.find((item) => key === "install:" + item.user);
    const approved = row.state === "approved";
    if (instance.primary && !approved) {
      update(
        row,
        "approval",
        `${instance.user} · 端口 ${instance.port} · 重启会中断正在运行的会话，请确认或跳过`,
      );
      return;
    }
    update(row, "checking", `${instance.user} 正在安装、重启并核对版本及端口`);
    const detail = await ops.apply({ ...npm, retryTagSha: spec.retryTagSha }, instance, approved);
    update(row, "success", detail);
    return;
  }
  async function runBuild(row, task) {
    const { target: key, tag } = row;
    update(row, "running", "正在创建隔离工作区");
    const receipt = await ops.build(
      task,
      (message, state = "running") => update(row, state, message),
      () => waitForDesktop(row),
    );
    if (receipt?.draft) {
      update(
        row,
        "pending",
        `已核对附件，仍在 GitHub 草稿 #${receipt.draft}，未公开或替换门户下载。`,
      );
      return;
    }
    if (key === "harmony") {
      if (task.hapOnly) {
        if (!receipt?.hap) throw new InputError("未取得 HAP 产物");
        update(row, "built", `未签名 HAP 已生成 · 未送审、未公开 · SHA-256 ${receipt.hap}`);
        return;
      }
      if (!receipt?.versionId) throw new InputError("未取得 AGC 提交回执");
      put("agc:" + row.id, JSON.stringify(receipt));
      update(row, "review", `AGC 邀请测试已提交，等待审核 · ${receipt.versionId}`);
    } else {
      publishLink(key, tag);
      update(row, "success", "本机构建完成 · GitHub 与门户 APK 摘要核对通过");
    }
    return;
  }
  function taskFor(row, spec) {
    const { sha, target: key } = row;
    const task = plan({ ...spec, sha }).find((t) => t.key === key);
    return Object.assign(task, {
      id: row.id,
      hapOnly: key === "harmony" && spec.hapOnly,
      preview: key === "harmony" && spec.preview,
      signingRevision: spec.signingRevision,
      retryTagSha: spec.retryTagSha,
      runId: row.runId,
      assets: spec.assets,
      overwrite: spec.overwrite,
      existing: spec.existing,
      group: spec.group,
      releaseId: spec.releaseId,
      publishDraft: spec.publishDraft,
      desktopSelected: spec.selected.some((target) => target === "windows" || target === "macos"),
    });
  }
  async function advance(row) {
    const { tag, target: key, batch } = row;
    try {
      const spec = options(batch);
      if (!spec) throw new InputError("旧任务缺少确认记录，请人工核对");
      if (key === "prepare") return await prepare(row, spec);
      const prior = active().filter((other) => other.batch === batch && other.id < row.id);
      if (key.startsWith("install:")) return await install(row, prior, spec);
      const task = taskFor(row, spec);
      if (row.state === "queued") {
        if (
          key === "notes" &&
          prior.some((other) => ["desktop", "windows", "macos", "apk"].includes(other.target))
        )
          return;

        if (task.local) return await runBuild(row, task);
        update(row, "dispatching", "正在向 GitHub 提交");
        const runId = await github.dispatch(task);
        update(row, "running", "已受理，等待运行结果", runId);
        return;
      }
      let run;
      try {
        run = await github.run(row.runId);
      } catch {
        if (row.state !== "waiting")
          update(row, "waiting", "暂时无法读取 Actions，继续跟踪，不重复派发");
        return;
      }
      if (!checkRun(task, run)) {
        if (run.status === "waiting" || run.status === "action_required")
          update(
            row,
            "waiting",
            "请在 GitHub Actions 查看等待原因，按提示处理。后台会继续跟踪本次运行。",
          );
        else update(row, "running", `Actions · ${run.status}`);
        return;
      }
      update(row, "checking", "Actions 成功，正在核对发布结果");
      const detail = await github.verify(task);
      if (detail?.draft) {
        update(row, "pending", `说明已写入 GitHub 草稿 #${detail.draft}，尚未公开。`);
        return;
      }
      if (spec.portal) publishLink(key, tag);
      update(row, "success", detail);
    } catch (e) {
      const uncertain = row.state === "dispatching" && !(e instanceof InputError);
      const prefix = uncertain ? "请核对远端状态，不要重复提交 · " : "";
      update(row, uncertain ? "unknown" : "failure", prefix + e.message.slice(0, 220));
    }
  }
  return {
    get,
    put,
    harmony,
    signing: { status: signing.status, save: signing.save, remove: signing.remove },
    hap(id) {
      const row = db
        .prepare("SELECT tag FROM ledger WHERE id=? AND target='harmony' AND state='built'")
        .get(id);
      return row && haps.lookup(id, row.tag);
    },
    record,
    enqueue,
    tick,
    history,
    events,
    inspect: ops.inspect,
    users: ops.users,
    decide,
    propose,
    drafts,
    dismiss,
    downloads,
    close: () => db.close(),
  };
}
