"use strict";
const $ = (id) => document.getElementById(id);
const themeKey = "qdl.release.theme";
// The script runs in <head> so a saved dark theme applies before first paint.
try {
  if (localStorage.getItem(themeKey) === "dark") document.documentElement.dataset.theme = "dark";
} catch {
  // Storage can be blocked; the in-page switch still works.
}
function setupTheme() {
  const button = $("theme");
  const root = document.documentElement;
  function updateLabel() {
    const next = root.dataset.theme === "dark" ? "亮色" : "暗色";
    button.textContent = next;
    button.title = `切换到${next}主题`;
    button.setAttribute("aria-label", button.title);
  }
  updateLabel();
  button.addEventListener("click", () => {
    root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
    updateLabel();
    try {
      localStorage.setItem(themeKey, root.dataset.theme);
    } catch {
      // The selection lasts until navigation when storage is unavailable.
    }
  });
}
const escapeText = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const gitUrl = "https://github.com/ggNoob-Team/JianShan";
const link = (href, label, cls = "") =>
  `<a class="${cls}" href="${escapeText(href)}" target="_blank" rel="noopener noreferrer">${escapeText(label)}</a>`;
const runUrl = (id) => `${gitUrl}/actions/runs/${id}`;
const releaseUrl = (tag) => `${gitUrl}/releases/tag/${encodeURIComponent(tag)}`;
const time = (value) =>
  new Date(value).toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" }).slice(0, 16);
const short = (sha) => escapeText(sha?.slice(0, 9));
const label = {
  success: "成功",
  built: "已打包 · 未送审",
  failure: "失败",
  cancelled: "已取消",
  review: "审核中",
  pending: "待处理",
  queued: "排队",
  dispatching: "派发中",
  running: "执行中",
  checking: "核验中",
  unknown: "待核对",
  in_progress: "运行中",
  approval: "待确认",
  approved: "已批准",
  waiting: "等待",
  requested: "已请求",
  timed_out: "超时",
  skipped: "跳过",
  action_required: "需处理",
  startup_failure: "启动失败",
};
function group(state) {
  if (
    [
      "queued",
      "dispatching",
      "running",
      "checking",
      "in_progress",
      "approval",
      "approved",
      "waiting",
      "requested",
    ].includes(state)
  )
    return "active";
  if (["failure", "timed_out", "startup_failure"].includes(state)) return "failure";
  if (["built", "review", "pending", "action_required"].includes(state)) return "review";
  return state === "success" ? "success" : "other";
}
function taskLabel(row) {
  if (row.state === "pending" && row.batch !== "manual") {
    if (row.target === "notes") return "已写入 · 待公开";
    if (row.target === "apk")
      return row.detail.includes("已公开，门户待同步") ? "待同步门户" : "待核对草稿";
  }
  return label[row.state] ?? row.state;
}
function badge(state, text = label[state] ?? state) {
  return `<span class="status ${group(state)}">${escapeText(text)}</span>`;
}
function error(message) {
  $($("dialog")?.open ? "modalError" : "error").textContent = message;
}
function unreadableReply(response, requestId, cause) {
  const status = response?.status;
  const ray = response?.headers.get("cf-ray");
  const reference = [requestId, ray].filter(Boolean).join(" / ");
  const hints = {
    403: "网关拒绝了请求",
    413: "请求体超过网关限制",
    429: "请求过于频繁，请稍后再试",
    502: "网关未能连接后台",
    503: "服务暂时不可用",
    504: "网关等待后台超时",
    524: "网关等待后台超时",
  };
  const reason = status
    ? (hints[status] ?? "未收到有效的后台响应") + `（HTTP ${status}）`
    : "请求中断，未收到后台响应";
  const failure = new Error(
    `${reason}。${reference ? "请求编号：" + reference : "请核对后台状态。"}`,
    { cause },
  );
  failure.unconfirmed = true;
  return failure;
}
async function api(path, input) {
  const signing = path === "harmony/signing/save" || path === "harmony/signing/complete";
  const requestId = signing ? crypto.randomUUID() : undefined;
  const headers = { "Content-Type": "application/json", "X-QDL": "1", Accept: "application/json" };
  if (requestId) headers["X-QDL-Request-ID"] = requestId;
  const response = await fetch(
    `./${path}`,
    input
      ? { method: "POST", headers, body: JSON.stringify(input), redirect: "error" }
      : { cache: "no-store" },
  ).catch((cause) => {
    throw unreadableReply(null, requestId, cause);
  });
  if (response.status === 401 && path !== "login") {
    location.reload();
    throw new Error("登录已过期");
  }
  // Some intermediaries change the content type or return an HTML error page. Never
  // render the raw page, and don't turn a missing/invalid receipt into a successful save.
  const data = await response.json().catch((cause) => {
    throw unreadableReply(response, requestId, cause);
  });
  if (!response.ok) {
    if (typeof data?.error !== "string") throw unreadableReply(response, requestId);
    const failure = new Error(data.error);
    failure.status = response.status;
    if (path === "preflight" && response.status === 409) versionOptions(failure, data);
    if (signing && data.field) {
      failure.field = data.field;
      failure.uploadId = data.uploadId;
    }
    throw failure;
  }
  if (signing && (data?.configured !== true || typeof data.revision !== "string"))
    throw unreadableReply(response, requestId);
  return data;
}
function handle(form, action) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("button[type=submit],button.primary");
    if (button.disabled) return;
    error("");
    button.disabled = true;
    try {
      await action(Object.fromEntries(new FormData(form)));
    } catch (e) {
      error(e.message);
    } finally {
      button.disabled = false;
    }
  });
}
function modal(title, html) {
  $("title").textContent = title;
  $("content").innerHTML = html;
  $("modalError").textContent = "";
  $("dialog").showModal();
}
function formDialog(title, fields, submit, action) {
  modal(
    title,
    `<form method="post" id="form">${fields}<button class="primary" type="submit">${submit}</button></form>`,
  );
  handle($("form"), action);
}
function metric(title, value, sub, cls = "", graph = "") {
  return `<div class="stat"><small>${title}</small><b class="${cls}">${value}</b><small>${sub}</small>${graph}</div>`;
}
function chart(runs) {
  return `<svg viewBox="0 0 100 32" role="img" aria-label="最近任务，从左到右，绿色成功、红色失败、黄色其他">${runs
    .toReversed()
    .map((run, i) => {
      const status = group(run.status);
      const h = { success: 27, failure: 13 }[status] ?? 20;
      return `<rect x="${i * 5}" y="${30 - h}" width="3.5" height="${h}" rx="1.5" fill="${{ success: "var(--green)", failure: "var(--red)" }[status] ?? "var(--gold)"}"><title>${escapeText(run.name)} · ${escapeText(label[run.status] ?? run.status)}</title></rect>`;
    })
    .join("")}</svg>`;
}
const workflowNames = {
  "deploy-app.yml": "Web",
  "publish-daemon-npm.yml": "Daemon / CLI",
  "desktop-release.yml": "桌面构建与发布",
  "release-notes-sync.yml": "发布说明",
  "android-apk-build.yml": "APK 构建",
  "android-apk-release.yml": "APK 上传",
  "docker.yml": "Docker",
  "desktop-rollout.yml": "桌面灰度",
  "deploy-website.yml": "营销站",
  "deploy-relay.yml": "Relay",
};
let data;
let tab = "commits";
let rows = [];
let visible = [];
let source;
function titleOf(key) {
  if (key === "prepare") return "版本准备";
  if (key.startsWith("install:")) return `全局升级 · ${key.slice(8)}`;
  if (key === "desktop") return "Windows + macOS";
  if (key === "docker") return "Docker";
  return data.targets[key]?.[0] ?? data.manual[key]?.[0] ?? key;
}
function makeRows(remote, runs) {
  const local = data.history.map((r) => ({
    ...r,
    kind: r.batch === "manual" ? "manual" : "console",
    name: titleOf(r.target),
    time: r.created,
  }));
  const ids = new Set(local.map((r) => r.runId));
  return [
    ...local,
    ...runs
      .filter((r) => !ids.has(r.id))
      .map((r) => ({
        kind: "github",
        runId: r.id,
        tag: remote.tags.find((t) => t.sha === r.sha)?.tag ?? r.ref,
        sha: r.sha,
        name: workflowNames[r.file] ?? r.name,
        state: r.status,
        time: Date.parse(r.time),
        detail: `${r.name} · ${r.ref}`,
        updated: Date.parse(r.updated),
      })),
  ].sort((a, b) => b.time - a.time);
}
function logs() {
  const filter = $("filter").value,
    kind = $("kind").value,
    query = $("search").value.toLowerCase().trim();
  visible = rows.filter(
    (r) =>
      (!filter || group(r.state) === filter) &&
      (!kind || kind === r.kind) &&
      [r.name, r.tag, r.sha, r.runId, r.detail, r.batch].join(" ").toLowerCase().includes(query),
  );
  $("count").textContent = visible.length;
  $("log").innerHTML =
    visible
      .map(
        (r, i) =>
          `<tr><td>${time(r.time).slice(5)}</td><td><button data-log="${i}">${escapeText(r.name)}</button><br><small>${{ manual: "手动登记", github: "Actions", console: "本后台" }[r.kind]} ${r.runId ? "#" + r.runId : ""}</small></td><td><div class="ellipsis" title="${escapeText(r.tag)}">${escapeText(r.tag.slice(0, 22))}</div><code>${short(r.sha)}</code></td><td>${badge(r.state, taskLabel(r))}</td><td><button data-log="${i}">详情 ›</button></td></tr>`,
      )
      .join("") || '<tr><td class="empty" colspan="5">没有符合条件的记录</td></tr>';
}
function hapLink(row) {
  if (row.state !== "built") return "";
  const recent = data.history.filter((r) => r.state === "built").slice(0, 3);
  return recent.some((r) => r.id === row.id)
    ? `<a class="settings-link" href="harmony/hap/${row.id}" download>下载未签名 HAP ↓</a>`
    : "<small>HAP 已过保留期</small>";
}
function draftActions(row) {
  if (row.batch === "manual") return "";
  if (row.target === "apk" && row.state === "pending")
    return `<button class="primary" data-apk="${row.id}">处理草稿</button>`;
  if (
    row.target === "notes" &&
    (row.state === "pending" || (row.state === "failure" && row.detail === "没有公开的 Release"))
  )
    return `<button data-notes="${row.id}">重新核对说明</button>`;
  return "";
}
async function showApk(id) {
  modal(
    "处理 Android 草稿",
    `<p id="checkingDraft">正在核对原上传回执、GitHub 草稿与门户下载…</p>`,
  );
  const view = $("checkingDraft");
  let check;
  try {
    check = await api("apk/review", { id });
  } catch (e) {
    if (view.isConnected && $("dialog").open)
      modal(
        "无法处理草稿",
        `<p class="warn">${escapeText(e.message)}</p>${link(gitUrl + "/releases", "在 GitHub 核对草稿 ↗")}`,
      );
    return;
  }
  if (!view.isConnected || !$("dialog").open) return;
  const { tag, draft, releaseId, proof, slug } = check;
  const title = `Android · ${tag} · ${draft ? "待公开" : "已公开，待同步"}`;
  const draftInfo = `<p>${link(slug ? releaseUrl(slug) : gitUrl + "/releases", `GitHub ${draft ? "草稿" : "Release"} #${releaseId} ↗`)} · 提交 <code>${short(check.sha)}</code></p>
    ${draft && check.desktopFailed ? '<p class="warn">同批桌面发布失败，草稿未公开。可以保留草稿等桌面补齐，也可以先发布 Android。</p>' : ""}
    <p><strong>${escapeText(check.name)}</strong> · ${(check.size / 1048576).toFixed(2)} MiB<br>SHA-256 <code>${escapeText(check.sha256)}</code></p>
    ${check.notes ? `<details><summary>发布说明 · ${draft ? "已写入，待公开" : "已公开"}（查看正文）</summary><pre>${escapeText(check.notes)}</pre></details>` : "<p>此版本没有发布说明。</p>"}`;
  if (check.blocked) {
    modal(title, draftInfo + `<p class="warn">${escapeText(check.blocked)}</p>`);
    return;
  }
  const action = draft ? "公开 Android 并同步门户" : "仅同步门户下载";
  formDialog(
    title,
    `${draftInfo}
    <p>${draft ? `将公开原 APK${check.notes ? "和上面的发布说明" : ""}，不设为 GitHub 最新版本。` : "不会重复公开 Release。"}门户 Android 下载将从 v${escapeText(check.portalVersion)} 更新为 ${escapeText(tag)}。不重新打包，不更新桌面端或其他渠道。</p>
    <label>输入 ${escapeText(tag)} 确认<input name="confirm" required autocomplete="off" placeholder="${escapeText(tag)}"></label>
    <button type="button" id="keepDraft">${draft ? "保留草稿" : "暂不同步"}</button> `,
    action,
    async ({ confirm }) => {
      await api("apk/finish", { id, confirm, proof });
      $("dialog").close();
      $("notice").textContent = "已开始核对原 APK，请在 Android 日志查看进度与最终结果。";
      await load();
    },
  );
  $("keepDraft").addEventListener("click", () => $("dialog").close());
}
async function draftClick(event) {
  const { apk, notes } = event.target.dataset;
  if (apk) return showApk(Number(apk));
  if (!notes) return;
  const result = await api("notes/recheck", { id: Number(notes) });
  $("notice").textContent = result.detail;
  $("dialog").close();
  await load();
}
async function detail(r, view) {
  const events = r.kind === "github" ? [] : await api(`events/${r.id}`);
  if (view && (!view.isConnected || !$("dialog").open)) return;
  modal(
    `${r.name} · ${r.tag}`,
    `${r.kind === "console" && group(r.state) === "active" ? `<div id="liveJob" data-id="${r.id}">${localProgress(r)}</div>` : ""}${badge(r.state, taskLabel(r))} <small>${{ github: "GitHub Actions · 任务结果不代表全部端均已上线", manual: "人工登记 · 未经自动核验", console: "发布日志 · " + escapeText(r.batch) }[r.kind]}</small><p>${time(r.time)} → ${time(r.updated)}</p>${r.sha ? link(`${gitUrl}/commit/${r.sha}`, r.sha) : ""}<p>${escapeText(r.detail)}</p>${draftActions(r)}${hapLink(r)}${events.map((e) => `<div class="row"><small>${time(e.time).slice(5)}</small>${badge(e.state)}<div>${escapeText(e.detail)}</div></div>`).join("")}<p>${r.runId ? link(runUrl(r.runId), "查看 Actions 日志 ↗") : ""} ${data.remote?.releases.some((x) => !x.draft && x.tag === r.tag) ? link(releaseUrl(r.tag), "查看 Release ↗") : ""}</p>`,
  );
}
function matrix(remote) {
  const mark = (r, re) =>
    r.assets.some((a) => re.test(a.name)) ? link(releaseUrl(r.tag), "●", "good") : "—";
  const status = (r, file) => {
    const tag = remote.tags.find((t) => t.tag === r.tag);
    const run = remote.runs.find((x) => x.sha === tag?.sha && x.file === file);
    return run
      ? link(
          runUrl(run.id),
          { success: "●", failure: "×" }[group(run.status)] ?? "◐",
          { success: "good", failure: "bad" }[group(run.status)] ?? "warn",
        )
      : "—";
  };
  $("matrix").innerHTML =
    `<table><thead><tr><th>版本</th><th>Win</th><th>Mac</th><th>APK</th><th>Linux</th><th>Web</th><th>npm</th><th>日志</th></tr></thead><tbody>${remote.releases
      .filter((r) => !r.draft && !r.pre)
      .map(
        (r) =>
          `<tr><td><button class="mono" data-version="${escapeText(r.tag)}">${escapeText(r.tag)}</button></td><td>${mark(r, /\.exe$/i)}</td><td>${mark(r, /\.dmg$/i)}</td><td>${mark(r, /\.apk$/i)}</td><td>${mark(r, /\.(deb|rpm|AppImage)$/i)}</td><td>${status(r, "deploy-app.yml")}</td><td>${status(r, "publish-daemon-npm.yml")}</td><td>${status(r, "release-notes-sync.yml")}</td></tr>`,
      )
      .join("")}</tbody></table>`;
}
function git() {
  const r = data.remote;
  if (!r) return;
  for (const b of $("tabs").children) b.classList.toggle("on", b.dataset.tab === tab);
  const dirs = {
    "packages/app": "移动端与 Web",
    "packages/desktop": "桌面端",
    "packages/harmony": "HarmonyOS",
    "packages/server": "Daemon",
    "packages/cli": "命令行",
    ".github/workflows": "发布流程",
    scripts: "脚本",
    "docs/webview": "门户",
    "CHANGELOG.zh-CN.md": "中文更新日志",
  };
  $("git").innerHTML = {
    commits: r.commits
      .map(
        (c) =>
          `<div class="row"><button class="mono" data-sha="${c.sha}">${short(c.sha)}</button><span title="${escapeText(c.message)}">${escapeText(c.message)}</span><small>${time(c.time).slice(5, 10)}</small></div>`,
      )
      .join(""),
    branches: r.branches
      .map(
        (b) =>
          `<div class="row"><span>${link(`${gitUrl}/tree/${encodeURIComponent(b.name)}`, b.name)}</span><code>${short(b.sha)}</code>${link(`${gitUrl}/compare/main...${b.sha}`, "对比 main ↗")}</div>`,
      )
      .join(""),
    tags: r.tags
      .map(
        (t) =>
          `<div class="row"><span>${link(`${gitUrl}/tree/${t.tag}`, t.tag)}</span><code>${short(t.sha)}</code>${link(`${gitUrl}/compare/${t.tag}...main`, "对比 main ↗")}</div>`,
      )
      .join(""),
    code: Object.entries(dirs)
      .map(
        ([path, name]) =>
          `<div class="row"><span>${name}</span>${link(`${gitUrl}/${path.endsWith(".md") ? "blob" : "tree"}/main/${path}`, path + " ↗")}</div>`,
      )
      .join(""),
  }[tab];
}
function selected() {
  return Array.from(document.querySelectorAll("#choices input:checked"), (node) => node.value);
}
function summary() {
  const keys = selected();
  const desktop = keys.filter((k) => ["windows", "macos"].includes(k)).length;
  const count = Object.keys(data.targets).length;
  $("selectAll").disabled = keys.length === count;
  $("clear").disabled = keys.length === 0;
  $("total").textContent = `已选 ${keys.length} / ${count} 项`;
  $("scope").textContent = [
    "锁定 main 同一提交 · 发布前检查版本与未提交代码。",
    "仅上传该端安装包，不改自动升级清单。",
    "双端发布会更新两份自动升级清单，灰度 36 小时。",
  ][desktop];
  const hap = keys.includes("harmony") && hapOnly;
  const hint = document.querySelector('#choices input[value="harmony"] + span small');
  if (hint) hint.textContent = hap ? "仅未签名 HAP · 不送审" : data.targets.harmony[1];
  if (hap) $("scope").textContent += " 鸿蒙仅打未签名 HAP，不送审。";
  $("preview").textContent = hap && keys.length === 1 ? "打包 HAP →" : "执行发布 →";
  $("changeInstall").hidden = !keys.includes("npm");
  $("changeInstall").textContent = applyUsers.length
    ? `本机升级 · ${applyUsers.length} 用户`
    : "本机安装选项";
  $("preview").disabled =
    !source ||
    !keys.length ||
    Boolean(data.syncError) ||
    data.history.some((r) => group(r.state) === "active");
}
function metrics(r, runs) {
  const latest = r?.releases.find((item) => !item.draft && !item.pre);
  const recent = runs.slice(0, 20);
  const succeeded = recent.filter((x) => x.status === "success").length;
  const active = rows.filter((x) => group(x.state) === "active").length;
  const failed = recent.filter((x) => group(x.status) === "failure").length;
  const downloads = latest?.assets.reduce((n, a) => n + a.downloads, 0);
  $("metrics").innerHTML =
    metric(
      "最新公开版本",
      escapeText(latest?.tag ?? "—"),
      latest ? time(latest.time) : "暂无数据",
    ) +
    metric(
      "Actions 成功率",
      recent.length ? `${Math.round((100 * succeeded) / recent.length)}%` : "—",
      `${succeeded} / ${recent.length} 次任务`,
      "good",
      chart(recent),
    ) +
    metric(
      "执行中 / 近期失败",
      `${active} / ${failed}`,
      `最近 ${recent.length} 次 Actions`,
      failed ? "warn" : "",
    ) +
    metric(
      "本版附件下载",
      downloads?.toLocaleString() ?? "—",
      `${latest?.assets.length ?? 0} 个 GitHub 附件 · 含清单`,
    );
}
function localProgress(row) {
  const seconds = Math.max(0, Math.floor((Date.now() - row.updated) / 1000));
  const elapsed = `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
  return `<p class="mono">${escapeText(titleOf(row.target))} · ${escapeText(row.detail)} · 本阶段 ${elapsed}</p>`;
}
function batchStatus() {
  const latest = data.history.find((row) => row.batch !== "manual");
  if (!latest) return;
  const batch = data.history.filter((row) => row.batch === latest.batch);
  const done = batch.filter((row) => ["success", "built"].includes(row.state)).length;
  const active = batch.some((row) => group(row.state) === "active");
  let text = done === batch.length ? "已全部核验成功" : "有异常，请打开详情";
  if (done === batch.length && batch.some((row) => row.state === "built"))
    text = "任务已完成 · 鸿蒙未签名，未送审";
  if (active) text = "执行中";
  else if (batch.some((row) => row.state === "pending")) text = "待处理 · 请核对草稿";
  if (batch.some((row) => row.state === "approval")) text = "请确认重启";
  else if (
    !active &&
    batch.some((row) => row.state === "review") &&
    batch.every((row) => ["review", "success"].includes(row.state))
  )
    text = "已提交 · 等待审核";
  const progress = batch
    .filter((row) => ["harmony", "apk"].includes(row.target) && group(row.state) === "active")
    .map(localProgress)
    .join("");
  const issues = batch
    .filter((row) =>
      ["failure", "unknown", "approval", "waiting", "action_required", "pending"].includes(
        row.state,
      ),
    )
    .map(
      (row) =>
        `<p class="${row.state === "failure" ? "bad" : "warn"}"><strong>${escapeText(titleOf(row.target))} · ${escapeText(taskLabel(row))}</strong>：${escapeText(row.detail)} ${draftActions(row)} ${row.runId ? link(runUrl(row.runId), "查看 Actions 日志 ↗") : ""} ${row.state === "approval" ? `<button data-approve="${row.id}">确认重启 / 跳过</button>` : ""}</p>`,
    )
    .join("");
  const content = `<strong>${escapeText(latest.tag)} · ${text}</strong> <span>${done} / ${batch.length} 项通过</span><div>${batch
    .toReversed()
    .map(
      (row) =>
        `<button class="status ${group(row.state)}" data-job="${row.id}">${escapeText(titleOf(row.target))} · ${escapeText(taskLabel(row))}</button>`,
    )
    .join(
      "",
    )}</div>${batch.map(hapLink).join("")}${progress}${issues ? `<aside role="alert">${issues}</aside>` : ""}`;
  if ($("batch").innerHTML !== content) $("batch").innerHTML = content;
}
function showVersion(tag) {
  const release = data.remote.releases.find((r) => r.tag === tag);
  const logsForVersion = rows.filter((r) => r.tag === tag);
  const assets = release.assets.map(
    (a) =>
      `<div class="row"><span title="${escapeText(a.name)}">${link(`${gitUrl}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(a.name)}`, a.name)}</span><small>${(a.size / 1048576).toFixed(2)} MB · ${a.downloads} 次</small></div>`,
  );
  modal(
    `${tag} · 发布依据`,
    `<p>${time(release.time)} · ${link(releaseUrl(tag), "查看 GitHub Release ↗")}</p><h2>关联记录 · ${logsForVersion.length}</h2>${logsForVersion.map((r) => `<div class="row"><span>${escapeText(r.name)}</span><small>${time(r.time)}</small>${badge(r.state, taskLabel(r))} ${r.runId ? link(runUrl(r.runId), "日志 ↗") : ""}</div>`).join("")}<h2>附件 · ${assets.length}</h2>${assets.join("")}`,
  );
}
function render() {
  const r = data.remote;
  const runs = (r?.runs ?? []).filter(
    (x) => Object.hasOwn(workflowNames, x.file) || /^(Upload |Publish Daemon NPM )/.test(x.name),
  );
  rows = makeRows(r, runs);
  metrics(r, runs);
  batchStatus();
  displayDrafts();
  $("sync").textContent = r ? `GitHub · ${time(r.at).slice(5)} 北京时间` : "GitHub 未连接";
  $("error").textContent = data.syncError;
  if (
    source?.sha !== r?.tags[0]?.sha ||
    source?.tag !== r?.tags[0]?.tag ||
    !$("choices").childElementCount
  ) {
    source = r?.tags[0];
    $("ref").innerHTML = source
      ? `main · ${link(`${gitUrl}/commits/main`, short(r.branches.find((b) => b.name === "main")?.sha ?? r.commits[0]?.sha) + " ↗")}`
      : "缺少可用标签";
    $("choices").innerHTML = Object.entries(data.targets)
      .map(
        ([key, [name, hint]]) =>
          `<label class="choice"><input type="checkbox" value="${key}"><span><strong>${escapeText(name)}</strong><small>${escapeText(hint)}</small></span></label>`,
      )
      .join("");
  }
  $("channels").innerHTML = Object.entries(data.manual)
    .map(([key, [name, url]]) => {
      const last = data.history.find((item) => item.target === key);
      return `<div>${url ? link(url, name + " ↗") : escapeText(name)}<button class="link" data-record="${key}">${last ? `${escapeText(last.tag)} ${badge(last.state)}` : "＋ 登记结果"}</button></div>`;
    })
    .join("");
  if (r) matrix(r);
  git();
  logs();
  summary();
}
let hapOnly = false;
async function checkHarmony() {
  const box = document.querySelector('#choices input[value="harmony"]');
  hapOnly = false;
  if (!box?.checked) return;
  modal("鸿蒙发布 · 检查签名", "<p>正在检查签名文件和有效期…</p>");
  const view = $("content").firstChild;
  let approved = false;
  const closed = new Promise((resolve) =>
    $("dialog").addEventListener(
      "close",
      () => {
        if (!approved) box.checked = false;
        summary();
        resolve();
      },
      { once: true },
    ),
  );
  try {
    const config = await api("harmony/signing");
    if (!view.isConnected || !$("dialog").open) return closed;
    if (config.configured) {
      approved = true;
      $("dialog").close();
      return closed;
    }
    modal(
      "未检测到可用的鸿蒙签名",
      `<p class="warn">${config.revision ? "签名证书或 Profile 已过期。" : "还没有上传鸿蒙签名文件。"}要向华为送审，请先配置发布签名。</p>
  <p>也可以只打未签名 HAP，完成后在发布日志下载。不会上传华为、公开发布或修改商店状态。真机安装前还需要签名。</p>
  <div class="account-line"><a class="settings-link" href="harmony#signing" target="_blank" rel="noopener noreferrer" id="goSign">去上传签名文件 ↗</a><button type="button" id="hapOnly">继续打未签名 HAP</button></div>`,
    );
    $("goSign").addEventListener("click", () => $("dialog").close());
    $("hapOnly").addEventListener("click", () => {
      approved = true;
      hapOnly = true;
      $("dialog").close();
    });
  } catch (e) {
    if (view.isConnected) error(e.message);
  }
  return closed;
}
async function chooseTargets(checkSignature, checkInstall) {
  if (checkSignature) await checkHarmony();
  if (checkInstall && selected().includes("npm")) await chooseInstallation();
}
let applyUsers = [];
let requestedDraft;
let typedVersion = "";
async function chooseInstallation() {
  applyUsers = [];
  modal("Daemon / CLI · 发布完成后", "<p>检查本机已安装的 CLI 和运行实例…</p>");
  const view = $("content").firstChild;
  const instances = await api("instances", {});
  if (!$("dialog").open || !view.isConnected) return;
  formDialog(
    "Daemon / CLI · 发布完成后",
    `
    <label class="option"><input type="radio" name="apply" value="no" required>仅发布 7 个 npm 包</label>
    <label class="option"><input type="radio" name="apply" value="yes" required>应用到当前服务器</label>
    <div id="installList" hidden>${instances.map((item) => `<label class="choice"><input type="checkbox" data-user="${escapeText(item.user)}" ${item.error ? "disabled" : "checked"}><span><strong>${escapeText(item.user)}</strong><small>${item.error ? escapeText(item.error) : `${escapeText(item.version)} · ${item.port} ${item.primary ? "· 重启前再次确认" : ""}`}</small></span></label>`).join("")}
    <p>发布核验成功后，按用户执行 npm install -g、重启并检查进程、版本和端口。会中断对应用户的运行任务。主实例最后处理，可逐个跳过。</p></div>`,
    "确定",
    async ({ apply }) => {
      const selectedUsers = Array.from(
        document.querySelectorAll("[data-user]:checked"),
        (el) => el.dataset.user,
      );
      if (apply === "yes" && !selectedUsers.length) throw new Error("请至少选择一个可用实例");
      applyUsers = apply === "yes" ? selectedUsers : [];
      $("dialog").close();
      summary();
    },
  );
  $("form").addEventListener("change", () => {
    $("installList").hidden = $("form").elements.apply.value !== "yes";
  });
}
function displayDrafts() {
  $("drafts").innerHTML = (data.drafts ?? [])
    .map(
      (d) =>
        `<div class="row"><strong>MCP 待审批 · ${escapeText(d.tag)}</strong> ${d.selected.map((k) => escapeText(titleOf(k))).join(" / ")}<div class="space"></div><button data-plan="${d.id}">载入计划</button><button data-dismiss="${d.id}">拒绝</button></div>`,
    )
    .join("");
}
function versionOptions(failure, payload) {
  if (/^v\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(payload.suggestedTag))
    failure.suggestedTag = payload.suggestedTag;
  if (Array.isArray(payload.eligible)) failure.eligible = payload.eligible;
}
function offerVersion(form, issue) {
  const suggestion = form.querySelector("#versionSuggestion");
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = `使用 ${issue.suggestedTag} 重新检查 →`;
  button.addEventListener("click", () => {
    form.elements.version.value = issue.suggestedTag.slice(1);
    // This form only preflights. Approval must be renewed for the newly selected version.
    form.requestSubmit();
  });
  const message = document.createElement("p");
  message.className = "warn";
  message.textContent = issue.message;
  suggestion.replaceChildren(message);
  const eligible = selected().filter((key) => issue.eligible?.includes(key));
  if (eligible.length) {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = `仅重新检查失败项：${eligible.map(titleOf).join("、")} →`;
    retry.addEventListener("click", () => {
      for (const box of document.querySelectorAll("#choices input"))
        box.checked = eligible.includes(box.value);
      if (!eligible.includes("npm")) applyUsers = [];
      if (!eligible.includes("harmony")) hapOnly = false;
      requestedDraft = undefined;
      summary();
      versionDialog();
      $("form").requestSubmit();
    });
    suggestion.append(retry);
  }
  if (issue.suggestedTag) suggestion.append(button);
  suggestion.hidden = false;
}
function versionDialog() {
  const keys = selected();
  const only = keys.includes("harmony") && hapOnly;
  const preview = only && keys.length === 1;
  formDialog(
    preview ? "仅打未签名 HAP · main" : "发布版本 · main",
    `<div><strong>${keys.map((k) => escapeText(titleOf(k))).join(" / ")}</strong><p>${preview ? "请输入远端 main 的当前项目版本。不会创建或移动标签。" : "最近版本标签 " + escapeText(data.remote.tags[0]?.tag ?? "—") + " · 先检查代码和版本，不会直接发布。"}</p></div>
 <label>输入版本号<input name="version" required autofocus placeholder="版本号，例如 x.y.z" value="${escapeText(typedVersion)}" maxlength="14" autocomplete="off"></label>
 <div id="versionSuggestion" role="alert" hidden></div>
 ${keys.includes("npm") ? `<div>Daemon / CLI · ${applyUsers.length ? "应用到 " + applyUsers.map(escapeText).join("、") : "仅发布，不安装"}</div>` : ""}`,
    "检查发布条件 →",
    async ({ version }) => {
      typedVersion = version.trim().replace(/^v/, "");
      if (!/^\d+\.\d+\.\d+$/.test(typedVersion)) throw new Error("请输入正式版本，如 0.14.10");
      const form = $("form");
      $("versionSuggestion").hidden = true;
      form.elements.version.readOnly = true;
      form.querySelector("button.primary").textContent = "核对 main、标签和本机环境…";
      try {
        const check = await api("preflight", {
          tag: `v${typedVersion}`,
          selected: keys,
          hapOnly: only,
        });
        if ($("dialog").open && form.isConnected) review(check);
      } catch (issue) {
        if (!form.isConnected || !$("dialog").open) return;
        if (!issue.suggestedTag && !issue.eligible?.length) throw issue;
        offerVersion(form, issue);
      } finally {
        form.elements.version.readOnly = false;
        form.querySelector("button.primary").textContent = "检查发布条件 →";
      }
    },
  );
  $("form").elements.version.addEventListener("input", () => {
    $("versionSuggestion").hidden = true;
  });
}
function existingVersionWarning({ tag, selected: keys, remote, retry }) {
  const advanced = remote.main !== remote.existing;
  const diff = advanced
    ? `仓库有 ${retry.count} 个文件变更，所选渠道的应用源码未变。发布流程可能有更新。${link(`${gitUrl}/compare/${remote.existing}...${remote.main}`, "查看差异 ↗")}`
    : `远端 main 与 ${tag} 指向同一提交，代码没有变更。`;
  const results = retry?.items
    .map(
      (item) => `${escapeText(titleOf(item.key))}：${escapeText(label[item.last] ?? "无历史记录")}`,
    )
    .join(" · ");
  const scope = keys.filter((key) => key !== "npm").map((key) => escapeText(titleOf(key)));
  const action = scope.length
    ? `仅重新执行所选渠道，可能覆盖对应的发布内容。`
    : "仅核对 npm 包并补发缺少的包。";
  return `<div class="warn"><strong>是否重新发布 ${escapeText(tag)}？</strong><p>${diff}</p><p>上次结果 · ${results}</p><p>${action} 不包含本机修改，不移动 Git 标签。</p><label class="option"><input name="overwrite" type="checkbox" required>确认使用远端 main 重新发布所选项</label></div>`;
}
function draftOption(remote, keys, tag) {
  if (!remote.draft || !keys.includes("apk") || keys.some((k) => ["windows", "macos"].includes(k)))
    return "";
  if (remote.assets.some(([name]) => name !== `paseo-${tag.slice(1)}-arm64.apk`))
    return '<p class="warn">草稿含其他附件，仅上传 APK，暂不公开或更新门户。</p>';
  return `<label class="option warn"><input name="publishDraft" type="checkbox">核验后公开草稿 #${remote.release} 并更新 APK 下载（仅限附件只有本次 APK）。不勾选则保留草稿。</label>`;
}
function signatureSummary({ hapOnly: unsigned, signature }) {
  if (unsigned) return '<p class="warn">鸿蒙只打未签名 HAP，不送审；其他勾选项照常发布。</p>';
  if (!signature?.configured) return "";
  return `<p>鸿蒙发布签名 · ${escapeText(signature.fingerprint.slice(0, 17))}… · 有效期至 ${time(signature.expiresAt)}</p>`;
}
function invitationSummary(invitation) {
  if (!invitation) return "";
  const action = invitation.draftVersionId
    ? `复用草稿 ${escapeText(invitation.draftVersionId)}`
    : "新建邀请测试";
  return `<div>AGC · ${escapeText(invitation.appId)} · 邀请测试组 ${escapeText(invitation.groupName)} · ${action}<p>仅提交邀请测试审核，<strong>上架自检：关闭</strong>。测试期两个月，展示在 AppGallery 测试专区，生成分享链接并通知测试用户。</p></div>`;
}
function reviewScreen(check, install, userList, head, gitCheck, changed) {
  const { tag, remote, local, selected: keys, group: agcGroup } = check;
  const existing = Boolean(remote.existing);
  if (check.preview)
    return `${head}${gitCheck}<input type="hidden" name="mode" value="remote"><p class="warn">仅使用远端 main，忽略本机未提交修改。不推送代码、不创建标签、不送审。未签名 HAP 仅供管理员下载，保留最近 3 份。</p><label>输入 ${tag} 确认<input name="confirm" required autocomplete="off"></label><button type="button" id="editVersion">返回修改</button>`;
  const canPush = local.canPush && !existing;
  const missing = local.missing?.length;

  const summaryText = existing
    ? existingVersionWarning(check)
    : "<p>将更新工作区版本、锁文件及原生版本，向 main 提交并创建同一提交的正式标签。只执行所选发布项。</p>";
  return `${head}${gitCheck}
 ${missing ? `<p class="warn">远端尚未包含发布校验：${escapeText(local.missing.join("、"))}。请先推送这些工作流，或核对后选择提交本机变更。</p>` : ""}
 ${
   changed
     ? `<fieldset><legend>选择本次使用的代码</legend><label class="option"><input type="radio" name="mode" value="remote" required ${missing ? "disabled" : ""}>仅使用远端 main，不包含本机代码</label><label class="option"><input type="radio" name="mode" value="push" required ${canPush ? "" : "disabled"}>提交上述全部变更并推送到 main 后发布</label>
 ${!canPush ? `<small class="warn">${existing ? "同版本不能加入新代码。" : "本地分支、冲突或敏感文件需先处理。"} ${escapeText(local.blocked.join("、"))}</small>` : ""}</fieldset>`
     : '<input type="hidden" name="mode" value="remote">'
 }
 ${summaryText}
 ${signatureSummary(check)}
 ${draftOption(remote, keys, tag)}
 ${!existing ? `<label>更新日志${keys.includes("notes") ? "（必填）" : "（可选）"}<textarea rows="3" maxlength="2200" name="notes" ${keys.includes("notes") ? "required" : ""} placeholder="本次更新内容"></textarea></label><button type="button" id="generateNotes">根据提交生成草稿</button>` : ""}
 ${keys.some((k) => ["windows", "macos"].includes(k)) ? '<label class="option"><input type="checkbox" name="portal" checked>核验通过后同步桌面官网下载项</label>' : ""}
 ${keys.includes("npm") ? `<div class="${install.length ? "warn" : ""}">Daemon / CLI · ${userList ? "全局安装、重启并验证：" + userList : "只发布，不重启"}<p>先核对 7 个包的 SHA-512。同版本内容相同则复用，仅补发缺失包；内容不同请换新版本号。不会删除原包。</p></div>` : ""}
 ${invitationSummary(agcGroup)}
 <p>${escapeText($("scope").textContent)} 各项单独核验，不自动回滚其他项。</p>
 <label>输入 ${tag} 确认<input name="confirm" required autocomplete="off"></label><button type="button" id="editVersion">返回修改</button>`;
}
function versionConflict({ remote, tag, selected: keys, retry }) {
  if (!remote.existing) return false;
  return (
    tag.slice(1) !== remote.version ||
    (remote.existing !== remote.main && retry?.eligible.length !== keys.length)
  );
}
function review(check) {
  const { tag, remote, local, selected: keys, proof, blocked, instances } = check;
  const existing = Boolean(remote.existing);
  const changed = local.changes.length || local.ahead || local.behind || local.branch !== "main";
  const conflict = versionConflict(check);
  const install = keys.includes("npm") ? [...applyUsers] : [];
  const unavailable = install.some((user) => !instances.some((i) => i.user === user && !i.error));
  const userList = install
    .map((user) => {
      const item = instances.find((i) => i.user === user);
      return `${escapeText(user)} :${item?.port ?? "不可用"}${item?.primary ? "（单独确认）" : ""}`;
    })
    .join("、");
  const head = `<div><strong>${escapeText(tag)} · ${keys.map((k) => escapeText(titleOf(k))).join(" / ")}</strong><p>远端 main · ${link(`${gitUrl}/commit/${remote.main}`, short(remote.main))} · 项目版本 ${escapeText(remote.version)}</p></div>`;
  const gitCheck = `<details ${changed ? "open" : ""}><summary>本机 ${escapeText(local.branch || "分离状态")} · ${local.changes.length} 个文件变更 · ${local.ahead} 个未推送提交 · 落后 ${local.behind} 个提交</summary><pre>${escapeText([local.commits, ...local.changes].filter(Boolean).join("\n") || "没有本地变更")}</pre></details>
 ${remote.pulls.length ? `<details><summary class="warn">${remote.pulls.length} 个未合并 PR · 不会自动合并</summary><pre>${escapeText(remote.pulls.join("\n"))}</pre></details>` : ""}`;
  if (conflict || blocked || unavailable) {
    modal(
      "发布前检查 · 需处理",
      `${head}${gitCheck}
   ${conflict ? `<p class="bad">版本已存在，标签 ${short(remote.existing)} 与当前 main 不一致。不会移动标签或覆盖旧包，请使用新版本。</p>` : ""}
   ${unavailable ? '<p class="bad">已选的 Daemon 状态已变化，请重新选择安装用户。</p>' : ""}
   ${blocked ? `<div class="agc"><img src="agc.png" width="116" height="116" alt="华为 AGC 登录入口二维码"><div><strong>HarmonyOS · ${link(data.manual.harmony[1], "打开华为 AGC ↗")}</strong><p class="warn">${escapeText(blocked)}</p><small>二维码用于打开华为官网。自动送审使用服务账号，不需要在这里填写华为账号密码或验证码。${link("harmony", "鸿蒙发布配置 ↗")} 配置完成后返回这里重新检查。</small></div></div>` : ""}
   <button id="editVersion">返回修改 / 重新检查</button>`,
    );
    $("editVersion").addEventListener("click", versionDialog);
    return;
  }
  const batch = crypto.randomUUID();
  formDialog(
    check.preview ? "确认打包 HAP" : "确认生产发布",
    reviewScreen(check, install, userList, head, gitCheck, changed && !existing),
    check.preview ? "确认打包，不送审" : "确认执行所选发布",
    async (fields) => {
      if (fields.confirm !== tag) throw new Error("版本不匹配，请重新输入");
      await api("publish", {
        tag,
        selected: keys,
        mode: fields.mode,
        hapOnly: check.hapOnly,
        confirm: fields.confirm,
        confirmOverwrite: fields.overwrite ? tag : undefined,
        confirmRetry: fields.overwrite ? remote.existing : undefined,
        publishDraft: fields.publishDraft ? remote.release : undefined,
        notes: fields.notes ?? "",
        portal: !!fields.portal,
        install,
        proof,
        batch,
        draft: data.drafts?.find((d) => d.id === requestedDraft && d.tag === tag)?.id,
      });
      $("dialog").close();
      $("clear").click();
      $("kind").value = "console";
      $("filter").value = "";
      $("search").value = "";
      $("notice").textContent = "已受理，请查看批次进度";
      await load();
    },
  );
  $("editVersion").addEventListener("click", versionDialog);
  if ($("generateNotes"))
    $("generateNotes").addEventListener("click", () => {
      const cutoff = data.remote.commits.findIndex((c) => c.sha === source?.sha);
      const remoteNotes = data.remote.commits
        .slice(0, cutoff < 0 ? 8 : cutoff)
        .map((c) => c.message);
      const localNotes =
        $("form").elements.mode.value === "push" ? local.commits.split("\n").filter(Boolean) : [];
      $("form").elements.notes.value = [...localNotes, ...remoteNotes]
        .map((line) => "- " + line)
        .join("\n")
        .slice(0, 2200);
    });
}
function decide(row) {
  const confirmText = `${row.target.slice(8)}@${row.tag}`;
  formDialog(
    "主服务重启确认",
    `<p class="warn">${escapeText(row.detail)}</p><label>输入 ${escapeText(confirmText)} 确认<input name="confirm" autocomplete="off" required></label><button type="button" id="skip">跳过此用户</button>`,
    "安装并重启此实例",
    async ({ confirm }) => {
      await api("decide", { id: row.id, confirm });
      $("dialog").close();
      await load();
    },
  );
  $("skip").addEventListener("click", async () => {
    await api("decide", { id: row.id, skip: true });
    $("dialog").close();
    await load();
  });
}
function record(key = "harmony") {
  const last = data.history.find((item) => item.target === key);
  formDialog(
    "登记外部发布",
    `<p>用于商店审核、手动发布或补录。只追加日志，不会发起部署，也不会覆盖自动校验结果。</p><label>渠道<select name="target">${Object.entries(
      { ...data.manual, ...data.targets, desktop: ["Windows + macOS"] },
    )
      .map(
        ([id, v]) =>
          `<option value="${id}" ${id === key ? "selected" : ""}>${escapeText(v[0])}</option>`,
      )
      .join(
        "",
      )}</select></label><label>版本<input name="tag" required value="${escapeText(last?.tag ?? source?.tag ?? "v")}" maxlength="48"></label><label>状态<select name="state">${["pending", "review", "success", "failure", "cancelled", "unknown"].map((k) => `<option value="${k}">${label[k]}</option>`).join("")}</select></label><label>依据 / 备注<textarea required rows="3" name="detail" maxlength="500" placeholder="审核单号、产物或错误信息。请勿填写密码或令牌。"></textarea></label>`,
    "追加记录",
    async (fields) => {
      await api("record", fields);
      $("dialog").close();
      $("search").value = "";
      $("filter").value = "";
      $("kind").value = "manual";
      $("notice").textContent = "已追加人工记录。";
      await load();
    },
  );
}
let loading = 0;
async function load() {
  const revision = ++loading;
  const next = await api("state");
  if (revision !== loading) return;
  data = next;
  if ($("notice").textContent === "读取发布日志…") $("notice").textContent = "";
  render();
}
function start() {
  $("batch").addEventListener("click", draftClick);
  $("content").addEventListener("click", draftClick);
  $("matrix").addEventListener("click", (e) => {
    if (e.target.dataset.version) showVersion(e.target.dataset.version);
  });
  $("batch").addEventListener("click", (e) => {
    if (e.target.dataset.approve)
      decide(data.history.find((row) => row.id === Number(e.target.dataset.approve)));
    if (e.target.dataset.job) void detail(rows.find((r) => r.id === Number(e.target.dataset.job)));
  });
  $("repo").href = gitUrl;
  $("releases").href = gitUrl + "/releases";
  $("logout").addEventListener("click", async () => {
    await api("logout", {});
    location.reload();
  });
  $("password").addEventListener("click", () =>
    formDialog(
      "修改管理员密码",
      '<label>当前密码<input type="password" name="password" autocomplete="current-password" required></label><label>新密码（16–128 位）<input type="password" name="next" autocomplete="new-password" minlength="16" maxlength="128" required></label>',
      "保存并重新登录",
      async (fields) => {
        await api("password", fields);
        location.reload();
      },
    ),
  );
  $("refresh").addEventListener("click", async () => {
    const b = $("refresh");
    b.disabled = true;
    b.textContent = "同步中…";
    try {
      await api("refresh", {});
      await load();
    } finally {
      b.disabled = false;
      b.textContent = "↻ 同步";
    }
  });
  $("close").addEventListener("click", () => $("dialog").close());
  $("record").addEventListener("click", () => {
    if (data) record();
  });
  $("channels").addEventListener("click", (e) => {
    const k = e.target.closest("[data-record]")?.dataset.record;
    if (k) record(k);
  });
  $("tabs").addEventListener("click", (e) => {
    if (e.target.dataset.tab) {
      tab = e.target.dataset.tab;
      git();
    }
  });
  $("git").addEventListener("click", async (e) => {
    const sha = e.target.dataset.sha;
    if (!sha) return;
    modal("提交详情", "读取变更…");
    const c = await api("changes/" + sha);
    if ($("title").textContent !== "提交详情") return;
    $("content").innerHTML =
      `${link(`${gitUrl}/commit/${sha}`, sha)}<p>${escapeText(c.message)}</p><strong class="good">+${c.stats.additions}</strong> / <strong class="bad">−${c.stats.deletions}</strong><p>最多显示前 100 个文件</p>${c.files.map((f) => `<div class="row"><span>${link(`${gitUrl}/blob/${sha}/${f.name.split("/").map(encodeURIComponent).join("/")}`, f.name)}</span><small>+${f.added} −${f.removed}</small></div>`).join("")}`;
  });
  $("log").addEventListener("click", (e) => {
    const index = e.target.dataset.log;
    if (index !== undefined) void detail(visible[index]);
  });
  for (const id of ["search", "filter", "kind"]) $(id).addEventListener("input", logs);
  $("choices").addEventListener("change", (event) => {
    requestedDraft = undefined;
    if (event.target.value === "harmony") void checkHarmony();
    if (event.target.value === "npm") {
      applyUsers = [];
      if (event.target.checked) chooseInstallation();
    }
    summary();
  });
  $("drafts").addEventListener("click", async (e) => {
    if (e.target.dataset.dismiss) {
      await api("dismiss", { id: e.target.dataset.dismiss });
      await load();
      return;
    }
    const draft = data.drafts.find((x) => x.id === e.target.dataset.plan);
    if (!draft) return;
    $("clear").click();
    requestedDraft = draft.id;
    typedVersion = draft.tag.slice(1);
    applyUsers = [];
    for (const box of document.querySelectorAll("#choices input"))
      box.checked = draft.selected.includes(box.value);
    summary();
    await chooseTargets(draft.selected.includes("harmony"), draft.selected.includes("npm"));
  });
  $("changeInstall").addEventListener("click", chooseInstallation);
  for (const id of ["selectAll", "clear"]) {
    $(id).addEventListener("click", () => {
      const hadNpm = selected().includes("npm");
      const hadHarmony = selected().includes("harmony");
      requestedDraft = undefined;
      if (id === "clear") {
        applyUsers = [];
        hapOnly = false;
        typedVersion = "";
      }
      for (const box of document.querySelectorAll("#choices input"))
        box.checked = id === "selectAll";
      summary();
      if (id === "selectAll") void chooseTargets(!hadHarmony, !hadNpm);
    });
  }
  $("preview").addEventListener("click", versionDialog);
  void load();
  setInterval(() => {
    if (document.hidden) return;
    const view = $("liveJob");
    if (!$("dialog").open) void load();
    else if (view)
      void load().then(() => {
        const row = rows.find((r) => r.id === Number(view.dataset.id));
        return row ? detail(row, view) : undefined;
      });
  }, 6000);
}
window.addEventListener("unhandledrejection", (e) =>
  error(e.reason?.message ?? "操作未完成，请重试"),
);
document.addEventListener("DOMContentLoaded", () => {
  setupTheme();
  if ($("login")) {
    handle($("login"), async (fields) => {
      await api("login", fields);
      location.reload();
    });
    $("login").querySelector("button").disabled = false;
  } else if (!$("harmonyForm")) start();
});
