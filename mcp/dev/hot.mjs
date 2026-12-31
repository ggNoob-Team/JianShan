import { X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { get } from "node:https";
import { isIPv4 } from "node:net";
import { checkServerIdentity } from "node:tls";
import { WebSocket } from "ws";
import { DEV_ASSETS_ENDPOINT } from "../../packages/desktop/scripts/dev-assets.mjs";

const { ip, port, certificateSha256 } = DEV_ASSETS_ENDPOINT;
const host = `${ip}:${port}`;
export const gateway = `https://${host}`;

function checkEntry(url, options) {
  return new Promise((resolve, reject) => {
    const req = get(url, options, (res) => {
      let html = "";
      res.setEncoding("utf8");
      res.on("error", reject);
      res.on("data", (chunk) => {
        html += chunk;
        if (html.length > 128 * 1024) res.destroy(new Error("开发入口响应过大"));
      });
      res.on("end", () => {
        if (res.statusCode !== 200 || !html.includes("/packages/app/index.ts.bundle?"))
          reject(new Error("未找到开发版前端入口"));
        else resolve();
      });
    });
    req.on("error", reject);
  });
}

function subscribe(url, options) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, {
      ...options,
      origin: gateway,
      handshakeTimeout: 8000,
      maxPayload: 65536,
    });
    const timer = setTimeout(() => socket.terminate(), 10000);
    socket.on("error", reject);
    socket.once("close", () => {
      clearTimeout(timer);
      reject(new Error("未收到热更新注册确认"));
    });
    socket.once("message", (message) => {
      try {
        if (JSON.parse(message.toString()).type !== "bundle-registered")
          throw new Error("热更新注册响应不正确");
        resolve();
      } catch (error) {
        reject(error);
      } finally {
        socket.terminate();
      }
    });
  });
}

export async function checkHot() {
  // A gateway host can dial its tunnel interface without changing TLS identity or Origin.
  const address = process.env.QDL_ASSET_BIND ?? ip;
  if (!isIPv4(address) || address === "0.0.0.0")
    throw new Error("请配置可连接的 QDL_ASSET_BIND 地址");
  const options = {
    ca: await readFile(new URL("../../packages/harmony/dev/shared-assets.crt", import.meta.url)),
    headers: { Host: host },
    agent: false,
    checkServerIdentity: (_, cert) => {
      if (
        new X509Certificate(cert.raw).fingerprint256.replaceAll(":", "").toLowerCase() !==
        certificateSha256
      )
        return new Error("开发网关证书指纹不匹配");
      return checkServerIdentity(ip, cert);
    },
  };
  await checkEntry(`https://${address}:${port}/`, {
    ...options,
    signal: AbortSignal.timeout(8000),
  });
  await subscribe(`wss://${address}:${port}/hot`, options);
  return { gateway, address, entry: "ok", hot: "bundle-registered" };
}
