import { EventEmitter } from "node:events";
import { describe, expect, test, vi } from "vitest";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { compileDirectoryPlugin } from "./compiler.js";
import { PluginRuntime, type PluginPaseoSessionHost } from "./runtime.js";
import type { PluginProcessMessage, PluginProcessRequest } from "./plugin-process-protocol.js";

vi.mock("./compiler.js", () => ({
  compileDirectoryPlugin: vi.fn(),
}));

const pluginDirectory = "/synthetic/plugin-directory";
const ready: Extract<PluginProcessMessage, { type: "ready" }> = {
  type: "ready",
  methods: [],
  subscriptions: [],
  providers: [],
  usageSources: [],
  tunnelProviders: [],
  hooks: [],
  worktreeManager: null,
};

class MemoryChild extends EventEmitter {
  connected = true;
  killed = false;
  readonly packets: PluginProcessRequest[] = [];
  sendFailure: Error | null = null;

  send(message: PluginProcessRequest, callback?: (error: Error | null) => void): boolean {
    this.packets.push(message);
    const failure = this.sendFailure;
    this.sendFailure = null;
    callback?.(failure);
    if (!failure && (message.type === "shutdown" || message.type === "paseo_close"))
      queueMicrotask(() => this.emit("close", 0, null));
    return !failure;
  }

  kill(): boolean {
    this.killed = true;
    this.connected = false;
    this.emit("close", null, "SIGTERM");
    return true;
  }

  disconnect(): void {
    this.connected = false;
  }

  reply(message: PluginProcessMessage): void {
    this.emit("message", message);
  }

  exit(code: number): void {
    this.connected = false;
    this.emit("close", code, null);
  }
}

function createHarness(options: { attachFailure?: Error } = {}) {
  const children: MemoryChild[] = [];
  let attachFailure = options.attachFailure ?? null;
  const attachPluginSocket: PluginPaseoSessionHost["attachPluginSocket"] = async (_id, _socket) => {
    if (attachFailure) {
      const failure = attachFailure;
      attachFailure = null;
      throw failure;
    }
    return { closed: Promise.resolve() };
  };
  const dependencyUnexpected = vi.fn<(pluginId: string, reason: string) => void>();
  const runtime = new PluginRuntime(createTestLogger(), "0.22.4", {
    sessionHost: {
      attachPluginSocket,
      sendPluginNotification: () => ({ status: "delivered" }),
    },
    spawnChild: () => {
      const child = new MemoryChild();
      children.push(child);
      return child;
    },
    onUnexpectedExit: dependencyUnexpected,
  });
  return { runtime, children, dependencyUnexpected };
}

async function start(
  runtime: PluginRuntime,
  children: MemoryChild[],
  pluginId: string,
): Promise<MemoryChild> {
  const existingChildren = children.length;
  const pending = runtime.startPlugin(pluginId, pluginDirectory);
  let child: MemoryChild | undefined;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    child = children[existingChildren];
    if (child?.packets.some((packet) => packet.type === "initialize")) break;
    await Promise.resolve();
  }
  if (!child) throw new Error("synthetic plugin child was not spawned");
  if (!child.packets.some((packet) => packet.type === "initialize")) {
    throw new Error("synthetic plugin initialization packet was not sent");
  }
  child.reply(ready);
  await pending;
  return child;
}

describe("plugin runtime lifecycle boundaries", () => {
  test("starts a synthetic plugin, exposes its catalog, and releases it on stop", async () => {
    vi.mocked(compileDirectoryPlugin).mockResolvedValue({
      manifest: { id: "synthetic", name: "Synthetic" },
      serverBundle: "server-bundle",
      clientBundle: "client-bundle",
    });
    const harness = createHarness();
    const child = await start(harness.runtime, harness.children, "synthetic");

    expect(harness.runtime.catalog()).toEqual([
      expect.objectContaining({ id: "synthetic", clientBundle: "client-bundle" }),
    ]);
    expect(() =>
      harness.runtime.bindPaseoSessionHost({
        attachPluginSocket: async () => ({ closed: Promise.resolve() }),
        sendPluginNotification: () => ({ status: "delivered" }),
      }),
    ).toThrow("Cannot replace the plugin session host while running");
    expect(await harness.runtime.stopPluginById("synthetic")).toBe(true);
    expect(child.packets.at(-1)?.type).toBe("shutdown");
    expect(harness.runtime.catalog()).toEqual([]);
    expect(await harness.runtime.stopPluginById("synthetic")).toBe(false);
  });

  test("cleans a failed attach and recovers on the next start", async () => {
    vi.mocked(compileDirectoryPlugin).mockResolvedValue({
      manifest: { id: "retry", name: "Retry" },
      serverBundle: "server-bundle",
      clientBundle: "client-bundle",
    });
    const harness = createHarness({ attachFailure: new Error("synthetic attach failure") });

    await expect(harness.runtime.startPlugin("retry", pluginDirectory)).rejects.toThrow(
      "synthetic attach failure",
    );
    expect(harness.children).toHaveLength(1);
    expect(harness.children[0]!.killed).toBe(true);
    expect(harness.runtime.catalog()).toEqual([]);

    await start(harness.runtime, harness.children, "retry");
    expect(harness.runtime.catalog().map((entry) => entry.id)).toEqual(["retry"]);
    await harness.runtime.stopAll();
    expect(harness.runtime.catalog()).toEqual([]);
  });

  test("notifies subscribers on unexpected exit and stops notifying after unsubscribe", async () => {
    vi.mocked(compileDirectoryPlugin).mockResolvedValue({
      manifest: { id: "exits", name: "Exits" },
      serverBundle: "server-bundle",
      clientBundle: "client-bundle",
    });
    const harness = createHarness();
    const listener = vi.fn<(pluginId: string, reason: string) => void>();
    const unsubscribe = harness.runtime.subscribeUnexpectedExit(listener);
    const child = await start(harness.runtime, harness.children, "exits");

    child.exit(17);
    await harness.runtime.drainEvents();
    expect(harness.dependencyUnexpected).toHaveBeenCalledTimes(1);
    expect(harness.dependencyUnexpected).toHaveBeenCalledWith(
      "exits",
      "Plugin process exited: exits",
    );
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith("exits", "Plugin process exited: exits");
    await vi.waitFor(() => expect(harness.runtime.catalog()).toEqual([]));

    unsubscribe();
    const secondChild = await start(harness.runtime, harness.children, "exits-again");
    secondChild.exit(18);
    await harness.runtime.drainEvents();
    expect(harness.dependencyUnexpected).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledTimes(1);
    await harness.runtime.stopAll();
  });
});
