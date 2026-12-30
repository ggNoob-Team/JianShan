import { writeFile } from "node:fs/promises";
import path from "node:path";
import { createTempDir } from "../../test-utils/temp-dir.js";
import pino from "pino";
import { describe, expect, test } from "vitest";
import { PluginRuntime, type PluginPaseoSessionHost } from "./runtime.js";
import type { PluginSessionSocket } from "./session-socket.js";

const runtimes: PluginRuntime[] = [];

const pluginSource = `
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
const echo = defineRpc({
  name: "lane.echo",
  input: z.object({ value: z.string() }),
  output: z.string(),
});
export default function contribute(server) {
  server.handle(echo, ({ value }) => {
    console.log("lane rpc handled");
    return value.toUpperCase();
  });
  return () => {};
}
`;

async function createPlugin(id: string, source: string): Promise<string> {
  const directory = await createTempDir("paseo-runtime-plugin-b70d-");
  await writeFile(path.join(directory, "paseo-plugin.json"), JSON.stringify({ id }));
  await writeFile(path.join(directory, "index.server.ts"), source);
  return directory;
}

function createSessionHost(version: string): PluginPaseoSessionHost {
  return {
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
                serverId: "lane-b70d",
                hostname: "lane-b70d",
                version,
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
}

function createRuntime(): PluginRuntime {
  const runtime = new PluginRuntime(pino({ level: "silent" }), "0.4.0", {
    sessionHost: createSessionHost("0.4.0"),
  });
  runtimes.push(runtime);
  return runtime;
}

describe("plugin runtime and process lane B70d", () => {
  test("loads a local subprocess, routes an RPC, captures logs, and unloads it", async () => {
    const directory = await createPlugin("runtime-lane", pluginSource);
    const runtime = createRuntime();

    await runtime.startPlugin("runtime-lane", directory);
    expect(runtime.catalog()).toEqual([
      {
        id: "runtime-lane",
        clientBundle: "",
        clientBundleHash: expect.any(String),
        requirements: undefined,
      },
    ]);
    await expect(runtime.invoke("runtime-lane", "lane.echo", { value: "offline" })).resolves.toBe(
      "OFFLINE",
    );
    expect(runtime.getLogs("runtime-lane").map((entry) => entry.message)).toEqual(
      expect.arrayContaining(["[paseo] Loading plugin", "[paseo] Plugin ready"]),
    );

    await expect(runtime.stopPluginById("runtime-lane")).resolves.toBe(true);
    await expect(runtime.stopPluginById("runtime-lane")).resolves.toBe(false);
    expect(runtime.catalog()).toEqual([]);
    await expect(runtime.invoke("runtime-lane", "lane.echo", { value: "offline" })).rejects.toThrow(
      "Plugin is not available: runtime-lane",
    );
  });

  test("recovers after a failed compile without retaining a broken route", async () => {
    const directory = await createPlugin("recover-lane", "export default function contribute( {");
    const runtime = createRuntime();

    await expect(runtime.startPlugin("recover-lane", directory)).rejects.toThrow();
    expect(runtime.catalog()).toEqual([]);
    await writeFile(path.join(directory, "index.server.ts"), pluginSource);

    await runtime.startPlugin("recover-lane", directory);
    await expect(runtime.invoke("recover-lane", "lane.echo", { value: "recovered" })).resolves.toBe(
      "RECOVERED",
    );
    expect(runtime.catalog().map((plugin) => plugin.id)).toEqual(["recover-lane"]);
  });
});
