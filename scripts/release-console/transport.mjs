import { request, createServer } from "node:http";
import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { InputError } from "./plan.mjs";

async function json(stream) {
  const buffers = [];
  let length = 0;
  for await (const chunk of stream) {
    length += chunk.length;
    if (length > 2097152) throw new InputError("请求或变更列表过大");
    buffers.push(chunk);
  }
  return JSON.parse(Buffer.concat(buffers));
}
// Informational responses keep progress out of both the binary stream and final error response.
export function sendProgress(res, message) {
  if (!res.destroyed)
    res.writeEarlyHints({
      link: '</build>; rel="status"',
      "x-qdl-stage": encodeURIComponent(message),
    });
}
export async function call(
  socketPath,
  op,
  data = {},
  { save, upload, progress, timeout = 45000 } = {},
) {
  try {
    const res = await new Promise((resolve, reject) => {
      const req = request(
        { socketPath, path: `/${op}`, method: "POST", agent: false, timeout },
        resolve,
      );
      if (progress)
        req.on("information", (info) => {
          const stage = info.headers["x-qdl-stage"];
          if (info.statusCode === 103 && stage) {
            try {
              progress(decodeURIComponent(stage));
            } catch (error) {
              req.destroy(error);
            }
          }
        });
      req.on("error", reject);
      req.on("timeout", () => req.destroy(new Error("timeout")));
      if (upload) {
        createReadStream(upload)
          .on("error", (e) => req.destroy(e))
          .pipe(req);
      } else req.end(JSON.stringify(data));
    });
    if (res.statusCode === 200 && save) {
      await pipeline(res, createWriteStream(save, { flags: "wx" }));
      return;
    }
    const value = await json(res);
    if (res.statusCode !== 200) throw new InputError(value.error);
    return value;
  } catch (e) {
    if (e instanceof InputError) throw e;
    throw new InputError(`本机 ${op.split("/")[0]} 通道不可用或响应中断，请核对服务状态后再操作`);
  }
}
export function localServer(handler) {
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== "POST") throw new InputError("无效请求");
      const op = req.url.slice(1);
      const input = op.startsWith("install/") ? req : await json(req);
      const result = await handler(op, input, res);
      if (!res.writableEnded) res.end(JSON.stringify(result));
    } catch (e) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.writeHead(400);
      res.end(
        JSON.stringify({
          error: e instanceof InputError ? e.message : "本机操作失败，请核对配置、磁盘和依赖后重试",
        }),
      );
    }
  });
  server.requestTimeout = 0;
  return server;
}
