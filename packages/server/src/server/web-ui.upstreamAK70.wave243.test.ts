import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import express, { type RequestHandler } from "express";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { createTempDir } from "../test-utils/temp-dir.js";
import { createWebUiMiddleware } from "./web-ui.js";

interface ResponseResult {
  status: number;
  headers: Record<string, string | number | string[] | undefined>;
  body: string;
}

async function createDist(): Promise<string> {
  const root = await createTempDir("paseo-web-ui-wave243-");
  await mkdir(path.join(root, "assets"), { recursive: true });
  await writeFile(path.join(root, "index.html"), "<html><body>APP</body></html>");
  await writeFile(path.join(root, "assets", "main-abcdef0123456789.js"), "console.log('asset')");
  await writeFile(path.join(root, "assets", "main-abcdef0123456789.js.gz"), "gzipped");
  await writeFile(path.join(root, "assets", "plain.css"), "body{}");
  return root;
}

async function requestApp(
  app: ReturnType<typeof express>,
  method: string,
  url: string,
  headers: Record<string, string> = {},
): Promise<ResponseResult> {
  const request = new IncomingMessage(new Socket());
  request.method = method;
  request.url = url;
  request.headers = { host: "web-ui.memory", ...headers };
  request.push(null);
  const response = new ServerResponse(request);
  const chunks: Buffer[] = [];
  let ended = false;
  Object.defineProperty(response, "writeHead", {
    value: (statusCode: number) => {
      response.statusCode = statusCode;
      return response;
    },
  });
  Object.defineProperty(response, "write", {
    value: (chunk: unknown) => {
      if (typeof chunk === "string") chunks.push(Buffer.from(chunk));
      else if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
      return true;
    },
  });
  Object.defineProperty(response, "end", {
    value: (chunk?: unknown, _encoding?: unknown, callback?: () => void) => {
      if (typeof chunk === "string") chunks.push(Buffer.from(chunk));
      else if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
      if (!ended) {
        ended = true;
        response.emit("finish");
      }
      callback?.();
      return response;
    },
  });
  const finished = new Promise<void>((resolve) => response.once("finish", resolve));
  app(request, response);
  await finished;
  return {
    status: response.statusCode,
    headers: response.getHeaders() as Record<string, string | number | string[] | undefined>,
    body: Buffer.concat(chunks).toString("utf8"),
  };
}

function appFor(distDir: string | null, enabled = true): ReturnType<typeof express> {
  const app = express();
  app.set("trust proxy", true);
  const middleware: RequestHandler = createWebUiMiddleware({
    enabled,
    distDir,
    label: "Memory Host",
    logger: pino({ level: "silent" }),
  });
  app.use(middleware);
  return app;
}

describe("web UI middleware Wave243", () => {
  it("serves the SPA root and deep links with injected connection hints and no-store caching", async () => {
    const distDir = await createDist();
    const app = appFor(distDir);
    const root = await requestApp(app, "GET", "/", { host: "daemon.example.test:6767" });
    expect(root.status).toBe(200);
    expect(root.headers["cache-control"]).toContain("no-store");
    expect(root.body).toContain("APP");
    expect(root.body).toContain("Memory Host");

    const deepLink = await requestApp(app, "GET", "/h/server/agent/abc", {
      host: "daemon.example.test:6767",
      "x-forwarded-proto": "https",
    });
    expect(deepLink.status).toBe(200);
    expect(deepLink.body).toContain("APP");
    expect(deepLink.body).toContain('"useTls":true');
  });

  it("selects compressed hashed assets, applies immutable caching, and falls back to identity when unavailable", async () => {
    const distDir = await createDist();
    const app = appFor(distDir);
    const compressed = await requestApp(app, "GET", "/assets/main-abcdef0123456789.js", {
      "accept-encoding": "gzip, br",
    });
    expect(compressed.status).toBe(200);
    expect(compressed.headers["content-encoding"]).toBe("gzip");
    expect(compressed.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(compressed.headers.vary).toContain("Accept-Encoding");

    const plain = await requestApp(app, "GET", "/assets/plain.css", {
      "accept-encoding": "br;q=0.2, gzip;q=0.9",
    });
    expect(plain.status).toBe(200);
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.headers["cache-control"]).toBe("no-cache");
  });

  it("returns machine-readable 404s for excluded and well-known paths, plus disabled UI", async () => {
    const distDir = await createDist();
    const app = appFor(distDir);
    expect((await requestApp(app, "GET", "/.well-known/oauth-resource")).status).toBe(404);
    expect((await requestApp(app, "GET", "/api/status")).status).toBe(404);
    expect((await requestApp(app, "GET", "/public/asset.js")).status).toBe(404);

    const disabled = appFor(null, false);
    const response = await requestApp(disabled, "GET", "/");
    expect(response.status).toBe(404);
  });

  it("handles HEAD without a body and recovers after a missing asset appears", async () => {
    const distDir = await createDist();
    const app = appFor(distDir);
    const missing = await requestApp(app, "GET", "/.well-known/recovered.js");
    expect(missing.status).toBe(404);

    await mkdir(path.join(distDir, ".well-known"), { recursive: true });
    await writeFile(path.join(distDir, ".well-known", "recovered.js"), "recovered");
    const recovered = await requestApp(app, "GET", "/.well-known/recovered.js");
    expect(recovered.status).toBe(200);
    expect(recovered.body).toBe("recovered");

    const head = await requestApp(app, "HEAD", "/.well-known/recovered.js");
    expect(head.status).toBe(200);
    expect(head.body).toBe("");
  });
});
