import fs from "@ohos.file.fs";
import http from "@ohos.net.http";
import util from "@ohos.util";
import { SHARED_PREVIEW } from "./shared-preview";

export interface PreviewServer {
  ip: string;
  port: number;
  accessToken?: string;
  ca: string;
  pin: string;
}

export interface DevPairing extends PreviewServer {
  kind: string;
  accessToken: string;
}

export function parsePairing(text: string): DevPairing {
  if (typeof text !== 'string' || text.length > 4096) throw new Error('Invalid pairing');
  const pair = JSON.parse(text) as DevPairing;
  if (!pair || pair.kind !== 'qdl-harmony-dev-v1' || typeof pair.ip !== 'string' ||
    pair.ip.split('.').length !== 4 || pair.ip === '0.0.0.0' ||
    !pair.ip.split('.').every((part: string) => /^(0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255) ||
    !Number.isInteger(pair.port) || pair.port < 1024 || pair.port > 65535 ||
    typeof pair.accessToken !== 'string' || !/^[0-9a-f]{64}$/.test(pair.accessToken) ||
    typeof pair.ca !== 'string' || !/^[A-Za-z0-9+/]{256,3000}={0,2}$/.test(pair.ca) ||
    typeof pair.pin !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(pair.pin)) {
    throw new Error('Invalid pairing');
  }
  return pair;
}

function saveFile(file: string, text: string): void {
  const temporary = `${file}.tmp`;
  const handle = fs.openSync(temporary, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
  try {
    fs.writeSync(handle.fd, text);
  } finally {
    fs.closeSync(handle);
  }
  fs.renameSync(temporary, file);
}

export function loadPreviewServer(dir: string): PreviewServer | null {
  const path = `${dir}/dev-pairing.json`;
  if (!fs.accessSync(path)) return SHARED_PREVIEW;
  const selection = fs.readTextSync(path);
  return selection === 'bundled' ? null : parsePairing(selection);
}

export type PreviewChoice = 'shared' | 'bundled';

export function selectPreview(dir: string, source: PreviewChoice): void {
  const path = `${dir}/dev-pairing.json`;
  if (source === 'bundled') {
    saveFile(path, 'bundled');
  } else if (fs.accessSync(path)) {
    fs.unlinkSync(path);
  }
}

export function authority(pair: PreviewServer): string {
  return `${pair.ip}:${pair.port}`;
}

export function hotHeaders(server: PreviewServer): Record<string, string> {
  const headers: Record<string, string> = {};
  if (server.accessToken) {
    headers['X-Qdl-Dev'] = server.accessToken;
  } else {
    // Match the pinned desktop origin, never one supplied by the WebView.
    headers['Origin'] = `https://${authority(server)}`;
  }
  return headers;
}

export function certificateFile(dir: string, pair: PreviewServer): string {
  const path = `${dir}/dev-${pair.pin.replace(/\//g, '_')}.pem`;
  const lines = pair.ca.match(/.{1,64}/g);
  if (!lines) throw new Error('Missing certificate');
  saveFile(path, `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`);
  return path;
}

// Both the HTTP client and the /hot socket use this app-private trust anchor.
// Never expose a URL-taking network bridge or the token to the renderer.
export async function fetchPreview(pair: PreviewServer, caFile: string, path: string, document: boolean): Promise<ArrayBuffer> {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\') || /[\r\n]/.test(path)) {
    throw new Error('Invalid preview path');
  }
  const client = http.createHttp();
  try {
    const header: Record<string, string> = { 'Accept': document ? 'text/html' : '*/*' };
    if (pair.accessToken) header['X-Qdl-Dev'] = pair.accessToken;
    const result = await client.request(`https://${authority(pair)}${path}`, {
      header: header,
      caPath: caFile,
      certificatePinning: { publicKeyHash: pair.pin, hashAlgorithm: 'SHA-256' },
      maxRedirects: 0,
      usingCache: false,
      usingProxy: false,
      connectTimeout: 6000,
      readTimeout: path === '/status' ? 8000 : 90000,
      maxLimit: 100 * 1024 * 1024,
      expectDataType: http.HttpDataType.ARRAY_BUFFER,
    });
    if (result.responseCode !== 200 || !(result.result instanceof ArrayBuffer)) {
      throw new Error('Preview request failed');
    }
    return result.result;
  } finally {
    client.destroy();
  }
}

export function decodeText(data: ArrayBuffer): string {
  return util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(data));
}

export async function connectPairing(dir: string, pair: DevPairing): Promise<void> {
  const cert = certificateFile(dir, pair);
  const status = await fetchPreview(pair, cert, '/status', false);
  if (decodeText(status).trim() !== 'packager-status:running') throw new Error('Metro unavailable');
  saveFile(`${dir}/dev-pairing.json`, JSON.stringify(pair));
}
