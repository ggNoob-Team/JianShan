import { z } from "zod";
import assets from "./dev-assets.json";

const hex256 = z.string().regex(/^[a-f0-9]{64}$/);
const endpointSchema = z.strictObject({
  ip: z.ipv4(),
  port: z.int().min(1).max(65535),
  certificateSha256: hex256,
});
const devProfileSchema = endpointSchema.extend({ accessToken: hex256 });
export const DEV_ASSETS = Object.freeze(endpointSchema.parse(assets));
export type DevProfile = z.infer<typeof endpointSchema> & { accessToken?: string };

export function resolveDevRenderer(selection: string | undefined): DevProfile | null {
  if (selection === undefined) return DEV_ASSETS;
  return selection === "bundled" ? null : parseDevProfile(selection);
}

export function parseDevProfile(text: string): DevProfile {
  return devProfileSchema.parse(JSON.parse(text));
}

export function devOrigin(profile: DevProfile): string {
  return new URL(`https://${profile.ip}:${profile.port}`).origin;
}

export function devRendererUrl(profile: DevProfile, route?: string | null): string {
  const origin = devOrigin(profile);
  const url = new URL(route ?? "/", origin);
  if (url.origin !== origin || url.protocol !== "https:" || url.username || url.password)
    throw new Error("Invalid Dev route");
  return url.href;
}

export function isDevResource(profile: DevProfile, url: string): boolean {
  const target = URL.parse(url);
  if (!target || target.username || target.password) return false;
  const origin = devOrigin(profile);
  return (
    (target.protocol === "https:" && target.origin === origin) ||
    target.href === `${origin.replace("https:", "wss:")}/hot`
  );
}
