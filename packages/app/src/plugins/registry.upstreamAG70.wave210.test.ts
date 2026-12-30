import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { PluginLocaleSource } from "@getpaseo/plugin/client/host";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { getPluginClientApi } from "./client-state/api";
import { createPluginHosts } from "./hosts";
import { PluginRegistry } from "./registry";

vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

vi.mock("./evaluate", () => ({
  runPluginClientBundle: () => ({ cleanup: async () => {} }),
}));

interface CatalogEntry {
  id: string;
  requirements?: { paseo?: string };
  clientBundle: string;
}

const audio = { play: async () => 0 };

function catalog(
  id: string,
  requirements: { paseo?: string } = { paseo: ">=1.0.0" },
): CatalogEntry {
  return {
    id,
    requirements,
    clientBundle: "(function() { return { default: function() { return function() {}; } }; })",
  };
}

function createLocaleSource(): PluginLocaleSource {
  return { getLocale: () => "en", subscribe: () => () => {} };
}

function createRegistry(isExecutionApproved: (serverId: string, pluginId: string) => boolean) {
  return new PluginRegistry({
    localeSource: createLocaleSource(),
    version: "1.0.0",
    isExecutionApproved,
    createRuntime: (installation) => ({
      hosts: createPluginHosts(
        {
          getHosts: () => [],
          getSnapshot: () => null,
          subscribeAll: () => () => {},
          subscribeHostList: () => () => {},
        },
        installation.lifetime.signal,
      ),
      paseo: getPluginClientApi(installation).paseo,
      i18n: installation.i18n,
      rpc: async () => {
        throw new Error("Unexpected RPC");
      },
      openScreen: () => {},
      openSurface: () => {},
      openSettings: () => {},
      openPanel: () => {},
      playAudio: async () => {},
      workspaceLayout: () => {
        throw new Error("workspace layout is not used");
      },
      composers: () => [],
      addComposerPill: () => ({ update() {}, remove() {} }),
      addHeaderButton: () => ({ update() {}, remove() {} }),
      subscribe: () => {
        throw new Error("subscriptions are not used");
      },
    }),
  });
}

const clients = new Set<DaemonClient>();

function client(): DaemonClient {
  const daemon = new DaemonClient({
    url: "ws://offline-plugin-registry.test",
    clientId: `plugin-registry-${clients.size + 1}`,
    reconnect: { enabled: false },
  });
  clients.add(daemon);
  return daemon;
}

afterEach(async () => {
  for (const daemon of clients) await daemon.close();
  clients.clear();
});

describe("plugin registry and client state public boundaries", () => {
  it("keeps installations isolated per host and preserves an unchanged host installation", () => {
    const registry = createRegistry(() => true);
    const hostAClient = client();
    const hostBClient = client();

    registry.installCatalog("host-a", [catalog("alpha")], { client: hostAClient, audio });
    registry.installCatalog("host-b", [catalog("beta")], { client: hostBClient, audio });
    const firstAlpha = registry.getSnapshot().find((plugin) => plugin.serverId === "host-a");
    if (!firstAlpha) throw new Error("Expected the host-a installation");
    firstAlpha.queryClient.setQueryData(["counter"], 7);

    registry.installCatalog("host-a", [catalog("alpha")], { client: client(), audio });

    const snapshot = registry.getSnapshot();
    expect(snapshot.map((plugin) => `${plugin.serverId}/${plugin.id}`)).toEqual([
      "host-a/alpha",
      "host-b/beta",
    ]);
    const preserved = snapshot.find((plugin) => plugin.serverId === "host-a");
    expect(preserved).toBe(firstAlpha);
    expect(preserved?.queryClient.getQueryData(["counter"])).toBe(7);
    expect(firstAlpha.lifetime.signal.aborted).toBe(false);
  });

  it("rejects disallowed and incompatible catalog entries while retaining accepted hosts", () => {
    const registry = createRegistry(
      (serverId, pluginId) => serverId === "host-a" && pluginId === "allowed",
    );

    registry.installCatalog("host-a", [catalog("allowed"), catalog("blocked")], {
      client: client(),
      audio,
    });
    registry.installCatalog("host-b", [catalog("future", { paseo: ">=99.0.0" })], {
      client: client(),
      audio,
    });

    expect(registry.getSnapshot().map((plugin) => `${plugin.serverId}/${plugin.id}`)).toEqual([
      "host-a/allowed",
    ]);
    expect(registry.getEvaluationError("host-a", "blocked")).toBeUndefined();
    expect(registry.getEvaluationError("host-b", "future")).toContain("99.0.0");
  });

  it("releases a host installation, query cache, and catalog status on removal", () => {
    const registry = createRegistry(() => true);
    registry.setCatalogStatus("host-a", "ready");
    registry.installCatalog("host-a", [catalog("alpha")], { client: client(), audio });
    const installation = registry.getSnapshot()[0];
    if (!installation) throw new Error("Expected a plugin installation");
    installation.queryClient.setQueryData(["cache"], "value");

    registry.removeHost("host-a");

    expect(registry.getSnapshot()).toEqual([]);
    expect(registry.getCatalogStatus("host-a")).toBe("loading");
    expect(installation.lifetime.signal.aborted).toBe(true);
    expect(installation.queryClient.getQueryData(["cache"])).toBeUndefined();
  });
});
