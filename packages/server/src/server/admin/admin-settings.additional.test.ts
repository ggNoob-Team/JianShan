import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { describe, expect, it } from "vitest";
import { runtimeAdminConfig, sanitizeAdminConfig } from "./admin-settings.js";

describe("admin settings projection", () => {
  it("removes sensitive keys recursively while retaining ordinary values", () => {
    const sanitized = sanitizeAdminConfig({
      daemon: { listen: "127.0.0.1:6767" },
      providers: { local: { modelsDir: "/offline/models" } },
      agents: { providers: { codex: { env: { TOKEN: "hidden" }, disallowedTools: ["bash"] } } },
    });
    expect(sanitized).toEqual({
      daemon: { listen: "127.0.0.1:6767" },
      providers: { local: { modelsDir: "/offline/models" } },
      agents: { providers: { codex: { disallowedTools: ["bash"] } } },
    });
  });

  it("projects runtime config into the admin-owned sections", () => {
    const config: MutableDaemonConfig = {
      relay: { enabled: true },
      mcp: { enabled: false, injectIntoAgents: false },
      browserTools: { enabled: true },
      hostnames: [],
      cors: { allowedOrigins: [] },
      trustedProxies: [],
      git: { maxProcessesPerSecond: 2, maxProcessConcurrency: 2 },
      autoArchiveAfterMerge: true,
      enableTerminalAgentHooks: false,
      app: { baseUrl: "https://example.test" },
      catalogRefreshTimeoutMs: 1000,
      pluginsEnabled: true,
      providers: {},
      metadataGeneration: { providers: [] },
      appendSystemPrompt: "",
    };
    expect(runtimeAdminConfig(config)).toEqual({
      daemon: expect.objectContaining({ relay: config.relay, git: config.git }),
      app: config.app,
      agents: { catalogRefreshTimeoutMs: 1000 },
      pluginsEnabled: true,
    });
  });
});
