import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import { DaemonConfigStore } from "./daemon-config-store.js";
import { loadPersistedConfig } from "./persisted-config.js";

const homes: string[] = [];

function initialConfig(overrides: Partial<MutableDaemonConfig> = {}): MutableDaemonConfig {
  return {
    relay: { enabled: true, requireProtectedSecurity: true },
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
    idleRuntimeCleanup: true,
    appendSystemPrompt: "",
    pluginsEnabled: false,
    ...overrides,
  };
}

function restartConfig(home: string): MutableDaemonConfig {
  const persisted = loadPersistedConfig(home);
  return initialConfig({
    appendSystemPrompt: persisted.daemon?.appendSystemPrompt ?? "",
    browserTools: { enabled: persisted.daemon?.browserTools?.enabled ?? false },
    relay: {
      enabled: persisted.daemon?.relay?.enabled ?? true,
      requireProtectedSecurity: persisted.daemon?.relay?.requireProtectedSecurity ?? true,
    },
  });
}

afterEach(() => {
  for (const home of homes.splice(0)) removeTempDirSync(home);
});

describe("DaemonConfigStore upstream AW contract", () => {
  test("persists a patch and reconstructs the same runtime state after restart", async () => {
    const home = createTempDirSync("paseo-daemon-config-upstream-aw-restart-", {
      cleanup: "manual",
    });
    homes.push(home);

    const running = new DaemonConfigStore(home, initialConfig());
    await running.patch({
      appendSystemPrompt: "use the isolated test daemon",
      browserTools: { enabled: true },
      relay: { requireProtectedSecurity: false },
    });

    const restarted = new DaemonConfigStore(home, restartConfig(home));

    expect(restarted.get().appendSystemPrompt).toBe("use the isolated test daemon");
    expect(restarted.get().browserTools).toEqual({ enabled: true });
    expect(restarted.get().relay).toEqual({ enabled: true, requireProtectedSecurity: false });
    expect(JSON.parse(readFileSync(path.join(home, "config.json"), "utf8"))).toMatchObject({
      daemon: {
        appendSystemPrompt: "use the isolated test daemon",
        browserTools: { enabled: true },
        relay: { requireProtectedSecurity: false },
      },
    });
  });

  test("serializes overlapping patches and notifies only after each committed state", async () => {
    const home = createTempDirSync("paseo-daemon-config-upstream-aw-concurrency-", {
      cleanup: "manual",
    });
    homes.push(home);
    const store = new DaemonConfigStore(home, initialConfig());
    const notifications: Array<{ prompt: string; browserEnabled: boolean }> = [];
    store.onChange((config) => {
      notifications.push({
        prompt: config.appendSystemPrompt,
        browserEnabled: config.browserTools.enabled,
      });
    });

    await Promise.all([
      store.patch({ appendSystemPrompt: "first queued write" }),
      store.patch({ browserTools: { enabled: true } }),
    ]);

    expect(store.get().appendSystemPrompt).toBe("first queued write");
    expect(store.get().browserTools.enabled).toBe(true);
    expect(notifications).toEqual([
      { prompt: "first queued write", browserEnabled: false },
      { prompt: "first queued write", browserEnabled: true },
    ]);
    expect(loadPersistedConfig(home).daemon).toMatchObject({
      appendSystemPrompt: "first queued write",
      browserTools: { enabled: true },
    });
  });

  test("rolls back live owners and leaves disk unchanged when an apply owner rejects", async () => {
    const home = createTempDirSync("paseo-daemon-config-upstream-aw-rollback-", {
      cleanup: "manual",
    });
    homes.push(home);
    const store = new DaemonConfigStore(home, initialConfig());
    let livePrompt = "initial live value";
    const notifications: string[] = [];
    store.onChange((config) => notifications.push(config.appendSystemPrompt));
    const removeRollbackOwner = store.onApply((config, previous) => {
      livePrompt = config.appendSystemPrompt;
      return () => {
        livePrompt = previous.appendSystemPrompt;
      };
    });
    const removeRejectingOwner = store.onApply(() => {
      throw new Error("owner refused config");
    });

    await expect(store.patch({ appendSystemPrompt: "rejected value" })).rejects.toThrow(
      "owner refused config",
    );

    expect(store.get().appendSystemPrompt).toBe("");
    expect(livePrompt).toBe("");
    expect(loadPersistedConfig(home).daemon?.appendSystemPrompt).toEqual(undefined);
    expect(notifications).toEqual([]);

    removeRejectingOwner();
    removeRollbackOwner();
    await store.patch({ appendSystemPrompt: "accepted after rollback" });

    expect(store.get().appendSystemPrompt).toBe("accepted after rollback");
    expect(loadPersistedConfig(home).daemon?.appendSystemPrompt).toBe("accepted after rollback");
    expect(notifications).toEqual(["accepted after rollback"]);
  });

  test("reloads an external edit, reports applied paths, and notifies the running owner", async () => {
    const home = createTempDirSync("paseo-daemon-config-upstream-aw-reload-", {
      cleanup: "manual",
    });
    homes.push(home);
    const startupPersisted = loadPersistedConfig(home);
    const store = new DaemonConfigStore(home, initialConfig(), undefined, {
      startupPersisted,
      reloadSource: {
        resolve: (persisted) => ({
          mutable: restartConfigFromPersisted(persisted),
          overrideControlledPaths: [],
        }),
      },
    });
    const notifications: string[] = [];
    store.onChange((config) => notifications.push(config.appendSystemPrompt));

    writeFileSync(
      path.join(home, "config.json"),
      `${JSON.stringify(
        {
          version: 1,
          daemon: { appendSystemPrompt: "edited while stopped" },
        },
        null,
        2,
      )}\n`,
    );

    const result = await store.reload();

    expect(result.appliedPaths).toContain("daemon.appendSystemPrompt");
    expect(store.get().appendSystemPrompt).toBe("edited while stopped");
    expect(notifications).toEqual(["edited while stopped"]);
  });

  test("keeps two daemon homes isolated while each store persists its own changes", async () => {
    const firstHome = createTempDirSync("paseo-daemon-config-upstream-aw-first-");
    const secondHome = createTempDirSync("paseo-daemon-config-upstream-aw-second-");
    homes.push(firstHome, secondHome);
    const first = new DaemonConfigStore(firstHome, initialConfig());
    const second = new DaemonConfigStore(secondHome, initialConfig());

    await first.patch({ appendSystemPrompt: "first home only" });
    await second.patch({ browserTools: { enabled: true } });

    const firstPersisted = loadPersistedConfig(firstHome);
    const secondPersisted = loadPersistedConfig(secondHome);
    expect(firstPersisted.daemon?.appendSystemPrompt).toBe("first home only");
    expect(firstPersisted.daemon?.browserTools).toEqual(undefined);
    expect(secondPersisted.daemon?.browserTools?.enabled).toBe(true);
    expect(secondPersisted.daemon?.appendSystemPrompt).toEqual(undefined);
    expect(readFileSync(path.join(firstHome, "config.json"), "utf8")).toContain("first home only");
    expect(readFileSync(path.join(secondHome, "config.json"), "utf8")).not.toContain(
      "first home only",
    );
  });
});

function restartConfigFromPersisted(
  persisted: ReturnType<typeof loadPersistedConfig>,
): MutableDaemonConfig {
  return initialConfig({
    appendSystemPrompt: persisted.daemon?.appendSystemPrompt ?? "",
    browserTools: { enabled: persisted.daemon?.browserTools?.enabled ?? false },
  });
}
