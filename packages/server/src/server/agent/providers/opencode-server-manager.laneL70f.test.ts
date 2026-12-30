import { spawn } from "node:child_process";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import { describe, expect, it } from "vitest";

import { createTestLogger } from "../../../test-utils/test-logger.js";
import { OpenCodeEventConsumer } from "./opencode/event-consumer.js";
import {
  OpenCodeServerManager,
  type OpenCodeServerProcessSpawner,
} from "./opencode/server-manager.js";

const FAKE_SERVER_SCRIPT =
  'process.stdout.write("listening on\\n"); setInterval(() => undefined, 1000);';

function createManager(ports: number[]) {
  const spawnCalls: Array<{
    command: string;
    args: string[];
    cwd: string | URL | undefined;
    baseEnv: Record<string, string | undefined> | undefined;
  }> = [];
  const terminated: number[] = [];
  let nextPort = 0;
  const spawnServerProcess: OpenCodeServerProcessSpawner = (_command, _args, options) => {
    spawnCalls.push({
      command: _command,
      args: _args,
      cwd: options.cwd,
      baseEnv: options.baseEnv,
    });
    return spawn(process.execPath, ["-e", FAKE_SERVER_SCRIPT], {
      cwd: options.cwd,
      stdio: options.stdio,
      env: options.baseEnv,
    });
  };
  const manager = new OpenCodeServerManager({
    logger: createTestLogger(),
    baseEnv: { PATH: "/offline/bin", OPENCODE_CONFIG_CONTENT: '{"theme":"test"}' },
    portAllocator: async () => ports[nextPort++] ?? 0,
    resolveCommandPrefix: async () => ({ command: "opencode", args: ["--offline"] }),
    resolveHomeDir: () => "/tmp/opencode-lane-home",
    spawnServerProcess,
    createEventSource: (input) =>
      new OpenCodeEventConsumer({
        ...input,
        createClient: (baseUrl) =>
          createOpencodeClient({
            baseUrl,
            fetch: async () => new Response("offline", { status: 503 }),
          }),
      }),
    terminateProcess: async (child) => {
      if (typeof child.pid === "number") terminated.push(child.pid);
      child.kill("SIGTERM");
      return "terminated";
    },
  });
  return { manager, spawnCalls, terminated };
}

describe("OpenCode server manager offline generation lifecycle", () => {
  it("shares current generations, rotates new ones, and releases only at zero refs", async () => {
    const { manager, spawnCalls, terminated } = createManager([4811, 4812]);
    const first = await manager.acquireCurrent();
    const second = await manager.acquireCurrent();

    expect(first.server).toEqual({ port: 4811, url: "http://127.0.0.1:4811" });
    expect(second.events).toBe(first.events);
    expect(spawnCalls).toEqual([
      expect.objectContaining({
        command: "opencode",
        args: ["--offline", "serve", "--port", "4811"],
        cwd: "/tmp/opencode-lane-home",
      }),
    ]);
    expect(spawnCalls[0]?.baseEnv).toEqual(
      expect.objectContaining({
        PATH: "/offline/bin",
        OPENCODE_CONFIG_CONTENT: '{"theme":"test"}',
      }),
    );
    expect(first.environment.PATH).toBe("/offline/bin");
    await expect(first.release()).resolves.toBeUndefined();
    await first.release();
    expect(terminated).toHaveLength(0);
    await second.release();
    expect(terminated).toHaveLength(1);

    const rotated = await manager.acquireNew();
    expect(rotated.server.url).toBe("http://127.0.0.1:4812");
    await rotated.release();
    expect(terminated).toHaveLength(2);
    await manager.shutdown();
  });

  it("starts dedicated generations with isolated environment and supports existing lookup", async () => {
    const { manager, spawnCalls, terminated } = createManager([4821]);
    const dedicated = await manager.acquireDedicated({
      env: { PASEO_AGENT_ID: "agent-1", CUSTOM: "value" },
    });
    expect(dedicated.server.port).toBe(4821);
    expect(spawnCalls[0]?.cwd).toBe("/tmp/opencode-lane-home");

    const existing = manager.acquireExisting(dedicated.server.url);
    expect(existing?.server).toEqual(dedicated.server);
    expect(manager.acquireExisting("http://127.0.0.1:4999")).toBeNull();
    await dedicated.release();
    expect(terminated).toHaveLength(0);
    await existing?.release();
    expect(terminated).toHaveLength(1);
    await manager.shutdown();
  });
});
