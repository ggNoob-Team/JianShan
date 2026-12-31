import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertPluginCompatibility } from "@getpaseo/protocol/plugin-requirements";
import { builtinPlugins } from "../packages/server/dist/server/server/plugins/builtin/index.js";
import { readPluginManifest } from "../packages/server/dist/server/server/plugins/manifest.js";
import { isMainModule } from "./is-main-module.mjs";

// Check the resources electron-builder will copy, using the same version rules as plugin startup.
export async function validateDesktopPlugins(root, ids, version) {
  const failures = [];
  for (const id of ids) {
    try {
      const manifest = await readPluginManifest(join(root, id));
      if (manifest.id !== id) throw new Error(`Expected ${id}, found ${manifest.id}`);
      assertPluginCompatibility({ ...manifest, version, runtime: "daemon" });
    } catch (error) {
      failures.push(`${id}: ${error.message}`);
    }
  }
  if (failures.length)
    throw new Error(`Incompatible desktop plugins for ${version}:\n${failures.join("\n")}`);
}

if (isMainModule(import.meta.url)) {
  const server = fileURLToPath(new URL("../packages/server/", import.meta.url));
  const { version } = JSON.parse(await readFile(join(server, "package.json"), "utf8"));
  await validateDesktopPlugins(
    join(server, "dist/server/builtin-plugins"),
    builtinPlugins,
    version,
  );
  console.log(`Verified ${builtinPlugins.length} desktop plugin manifests for daemon ${version}`);
}
