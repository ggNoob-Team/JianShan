import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export const DEV_PRODUCT_NAME = "QianDaoLake Dev";

// Managed launches discard PASEO_LISTEN. Use the desktop socket transport so the
// preview never needs TCP 6767 or a remote origin in the local CORS allowlist.
export function configureDevHome(root: string, env: NodeJS.ProcessEnv): void {
  const home = path.join(root, ".qiandaolake-dev");
  env.PASEO_HOME = home;
  delete env.PASEO_HOST;
  delete env.PASEO_LISTEN;
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const listen = `unix://${path.join(home, "daemon.sock")}`;
  try {
    writeFileSync(
      path.join(home, "config.json"),
      JSON.stringify({ version: 1, daemon: { listen, relay: { enabled: false } } }),
      { flag: "wx", mode: 0o600 },
    );
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  }
}
