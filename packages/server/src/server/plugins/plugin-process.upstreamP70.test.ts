import { describe, expect, test, vi } from "vitest";
import type { PluginProcessMessage, PluginProcessRequest } from "./plugin-process-protocol.js";
import { createPluginWorker } from "./plugin-process.js";

describe("plugin process worker offline protocol", () => {
  test("correlates an unknown RPC request and releases the channel on shutdown", async () => {
    let receive: ((message: PluginProcessRequest) => void) | undefined;
    const sent: PluginProcessMessage[] = [];
    const disconnect = vi.fn();
    const worker = createPluginWorker({
      channel: {
        send: (message, callback) => {
          sent.push(message);
          callback?.();
        },
        onMessage: (handler) => {
          receive = handler;
          return () => undefined;
        },
        disconnect,
      },
      contribute: () => () => undefined,
    });

    receive?.({ type: "invoke", requestId: "request-1", method: "missing.method", input: {} });
    await vi.waitFor(() => {
      expect(sent).toContainEqual({
        type: "error",
        requestId: "request-1",
        error: "Unknown RPC method: missing.method",
      });
    });
    await worker.shutdown();
    await worker.shutdown();
    expect(disconnect).toHaveBeenCalledOnce();
  });
});
