import { expect, test, vi } from "vitest";

import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { OmpCliRuntime } from "./cli-runtime.js";

interface MemoryLaunch {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  wrap?: readonly [string, ...string[]];
}

interface MemoryProcessState {
  commands: Array<Record<string, unknown>>;
  processCloseCalls: number;
  extensionCleanupCalls: number;
  listeners: Array<(message: Record<string, unknown>) => void>;
  exits: Array<(exit: { error: Error; stopTimedOut: boolean }) => void>;
  failNextRequest: boolean;
}

const launches: MemoryLaunch[] = [];

const state: MemoryProcessState = {
  commands: [],
  processCloseCalls: 0,
  extensionCleanupCalls: 0,
  listeners: [],
  exits: [],
  failNextRequest: false,
};

vi.mock("../jsonl-rpc-process.js", () => ({
  JSONL_RPC_NO_TIMEOUT: null,
  JsonlRpcProcess: class {
    constructor(options: { launch: MemoryLaunch }) {
      launches.push(options.launch);
    }
    onMessage(callback: (message: Record<string, unknown>) => void) {
      state.listeners.push(callback);
      return () => {
        const index = state.listeners.indexOf(callback);
        if (index >= 0) state.listeners.splice(index, 1);
      };
    }
    onExit(callback: (exit: { error: Error; stopTimedOut: boolean }) => void) {
      state.exits.push(callback);
      return () => {};
    }
    startRequest(command: Record<string, unknown>) {
      state.commands.push(command);
      let response: Record<string, unknown>;
      if (command.type === "get_available_commands")
        response = {
          commands: [{ name: "review", description: "Review code", argumentHint: "path" }],
        };
      else if (command.type === "prompt") response = { accepted: true, turnId: "turn-1" };
      else response = {};
      return { id: `request-${state.commands.length}`, promise: Promise.resolve(response) };
    }
    request(command: Record<string, unknown>) {
      state.commands.push(command);
      if (state.failNextRequest) {
        state.failNextRequest = false;
        return Promise.reject(new Error("memory RPC failure"));
      }
      if (command.type === "get_available_commands")
        return Promise.resolve({
          commands: [{ name: "review", description: "Review code", argumentHint: "path" }],
        });
      return Promise.resolve(command.type === "get_state" ? { sessionId: "session-1" } : {});
    }
    async close() {
      state.processCloseCalls += 1;
    }
  },
}));

vi.mock("./protocol-session.js", () => ({
  establishOmpProtocol: async () => undefined,
}));

vi.mock("./integration-extension.js", () => ({
  createOmpIntegrationExtensionFile: async () => ({
    path: "/tmp/memory-paseo-integration.mjs",
    cleanup: async () => {
      state.extensionCleanupCalls += 1;
    },
  }),
}));

function resetState(): void {
  state.commands.length = 0;
  state.processCloseCalls = 0;
  state.extensionCleanupCalls = 0;
  state.listeners.length = 0;
  state.exits.length = 0;
  state.failNextRequest = false;
  launches.length = 0;
}

test("projects launch configuration, environment, and extension arguments into a memory runtime", async () => {
  resetState();
  const runtime = new OmpCliRuntime({
    logger: createTestLogger(),
    command: ["omp-test", "--stdio"],
    runtimeSettings: { env: { OMP_PROFILE: "review" } },
  });

  const session = await runtime.startSession({
    cwd: "/tmp/project",
    model: "test/model",
    systemPrompt: "Be concise",
    extraArgs: ["--verbose"],
  });

  expect(launches).toEqual([
    {
      command: "omp-test",
      args: [
        "--stdio",
        "--mode",
        "rpc",
        "--verbose",
        "--extension",
        "/tmp/memory-paseo-integration.mjs",
        "--model",
        "test/model",
      ],
      cwd: "/tmp/project",
      env: expect.objectContaining({ OMP_PROFILE: "review" }),
      wrap: undefined,
    },
  ]);
  expect(session.environment).toEqual(expect.objectContaining({ OMP_PROFILE: "review" }));
  await session.close();
  expect(state.processCloseCalls).toBe(1);
  expect(state.extensionCleanupCalls).toBe(1);
});

test("routes prompt and command RPCs, exposes parsed commands, and emits protocol events", async () => {
  resetState();
  const runtime = new OmpCliRuntime({
    logger: createTestLogger(),
    command: ["omp-test"],
  });
  const session = await runtime.startSession({ cwd: "/tmp/project" });
  const events: unknown[] = [];
  const stop = session.onEvent((event) => events.push(event));
  state.listeners.forEach((listener) => listener({ type: "agent_start" }));
  await expect(session.prompt({ message: "inspect", images: [] })).resolves.toEqual({
    requestId: "request-1",
    accepted: true,
    turnId: "turn-1",
  });
  await expect(session.getCommands()).resolves.toEqual([
    { name: "review", description: "Review code", argumentHint: "path" },
  ]);
  expect(events).toEqual([{ type: "agent_start" }]);
  stop();
  await session.close();
});

test("recovers a rejected RPC request and forwards close cleanup on each close call", async () => {
  resetState();
  const runtime = new OmpCliRuntime({ logger: createTestLogger(), command: ["omp-test"] });
  const session = await runtime.startSession({ cwd: "/tmp/project" });
  state.failNextRequest = true;
  await expect(session.getCommands()).rejects.toThrow("memory RPC failure");
  await expect(session.getCommands()).resolves.toEqual([
    { name: "review", description: "Review code", argumentHint: "path" },
  ]);
  await session.close();
  expect(state.processCloseCalls).toBe(1);
  expect(state.extensionCleanupCalls).toBe(1);
  await session.close();
  expect(state.processCloseCalls).toBe(2);
  expect(state.extensionCleanupCalls).toBe(2);
});

test("honors a caller abort before starting and cleans the generated extension", async () => {
  resetState();
  const controller = new AbortController();
  controller.abort(new Error("caller canceled"));
  const runtime = new OmpCliRuntime({
    logger: createTestLogger(),
    command: ["omp-test"],
  });

  await expect(
    runtime.startSession({ cwd: "/tmp/project", signal: controller.signal }),
  ).rejects.toThrow("caller canceled");
  expect(state.processCloseCalls).toBe(0);
  expect(state.extensionCleanupCalls).toBe(1);
});
