import { createTempDir, removeTempDir } from "../test-utils/temp-dir.js";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { loadPersistedConfig, readPersistedConfig } from "./persisted-config.js";

describe("persisted configuration file behavior", () => {
  test("creates a default config only for the loading path", async () => {
    const root = await createTempDir("paseo-config-batch-b-", { cleanup: "manual" });
    try {
      const home = path.join(root, "home");
      expect(readPersistedConfig(home)).toEqual({});
      expect(existsSync(home)).toBe(false);

      const config = loadPersistedConfig(home);
      expect(config.version).toBe(1);
      expect(config.daemon?.listen).toBe("127.0.0.1:6767");
      expect(existsSync(path.join(home, "config.json"))).toBe(true);
    } finally {
      await removeTempDir(root);
    }
  });

  test("accepts a UTF-8 BOM and discards removed provider fields", async () => {
    const root = await createTempDir("paseo-config-bom-", { cleanup: "manual" });
    try {
      const configHome = path.join(root, "config-home");
      await mkdir(configHome, { recursive: true });
      await writeFile(
        path.join(configHome, "config.json"),
        `\uFEFF${JSON.stringify({
          version: 1,
          providers: {
            local: { autoDownload: true },
            openai: { voice: { model: "removed" } },
          },
        })}`,
      );
      const config = readPersistedConfig(configHome);
      expect(config.providers).toEqual({ local: {} });
    } finally {
      await removeTempDir(root);
    }
  });

  test("does not overwrite malformed JSON when observing it", async () => {
    const root = await createTempDir("paseo-config-invalid-", { cleanup: "manual" });
    try {
      const home = path.join(root, "home");
      await mkdir(home, { recursive: true });
      const configPath = path.join(home, "config.json");
      await writeFile(configPath, "{broken");
      expect(() => readPersistedConfig(home)).toThrow(`[Config] Invalid JSON in ${configPath}`);
      expect(await readFile(configPath, "utf8")).toBe("{broken");
    } finally {
      await removeTempDir(root);
    }
  });
});
