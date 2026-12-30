import { writeFile } from "node:fs/promises";
import path from "node:path";
import { createTempDir } from "../../test-utils/temp-dir.js";
import pino from "pino";
import { expect, test } from "vitest";
import { PluginRuntime, type PluginPaseoSessionHost } from "./runtime.js";
import type { PluginSessionSocket } from "./session-socket.js";

const runtimes: PluginRuntime[] = [];

function sessionHost(): PluginPaseoSessionHost {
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
                serverId: "process-lane-b70g",
                hostname: "process-lane-b70g",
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

test("plugin-process boundary returns a schema error and remains usable after a bad RPC", async () => {
  const directory = await createTempDir("paseo-process-lane-b70g-");
  await writeFile(
    path.join(directory, "paseo-plugin.json"),
    JSON.stringify({ id: "process-lane" }),
  );
  await writeFile(
    path.join(directory, "index.server.ts"),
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
  const runtime = new PluginRuntime(pino({ level: "silent" }), "0.4.0", {
    sessionHost: sessionHost(),
  });
  runtimes.push(runtime);
  await runtime.startPlugin("process-lane", directory);

  await expect(runtime.invoke("process-lane", "lane.echo", 42)).rejects.toThrow();
  await expect(runtime.invoke("process-lane", "lane.echo", "valid")).resolves.toBe("VALID");
  expect(runtime.catalog().map((plugin) => plugin.id)).toEqual(["process-lane"]);
});
