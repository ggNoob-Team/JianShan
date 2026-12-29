export const repo = "ggNoob-Team/JianShan";
export const origin = "https://paseo.zxyz.app";
export const tagPattern = /^v(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})$/;
export const targets = {
  web: ["Web", "Cloudflare Pages"],
  npm: ["Daemon / CLI", "GitHub Packages · 7 包"],
  windows: ["Windows", "通用 + x64 + ARM64"],
  macos: ["macOS", "Apple Silicon · DMG"],
  apk: ["Android", "本机 ARM64 · Release + 门户"],
  harmony: ["HarmonyOS", "本机签名 · AGC 邀请测试"],
  notes: ["发布说明", "CHANGELOG → GitHub"],
};
export const manual = {
  harmony: ["HarmonyOS", "https://developer.huawei.com/consumer/cn/service/josp/agc/index.html"],
  ios: ["iOS / TestFlight", "https://appstoreconnect.apple.com/"],
  play: ["Google Play", "https://play.google.com/console/"],
  linux: ["Linux", `https://github.com/${repo}/releases`],
  portal: ["门户下载页", `https://github.com/${repo}/blob/main/docs/webview/index.html`],
  local: ["本地 Daemon", null],
};
export class InputError extends Error {}
export function versionCode(tag) {
  if (typeof tag !== "string" || !tagPattern.test(tag))
    throw new InputError("请输入正式版本号，如 0.14.10");
  const code = tag
    .slice(1)
    .split(".")
    .reduce((n, part) => n * 1000 + Number(part), 0);
  if (code < 1 || code > 209999999) throw new InputError("版本超出原生应用支持的范围");
  return code;
}
export function plan({ tag, sha, selected }) {
  if (
    typeof tag !== "string" ||
    !tagPattern.test(tag) ||
    typeof sha !== "string" ||
    !/^[a-f0-9]{40}$/.test(sha)
  )
    throw new InputError("请选择正式版本标签及对应提交");
  if (
    !Array.isArray(selected) ||
    !selected.length ||
    selected.some((k) => typeof k !== "string" || !Object.hasOwn(targets, k)) ||
    new Set(selected).size !== selected.length
  )
    throw new InputError("请选择有效的发布项，不可重复");
  versionCode(tag);
  const version = tag.slice(1);
  const tasks = [];
  const add = (key, file, inputs = {}) =>
    tasks.push({
      key,
      file: file + ".yml",
      tag,
      ref: "main",
      sha,
      inputs: file === "desktop-release" ? inputs : { ...inputs, approved_sha: sha },
    });
  if (selected.includes("web")) add("web", "deploy-app");
  if (selected.includes("npm")) add("npm", "publish-daemon-npm", { version, publish: "true" });
  const desktop = ["windows", "macos"].filter((k) => selected.includes(k));
  if (desktop.length) {
    const both = desktop.length === 2;
    add(both ? "desktop" : desktop[0], "desktop-release", {
      tag,
      checkout_ref: sha,
      platform: both ? "all" : desktop[0],
      publish: String(both),
      rollout_hours: "36",
    });
  }
  for (const key of ["apk", "harmony"])
    if (selected.includes(key)) tasks.push({ key, local: true, tag, sha });
  if (selected.includes("notes"))
    add("notes", "release-notes-sync", { tag, create_if_missing: "true" });
  return tasks;
}
export function supportsDispatch(task, workflow) {
  if (!workflow.includes("approved_sha:")) return false;
  return (
    task.key !== "npm" ||
    (workflow.includes("publish-github-daemon-packages.mjs publish") &&
      workflow.includes("publish-github-daemon-packages.mjs verify") &&
      !workflow.includes("overwrite:"))
  );
}
export function checkRun(task, run) {
  if (
    run.id !== task.runId ||
    run.head_sha !== task.sha ||
    (run.head_branch && run.head_branch !== "main") ||
    run.path !== `.github/workflows/${task.file}` ||
    run.event !== "workflow_dispatch"
  )
    throw new Error("运行编号、提交或工作流不匹配，请检查 Actions");
  if (run.status !== "completed") return false;
  if (run.conclusion !== "success") {
    const hint =
      task.key === "npm" && run.conclusion === "failure"
        ? "。请查看 Actions 日志；如同版本包内容不同，需更换版本号。未执行本机升级。"
        : "";
    throw new Error(`Actions 结束：${run.conclusion}${hint}`);
  }
  return true;
}
export function verifyAssets(key, release, tag) {
  if (release.tag_name !== tag || release.draft || release.prerelease)
    throw new Error("Release 不是该版本的公开正式版");
  const version = tag.slice(1);
  const win = ["", "-x64", "-arm64"].map((arch) => `Paseo-Setup-${version}${arch}.exe`);
  const mac = `Paseo-${version}-arm64.dmg`;
  const required = {
    windows: win,
    macos: [mac],
    desktop: [...win, mac, "latest.yml", "latest-mac.yml", `Paseo-${version}-arm64.zip`],
    apk: [`paseo-${version}-arm64.apk`],
    harmony: ["HarmonyOS", "本机签名 · AGC 邀请测试"],
    notes: [],
  }[key];
  for (const name of required) {
    if (!release.assets.some((a) => a.name === name && a.state === "uploaded" && a.size > 0))
      throw new Error(`发布校验缺少 ${name}`);
  }
  if (key === "notes" && !release.body?.includes(`## ${version} -`))
    throw new Error("发布说明未匹配目标版本");
}
