import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";

import { hashDaemonPassword } from "../auth.js";
import { readPersistedConfig, type PersistedConfig } from "../persisted-config.js";
import {
  readAdminConfig,
  runtimeAdminConfig,
  sanitizeAdminConfig,
  saveAdminConfig,
} from "./admin-settings.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => removeTempDir(directory)));
});

describe("admin settings management view", () => {
  test("returns isolated defaults for a missing home without creating credentials or config", async () => {
    const home = await createTempDir("paseo-admin-settings-lane-y-", { cleanup: "manual" });
    directories.push(home);

    const config = readAdminConfig(home);

    expect(config).toMatchObject({
      daemon: expect.objectContaining({ listen: expect.any(String) }),
    });
    await expect(readFile(path.join(home, "config.json"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(readPersistedConfig(home)).toEqual({});
  });

  test("sanitizes nested sensitive values without mutating the management form input", () => {
    const input: PersistedConfig = {
      version: 1,
      daemon: {
        listen: "127.0.0.1:6767",
        auth: { password: "daemon-secret" },
      },
      agents: {
        providers: {
          codex: {
            command: { mode: "replace", argv: ["codex"] },
            env: { TOKEN: "nested-secret" },
          },
        },
      },
    };
    const before = structuredClone(input);

    const sanitized = sanitizeAdminConfig(input);

    expect(input).toEqual(before);
    expect(sanitized).toEqual({
      version: 1,
      daemon: { listen: "127.0.0.1:6767", auth: {} },
      agents: {
        providers: { codex: { command: { mode: "replace", argv: ["codex"] } } },
      },
    });
  });

  test("preserves stored secrets when saving a sanitized edit and allows a later retry", async () => {
    const home = await createTempDir("paseo-admin-settings-lane-y-", { cleanup: "manual" });
    directories.push(home);
    const passwordHash = hashDaemonPassword("test-admin-password");
    await writeFile(
      path.join(home, "config.json"),
      JSON.stringify({
        version: 1,
        daemon: {
          listen: "127.0.0.1:6767",
          auth: { password: passwordHash },
        },
        agents: {
          providers: {
            codex: {
              command: ["codex"],
              env: { OPENAI_API_KEY: "stored-env-key" },
            },
          },
        },
      }),
    );

    const sanitized = sanitizeAdminConfig(readAdminConfig(home));
    const saved = saveAdminConfig(home, {
      ...sanitized,
      daemon: { ...sanitized.daemon, listen: "127.0.0.1:7777" },
    });

    expect(saved).toMatchObject({
      daemon: { listen: "127.0.0.1:7777" },
    });
    const persisted = readPersistedConfig(home);
    expect(persisted).toMatchObject({
      daemon: { auth: { password: passwordHash } },
      agents: { providers: { codex: { env: { OPENAI_API_KEY: "stored-env-key" } } } },
    });

    expect(() => saveAdminConfig(home, null)).toThrow("配置必须是 JSON 对象");
    const retried = saveAdminConfig(home, {
      daemon: { listen: "127.0.0.1:8888" },
    });
    expect(retried.daemon?.listen).toBe("127.0.0.1:8888");
    expect(readPersistedConfig(home)).toMatchObject({
      daemon: { listen: "127.0.0.1:8888", auth: { password: passwordHash } },
    });
  });

  test("reports malformed persisted JSON instead of returning an empty management view", async () => {
    const home = await createTempDir("paseo-admin-settings-error-lane-y-", { cleanup: "manual" });
    directories.push(home);
    await writeFile(path.join(home, "config.json"), "{broken");

    expect(() => readAdminConfig(home)).toThrow(/Invalid JSON/);
    expect(() => saveAdminConfig(home, { daemon: { listen: "127.0.0.1:7777" } })).toThrow(
      /Invalid JSON/,
    );
  });

  test("projects only runtime-owned settings and retains false-like values", () => {
    const config: MutableDaemonConfig = {
      relay: { enabled: false },
      mcp: { enabled: true, injectIntoAgents: false },
      browserTools: { enabled: false },
      hostnames: ["localhost"],
      cors: { allowedOrigins: ["https://example.test"] },
      trustedProxies: ["127.0.0.1"],
      git: { maxProcessesPerSecond: 2, maxProcessConcurrency: 1 },
      autoArchiveAfterMerge: false,
      enableTerminalAgentHooks: true,
      app: { baseUrl: "https://example.test" },
      catalogRefreshTimeoutMs: 1,
      pluginsEnabled: false,
      providers: { ignored: { enabled: true } },
      metadataGeneration: { providers: [] },
      appendSystemPrompt: "ignored",
    };

    expect(runtimeAdminConfig(config)).toEqual({
      daemon: {
        relay: config.relay,
        mcp: config.mcp,
        browserTools: config.browserTools,
        hostnames: config.hostnames,
        cors: config.cors,
        trustedProxies: config.trustedProxies,
        git: config.git,
        autoArchiveAfterMerge: false,
        enableTerminalAgentHooks: true,
      },
      app: config.app,
      agents: { catalogRefreshTimeoutMs: 1 },
      pluginsEnabled: false,
    });
  });
});
