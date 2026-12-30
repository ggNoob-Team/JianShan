import { writeFile } from "node:fs/promises";
import path from "node:path";
import { createTempDir } from "../../test-utils/temp-dir.js";
import pino from "pino";
import { describe, expect, test } from "vitest";
import { PluginRuntime, type PluginPaseoSessionHost } from "./runtime.js";
import type { PluginSessionSocket } from "./session-socket.js";

const runtimes: PluginRuntime[] = [];

function createSessionHost(): PluginPaseoSessionHost {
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
                serverId: "runtime-lane-b70g",
                hostname: "runtime-lane-b70g",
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
}

function createRuntime(): PluginRuntime {
  const runtime = new PluginRuntime(pino({ level: "silent" }), "0.4.0", {
    sessionHost: createSessionHost(),
  });
  runtimes.push(runtime);
  return runtime;
}

async function createPlugin(id: string, source: string): Promise<string> {
  const directory = await createTempDir("paseo-runtime-lane-b70g-");
  await writeFile(path.join(directory, "paseo-plugin.json"), JSON.stringify({ id }));
  await writeFile(path.join(directory, "index.server.ts"), source);
  return directory;
}

describe("plugin runtime and process lane B70g", () => {
  test("rejects pending RPCs when a plugin is stopped before its handler resolves", async () => {
    const directory = await createPlugin(
      "pending-lane",
      `
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
const wait = defineRpc({ name: "lane.wait", input: z.string(), output: z.string() });
export default function contribute(server) {
  server.handle(wait, async () => await new Promise(() => {}));
  return () => {};
}
`,
    );
    const runtime = createRuntime();
    await runtime.startPlugin("pending-lane", directory);

    const pending = runtime.invoke("pending-lane", "lane.wait", "hold");
    const rejection = expect(pending).rejects.toThrow("Plugin stopped: pending-lane");
    await expect(runtime.stopPluginById("pending-lane")).resolves.toBe(true);
    await rejection;
    expect(runtime.catalog()).toEqual([]);
  });

  test("removes a crashed subprocess and notifies subscribers with its failure", async () => {
    const directory = await createPlugin(
      "crash-lane",
      `
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
const crash = defineRpc({ name: "lane.crash", input: z.string(), output: z.string() });
export default function contribute(server) {
  server.handle(crash, () => {
    process.exit(17);
    return "unreachable";
  });
  return () => {};
}
`,
    );
    const runtime = createRuntime();
    const notifications: Array<{ id: string; error?: string }> = [];
    runtime.subscribe((id, error) => notifications.push({ id, error }));
    await runtime.startPlugin("crash-lane", directory);

    await expect(runtime.invoke("crash-lane", "lane.crash", "boom")).rejects.toThrow(
      "Plugin process exited: crash-lane",
    );
    expect(runtime.catalog()).toEqual([]);
    expect(notifications).toEqual([
      { id: "crash-lane", error: "Plugin process exited: crash-lane" },
    ]);
  });
});
