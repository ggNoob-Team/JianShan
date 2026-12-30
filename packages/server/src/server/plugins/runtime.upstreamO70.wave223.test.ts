import { writeFile } from "node:fs/promises";
import pino from "pino";
import { expect, test } from "vitest";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { PluginRuntime } from "./runtime.js";

async function emptyPluginDirectory(): Promise<string> {
  const directory = await createTempDir("plugin-runtime-wave223-");
  await writeFile(
    directory + "/paseo-plugin.json",
    JSON.stringify({ id: "offline-plugin", requirements: { paseo: ">=0.22.0" } }),
  );
  await writeFile(directory + "/index.client.ts", "export default () => null;");
  return directory;
}

test("loads a client-only plugin, exposes a stable catalog, and releases it idempotently", async () => {
  const directory = await emptyPluginDirectory();
  const runtime = new PluginRuntime(pino({ level: "silent" }), "0.22.4");
  try {
    await runtime.startPlugin("offline-plugin", directory);
    const catalog = runtime.catalog();
    expect(catalog).toHaveLength(1);
    expect(catalog[0]?.id).toBe("offline-plugin");
    expect(catalog[0]?.clientBundle.length).toBeGreaterThan(0);
    await expect(runtime.stopPluginById("offline-plugin")).resolves.toBe(true);
    await expect(runtime.stopPluginById("offline-plugin")).resolves.toBe(false);
    expect(runtime.catalog()).toEqual([]);
  } finally {
    await runtime.stopAll();
    await removeTempDir(directory);
  }
});

test("cancels plugin startup before publication without leaking catalog state", async () => {
  const directory = await emptyPluginDirectory();
  const runtime = new PluginRuntime(pino({ level: "silent" }), "0.22.4");
  try {
    await expect(runtime.startPlugin("cancelled-plugin", directory, () => false)).rejects.toThrow(
      "Plugin start cancelled: cancelled-plugin",
    );
    expect(runtime.catalog()).toEqual([]);
    await expect(runtime.stopPluginById("cancelled-plugin")).resolves.toBe(false);
  } finally {
    await runtime.stopAll();
    await removeTempDir(directory);
  }
});
