import os from "node:os";
import path from "node:path";

export function defaultPaseoHome(): string {
  return path.join(os.homedir(), ".qiandaolake");
}

// COMPAT(legacyHome): added in v0.14.7, remove after 2028-01-01.
export function legacyPaseoHome(): string {
  return path.join(os.homedir(), ".paseo");
}

function expandHomeDir(input: string): string {
  if (input.startsWith("~/")) {
    return path.join(os.homedir(), input.slice(2));
  }
  if (input === "~") {
    return os.homedir();
  }
  return input;
}

export function isLegacyPaseoHome(input: string): boolean {
  return path.relative(legacyPaseoHome(), expandHomeDir(input)) === "";
}

export function resolvePaseoHome(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.PASEO_HOME;
  if (raw === undefined || isLegacyPaseoHome(raw)) return defaultPaseoHome();
  return path.resolve(expandHomeDir(raw));
}
