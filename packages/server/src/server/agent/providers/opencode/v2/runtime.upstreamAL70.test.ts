import { expect, test, vi } from "vitest";

import type { V2Api } from "./api.js";
import type { SharedService } from "./shared-service.js";
import { V2Runtime } from "./runtime.js";
import { connectSharedService } from "./shared-service.js";
import { createTestLogger } from "../../../../../test-utils/test-logger.js";

vi.mock("./shared-service.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("./shared-service.js")>();
  return { ...original, connectSharedService: vi.fn() };
});

function notImplemented(): Promise<never> {
  throw new Error("Unexpected OpenCode API call in runtime test");
}

async function* noEvents(): AsyncGenerator<never> {}

function memoryClient(): V2Api {
  return {
    server: { info: notImplemented },
    shell: { list: notImplemented, remove: notImplemented },
    session: {
      create: notImplemented,
      get: notImplemented,
      list: notImplemented,
      active: notImplemented,
      remove: notImplemented,
      switchAgent: notImplemented,
      switchModel: notImplemented,
      environment: notImplemented,
      instructions: {
        entry: { list: notImplemented, put: notImplemented, remove: notImplemented },
      },
      prompt: notImplemented,
      command: notImplemented,
      compact: notImplemented,
      interrupt: notImplemented,
      revert: { stage: notImplemented, clear: notImplemented, commit: notImplemented },
      inbox: { list: notImplemented },
      form: { list: async () => [], reply: notImplemented, cancel: notImplemented },
    },
    plugin: { list: notImplemented },
    model: { list: notImplemented, default: notImplemented },
    provider: { list: notImplemented },
    agent: { list: notImplemented },
    command: { list: notImplemented },
    skill: { list: notImplemented },
    message: { list: notImplemented },
    mcp: { add: notImplemented, list: notImplemented },
    permission: { list: async () => [], reply: notImplemented },
    event: { subscribe: noEvents },
  };
}

function memoryService(label: string): SharedService & {
  exitedResolve: (error: Error) => void;
  calls: { stop: number; bind: string[]; unbind: string[]; refresh: string[] };
} {
  let exitedResolve!: (error: Error) => void;
  const calls = { stop: 0, bind: [], unbind: [], refresh: [] } as {
    stop: number;
    bind: string[];
    unbind: string[];
    refresh: string[];
  };
  const service: SharedService & { exitedResolve: (error: Error) => void; calls: typeof calls } = {
    client: memoryClient(),
    exited: new Promise<Error>((resolve) => {
      exitedResolve = resolve;
    }),
    stop: async () => {
      calls.stop += 1;
      exitedResolve(new Error(`${label} stopped`));
    },
    bindSession: async (sessionId, cwd) => {
      calls.bind.push(`${sessionId}:${cwd}`);
    },
    unbindSession: async (sessionId, cwd) => {
      calls.unbind.push(`${sessionId}:${cwd}`);
    },
    refreshLocation: async (cwd) => {
      calls.refresh.push(cwd);
    },
    exitedResolve,
    calls,
  };
  return service;
}

function installServices(services: SharedService[]) {
  vi.mocked(connectSharedService).mockClear();
  vi.mocked(connectSharedService).mockImplementation(async () => {
    const service = services.shift();
    if (!service) throw new Error("No memory service configured");
    return service;
  });
}

function runtime() {
  return new V2Runtime({
    logger: createTestLogger(),
    selection: { kind: "explicit", server: { url: "http://opencode.test" } },
  });
}

test("shares one explicit service across leases and makes retain/release idempotent", async () => {
  const service = memoryService("shared");
  installServices([service]);
  const instance = runtime();

  const first = await instance.acquire();
  const second = await instance.acquire();
  const retained = first.retain();

  expect(first.client).toBe(service.client);
  expect(second.client).toBe(first.client);
  expect(first.releaseStopsServer()).toBe(false);
  expect(second.releaseStopsServer()).toBe(false);
  await first.release();
  await first.release();
  expect(service.calls.stop).toBe(0);
  await second.release();
  expect(service.calls.stop).toBe(0);
  await retained.release();
  expect(service.calls.stop).toBe(0);
  await instance.shutdown();
  expect(service.calls.stop).toBe(1);
});

test("delegates session binding and location refresh through the public connection", async () => {
  const service = memoryService("bindings");
  installServices([service]);
  const instance = runtime();
  const connection = await instance.acquire();

  await connection.bindSession("session-1", "/tmp/workspace");
  await connection.unbindSession("session-1", "/tmp/workspace");
  await connection.refreshLocation("/tmp/workspace");

  expect(service.calls.bind).toEqual(["session-1:/tmp/workspace"]);
  expect(service.calls.unbind).toEqual(["session-1:/tmp/workspace"]);
  expect(service.calls.refresh).toEqual(["/tmp/workspace"]);
  await instance.shutdown();
});

test("stops all generations on shutdown and rejects later acquisition", async () => {
  const service = memoryService("shutdown");
  installServices([service]);
  const instance = runtime();
  const connection = await instance.acquire();

  await instance.shutdown();
  expect(service.calls.stop).toBe(1);
  await expect(connection.release()).resolves.toBeUndefined();
  await expect(instance.acquire()).rejects.toThrow("OpenCode runtime is closed");
});

test("clears a failed start so the next acquire can recover", async () => {
  const recovered = memoryService("recovered");
  vi.mocked(connectSharedService)
    .mockRejectedValueOnce(new Error("temporary service unavailable"))
    .mockResolvedValueOnce(recovered);
  const instance = runtime();

  await expect(instance.acquire()).rejects.toThrow("temporary service unavailable");
  const connection = await instance.acquire();
  expect(connection.client).toBe(recovered.client);
  await instance.shutdown();
  expect(recovered.calls.stop).toBe(1);
});

test("honors an already-aborted acquire signal before connecting", async () => {
  const service = memoryService("aborted");
  installServices([service]);
  const instance = runtime();
  const controller = new AbortController();
  controller.abort(new Error("caller canceled"));

  await expect(instance.acquire({ signal: controller.signal })).rejects.toThrow("caller canceled");
  expect(connectSharedService).toHaveBeenCalledTimes(0);
  await instance.shutdown();
});

test("reconnects through a new generation after the current service exits", async () => {
  const first = memoryService("first");
  const second = memoryService("second");
  installServices([first, second]);
  const instance = runtime();
  const firstConnection = await instance.acquire();

  first.exitedResolve(new Error("external server stopped"));
  await expect(firstConnection.exited).resolves.toMatchObject({
    message: "external server stopped",
  });
  await Promise.resolve();
  const secondConnection = await instance.acquire();

  expect(secondConnection.client).toBe(second.client);
  expect(connectSharedService).toHaveBeenCalledTimes(2);
  await firstConnection.release();
  expect(first.calls.stop).toBe(1);
  expect(second.calls.stop).toBe(0);
  await instance.shutdown();
  expect(first.calls.stop).toBe(1);
  expect(second.calls.stop).toBe(1);
});
