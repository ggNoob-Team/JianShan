import {
  initializeDefaultPaseoHome,
  LegacyDaemonRunningError,
  resolvePaseoHome,
} from "@getpaseo/server/daemon-control";
import { ensureDaemonAutostart } from "./commands/daemon/autostart.js";

if (process.env.npm_config_global === "true") {
  const home = resolvePaseoHome();
  try {
    await initializeDefaultPaseoHome(home, (message) => process.stderr.write(`${message}\n`));
  } catch (error) {
    // Finish installing the CLI so the user can stop the old supervisor.
    if (!(error instanceof LegacyDaemonRunningError)) throw error;
    process.stderr.write(`${error.message} Migration deferred until first start.\n`);
  }
  if (process.platform === "linux" || process.platform === "win32") {
    try {
      await ensureDaemonAutostart(
        home,
        process.platform,
        { ...process.env, PASEO_CLI: undefined },
        "refresh-only",
      );
    } catch (error) {
      process.stderr.write(`Could not refresh the login startup item: ${String(error)}\n`);
    }
  }
}
