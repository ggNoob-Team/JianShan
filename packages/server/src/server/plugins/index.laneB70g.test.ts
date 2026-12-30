import { writeFile } from "node:fs/promises";
import path from "node:path";
import { createTempDir } from "../../test-utils/temp-dir.js";
import pino from "pino";
import { describe, expect, test } from "vitest";
import { DaemonConfigStore } from "../daemon-config-store.js";
import { PluginService } from "./index.js";
import type { PluginPaseoSessionHost } from "./runtime.js";
import type { PluginSessionSocket } from "./session-socket.js";

const services: PluginService[] = [];

async function createPlugin(id: string, source: string): Promise<string> {
  const directory = await createTempDir("paseo-index-lane-b70g-");
  await writeFile(path.join(directory, "paseo-plugin.json"), JSON.stringify({ id }));
  await writeFile(path.join(directory, "index.server.ts"), source);
  return directory;
}

function createStore(home: string): DaemonConfigStore {
  return new DaemonConfigStore(home, {
    mcp: { injectIntoAgents: true },
    browserTools: { enabled: false },
    providers: {},
    metadataGeneration: { providers: [] },
    autoArchiveAfterMerge: false,
    enableTerminalAgentHooks: false,
    appendSystemPrompt: "",
    pluginsEnabled: true,
    plugins: {},
  });
}

function bindSessionHost(service: PluginService): void {
  const sessionHost: PluginPaseoSessionHost = {
    async attachPluginSocket(_pluginId: string, socket: PluginSessionSocket) {
      const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
      socket.on("message", (data) => {
        if (typeof data !== "string") return;
        socket.send(
          JSON.stringify({
            type: "session",
            message: {
              type: "status",
              payload: {
                status: "server_info",
                serverId: "index-lane-b70g",
                hostname: "index-lane-b70g",
                version: "0.4.0",
                features: {},
              },
            },
          }),
        );
      });
      return { closed };
    },
    sendPluginNotification: () => ({ status: "delivered" }),
  };
  service.bindPaseoSessionHost(sessionHost);
}

describe("PluginService lane B70g", () => {
  test("disables a running plugin and restarts it after explicit re-enable", async () => {
    const home = await createTempDir("paseo-index-home-b70g-");
    const directory = await createPlugin(
      "global-lane",
      `
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
const echo = defineRpc({ name: "lane.echo", input: z.string(), output: z.string() });
export default function contribute(server) {
  server.handle(echo, (value) => value.toUpperCase());
  return () => {};
}
`,
    );
    const store = createStore(home);
    await store.patch({
      plugins: { "global-lane": { source: "directory", path: directory, enabled: true } },
    });
    const service = new PluginService(pino({ level: "silent" }), store, "0.4.0");
    services.push(service);
    bindSessionHost(service);

    await service.start();
    await expect(service.invokePluginRpc("global-lane", "lane.echo", "before")).resolves.toBe(
      "BEFORE",
    );

    await expect(service.disablePlugin("global-lane")).resolves.toMatchObject({
      id: "global-lane",
      enabled: false,
      status: "disabled",
    });
    expect(service.catalog()).toEqual([]);

    await service.enablePlugin("global-lane");
    await expect(service.invokePluginRpc("global-lane", "lane.echo", "after")).resolves.toBe(
      "AFTER",
    );
    expect(service.catalog().map((plugin) => plugin.id)).toEqual(["global-lane"]);
  });

  test("does not leave a configured route after a startup failure is removed", async () => {
    const home = await createTempDir("paseo-index-failure-b70g-");
    const directory = await createPlugin("failure-lane", "export default function contribute( {");
    const service = new PluginService(pino({ level: "silent" }), createStore(home), "0.4.0");
    services.push(service);
    bindSessionHost(service);
    await service.start();

    await expect(service.installDirectory({ path: directory })).rejects.toThrow();
    expect(await service.listPlugins()).toEqual([
      expect.objectContaining({ id: "failure-lane", status: "failed", enabled: true }),
    ]);
    expect(service.catalog()).toEqual([]);
    await service.removePlugin("failure-lane");
    expect(await service.listPlugins()).toEqual([]);
  });
});
