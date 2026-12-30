import { isIPv4 } from "node:net";

export const DEV_PRODUCT_NAME = "QianDaoLake Dev";

export interface DevEndpoint {
  readonly ip: string;
  readonly port: number;
  readonly certificateSha256: string;
}

export type DevProfile = DevEndpoint & { readonly accessToken?: string };

const HEX_256_RE = /^[a-f0-9]{64}$/;

// Hardcoded static-asset and Fast Refresh (/hot) endpoint for all packaged Dev builds.
const HARDCODED_DEV_ASSETS: DevEndpoint = {
  ip: "1.14.71.109",
  port: 18454,
  certificateSha256: "97a55d83dc0f90390dcc0eff6e8d040011770874ec78878b73e64c822820d08f",
};

function parseEndpointRecord(raw: unknown, options: { requireAccessToken: boolean }): DevProfile {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Invalid Dev profile");
  }
  const record = raw as Record<string, unknown>;
  const allowedKeys = options.requireAccessToken
    ? ["ip", "port", "certificateSha256", "accessToken"]
    : ["ip", "port", "certificateSha256"];
  const keys = Object.keys(record);
  if (keys.length !== allowedKeys.length || keys.some((key) => !allowedKeys.includes(key))) {
    throw new Error("Invalid Dev profile keys");
  }

  const { ip, port, certificateSha256, accessToken } = record;
  if (typeof ip !== "string" || !isIPv4(ip)) {
    throw new Error("Invalid Dev profile IP");
  }
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid Dev profile port");
  }
  if (typeof certificateSha256 !== "string" || !HEX_256_RE.test(certificateSha256)) {
    throw new Error("Invalid Dev profile certificate SHA-256");
  }
  if (options.requireAccessToken) {
    if (typeof accessToken !== "string" || !HEX_256_RE.test(accessToken)) {
      throw new Error("Invalid Dev profile access token");
    }
    return { ip, port, certificateSha256, accessToken };
  }
  return { ip, port, certificateSha256 };
}

export const DEV_ASSETS: DevEndpoint = Object.freeze(
  parseEndpointRecord(HARDCODED_DEV_ASSETS, { requireAccessToken: false }),
);

// Packaged Dev connects to the hardcoded static-asset server by default.
// Import a private pairing file explicitly to override, or select "bundled" for offline UI.
export function resolveDevRenderer(selection: string | undefined): DevProfile | null {
  if (selection === undefined) {
    return DEV_ASSETS;
  }
  return selection === "bundled" ? null : parseDevProfile(selection);
}

export function parseDevProfile(text: string): DevProfile {
  return parseEndpointRecord(JSON.parse(text), { requireAccessToken: true });
}

export function devBuildBadge(version: string): string {
  const match = /-([A-Za-z]{2,5}\d{2,6})$/.exec(version.trim());
  return match ? match[1].toUpperCase() : "DEV";
}

export function devOrigin(profile: DevProfile): string {
  return new URL(`https://${profile.ip}:${profile.port}`).origin;
}

export function devRendererUrl(profile: DevProfile, route?: string | null): string {
  const origin = devOrigin(profile);
  const url = new URL(route ?? "/", origin);
  if (url.origin !== origin || url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Invalid Dev route");
  }
  return url.href;
}

export function isDevResource(profile: DevProfile, url: string): boolean {
  const target = URL.parse(url);
  if (!target || target.username || target.password) {
    return false;
  }
  const origin = devOrigin(profile);
  return (
    (target.protocol === "https:" && target.origin === origin) ||
    target.href === `${origin.replace("https:", "wss:")}/hot`
  );
}
