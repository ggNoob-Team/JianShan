import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { readFileSync, createReadStream } from "node:fs";
import { pathToFileURL } from "node:url";
import { localServer } from "./transport.mjs";
import { agentRequest } from "./requests.mjs";
import { github, ReleaseVersionError } from "./github.mjs";
import { SigningFieldError, signingUploads } from "./harmony-signing.mjs";
import { hostHarmonyOptions } from "./harmony-account.mjs";
import { store } from "./store.mjs";
import { origin, InputError, manual, targets } from "./plan.mjs";

const username = "release-admin";
const cookie = "__Host-qdl-release";
const lifetime = 8 * 3600;
const derive = promisify(scrypt);
async function encode(password, salt = randomBytes(16).toString("hex")) {
  const hash = await derive(password, salt, 64, { N: 32768, maxmem: 64 * 1024 * 1024 });
  return `${salt}:${hash.toString("hex")}`;
}
export async function initialize(db, password) {
  if (db.get("password")) throw new Error("账户已经初始化");
  db.put("password", await encode(password));
}
async function readJson(req, limit = 8192) {
  if (
    req.headers.origin !== origin ||
    req.headers["content-type"] !== "application/json" ||
    req.headers["x-qdl"] !== "1"
  )
    throw new InputError("请从 HTTPS 管理页提交");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new InputError("请求过大");
    chunks.push(chunk);
  }
  try {
    const input = JSON.parse(Buffer.concat(chunks));
    if (input && typeof input === "object" && !Array.isArray(input)) return input;
  } catch {
    throw new InputError("请求格式错误");
  }
  throw new InputError("请求内容无效");
}
export function application(db, gh) {
  const sessions = new Map();
  const uploads = signingUploads();
  const attempts = new Map();
  const assets = new Map(
    [
      "login.html",
      "dashboard.html",
      "style.css",
      "client.js",
      "agc.png",
      "harmony.html",
      "harmony.js",
    ].map((file) => [file, readFileSync(new URL(file, import.meta.url))]),
  );
  let sync = null;
  let syncError = "";
  function refresh() {
    if (sync) return sync;
    sync = gh
      .snapshot()
      .then((data) => {
        const previous = JSON.parse(db.get("snapshot") ?? "null");
        // Keep completed run evidence after GitHub expires an older run.
        const runs = new Map(data.runs?.map((r) => [r.id, r]));
        for (const r of previous?.runs ?? []) {
          if (
            !runs.has(r.id) &&
            ["success", "failure", "cancelled", "timed_out", "skipped"].includes(r.status)
          )
            runs.set(r.id, r);
        }
        data.runs = [...runs.values()];
        db.put("snapshot", JSON.stringify(data));
        syncError = "";
        return true;
      })
      .catch(() => {
        syncError = "GitHub 同步失败，保留上一次快照。请稍后刷新。";
      })
      .finally(() => {
        sync = null;
      });
    return sync;
  }
  async function login({ req, res, send, input, now }) {
    const ip = req.headers["x-real-ip"] || req.socket.remoteAddress;
    const entry = attempts.get(ip) ?? { count: 0, until: now + 600000 };
    if (entry.count >= 8) return send(429, { error: "尝试次数过多，请 10 分钟后重试" });
    entry.count++;
    attempts.set(ip, entry);
    const current = db.get("password");
    const encoded = await encode(String(input.password), current.split(":")[0]);
    if (
      !timingSafeEqual(Buffer.from(encoded), Buffer.from(current)) ||
      input.username !== username ||
      current !== db.get("password")
    )
      return send(401, { error: "账号或密码不正确" });
    attempts.delete(ip);
    const key = randomBytes(32).toString("hex");
    sessions.set(key, now + lifetime * 1000);
    res.setHeader(
      "Set-Cookie",
      `${cookie}=${key}; Path=/; Max-Age=${lifetime}; HttpOnly; Secure; SameSite=Strict`,
    );
    return send(200, { ok: true });
  }
  async function logout({ path, input, id, res, send }) {
    if (path === "/password") {
      const current = db.get("password");
      if (
        typeof input.next !== "string" ||
        input.next.length < 16 ||
        input.next.length > 128 ||
        input.next === input.password ||
        (await encode(String(input.password), current.split(":")[0])) !== current
      )
        throw new InputError("原密码错误或新密码不符合要求（16–128 位，不得重复）");
      db.put("password", await encode(input.next));
      sessions.clear();
      uploads.clear();
    }
    sessions.delete(id);
    uploads.drop(id);
    res.setHeader("Set-Cookie", `${cookie}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`);
    return send(200, { ok: true });
  }
  async function manage(path, input, send) {
    if (path === "/record") return send(201, { id: db.record(input) });
    if (path === "/preflight") return send(200, await db.inspect(input));
    if (path === "/instances") return send(200, await db.users());
    if (path === "/dismiss") {
      db.dismiss(input.id);
      return send(200, { ok: true });
    }
    if (["/apk/review", "/apk/finish", "/notes/recheck"].includes(path)) {
      if (!Number.isSafeInteger(input.id)) throw new InputError("无效的发布记录");
      if (path === "/notes/recheck") return send(200, await db.recheckNotes(input.id));
      if (path === "/apk/review") return send(200, await db.reviewApk(input.id));
      db.finishApk(input);
      return send(202, { ok: true });
    }
    if (path === "/decide") {
      db.decide(input);
      void db.tick();
      return send(200, { ok: true });
    }
    return send(404, { error: "无此操作" });
  }
  async function route({ post, path, now, input, send }) {
    if (!post && path === "/agc.png") return send(200, assets.get("agc.png"), "image/png");
    if (!post && path === "/state") {
      if (!db.get("snapshot")) await refresh();
      const remote = JSON.parse(db.get("snapshot") ?? "null");
      if (remote && now - remote.at > 60000 && !syncError) void refresh();
      return send(200, {
        remote,
        syncError,
        history: db.history(),
        drafts: db.drafts(),
        manual,
        targets,
      });
    }
    if (!post && /^\/events\/\d+$/.test(path))
      return send(200, db.events(Number(path.split("/").pop())));
    if (!post && /^\/changes\/[a-f0-9]{40}$/.test(path))
      return send(200, await gh.changes(path.split("/").pop()));
    if (post && path === "/refresh") {
      await refresh();
      return send(200, { ok: !syncError });
    }
    if (post && path === "/publish") {
      const batch = await db.enqueue(input);
      void db.tick();
      return send(202, { batch });
    }
    if (post) return manage(path, input, send);
    return send(404, { error: "无此操作" });
  }
  function session(req, now) {
    for (const [key, until] of sessions)
      if (until <= now) {
        sessions.delete(key);
        uploads.drop(key);
      }
    for (const [ip, entry] of attempts) if (entry.until <= now) attempts.delete(ip);
    const id = req.headers.cookie
      ?.split("; ")
      .find((part) => part.startsWith(`${cookie}=`))
      ?.slice(cookie.length + 1);
    return id;
  }
  function publicPage(path, logged) {
    if (!logged) return "login.html";
    return path === "/harmony" ? "harmony.html" : "dashboard.html";
  }
  function downloadHap(path, res, send) {
    const file = db.hap(Number(path.split("/").pop()));
    if (!file) return send(404, { error: "未找到 HAP，后台仅保留最近 3 份。" });
    const stream = createReadStream(file.path);
    stream.on("error", () => res.destroy());
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${file.name}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.once("close", () => stream.destroy());
    stream.pipe(res);
  }
  async function saveSigning({ path, input, id, send }) {
    const followUp = path === "/harmony/signing/complete";
    const material = followUp ? uploads.resume(id, input) : input;
    if (!material)
      return send(410, { error: "文件暂存已失效。请再次点击自动验证，重新上传已选文件。" });
    const logged = () => sessions.get(id) > Date.now();
    try {
      const saved = await db.signing.save(material, logged);
      uploads.clear();
      return send(200, saved);
    } catch (error) {
      if (!(error instanceof SigningFieldError)) throw error;
      if (!logged()) return send(401, { error: "请重新登录" });
      const uploadId = followUp ? input.uploadId : uploads.keep(id, material);
      return send(400, { error: error.message, field: error.field, uploadId });
    }
  }
  async function harmony({ path, post, input, id, send, res }) {
    if (!post && /^\/harmony\/hap\/\d{1,12}$/.test(path)) return downloadHap(path, res, send);
    if (!post && path === "/harmony/signing") return send(200, db.signing.status());
    if (post && ["/harmony/signing/save", "/harmony/signing/complete"].includes(path))
      return saveSigning({ path, input, id, send });
    if (post && path === "/harmony/signing/remove") {
      const result = db.signing.remove(input);
      uploads.clear();
      return send(200, result);
    }

    if (!post && path === "/harmony.js")
      return send(200, assets.get("harmony.js"), "text/javascript; charset=utf-8");
    if (!post && path === "/harmony/status") return send(200, db.harmony.status());
    if (post && path === "/harmony/check") return send(200, await db.harmony.check(input));
    if (post && path === "/harmony/save")
      return send(200, await db.harmony.save(input, () => sessions.get(id) > Date.now()));
    if (post && path === "/harmony/remove") return send(200, db.harmony.remove(input));
    return send(404, { error: "无此操作" });
  }
  async function authenticated(ctx) {
    const { post, path, input, id, res, send } = ctx;
    if (!(sessions.get(id) > Date.now())) return send(401, { error: "请重新登录" });
    if (post && ["/logout", "/password"].includes(path))
      return logout({ path, input, id, res, send });
    if (path === "/harmony.js" || path.startsWith("/harmony/")) return harmony(ctx);
    return route(ctx);
  }
  const server = createServer(async (req, res) => {
    function send(status, value, type = "application/json; charset=utf-8") {
      const requestId = req.headers["x-qdl-request-id"];
      if (
        typeof requestId === "string" &&
        /^[a-f0-9-]{36}$/.test(requestId) &&
        ["/harmony/signing/save", "/harmony/signing/complete"].includes(req.url)
      ) {
        // Correlate gateway problems without logging the token, signing files or credentials.
        console.info("harmony-signing", requestId, req.url, status, value?.field ?? "-");
      }
      res.writeHead(status, {
        "Content-Type": type,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy":
          "default-src 'none'; connect-src 'self'; style-src 'self'; script-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      });
      res.end(Buffer.isBuffer(value) ? value : JSON.stringify(value));
    }
    try {
      const path = req.url;
      const now = Date.now();
      const id = session(req, now);
      const logged = sessions.has(id);
      const post = req.method === "POST";
      if (!post && req.method !== "GET") return send(405, { error: "不支持的请求" });
      const large = logged && path === "/harmony/signing/save";
      const input = post ? await readJson(req, large ? 544 * 1024 : 8192) : null;
      if (!post && ["/", "/harmony"].includes(path))
        return send(200, assets.get(publicPage(path, logged)), "text/html; charset=utf-8");
      if (!post && path === "/style.css")
        return send(200, assets.get("style.css"), "text/css; charset=utf-8");
      if (!post && path === "/client.js")
        return send(200, assets.get("client.js"), "text/javascript; charset=utf-8");
      if (post && path === "/login") return await login({ req, res, send, input, now });
      if (!post && path === "/downloads") return send(200, db.downloads());
      return await authenticated({ post, path, now, input, send, res, id });
    } catch (error) {
      if (error instanceof ReleaseVersionError)
        return send(409, {
          error: error.message,
          suggestedTag: error.suggestedTag,
          eligible: error.eligible,
        });
      if (error instanceof InputError) return send(400, { error: error.message });
      return send(502, { error: "服务不可用，请核对日志或 GitHub 状态后重试" });
    }
  });
  return { server, refresh };
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const setup = process.argv[2] === "init";
  const client = github(
    setup
      ? ""
      : execFileSync("gh", ["auth", "token", "--hostname", "github.com"], {
          encoding: "utf8",
        }).trim(),
  );
  const db = store(
    `${process.env.STATE_DIRECTORY}/releases.sqlite`,
    client,
    undefined,
    setup ? {} : hostHarmonyOptions(),
  );
  if (setup) {
    const password = readFileSync(0, "utf8").trim();
    if (password.length < 20) throw new Error("初始密码过短");
    await initialize(db, password);
    db.close();
  } else {
    if (!db.get("password")) throw new Error("请先初始化账户");
    const { server, refresh } = application(db, client);
    if (process.env.LISTEN_FDS === "1")
      localServer((op, input) => agentRequest(db, op, input)).listen({ fd: 3 });
    server.listen(18746, "127.0.0.1");
    void refresh();
    void db.tick();
    setInterval(() => void db.tick(), 5000);
  }
}
