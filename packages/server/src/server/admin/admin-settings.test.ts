import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { createTempDir } from "../../test-utils/temp-dir.js";

import { hashDaemonPassword } from "../auth.js";
import { readPersistedConfig } from "../persisted-config.js";
import { readAdminConfig, sanitizeAdminConfig, saveAdminConfig } from "./admin-settings.js";

describe("admin settings", () => {
  test("does not install a daemon password through the JSON editor", async () => {
    const home = await createTempDir("paseo-admin-settings-");
    expect(() =>
      saveAdminConfig(home, {
        version: 1,
        daemon: { auth: { password: hashDaemonPassword("new-password") } },
      }),
    ).toThrow("daemon set-password");
  });

  test("hides sensitive values and preserves them when saving", async () => {
    const home = await createTempDir("paseo-admin-settings-");
    const passwordHash = hashDaemonPassword("daemon-password");
    await writeFile(
      path.join(home, "config.json"),
      JSON.stringify({
        version: 1,
        daemon: {
          listen: "127.0.0.1:6767",
          auth: { password: passwordHash },
        },
        providers: {
          openai: {
            apiKey: "sk-secret",
            baseUrl: "https://example.test",
            stt: { apiKey: "stt-secret" },
          },
        },
        features: {
          dictation: { stt: { provider: "openai" } },
          voiceMode: { tts: { provider: "openai" } },
        },
        agents: {
          providers: {
            codex: {
              command: ["/usr/local/bin/codex"],
              env: { OPENAI_API_KEY: "env-secret" },
            },
          },
        },
      }),
    );

    const sanitized = sanitizeAdminConfig(readAdminConfig(home));
    expect(JSON.stringify(sanitized)).not.toMatch(
      /password|apiKey|stt-secret|OPENAI_API_KEY|env-secret/,
    );

    const edited = structuredClone(sanitized);
    edited.daemon = { ...edited.daemon, listen: "127.0.0.1:7777" };
    saveAdminConfig(home, edited);

    const persisted = readPersistedConfig(home);
    expect(persisted).toMatchObject({
      daemon: {
        listen: "127.0.0.1:7777",
        auth: { password: passwordHash },
      },
      features: {
        dictation: { stt: { provider: "openai", apiKey: "stt-secret" } },
        voiceMode: { tts: { provider: "openai", apiKey: "sk-secret" } },
      },
      agents: {
        providers: {
          codex: {
            env: { OPENAI_API_KEY: "env-secret" },
          },
        },
      },
    });
  });
});
