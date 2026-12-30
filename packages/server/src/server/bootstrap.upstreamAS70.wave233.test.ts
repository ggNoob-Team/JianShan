import { describe, expect, test, vi } from "vitest";

import type { DaemonConfigStore } from "./daemon-config-store.js";
import { connectIdleRuntimeCleanupConfig, parseListenString } from "./bootstrap.js";
import { createStub } from "./test-utils/class-mocks.js";

describe("bootstrap live configuration and listen validation", () => {
  test("binds the cleanup toggle immediately and unsubscribes its field listener", () => {
    let listener: ((value: boolean | undefined) => void) | undefined;
    const setEnabled = vi.fn<(enabled: boolean) => void>();
    const store = createStub<DaemonConfigStore>({
      get: () => ({ idleRuntimeCleanup: false }),
      onFieldChange: (_path: string, handler: (value: boolean | undefined) => void) => {
        listener = handler;
        return () => {
          listener = undefined;
        };
      },
    });

    const unsubscribe = connectIdleRuntimeCleanupConfig(store, { setEnabled });
    expect(setEnabled).toHaveBeenNthCalledWith(1, false);
    expect(listener).toEqual(expect.any(Function));

    listener?.(true);
    listener?.(undefined);
    expect(setEnabled).toHaveBeenNthCalledWith(2, true);
    expect(setEnabled).toHaveBeenNthCalledWith(3, true);

    unsubscribe();
    expect(listener).toBeUndefined();
    expect(setEnabled).toHaveBeenCalledTimes(3);
  });

  test("enforces listen target syntax without opening or probing a listener", () => {
    expect(parseListenString("6767")).toEqual({
      type: "tcp",
      host: "127.0.0.1",
      port: 6767,
    });
    expect(parseListenString("[::1]:8080")).toEqual({
      type: "tcp",
      host: "::1",
      port: 8080,
    });
    expect(parseListenString("/tmp/paseo.sock")).toEqual({
      type: "socket",
      path: "/tmp/paseo.sock",
    });
    expect(() => parseListenString("C:\\paseo.sock")).toThrow(
      "Windows path is not a valid listen target",
    );
    expect(() => parseListenString("localhost:not-a-port")).toThrow(
      "Invalid port in listen string",
    );
  });
});
