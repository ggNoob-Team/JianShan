import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { InputError } from "./plan.mjs";

const run = promisify(execFile);
const hints = new Map([
  ["ETARGET", "请检查当前 npm 源是否已同步该依赖版本"],
  ["EACCES", "请检查全局安装目录和 npm 缓存写权限"],
  ["EPERM", "请检查安装目录权限及文件占用"],
  ["ENOSPC", "请检查安装盘和临时目录的剩余空间"],
  ["E401", "请检查该用户的 npm 源授权"],
  ["E403", "请检查该用户的 npm 源权限"],
  ["EINTEGRITY", "依赖包完整性校验失败，请核对 npm 源"],
]);

// Do not forward npm's raw stderr: lifecycle scripts and registry URLs can include secrets.
function diagnostic(error) {
  if (error.killed) return { code: "TIMEOUT" };
  const stderr = String(error.stderr ?? "");
  const code =
    stderr.match(/^npm (?:error|ERR!) code ([A-Z][A-Z0-9_]{1,31})\s*$/m)?.[1] ??
    (typeof error.code === "string" && hints.has(error.code) ? error.code : "UNKNOWN");
  const dependency = stderr.match(
    /^npm (?:error|ERR!) notarget No matching version found for ((?:@[\w.-]+\/)?[\w.-]+@\d+\.\d+\.\d+(?:-[\w.-]+)?)\.\s*$/m,
  )?.[1];
  return { code, dependency };
}
export async function installGlobal({ user, npm, prefix, dir, files, env }, execute = run) {
  const args = ["install", "-g", "--prefix", prefix, "--no-fund", "--no-audit"];
  const deadline = Date.now() + 900000;
  for (const online of [false, true]) {
    const cache = online ? ["--prefer-offline=false", "--prefer-online"] : ["--prefer-offline"];
    try {
      await execute(npm, [...args, ...cache, ...files], {
        env,
        cwd: dir,
        timeout: Math.max(1, deadline - Date.now()),
        maxBuffer: 8 * 1024 * 1024,
      });
      return;
    } catch (error) {
      const { code, dependency } = diagnostic(error);
      // A freshly published dependency may be absent from the installing user's cached packument.
      if (!online && code === "ETARGET" && Date.now() < deadline) continue;
      const packageName = code === "ETARGET" && dependency ? ` · ${dependency.slice(0, 112)}` : "";
      const hint =
        hints.get(code) ??
        (code === "TIMEOUT" ? "安装超时，请检查网络和 npm 源" : "请检查该用户的 npm 调试日志");
      throw new InputError(`${user} npm 全局安装失败（${code}${packageName}），${hint}，未重启`);
    }
  }
}
