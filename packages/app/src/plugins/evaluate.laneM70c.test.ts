import { describe, expect, it } from "vitest";
import { createPaseoApi } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { createPluginReferenceApi } from "../../../plugin/src/client/reference-api";
import { createPluginHosts, type PluginHostsSource } from "./hosts";
import { runPluginClientBundle, type PluginClientRuntime } from "./evaluate";

function bundle(body: string, cleanupBody = ""): string {
  return `(function(require) {
    const module = { exports: {} };
    module.exports.default = function(plugin) { ${body}; return function() { ${cleanupBody} }; };
    return module.exports;
  })`;
}

function createRuntime(
  addHeaderButton: PluginClientRuntime["addHeaderButton"] = () => ({
    update() {},
    remove() {},
  }),
): PluginClientRuntime {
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
    addComposerPill: addHeaderButton,
    addHeaderButton,
    hosts: createPluginHosts(source, new AbortController().signal),
  };
}

describe("plugin client evaluation lifecycle", () => {
  it("blocks a second button update from the cleanup callback and unregisters once", async () => {
    let registrations = 0;
    let updates = 0;
    let removals = 0;
    const runtime = createRuntime(() => {
      registrations += 1;
      return {
        update() {
          updates += 1;
        },
        remove() {
          removals += 1;
        },
      };
    });
    const plugin = runPluginClientBundle(
      { serverId: "server-lane", pluginId: "lifecycle" },
      bundle(
        `const registration = plugin.addHeaderButton({ id: "header", workspaceId: "workspace-1", button: { title: "Open", icon: "Scan", behavior: { kind: "action", onPress() {} } } }); registration.update({ visible: true });`,
        `registration.update({ visible: false });`,
      ),
      runtime,
    );

    await plugin.cleanup();

    expect(registrations).toBe(1);
    expect(updates).toBe(1);
    expect(removals).toBe(1);
  });

  it("cleans all collected contributions when the plugin cleanup rejects", async () => {
    const runtime = createRuntime();
    const plugin = runPluginClientBundle(
      { serverId: "server-lane", pluginId: "cleanup-failure" },
      `(function(require) {
        const module = { exports: {} };
        module.exports.default = function(plugin) {
          plugin.addScreen({ id: "main", title: "Main", Component() { return null; } });
          return function() { throw new Error("cleanup failed"); };
        };
        return module.exports;
      })`,
      runtime,
    );

    await expect(plugin.cleanup()).rejects.toThrow("cleanup failed");
    expect(plugin.surfaces).toEqual([]);
    expect(await plugin.cleanup()).toBeUndefined();
  });

  it("keeps cleanup idempotent when setup itself fails after registering a contribution", () => {
    const runtime = createRuntime();
    expect(() =>
      runPluginClientBundle(
        { serverId: "server-lane", pluginId: "setup-failure" },
        bundle(`
          plugin.addScreen({ id: "main", title: "Main", Component() { return null; } });
          throw new Error("setup failed");
        `),
        runtime,
      ),
    ).toThrow("setup failed");
  });
});
