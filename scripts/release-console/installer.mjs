import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { readFile, rm, mkdtemp, access } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { setTimeout as wait } from "node:timers/promises";
import { localServer } from "./transport.mjs";
import { InputError, versionCode } from "./plan.mjs";
import { command } from "./git.mjs";
const user = userInfo().username;
const config = JSON.parse(await readFile("/etc/qdl-release/users.json", "utf8"))[user];
const prefix = join(homedir(), config.prefix),
  home = join(homedir(), config.home);
const bin = join(homedir(), config.node, "bin");
const cli = join(prefix, "bin/paseo");
const packages = ["-highlight", "-relay", "-protocol", "-client", "-plugin", "-server", ""];
const env = {
  ...process.env,
  PATH: `${bin}:/usr/bin:/bin`,
  PASEO_HOME: home,
  XDG_RUNTIME_DIR: `/run/user/${process.getuid()}`,
};
async function daemon(action) {
  return JSON.parse(
    await command(
      homedir(),
      cli,
      ["daemon", action, "--home", home, "--json"],
      `${user} Daemon ${action}`,
      { env, timeout: 120000 },
    ),
  );
}
async function inspect() {
  await access(join(bin, "npm"));
  await access(cli);
  const status = await daemon("status");
  if (
    status.home !== home ||
    status.desktopManaged ||
    status.connectedDaemon !== "reachable" ||
    !status.workerPid
  )
    throw new InputError(`${user} Daemon 未连接或实例不匹配，请先检查目标`);
  return {
    user,
    port: Number(status.listen.split(":").pop()),
    version: status.daemonVersion,
    pid: status.workerPid,
    primary: config.primary === true || status.listen.endsWith(":6767"),
  };
}
let busy = false;
localServer(async (op, req) => {
  if (op === "inspect") return inspect();
  const [action, tag, pid, approval] = op.split("/");
  versionCode(tag);
  if (action !== "install" || busy) throw new InputError("安装操作无效或正在运行");
  busy = true;
  const dir = await mkdtemp(join(tmpdir(), "qdl-install-"));
  try {
    const before = await inspect();
    if (String(before.pid) !== pid || (before.primary && approval !== "confirmed"))
      throw new InputError(`${user} 未确认主服务重启或进程已变化`);
    const version = tag.slice(1),
      zip = join(dir, "npm.zip");
    await pipeline(req, createWriteStream(zip, { flags: "wx" }));
    const names = packages.map((s) => `ggnoob-team-paseo${s}-${version}.tgz`);
    const contents = (await command(dir, "unzip", ["-Z1", zip], "检查 npm 归档")).split("\n");
    if (contents.length !== 7 || names.some((n) => !contents.includes(n)))
      throw new InputError("构建归档不匹配 7 个版本包");
    await command(dir, "unzip", ["-q", zip, ...names], "解压已校验安装包");
    await command(
      dir,
      join(bin, "npm"),
      [
        "install",
        "-g",
        "--prefix",
        prefix,
        "--no-fund",
        "--no-audit",
        "--prefer-offline",
        ...names.map((n) => join(dir, n)),
      ],
      `${user} npm 全局安装`,
      { env, timeout: 900000 },
    );
    for (const suffix of packages) {
      const pkg = JSON.parse(
        await readFile(
          join(prefix, "lib/node_modules/@ggnoob-team", `paseo${suffix}`, "package.json"),
          "utf8",
        ),
      );
      if (pkg.version !== version) throw new InputError("全局安装版本不符，未重启");
    }
    const fresh = await inspect();
    if (fresh.pid !== before.pid || fresh.port !== before.port)
      throw new InputError("安装后实例已更换，未重启");
    // Worker-only restart retains a supervisor that can still point at a development checkout.
    await daemon("stop");
    await daemon("start");
    for (let attempt = 0; attempt < 10; attempt++) {
      const live = await inspect().catch(() => null);
      if (live && live.version === version && live.pid !== before.pid && live.port === before.port)
        return live;
      await wait(1500);
    }
    throw new InputError(`${user} 服务已执行重启，但版本、端口或健康检查未通过，请人工检查`);
  } finally {
    busy = false;
    await rm(dir, { recursive: true, force: true });
  }
}).listen({ fd: 3 });
