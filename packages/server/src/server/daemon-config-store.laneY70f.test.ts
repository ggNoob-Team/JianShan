import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { loadPersistedConfig } from "./persisted-config.js";
import { DaemonConfigStore } from "./daemon-config-store.js";

const homes: string[] = [];

function initialConfig(): MutableDaemonConfig {
  return {
    relay: { enabled: true },
    mcp: { enabled: true, injectIntoAgents: false },
    browserTools: { enabled: false },
    hostnames: [],
    cors: { allowedOrigins: [] },
    trustedProxies: ["loopback"],
    git: { maxProcessesPerSecond: 4, maxProcessConcurrency: 2 },
    app: { baseUrl: "https://app.example.test" },
    catalogRefreshTimeoutMs: 1000,
    providers: {},
    metadataGeneration: { providers: [] },
    autoArchiveAfterMerge: false,
    enableTerminalAgentHooks: false,
    appendSystemPrompt: "",
    pluginsEnabled: false,
  };
}

afterEach(() => {
  for (const home of homes.splice(0)) removeTempDirSync(home);
});

describe("DaemonConfigStore isolated persistence", () => {
  test("merges disjoint updates from concurrent store owners without dropping either source", async () => {
    const home = createTempDirSync("paseo-daemon-config-lane-y-concurrent-", { cleanup: "manual" });
    homes.push(home);
    const first = new DaemonConfigStore(home, initialConfig());
    const second = new DaemonConfigStore(home, initialConfig());

    await first.patch({ appendSystemPrompt: "from first owner" });
    await second.patch({ browserTools: { enabled: true } });

    const persisted = loadPersistedConfig(home);
    expect(persisted.daemon).toMatchObject({
      appendSystemPrompt: "from first owner",
      browserTools: { enabled: true },
    });
    expect(first.get().appendSystemPrompt).toBe("from first owner");
    expect(second.get().browserTools.enabled).toBe(true);
    expect(JSON.parse(readFileSync(path.join(home, "config.json"), "utf8"))).toMatchObject({
      daemon: {
        appendSystemPrompt: "from first owner",
        browserTools: { enabled: true },
      },
    });
  });

  test("rejects a schema-invalid provider model without writing, then accepts a corrected update", async () => {
    const home = createTempDirSync("paseo-daemon-config-lane-y-validation-", { cleanup: "manual" });
    homes.push(home);
    const store = new DaemonConfigStore(home, initialConfig());
    const before = loadPersistedConfig(home);

    await expect(
      store.patch({
        providers: {
          codex: {
            additionalModels: [{ id: "", label: "invalid" }],
          },
        },
      }),
    ).rejects.toThrow();
    expect(loadPersistedConfig(home)).toEqual(before);

    const recovered = await store.patch({
      providers: {
        codex: {
          additionalModels: [{ id: "codex-fast", label: "Codex Fast" }],
        },
      },
    });

    expect(recovered.providers.codex).toEqual({
      additionalModels: [{ id: "codex-fast", label: "Codex Fast" }],
    });
    expect(loadPersistedConfig(home).agents?.providers?.codex).toMatchObject({
      additionalModels: [{ id: "codex-fast", label: "Codex Fast" }],
    });
  });

  test("keeps a launch-controlled value out of persisted override writes while persisting an allowed field", async () => {
    const home = createTempDirSync("paseo-daemon-config-lane-y-override-", { cleanup: "manual" });
    homes.push(home);
    const store = new DaemonConfigStore(home, initialConfig(), undefined, {
      relayEnabledMutable: false,
    });
    const initial = loadPersistedConfig(home);

    await expect(store.patch({ relay: { enabled: false } })).rejects.toThrow(
      "Relay is controlled by a daemon launch override",
    );
    expect(loadPersistedConfig(home)).toEqual(initial);

    await store.patch({ appendSystemPrompt: "allowed persisted change" });

    expect(loadPersistedConfig(home)).toEqual({
      ...initial,
      daemon: { ...initial.daemon, appendSystemPrompt: "allowed persisted change" },
    });
    expect(store.get().relay?.enabled).toBe(true);
  });

  test("applies a valid update after a failed transactional owner and keeps the failed value absent", async () => {
    const home = createTempDirSync("paseo-daemon-config-lane-y-transaction-", {
      cleanup: "manual",
    });
    homes.push(home);
    const store = new DaemonConfigStore(home, initialConfig());
    let failNext = true;
    store.onApply(() => {
      if (failNext) {
        failNext = false;
        throw new Error("temporary config owner failure");
      }
      return () => undefined;
    });

    await expect(store.patch({ appendSystemPrompt: "first attempt" })).rejects.toThrow(
      "temporary config owner failure",
    );
    expect(store.get().appendSystemPrompt).toBe("");
    expect(loadPersistedConfig(home).daemon?.appendSystemPrompt).toBeUndefined();

    await store.patch({ appendSystemPrompt: "recovered value" });

    expect(store.get().appendSystemPrompt).toBe("recovered value");
    expect(loadPersistedConfig(home).daemon?.appendSystemPrompt).toBe("recovered value");
  });
});
