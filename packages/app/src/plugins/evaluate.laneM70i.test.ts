import { describe, expect, it } from "vitest";
import { createPaseoApi } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { createPluginReferenceApi } from "../../../plugin/src/client/reference-api";
import { createPluginHosts, type PluginHostsSource } from "./hosts";
import { runPluginClientBundle, type PluginClientRuntime } from "./evaluate";

function runtime(): PluginClientRuntime {
  const source: PluginHostsSource = {
    getHosts: () => [],
    getSnapshot: () => null,
    subscribeAll: () => () => {},
    subscribeHostList: () => () => {},
  };
  const paseo = createPaseoApi(
    new DaemonClient({
      url: "ws://evaluate-lane",
      clientId: "evaluate-lane",
      reconnect: { enabled: false },
    }),
  );
  const pluginPaseo = createPluginReferenceApi({
    paseo,
    resolveHost: () => paseo,
    readProject: () => null,
    navigation: {
      openWorkspace() {},
      openAgent() {},
      openTerminal() {},
      openProject() {},
    },
  });
  return {
    i18n: new PluginTranslationRuntime({ getLocale: () => "en", subscribe: () => () => {} }),
    paseo: pluginPaseo,
    rpc: async () => {
      throw new Error("RPC is not part of this test");
    },
    openSettings() {},
    openScreen() {},
    openSurface() {},
    openPanel() {},
    composers: () => [],
    workspaceLayout: () => ({
      workspaceId: "workspace-lane",
      open: () => {
        throw new Error("Workspace layout is not part of this test");
      },
      focus() {},
      close() {},
      move: () => {
        throw new Error("Workspace layout is not part of this test");
      },
      closePane() {},
      explorer: { show() {}, hide() {}, toggle() {} },
      get: () => ({
        panes: [],
        tabs: [],
        activePaneId: null,
        focusedPaneId: null,
        focusedTabId: null,
        explorer: { visible: false, activeTabId: null },
      }),
      subscribe: () => () => {},
    }),
    subscribe: () =>
      Object.assign(() => {}, {
        ready: Promise.resolve(),
        release: async () => {},
        subscriptionId: null,
      }),
    playAudio: async () => {},
    addComposerPill: () => ({ update() {}, remove() {} }),
    addHeaderButton: () => ({ update() {}, remove() {} }),
    hosts: createPluginHosts(source, new AbortController().signal),
  };
}

function bundle(body: string, cleanup = ""): string {
  return `(function(require) {
    const module = { exports: {} };
    module.exports.default = function(plugin) { ${body}; return async function() { ${cleanup} }; };
    return module.exports;
  })`;
}

describe("plugin client bundle evaluation recovery", () => {
  it("publishes registration changes only after setup and removes them during cleanup", async () => {
    let changes = 0;
    const plugin = runPluginClientBundle(
      { serverId: "server-lane", pluginId: "surface" },
      bundle(`plugin.addScreen({ id: "main", title: "Main", Component() { return null; } });`),
      runtime(),
      () => {
        changes += 1;
      },
    );

    expect(plugin.surfaces.map((surface) => surface.id)).toEqual(["main"]);
    expect(changes).toBe(0);
    await plugin.cleanup();
    expect(plugin.surfaces).toEqual([]);
    expect(changes).toBe(1);
  });

  it("releases button adapters and contributions when setup throws", () => {
    let activeButtons = 0;
    const base = runtime();
    const pluginRuntime: PluginClientRuntime = {
      ...base,
      addHeaderButton: () => {
        activeButtons += 1;
        return {
          update() {},
          remove() {
            activeButtons -= 1;
          },
        };
      },
    };

    expect(() =>
      runPluginClientBundle(
        { serverId: "server-lane", pluginId: "broken" },
        bundle(`
          plugin.addHeaderButton({ id: "header", workspaceId: "workspace", button: { title: "Header", icon: "Scan", behavior: { kind: "action", onPress() {} } } });
          plugin.addScreen({ id: "main", title: "Main", Component() { return null; } });
          throw new Error("setup failed");
        `),
        pluginRuntime,
      ),
    ).toThrow("setup failed");
    expect(activeButtons).toBe(0);
  });

  it("waits for an asynchronous cleanup and makes a stopped button inert", async () => {
    let updates = 0;
    const base = runtime();
    const pluginRuntime: PluginClientRuntime = {
      ...base,
      addHeaderButton: () => ({
        update() {
          updates += 1;
        },
        remove() {},
      }),
    };
    const plugin = runPluginClientBundle(
      { serverId: "server-lane", pluginId: "async-cleanup" },
      bundle(
        `const registration = plugin.addHeaderButton({ id: "header", workspaceId: "workspace", button: { title: "Header", icon: "Scan", behavior: { kind: "action", onPress() {} } } }); registration.update({ visible: true });`,
        `await new Promise((resolve) => { globalThis.__releaseCleanup = resolve; }); registration.update({ visible: false });`,
      ),
      pluginRuntime,
    );

    const pending = plugin.cleanup();
    registrationUpdateCheck(updates);
    await Promise.resolve();
    const release = Reflect.get(globalThis, "__releaseCleanup");
    if (typeof release !== "function") throw new Error("Expected cleanup to be pending");
    release();
    await pending;
    Reflect.deleteProperty(globalThis, "__releaseCleanup");
    expect(updates).toBe(1);
  });
});

function registrationUpdateCheck(updates: number): void {
  expect(updates).toBe(1);
}
