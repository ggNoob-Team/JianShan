import { describe, expect, onTestFinished, test } from "vitest";
import { spawnSync } from "node:child_process";
import { createHash, createPublicKey } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import QRCode from "qrcode";
import {
  assertRemotePortsAvailable,
  createNginxEnv,
  createRemoteNginxConfig,
  resolveRemoteDevConfig,
} from "./dev-remote-config.mjs";
import {
  createElectronSpawnOptions,
  registerDevRunnerShutdownSignals,
  resolveChildKillTarget,
} from "./dev-runner-config.mjs";

async function listenOnLoopback(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

async function remoteDevFixture() {
  const home = mkdtempSync(path.join(tmpdir(), "dev-remote-"));
  const metro = createServer();
  const proxy = createServer();
  onTestFinished(() => {
    if (metro.listening) metro.close();
    if (proxy.listening) proxy.close();
    rmSync(home, { recursive: true, force: true });
  });
  const metroPort = await listenOnLoopback(metro);
  const port = await listenOnLoopback(proxy);
  metro.close();
  proxy.close();
  const ip = "192.0.2.1";
  const macDir = path.join(home, ".config", "qiandaolake-dev", `${ip}-${port}`);
  mkdirSync(macDir, { recursive: true });
  const macToken = "a".repeat(64);
  writeFileSync(path.join(macDir, "dev-pairing.json"), JSON.stringify({ accessToken: macToken }));

  // Only the child Node process should exit before loading the real Expo CLI.
  const stub =
    "console.log(process.env.PASEO_WEB_PLATFORM,...process.argv.slice(2));process.exit(17)";
  const script = `
    process.env.NODE_OPTIONS = "--import=data:text/javascript,${encodeURIComponent(stub)}";
    await import("./dev-remote.mjs");
  `;
  const harmonyDir = path.join(home, ".config", "qiandaolake-harmony-dev", `${ip}-${port}`);
  function run(...flags) {
    const args = ["--input-type=module", "-e", script, "dev-remote.mjs", ...flags];
    return spawnSync(process.execPath, args, {
      cwd: new URL(".", import.meta.url),
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        PASEO_WEB_PLATFORM: "electron",
        QDL_DEV_IP: ip,
        QDL_DEV_BIND: "127.0.0.1",
        QDL_DEV_PORT: String(port),
        EXPO_PORT: String(metroPort),
      },
      encoding: "utf8",
      timeout: 4000,
      killSignal: "SIGKILL",
    });
  }
  return { run, ip, port, metroPort, macDir, macToken, harmonyDir };
}

describe("remote desktop dev", () => {
  test("advertising a different IP does not opt into a public listener", () => {
    expect(resolveRemoteDevConfig({})).toEqual({
      ip: "127.0.0.1",
      bind: "127.0.0.1",
      port: 18443,
      metroPort: 18082,
    });
    expect(resolveRemoteDevConfig({ QDL_DEV_IP: "192.0.2.1" }).bind).toBe("127.0.0.1");
  });

  test("Harmony has independent ports and the same explicit bind and override rules", () => {
    const harmony = { harmony: true };
    const env = { QDL_DEV_IP: "192.0.2.1" };
    expect(resolveRemoteDevConfig(env, harmony)).toEqual({
      ip: "192.0.2.1",
      bind: "127.0.0.1",
      port: 18444,
      metroPort: 18083,
    });
    const overrides = {
      ...env,
      QDL_DEV_BIND: "10.0.0.5",
      QDL_DEV_PORT: "19444",
      EXPO_PORT: "19083",
    };
    expect(resolveRemoteDevConfig(overrides, harmony)).toEqual({
      ip: "192.0.2.1",
      bind: "10.0.0.5",
      port: 19444,
      metroPort: 19083,
    });
    expect(() => resolveRemoteDevConfig({ EXPO_PORT: "18444" }, harmony)).toThrow(/distinct/);
  });

  test.each([
    ["EXPO_PORT", "metroPort"],
    ["QDL_DEV_PORT", "port"],
  ])("rejects an existing listener on %s without probing it", async (name, key) => {
    const server = createServer((_request, response) => response.end("packager-status:running"));
    let connections = 0;
    server.on("connection", () => connections++);
    const port = await listenOnLoopback(server);
    try {
      const config = { bind: "127.0.0.1", port: 0, metroPort: 0, [key]: port };
      await expect(assertRemotePortsAvailable(config)).rejects.toThrow(`${name} 127.0.0.1:${port}`);
      expect(connections).toBe(0);
      expect(server.listening).toBe(true);
    } finally {
      server.close();
    }
  });

  test("keeps Mac pairing and exits on Expo failure without waiting for Metro or logging the token", async () => {
    const { run, metroPort, macDir, macToken } = await remoteDevFixture();
    const result = run();
    expect(result.status).toBe(17);
    expect(result.stderr).toContain("[Expo] exited with 17");
    expect(result.stdout + result.stderr).not.toContain(macToken);
    expect(result.stdout).not.toContain("Dev HTTPS");
    expect(result.stdout).toContain(`electron start --localhost --port ${metroPort}`);
    expect(readFileSync(path.join(macDir, "nginx.conf"), "utf8")).toContain(macToken);
  });

  test("Harmony forces ordinary web and pairs privately even at the same IP and port as Mac", async () => {
    const { run, ip, port, metroPort, macToken, harmonyDir: dir } = await remoteDevFixture();
    const result = run("--harmony");
    expect(result.status).toBe(17);
    expect(result.stdout).toContain(`web start --web --localhost --port ${metroPort}`);
    const pairing = path.join(dir, "harmony-pairing.json");
    const qr = path.join(dir, "harmony-pairing.png");
    const json = readFileSync(pairing, "utf8");
    const { accessToken, ...profile } = JSON.parse(json);
    expect(/^[a-f0-9]{64}$/.test(accessToken)).toBe(true);
    expect(accessToken === macToken).toBe(false);
    expect((result.stdout + result.stderr).includes(accessToken)).toBe(false);
    const pem = readFileSync(path.join(dir, "server.crt"), "utf8");
    const spki = createPublicKey(pem).export({ type: "spki", format: "der" });
    expect(profile).toEqual({
      kind: "qdl-harmony-dev-v1",
      ip,
      port,
      ca: pem.replace(/-----[^-]+-----|\s/g, ""),
      pin: createHash("sha256").update(spki).digest("base64"),
    });
    const png = await QRCode.toBuffer(json, { scale: 8 });
    expect(readFileSync(qr).equals(png)).toBe(true);
    const nginx = readFileSync(path.join(dir, "nginx.conf"), "utf8");
    expect(nginx.includes(`if ($http_x_qdl_dev != '${accessToken}') { return 403; }`)).toBe(true);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    for (const name of [
      "server.key",
      "server.crt",
      "nginx.conf",
      "harmony-pairing.json",
      "harmony-pairing.png",
    ]) {
      expect(statSync(path.join(dir, name)).mode & 0o777).toBe(0o600);
    }
    rmSync(qr);
    expect(run("--harmony").status).toBe(17);
    expect(readFileSync(pairing, "utf8") === json).toBe(true);
    expect(readFileSync(qr).equals(png)).toBe(true);
  });

  test("only Harmony requests root HTML and blocks redirects, preserving raw asset and hot URLs", () => {
    const options = { ...resolveRemoteDevConfig({}), accessToken: "a".repeat(64) };
    const mac = createRemoteNginxConfig({ ...options, harmony: false });
    expect(mac).not.toContain("proxy_set_header Accept");
    expect(mac).not.toContain("proxy_intercept_errors");
    const nginx = createRemoteNginxConfig({ ...options, harmony: true });
    expect(nginx).toContain("proxy_set_header X-Qdl-Dev '';");
    expect(nginx).toContain("map $uri $dev_accept { default $http_accept; / text/html; }");
    expect(nginx).toContain("proxy_set_header Accept $dev_accept;");
    expect(nginx).toContain("/hot $http_upgrade;");
    expect(nginx).toContain(`proxy_pass http://127.0.0.1:${options.metroPort};`);
    expect(nginx).toContain("proxy_intercept_errors on;");
    expect(nginx).toContain("error_page 301 302 303 307 308 = @reject_redirect;");
  });

  test("only overrides the standalone nginx Lua search path when unset", () => {
    const env = { PATH: "/usr/bin" };
    expect(createNginxEnv(env)).toEqual({ ...env, LUA_PATH: "/www/server/nginx/lib/lua/?.lua;;" });
    expect(env).toEqual({ PATH: "/usr/bin" });
    expect(createNginxEnv({ LUA_PATH: "/custom/?.lua;;" }).LUA_PATH).toBe("/custom/?.lua;;");
  });
});

describe("desktop dev process ownership", () => {
  test("makes the signal-handling runner the workspace terminal process", () => {
    const paseoConfig = JSON.parse(
      readFileSync(new URL("../../../paseo.json", import.meta.url), "utf8"),
    );
    const devScript = readFileSync(new URL("./dev.sh", import.meta.url), "utf8");

    expect(paseoConfig.scripts.desktop.command).toContain("exec ./packages/desktop/scripts/dev.sh");
    expect(devScript).toContain('npm --prefix "$DESKTOP_DIR" run build:main');
    expect(devScript).toContain('exec node "$SCRIPT_DIR/dev-runner.mjs"');
  });

  test("keeps Electron in the runner process group", () => {
    const options = createElectronSpawnOptions({
      env: { PATH: "/usr/bin" },
      colorEnv: { FORCE_COLOR: "1" },
      expoDevUrl: "http://localhost:8082",
    });

    expect(options).toMatchObject({
      detached: false,
      env: {
        PATH: "/usr/bin",
        FORCE_COLOR: "1",
        EXPO_DEV_URL: "http://localhost:8082",
      },
    });
  });

  test("targets the whole process group for detached child trees", () => {
    expect(resolveChildKillTarget(42, true)).toBe(-42);
    expect(resolveChildKillTarget(42, false)).toBe(42);
  });

  test("stops children when the owning terminal hangs up", () => {
    const listeners = new Map();
    const receivedSignals = [];

    registerDevRunnerShutdownSignals({
      signalSource: {
        on(signal, listener) {
          listeners.set(signal, listener);
        },
      },
      stop(signal) {
        receivedSignals.push(signal);
      },
    });

    expect(Array.from(listeners.keys())).toEqual(["SIGHUP", "SIGINT", "SIGTERM"]);
    listeners.get("SIGHUP")();
    expect(receivedSignals).toEqual(["SIGTERM"]);
  });
});
