import { createTempDir, removeTempDir } from "../test-utils/temp-dir.js";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { loadPersistedConfig } from "./persisted-config.js";
import { loadConfig, resolveConfigFromPersisted } from "./config.js";

const homes: string[] = [];

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => removeTempDir(home)));
});

describe("configuration source resolution", () => {
  test("uses documented defaults when no persisted or launch source supplies a value", async () => {
    const home = await createTempDir("paseo-config-lane-y-defaults-", { cleanup: "manual" });
    homes.push(home);

    const config = resolveConfigFromPersisted(home, { version: 1 }, { env: {} });

    expect({
      listen: config.listen,
      mcpEnabled: config.mcpEnabled,
      mcpInjectIntoAgents: config.mcpInjectIntoAgents,
      browserToolsEnabled: config.browserToolsEnabled,
      autoArchiveAfterMerge: config.autoArchiveAfterMerge,
      enableTerminalAgentHooks: config.enableTerminalAgentHooks,
      appendSystemPrompt: config.appendSystemPrompt,
      hostnames: config.hostnames,
      trustedProxies: config.trustedProxies,
      appBaseUrl: config.appBaseUrl,
      relayEnabled: config.relayEnabled,
      relayEnabledMutable: config.relayEnabledMutable,
      relayEndpoint: config.relayEndpoint,
      relayPublicEndpoint: config.relayPublicEndpoint,
      relayUseTls: config.relayUseTls,
      relayPublicUseTls: config.relayPublicUseTls,
      pluginsEnabled: config.pluginsEnabled,
    }).toEqual({
      listen: "127.0.0.1:6767",
      mcpEnabled: true,
      mcpInjectIntoAgents: true,
      browserToolsEnabled: false,
      autoArchiveAfterMerge: false,
      enableTerminalAgentHooks: false,
      appendSystemPrompt: "",
      hostnames: [],
      trustedProxies: ["loopback"],
      appBaseUrl: "https://paseo-app-8wq.pages.dev",
      relayEnabled: true,
      relayEnabledMutable: true,
      relayEndpoint: "relay.paseo.sh:443",
      relayPublicEndpoint: "relay-next.paseo.sh:443",
      relayUseTls: true,
      relayPublicUseTls: true,
      pluginsEnabled: false,
    });
  });

  test("merges persisted, environment, and CLI sources with the correct precedence", async () => {
    const home = await createTempDir("paseo-config-lane-y-sources-", { cleanup: "manual" });
    homes.push(home);
    const persisted = {
      version: 1,
      daemon: {
        listen: "127.0.0.1:6767",
        mcp: { enabled: false, injectIntoAgents: false },
        browserTools: { enabled: false },
        hostnames: ["persisted.example.test"],
        trustedProxies: ["persisted-proxy"],
        cors: { allowedOrigins: ["https://persisted.example.test"] },
        git: { maxProcessesPerSecond: 11, maxProcessConcurrency: 3 },
        relay: {
          enabled: false,
          endpoint: "persisted-relay.example.test:443",
          publicEndpoint: "persisted-public.example.test:443",
          useTls: false,
          publicUseTls: false,
        },
        serviceProxy: {
          listen: "127.0.0.1:7788",
          publicBaseUrl: "https://persisted-services.example.test/",
        },
        autoArchiveAfterMerge: false,
        enableTerminalAgentHooks: false,
        appendSystemPrompt: "persisted prompt",
      },
      app: { baseUrl: "https://persisted-app.example.test" },
      agents: {
        catalogRefreshTimeoutMs: 1234,
        providers: {
          codex: { command: ["codex", "--sandbox"], env: { CODEX_MODE: "persisted" } },
        },
      },
      features: {
        webUi: { enabled: false, distDir: "persisted-ui" },
        voiceMode: { llm: { provider: "claude", model: "persisted-model" } },
      },
      pluginsEnabled: true,
    };
    await writeFile(path.join(home, "config.json"), JSON.stringify(persisted));

    const config = resolveConfigFromPersisted(home, loadPersistedConfig(home), {
      env: {
        PASEO_LISTEN: "127.0.0.1:7000",
        PASEO_HOSTNAMES: "env.example.test, persisted.example.test",
        PASEO_TRUSTED_PROXIES: "loopback,10.0.0.0/8",
        PASEO_CORS_ORIGINS: "https://env.example.test, https://persisted.example.test",
        PASEO_GIT_MAX_PROCESSES_PER_SECOND: "19",
        PASEO_GIT_MAX_PROCESS_CONCURRENCY: "5",
        PASEO_RELAY_ENABLED: "off",
        PASEO_RELAY_ENDPOINT: "env-relay.example.test:443",
        PASEO_RELAY_USE_TLS: "yes",
        PASEO_RELAY_PUBLIC_USE_TLS: "off",
        PASEO_APP_BASE_URL: "https://env-app.example.test/",
        PASEO_SERVICE_PROXY_PUBLIC_BASE_URL: "https://env-services.example.test/",
        PASEO_SERVICE_PROXY_LISTEN: "127.0.0.1:7799",
        PASEO_WEB_UI_ENABLED: "yes",
        PASEO_WEB_UI_DIST_DIR: "relative-web-ui",
        PASEO_VOICE_LLM_PROVIDER: " CODEX ",
        PASEO_LOG_LEVEL: " DEBUG ",
        PASEO_LOG_FILE_PATH: " logs/daemon.log ",
      },
      cli: {
        listen: "127.0.0.1:8000",
        mcpEnabled: true,
        mcpInjectIntoAgents: true,
        relayEnabled: true,
        relayUseTls: false,
        webUiEnabled: false,
        hostnames: ["cli.example.test"],
      },
    });

    expect({
      listen: config.listen,
      mcpEnabled: config.mcpEnabled,
      mcpInjectIntoAgents: config.mcpInjectIntoAgents,
      hostnames: config.hostnames,
      trustedProxies: config.trustedProxies,
      corsAllowedOrigins: config.corsAllowedOrigins,
      git: config.git,
      relayEnabled: config.relayEnabled,
      relayEnabledMutable: config.relayEnabledMutable,
      relayEndpoint: config.relayEndpoint,
      relayPublicEndpoint: config.relayPublicEndpoint,
      relayUseTls: config.relayUseTls,
      relayPublicUseTls: config.relayPublicUseTls,
      appBaseUrl: config.appBaseUrl,
      webUi: config.webUi,
      voiceLlmProvider: config.voiceLlmProvider,
      voiceLlmProviderExplicit: config.voiceLlmProviderExplicit,
      voiceLlmModel: config.voiceLlmModel,
      log: config.log,
      providerCatalogRefreshTimeoutMs: config.providerCatalogRefreshTimeoutMs,
      pluginsEnabled: config.pluginsEnabled,
    }).toEqual({
      listen: "127.0.0.1:8000",
      mcpEnabled: true,
      mcpInjectIntoAgents: true,
      hostnames: ["persisted.example.test", "env.example.test", "cli.example.test"],
      trustedProxies: ["loopback", "10.0.0.0/8"],
      corsAllowedOrigins: ["https://persisted.example.test", "https://env.example.test"],
      git: { maxProcessesPerSecond: 19, maxProcessConcurrency: 5 },
      relayEnabled: true,
      relayEnabledMutable: false,
      relayEndpoint: "env-relay.example.test:443",
      relayPublicEndpoint: "persisted-public.example.test:443",
      relayUseTls: false,
      relayPublicUseTls: false,
      appBaseUrl: "https://env-app.example.test/",
      webUi: { enabled: false, distDir: path.resolve(home, "relative-web-ui") },
      voiceLlmProvider: "codex",
      voiceLlmProviderExplicit: true,
      voiceLlmModel: "persisted-model",
      log: {
        level: "debug",
        file: { path: "logs/daemon.log" },
      },
      providerCatalogRefreshTimeoutMs: 1234,
      pluginsEnabled: true,
    });
    expect(config.providerOverrides).toEqual({
      codex: { command: ["codex", "--sandbox"], env: { CODEX_MODE: "persisted" } },
    });
    expect(config.agentProviderSettings).toEqual({
      codex: {
        command: { mode: "replace", argv: ["codex", "--sandbox"] },
        env: { CODEX_MODE: "persisted" },
      },
    });
  });

  test("writes a corrected file after a persisted validation failure and then loads it", async () => {
    const home = await createTempDir("paseo-config-lane-y-recovery-", { cleanup: "manual" });
    homes.push(home);
    await writeFile(
      path.join(home, "config.json"),
      JSON.stringify({ daemon: { git: { maxProcessesPerSecond: 0 } } }),
    );

    expect(() => loadConfig(home, { env: {} })).toThrow(/Invalid config/);

    await writeFile(
      path.join(home, "config.json"),
      JSON.stringify({ daemon: { listen: "127.0.0.1:7444", git: { maxProcessesPerSecond: 4 } } }),
    );
    const recovered = loadConfig(home, { env: {} });

    expect(recovered.listen).toBe("127.0.0.1:7444");
    expect(recovered.git).toEqual({ maxProcessesPerSecond: 4, maxProcessConcurrency: 8 });
  });
});
