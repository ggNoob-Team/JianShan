// Read-only static-asset and Fast Refresh (/hot) projection of one Metro graph.
// No public request, header, URL parameter, or WebSocket frame is forwarded to Metro.
import { spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { once } from "node:events";
import { readFileSync, watch } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import { createServer as createNetServer } from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { WebSocket, WebSocketServer } from "ws";
import { registerDevRunnerShutdownSignals } from "./dev-runner-config.mjs";
import { waitForMetro } from "./dev-runner-readiness.mjs";

export const DEV_ASSETS_ENDPOINT = Object.freeze(
  JSON.parse(readFileSync(new URL("../src/features/dev-assets.json", import.meta.url), "utf8")),
);

const authority = `${DEV_ASSETS_ENDPOINT.ip}:${DEV_ASSETS_ENDPOINT.port}`;
const origin = `https://${authority}`;
const root = fileURLToPath(new URL("../../../", import.meta.url));
const metroPort = Number(process.env.QDL_METRO_PORT ?? "18084");
const metro = `http://127.0.0.1:${metroPort}`;
const compress = promisify(gzip);
const staticFiles = [
  "/apple-touch-icon.png",
  "/manifest.json",
  "/pwa-icon-192.png",
  "/pwa-icon-512.png",
];

export function liveExpoEnv(env, label = "Dev-Live") {
  const clean = Object.fromEntries(
    Object.entries(env).filter(
      ([key]) =>
        !key.startsWith("PASEO_") &&
        !key.startsWith("EXPO_") &&
        !["CI", "NODE_ENV", "PORT"].includes(key),
    ),
  );
  return {
    ...clean,
    APP_VARIANT: "development",
    BROWSER: "none",
    NODE_ENV: "development",
    EXPO_OFFLINE: "1",
    EXPO_NO_TELEMETRY: "1",
    EXPO_NO_DOTENV: "1",
    PASEO_WEB_PLATFORM: "electron",
    PASEO_SHARED_DEV_ASSETS: "1",
    EXPO_PUBLIC_PASEO_DEV_BUILD_LABEL: label,
    EXPO_PUBLIC_PASEO_DEV_COMMIT: env.QDL_DEV_COMMIT ?? "",
    EXPO_UNSTABLE_HEADLESS: "1",
    NODE_OPTIONS: `${env.NODE_OPTIONS ?? ""} --dns-result-order=ipv4first`.trim(),
  };
}

function watchArgs() {
  if (process.platform !== "linux") return [];
  try {
    watch(root).close();
    return [];
  } catch (error) {
    if (error.code !== "EMFILE" && error.code !== "ENOSPC") throw error;
    console.warn("[dev-assets] inotify unavailable, polling app sources for Fast Refresh");
    return ["--require", fileURLToPath(new URL("./dev-remote-poll.cjs", import.meta.url))];
  }
}

export function liveMetroArgs(port) {
  return [
    ...watchArgs(),
    path.join(root, "node_modules/expo/bin/cli"),
    "start",
    "--localhost",
    "--port",
    String(port),
    "--max-workers",
    "2",
    ...(process.env.QDL_METRO_RESET_CACHE === "1" ? ["--clear"] : []),
  ];
}

function assertPortAvailable(name, host, port) {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", (error) => {
      reject(new Error(`${name} ${host}:${port} unavailable (${error.code ?? error.message})`));
    });
    probe.listen(port, host, () => {
      probe.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  });
}

export function rendererAssets(code) {
  const paths = new Set(staticFiles);
  for (const match of code.matchAll(
    /uri: "(\/assets\/[^"\s]+\.(?:png|jpg|gif|webp|ttf|woff2?))"/g,
  )) {
    paths.add(match[1]);
  }
  return paths;
}

export function resourceKind(req, bundle, assets) {
  if (req.headers.host !== authority || req.method !== "GET") return null;
  if (req.url === bundle) return "bundle";
  if (assets.has(req.url)) return "asset";
  if (
    req.url === "/" ||
    (req.headers["sec-fetch-dest"] === "document" &&
      /^\/(?:h|settings|open-project|new)(?:[/?]|$)/.test(req.url))
  ) {
    return "document";
  }
  return null;
}

async function readMetro(resource) {
  const response = await fetch(metro + resource, {
    headers: { Accept: resource === "/" ? "text/html" : "*/*" },
    redirect: "error",
    signal: AbortSignal.timeout(90_000),
  });
  if (response.status !== 200) {
    throw new Error(`Metro resource unavailable (${response.status})`);
  }
  return response;
}

function cleanCode(code) {
  return code.replaceAll(root, "/app/").replace(/^\/\/# sourceMappingURL=.*$/gm, "");
}

async function serve(tls, bind, signal) {
  // Resolve Expo's entrypoint once. Disable lazy imports so clients cannot
  // compile arbitrary entry points or request Metro's source files.
  const html = (await (await readMetro("/")).text()).replace("lazy=true", "lazy=false");
  const bundle = html.match(/<script src="(\/packages\/app\/index\.ts\.bundle\?[^" ]+)"/)?.[1];
  if (!bundle?.includes("lazy=false")) {
    throw new Error("Unexpected Expo entrypoint");
  }
  let assets = new Set();
  let cached;
  async function render() {
    const code = cleanCode(await (await readMetro(bundle)).text());
    if (!code.includes("scripts/shared-hmr.js") || code.includes("async-require/setupHMR.ts")) {
      throw new Error("Refusing a bundle that could forward console output");
    }
    assets = rendererAssets(code);
    return compress(code, { level: 4 });
  }
  cached = render();
  await cached;
  const clients = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const hot = new WebSocket(`ws://127.0.0.1:${metroPort}/hot`);
  const server = createHttpsServer(tls, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    try {
      switch (resourceKind(req, bundle, assets)) {
        case "document":
          res.setHeader(
            "Content-Security-Policy",
            "script-src 'self' 'unsafe-eval'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
          );
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
          break;
        case "bundle": {
          const value = await (cached ??= render());
          res
            .writeHead(200, {
              "Content-Type": "application/javascript",
              "Content-Encoding": "gzip",
              "Content-Length": value.length,
            })
            .end(value);
          break;
        }
        case "asset": {
          const asset = await readMetro(req.url);
          const data = Buffer.from(await asset.arrayBuffer());
          res
            .writeHead(200, {
              "Content-Type": asset.headers.get("content-type") ?? "application/octet-stream",
            })
            .end(data);
          break;
        }
        default:
          res.writeHead(404).end();
      }
    } catch {
      res.writeHead(503).end();
    }
  });
  server.maxConnections = 192;
  server.on("upgrade", (req, socket, head) => {
    if (
      req.url !== "/hot" ||
      req.headers.host !== authority ||
      req.headers.origin !== origin ||
      clients.clients.size >= 64
    ) {
      socket.destroy();
      return;
    }
    clients.handleUpgrade(req, socket, head, (client) => {
      client.on("error", () => client.terminate());
      client.send('{"type":"bundle-registered"}');
    });
  });
  const stop = () => {
    server.close();
    for (const client of clients.clients) client.terminate();
    hot.terminate();
  };
  signal.addEventListener("abort", stop, { once: true });
  hot.on("message", (data) => {
    const event = JSON.parse(data.toString());
    if (event.type === "update") {
      cached = undefined;
      for (const item of [...event.body.added, ...event.body.modified]) {
        item.module[1] = cleanCode(item.module[1]);
        delete item.sourceMappingURL;
        for (const key of rendererAssets(item.module[1])) assets.add(key);
      }
    } else if (!["update-start", "update-done"].includes(event.type)) {
      return;
    }
    const payload = JSON.stringify(event);
    for (const client of clients.clients) {
      if (client.bufferedAmount > 8_000_000) client.terminate();
      else if (client.readyState === WebSocket.OPEN) client.send(payload);
    }
  });
  try {
    await once(hot, "open");
    const closed = once(hot, "close");
    hot.send(JSON.stringify({ type: "register-entrypoints", entryPoints: [metro + bundle] }));
    server.listen(DEV_ASSETS_ENDPOINT.port, bind);
    await once(server, "listening");
    console.log(`[Dev] ${origin} · read-only renderer and /hot`);
    await closed;
    if (!signal.aborted) throw new Error("Metro disconnected");
  } finally {
    stop();
  }
}

async function main() {
  process.umask(0o077);
  const bind = process.env.QDL_ASSET_BIND ?? "127.0.0.1";
  const dir = path.join(homedir(), ".qiandaolake-previews/desktop-live");
  const cert = readFileSync(path.join(dir, "server.crt"));
  const certificate = new X509Certificate(cert);
  if (
    certificate.checkIP(DEV_ASSETS_ENDPOINT.ip) !== DEV_ASSETS_ENDPOINT.ip ||
    certificate.fingerprint256.replaceAll(":", "").toLowerCase() !==
      DEV_ASSETS_ENDPOINT.certificateSha256
  ) {
    throw new Error("Certificate does not match the hardcoded Dev endpoint");
  }
  const key = readFileSync(path.join(dir, "server.key"));
  await assertPortAvailable("Dev asset server", bind, DEV_ASSETS_ENDPOINT.port);
  await assertPortAvailable("Metro", "127.0.0.1", metroPort);
  const controller = new AbortController();
  const { signal } = controller;
  const child = spawn(process.execPath, liveMetroArgs(metroPort), {
    cwd: path.join(root, "packages/app"),
    stdio: ["ignore", "inherit", "inherit"],
    env: liveExpoEnv(
      { HOME: homedir(), PATH: process.env.PATH, QDL_DEV_COMMIT: process.env.QDL_DEV_COMMIT },
      process.env.QDL_DEV_LABEL,
    ),
  });
  registerDevRunnerShutdownSignals({ signalSource: process, stop: () => controller.abort() });
  child.once("exit", () => {
    if (!signal.aborted) process.exitCode = 1;
    controller.abort();
  });
  try {
    await waitForMetro(metro, 60_000, signal);
    if (!signal.aborted) await serve({ cert, key }, bind, signal);
  } finally {
    controller.abort();
    child.kill("SIGTERM");
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main();
}
