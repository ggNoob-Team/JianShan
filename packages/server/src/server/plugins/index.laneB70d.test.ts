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

const pluginSource = `
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
const echo = defineRpc({
  name: "index.echo",
  input: z.object({ value: z.string() }),
  output: z.string(),
});
export default function contribute(server) {
  server.handle(echo, ({ value }) => value.toUpperCase());
  return () => {};
}
`;

async function createPlugin(id: string): Promise<string> {
  const directory = await createTempDir("paseo-plugin-service-b70d-");
  await writeFile(path.join(directory, "paseo-plugin.json"), JSON.stringify({ id }));
  await writeFile(path.join(directory, "index.server.ts"), pluginSource);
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
                serverId: "service-lane-b70d",
                hostname: "service-lane-b70d",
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

describe("PluginService lane B70d", () => {
  test("installs, routes, disables, re-enables, and removes an offline directory plugin", async () => {
    const home = await createTempDir("paseo-plugin-service-home-b70d-");
    const directory = await createPlugin("service-lane");
    const service = new PluginService(pino({ level: "silent" }), createStore(home), "0.4.0");
    services.push(service);
    bindSessionHost(service);

    await service.start();
    const installed = await service.installDirectory({ path: directory });
    expect(installed).toMatchObject({
      id: "service-lane",
      path: directory,
      enabled: true,
      status: "running",
    });
    await expect(
      service.invokePluginRpc("service-lane", "index.echo", { value: "route" }),
    ).resolves.toBe("ROUTE");
    expect((await service.listPlugins()).map((plugin) => plugin.id)).toEqual(["service-lane"]);

    await expect(service.disablePlugin("service-lane")).resolves.toMatchObject({
      id: "service-lane",
      enabled: false,
      status: "disabled",
    });
    expect(service.catalog()).toEqual([]);
    await expect(
      service.invokePluginRpc("service-lane", "index.echo", { value: "route" }),
    ).rejects.toThrow("Plugin is not available: service-lane");

    await expect(service.enablePlugin("service-lane")).resolves.toMatchObject({
      id: "service-lane",
      enabled: true,
      status: "running",
    });
    await expect(
      service.invokePluginRpc("service-lane", "index.echo", { value: "again" }),
    ).resolves.toBe("AGAIN");

    await service.removePlugin("service-lane");
    expect(await service.listPlugins()).toEqual([]);
    expect(service.catalog()).toEqual([]);
  });

  test("reports a malformed plugin as failed until it is removed", async () => {
    const home = await createTempDir("paseo-plugin-service-failure-b70d-");
    const directory = await createPlugin("service-failure");
    await writeFile(
      path.join(directory, "index.server.ts"),
      "export default function contribute( {",
    );
    const service = new PluginService(pino({ level: "silent" }), createStore(home), "0.4.0");
    services.push(service);
    bindSessionHost(service);
    await service.start();

    await expect(service.installDirectory({ path: directory })).rejects.toThrow();
    expect(await service.listPlugins()).toEqual([
      expect.objectContaining({
        id: "service-failure",
        path: directory,
        enabled: true,
        status: "failed",
        error: expect.stringContaining("Build failed with 1 error"),
      }),
    ]);
    expect(service.catalog()).toEqual([]);

    await service.removePlugin("service-failure");
    expect(await service.listPlugins()).toEqual([]);
    expect(service.catalog()).toEqual([]);
  });
});
