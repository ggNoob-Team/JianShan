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
  url: "ws://evaluate-upstream-ag.test",
  clientId: "evaluate-upstream-ag",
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

function runtime(overrides: Partial<PluginClientRuntime> = {}): PluginClientRuntime {
  const base: PluginClientRuntime = {
    paseo: pluginPaseo,
    playAudio: async () => {
      throw new Error("Unexpected audio");
    },
    i18n: { locale: "en", t: () => "" },
    rpc: async () => {
      throw new Error("Unexpected plugin RPC");
    },
    openSettings: () => {},
    openScreen: () => {},
    openSurface: () => {},
    openPanel: () => {},
    composers: () => [],
    workspaceLayout: () => {
      throw new Error("Unexpected workspace layout");
    },
    addComposerPill: () => ({ update() {}, remove() {} }),
    addHeaderButton: () => ({ update() {}, remove() {} }),
    subscribe: () => {
      throw new Error("Unexpected plugin subscription");
    },
    hosts: {
      getSnapshot: () => [],
      subscribe: () => () => {},
      getPaseoClient: () => paseo,
    },
  };
  return { ...base, ...overrides };
}

afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  await paseo.dispose();
  vi.unstubAllGlobals();
});

it("collects installed surfaces and releases every registration through the returned cleanup", async () => {
  const plugin = runPluginClientBundle(
    { serverId: "host-evaluate", pluginId: "resources" },
    bundle(`
      plugin.addScreen({ id: "screen", title: "Screen", Component() { return null; } });
      plugin.addSettingsScreen({ id: "settings", title: "Settings", icon: "Settings", Component() { return null; } });
    `),
    runtime(),
  );
  const screen = plugin.surfaces[0];
  const settings = plugin.settingsScreens[0];
  expect(screen?.id).toBe("screen");
  expect(settings?.id).toBe("settings");

  const removeScreen = vi.spyOn(plugin.surfaces, "splice");
  const removeSettings = vi.spyOn(plugin.settingsScreens, "splice");
  await plugin.cleanup();

  expect(removeScreen).toHaveBeenCalled();
  expect(removeSettings).toHaveBeenCalled();
  expect(plugin.surfaces).toEqual([]);
  expect(plugin.settingsScreens).toEqual([]);
});

it("cleans a runtime registration when setup fails and preserves the original setup error", () => {
  let removed = 0;
  const setupError = new Error("synthetic setup failure");
  const addHeaderButton = () => ({
    update() {},
    remove: () => {
      removed += 1;
    },
  });

  expect(() =>
    runPluginClientBundle(
      { serverId: "host-evaluate", pluginId: "failed-setup" },
      bundle(`
        plugin.addHeaderButton({ id: "header", workspaceId: "workspace", button: { title: "Header", icon: "Scan", behavior: { kind: "action", onPress() {} } } });
        throw new Error("synthetic setup failure");
      `),
      runtime({ addHeaderButton }),
    ),
  ).toThrow(setupError.message);
  expect(removed).toBe(1);
});

it("makes cleanup idempotent and ignores updates after the installation has stopped", async () => {
  let updates = 0;
  let removals = 0;
  const registration = {
    update: () => {
      updates += 1;
    },
    remove: () => {
      removals += 1;
    },
  };
  const plugin = runPluginClientBundle(
    { serverId: "host-evaluate", pluginId: "stopped" },
    bundle(`
      plugin.addHeaderButton({ id: "header", workspaceId: "workspace", button: { title: "Header", icon: "Scan", behavior: { kind: "action", onPress() {} } } });
    `),
    runtime({ addHeaderButton: () => registration }),
  );

  await plugin.cleanup();
  await plugin.cleanup();
  registration.update();

  expect(removals).toBe(1);
  expect(updates).toBe(1);
});
