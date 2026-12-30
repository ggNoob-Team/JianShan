import { createPaseoApi } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import { createPluginReferenceApi } from "@getpaseo/plugin/client/host";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { runPluginClientBundle, type PluginClientRuntime } from "./evaluate";

vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});

const daemon = new DaemonClient({
  url: "ws://evaluate-wave233.test",
  clientId: "evaluate-wave233",
  reconnect: { enabled: false },
});
const paseo = createPaseoApi(daemon);
const pluginPaseo: PluginPaseoApi = createPluginReferenceApi({
  paseo,
  resolveHost: () => paseo,
  readProject: () => null,
  navigation: {
    openWorkspace: () => {},
    openAgent: () => {},
    openProject: () => {},
    openTerminal: () => {},
  },
});

function bundle(body: string): string {
  return `(function(require) { const module = { exports: {} }; module.exports.default = function(plugin) { ${body} return function() {}; }; return module.exports; })`;
}

const baseRuntime: PluginClientRuntime = {
  paseo: pluginPaseo,
  playAudio: async () => {
    throw new Error("Unexpected audio");
  },
  i18n: { locale: "en", t: () => "" },
  rpc: async () => {
    throw new Error("Unexpected RPC");
  },
  openSettings: () => {},
  openScreen: () => {},
  openSurface: () => {},
  openPanel: () => {},
  composers: () => [],
  workspaceLayout: () => {
    throw new Error("Unexpected layout");
  },
  addComposerPill: () => ({ update() {}, remove() {} }),
  addHeaderButton: () => ({ update() {}, remove() {} }),
  subscribe: () => {
    throw new Error("Unexpected subscription");
  },
  hosts: {
    getSnapshot: () => [],
    subscribe: () => () => {},
    getPaseoClient: () => paseo,
  },
};

afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  await paseo.dispose();
  vi.unstubAllGlobals();
});

it("releases collected resources even when entry cleanup rejects, then allows a fresh install", async () => {
  const plugin = runPluginClientBundle(
    { serverId: "host-wave233", pluginId: "cleanup-error" },
    bundle(`
      plugin.addScreen({ id: "screen", title: "Screen", Component() { return null; } });
      return async function() { throw new Error("cleanup failed"); };
    `),
    baseRuntime,
  );

  await expect(plugin.cleanup()).rejects.toThrow("cleanup failed");
  expect(plugin.surfaces).toEqual([]);

  const replacement = runPluginClientBundle(
    { serverId: "host-wave233", pluginId: "cleanup-error" },
    bundle(
      `plugin.addScreen({ id: "replacement", title: "Replacement", Component() { return null; } });`,
    ),
    baseRuntime,
  );
  expect(replacement.surfaces.map((surface) => surface.id)).toEqual(["replacement"]);
  await replacement.cleanup();
});

it("keeps registrations alive during async cleanup and completes release once the promise resolves", async () => {
  let resolveCleanup!: () => void;
  const pendingCleanup = new Promise<void>((resolve) => {
    resolveCleanup = resolve;
  });
  const plugin = runPluginClientBundle(
    { serverId: "host-wave233", pluginId: "async-cleanup" },
    bundle(`
      plugin.addSettingsScreen({ id: "settings", title: "Settings", icon: "Settings", Component() { return null; } });
      return function() { return globalThis.__cleanupPromise; };
    `),
    baseRuntime,
  );
  Reflect.set(globalThis, "__cleanupPromise", pendingCleanup);

  const cleanup = plugin.cleanup();
  expect(plugin.settingsScreens.map((screen) => screen.id)).toEqual(["settings"]);
  resolveCleanup();
  await cleanup;

  expect(plugin.settingsScreens).toEqual([]);
  Reflect.deleteProperty(globalThis, "__cleanupPromise");
});

it("preserves the original setup failure while removing contributions registered before the failure", () => {
  const onChange = vi.fn();
  expect(() =>
    runPluginClientBundle(
      { serverId: "host-wave233", pluginId: "setup-failure" },
      bundle(`
        plugin.addSidebarView({ id: "before-failure", title: "Before", Component() { return null; } });
        throw new Error("setup failed");
      `),
      baseRuntime,
      onChange,
    ),
  ).toThrow("setup failed");
  expect(onChange).not.toHaveBeenCalled();
});
