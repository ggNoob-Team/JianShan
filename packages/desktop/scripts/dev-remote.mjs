// Serve a remote renderer without starting Electron or a daemon on the build host.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, watch, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertRemotePortsAvailable,
  createNginxEnv,
  createRemoteNginxConfig,
  resolveRemoteDevConfig,
} from "./dev-remote-config.mjs";
import { waitForMetro } from "./dev-runner-readiness.mjs";
import { registerDevRunnerShutdownSignals } from "./dev-runner-config.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const harmony = process.argv.includes("--harmony");
const config = resolveRemoteDevConfig(process.env, { harmony });
await assertRemotePortsAvailable(config);
const { ip, bind, port, metroPort } = config;

// Outside the checkout: neither Metro nor a git add should see these credentials.
process.umask(0o077);
const profileRoot = harmony ? "qiandaolake-harmony-dev" : "qiandaolake-dev";
const dir = path.join(homedir(), ".config", profileRoot, `${ip}-${port}`);
mkdirSync(dir, { recursive: true, mode: 0o700 });
chmodSync(dir, 0o700);
const pairing = path.join(dir, harmony ? "harmony-pairing.json" : "dev-pairing.json");
const qr = path.join(dir, "harmony-pairing.png");
const cert = path.join(dir, "server.crt");
const key = path.join(dir, "server.key");
const stored = existsSync(pairing) ? readFileSync(pairing, "utf8") : null;
if (stored === null) {
  execFileSync("openssl", [
    "req",
    "-x509",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:prime256v1",
    "-nodes",
    "-days",
    "365",
    "-keyout",
    key,
    "-out",
    cert,
    "-subj",
    `/CN=${ip}`,
    "-addext",
    `subjectAltName=IP:${ip}`,
  ]);
}

function readAccessToken(text) {
  try {
    const token = JSON.parse(text)?.accessToken;
    if (typeof token === "string" && /^[0-9a-f]{64}$/.test(token)) return token;
  } catch {
    // JSON syntax errors can include part of the secret in their message.
  }
  throw new Error("Invalid Dev pairing file");
}

const accessToken = stored === null ? randomBytes(32).toString("hex") : readAccessToken(stored);
if (harmony) {
  const certificate = new X509Certificate(readFileSync(cert));
  const spki = certificate.publicKey.export({ type: "spki", format: "der" });
  const json = JSON.stringify({
    kind: "qdl-harmony-dev-v1",
    ip,
    port,
    accessToken,
    ca: certificate.raw.toString("base64"),
    pin: createHash("sha256").update(spki).digest("base64"),
  });
  // Never issue a QR for stale credentials or a different TLS identity.
  if (stored !== null && stored !== json) throw new Error("Invalid Harmony Dev pairing file");
  if (stored === null) writeFileSync(pairing, json, { flag: "wx", mode: 0o600 });
  const { default: QRCode } = await import("qrcode");
  writeFileSync(qr, await QRCode.toBuffer(json, { scale: 8 }), { mode: 0o600 });
  for (const file of [cert, key, pairing, qr]) chmodSync(file, 0o600);
} else if (stored === null) {
  const certificateSha256 = new X509Certificate(readFileSync(cert)).fingerprint256
    .replaceAll(":", "")
    .toLowerCase();
  writeFileSync(pairing, JSON.stringify({ ip, port, certificateSha256, accessToken }), {
    flag: "wx",
  });
}

const nginxConfig = path.join(dir, "nginx.conf");
writeFileSync(nginxConfig, createRemoteNginxConfig({ ...config, harmony, accessToken }), {
  mode: 0o600,
});
if (harmony) chmodSync(nginxConfig, 0o600);

const children = new Set();
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.pid) child.kill("SIGTERM");
  }
  setTimeout(() => {
    for (const child of children) {
      if (child.pid) child.kill("SIGKILL");
    }
  }, 2500).unref();
}

function launch(name, command, args, options) {
  const child = spawn(command, args, { stdio: "inherit", ...options });
  children.add(child);
  child.once("error", (error) => {
    console.error(`[${name}] ${error.message}`);
    process.exitCode = 1;
    stop();
  });
  child.once("close", (code, signal) => {
    children.delete(child);
    if (!stopping) {
      console.error(`[${name}] exited with ${signal ?? code}`);
      process.exitCode = code || 1;
      stop();
    }
    // waitForMetro's retry timers otherwise outlive a failed or stopped Expo.
    if (children.size === 0) process.exit();
  });
  return child;
}
function expoWatchArgs() {
  if (process.platform !== "linux") return [];
  try {
    watch(root).close();
    return [];
  } catch (error) {
    if (error.code !== "EMFILE" && error.code !== "ENOSPC") throw error;
    console.warn(
      "[Expo] inotify limit reached. Polling packages/app/{src,assets,public,index.ts} only. Restart for dependency changes.",
    );
    return ["--require", fileURLToPath(new URL("./dev-remote-poll.cjs", import.meta.url))];
  }
}
registerDevRunnerShutdownSignals({ signalSource: process, stop });
launch(
  "Expo",
  process.execPath,
  [
    ...expoWatchArgs(),
    path.join(root, "node_modules/expo/bin/cli"),
    "start",
    ...(harmony ? ["--web"] : []),
    "--localhost",
    "--port",
    String(metroPort),
    "--max-workers",
    "2",
  ],
  {
    cwd: path.join(root, "packages/app"),
    env: {
      ...process.env,
      APP_VARIANT: "development",
      BROWSER: "none",
      PASEO_WEB_PLATFORM: harmony ? "web" : "electron",
      EXPO_PUBLIC_PASEO_DEV_BUILD_LABEL:
        execFileSync("git", ["branch", "--show-current"], { cwd: root, encoding: "utf8" }).trim() ||
        "Dev",
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --dns-result-order=ipv4first`,
    },
  },
);
try {
  await waitForMetro(`http://127.0.0.1:${metroPort}`);
  if (!stopping) {
    const nginx = launch("nginx", "nginx", ["-p", dir + "/", "-c", "nginx.conf", "-e", "stderr"], {
      cwd: dir,
      env: createNginxEnv(process.env),
    });
    nginx.once("spawn", () => {
      const instructions = harmony
        ? `Pair privately on HarmonyOS: ${pairing}\nPrivate QR: ${qr}`
        : `Import privately on Mac: ${pairing}`;
      console.log(`Dev HTTPS + WSS: ${bind}:${port} → Metro ${metroPort}\n${instructions}`);
    });
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
  stop();
}
