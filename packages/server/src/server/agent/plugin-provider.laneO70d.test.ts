import type {
  ProviderConnection,
  ProviderEvent,
  ProviderInput,
  ProviderRegistration,
} from "@getpaseo/plugin/server/provider";
import { describe, expect, test } from "vitest";

import { createTestLogger } from "../../test-utils/test-logger.js";
import type { AgentSession, AgentStreamEvent } from "./agent-sdk-types.js";
import { PluginAgentClientRegistry } from "./plugin-provider.js";

const CAPABILITIES = [
  "prompt.message",
  "prompt.command",
  "prompt.steer",
  "session.configure",
  "session.list",
  "session.persistence",
  "session.archive",
  "session.unarchive",
  "session.revert.conversation",
  "permission",
] as const;

interface ProviderHarnessOptions {
  capabilities?: readonly string[];
  onInput?: (
    input: ProviderInput,
    emit: (event: ProviderEvent) => void,
  ) => Promise<boolean> | boolean;
}

interface ProviderHarness {
  registration: ProviderRegistration;
  inputs: ProviderInput[];
  emit(event: ProviderEvent): void;
  closeCount(): number;
}

function createProviderHarness(harnessOptions: ProviderHarnessOptions = {}): ProviderHarness {
  let listener: ((event: ProviderEvent) => void) | null = null;
  let closeCalls = 0;
  const inputs: ProviderInput[] = [];
  const capabilities = harnessOptions.capabilities ?? CAPABILITIES;
  const emit = (event: ProviderEvent): void => listener?.(event);

  const connection: ProviderConnection = {
    version: 1,
    capabilities,
    async send(input) {
      inputs.push(input);
      if (await harnessOptions.onInput?.(input, emit)) return;

      if (input.type === "catalog") {
        emit({
          type: "catalog",
          requestId: input.requestId,
          catalog: {
            models: [
              {
                id: "model-main",
                label: "Main model",
                thinkingOptions: [{ id: "fast", label: "Fast", isDefault: true }],
              },
            ],
            modes: [{ id: "build", label: "Build" }],
            thinkingOptions: [{ id: "deep", label: "Deep" }],
            defaultModel: "model-main",
            defaultMode: "build",
            defaultThinkingOption: "deep",
          },
        });
        return;
      }

      if (input.type === "sessions") {
        emit({
          type: "sessions",
          requestId: input.requestId,
          sessions: [
            {
              persistence: { version: 1, data: { providerSession: "archived-1" } },
              cwd: "/offline/project",
              title: "Archived work",
              description: "A saved provider session",
              updatedAt: "2026-12-28T00:00:00.000Z",
            },
          ],
        });
        return;
      }

      if (input.type === "session.open") {
        emit({
          type: "session.opened",
          requestId: input.requestId,
          sessionId: input.sessionId,
          capabilities,
          restoration: "core",
          persistence: input.persistence ?? { version: 1, data: { root: true } },
          cwd: input.config.cwd,
        });
        emit({
          type: "session.config",
          sessionId: input.sessionId,
          config: {
            model: "model-main",
            mode: "build",
            thinkingOption: "deep",
            models: [{ id: "model-main", label: "Main model" }],
            modes: [{ id: "build", label: "Build" }],
            thinkingOptions: [{ id: "deep", label: "Deep" }],
            settings: [
              {
                type: "select",
                id: "voice",
                label: "Voice",
                value: "direct",
                options: [{ label: "Direct", value: "direct" }],
              },
            ],
          },
        });
        emit({
          type: "session.commands",
          sessionId: input.sessionId,
          commands: [{ name: "review", description: "Review changes", argumentHint: "scope" }],
        });
        emit({ type: "session.ready", requestId: input.requestId, sessionId: input.sessionId });
        return;
      }

      if (input.type === "session.prompt") {
        emit({
          type: "session.prompt_result",
          sessionId: input.sessionId,
          clientMessageId: input.prompt.clientMessageId,
          result: { type: "turn", turnId: "turn-default" },
        });
        emit({
          type: "session.turn",
          sessionId: input.sessionId,
          turnId: "turn-default",
          state: "started",
        });
        emit({
          type: "timeline.item",
          sessionId: input.sessionId,
          item: { type: "assistant_message", id: "answer", text: "default response" },
        });
        emit({
          type: "session.turn",
          sessionId: input.sessionId,
          turnId: "turn-default",
          state: "completed",
        });
        return;
      }

      if (input.type === "session.configure") {
        emit({ type: "request.completed", requestId: input.requestId });
        emit({
          type: "session.config",
          sessionId: input.sessionId,
          config: {
            model: input.changes.model ?? "model-main",
            mode: input.changes.mode ?? "build",
            thinkingOption: input.changes.thinkingOption ?? "deep",
            models: [{ id: "model-main", label: "Main model" }],
            modes: [{ id: "build", label: "Build" }],
            thinkingOptions: [{ id: "deep", label: "Deep" }],
            settings: [],
          },
        });
        return;
      }

      if (input.type === "session.interrupt") {
        emit({ type: "request.completed", requestId: input.requestId });
        return;
      }

      if (input.type === "session.close") {
        emit({ type: "request.completed", requestId: input.requestId });
        emit({ type: "session.closed", sessionId: input.sessionId });
        return;
      }

      if (input.type === "session.permission") {
        emit({
          type: "session.permission_resolved",
          sessionId: input.sessionId,
          permissionId: input.permissionId,
        });
        return;
      }

      if (
        input.type === "session.archive" ||
        input.type === "session.unarchive" ||
        input.type === "session.revert"
      ) {
        emit({ type: "request.completed", requestId: input.requestId });
      }
    },
    onEvent(nextListener) {
      listener = nextListener;
      return () => {
        listener = null;
      };
    },
    async close() {
      closeCalls += 1;
    },
  };

  return {
    registration: {
      id: "offline-plugin",
      label: "Offline plugin",
      description: "Offline provider fixture",
      async connect() {
        return connection;
      },
      async getCatalogCacheKey(cacheOptions) {
        return `${cacheOptions.scope}:${cacheOptions.scope === "workspace" ? cacheOptions.cwd : "global"}`;
      },
    },
    inputs,
    emit,
    closeCount: () => closeCalls,
  };
}

function sessionOpenInput(
  inputs: ProviderInput[],
): Extract<ProviderInput, { type: "session.open" }> {
  const input = inputs.find(
    (candidate): candidate is Extract<ProviderInput, { type: "session.open" }> =>
      candidate.type === "session.open",
  );
  if (!input) throw new Error("Expected a session.open input");
  return input;
}

async function historyOf(session: AgentSession): Promise<AgentStreamEvent[]> {
  const events: AgentStreamEvent[] = [];
  for await (const event of session.streamHistory()) events.push(event);
  return events;
}
function runActivity<T>(_name: string, operation: () => Promise<T>): Promise<T> {
  return operation();
}

describe("offline plugin provider ACP boundary", () => {
  test("maps catalog, session config, commands, timeline deltas, and persistence", async () => {
    const harness = createProviderHarness();
    const registry = new PluginAgentClientRegistry(createTestLogger());
    registry.replace([harness.registration]);
    try {
      const client = registry.clients()["offline-plugin"]!;
      await expect(
        client.getCatalogCacheKey?.({ scope: "workspace", cwd: "/offline/project", force: true }),
      ).resolves.toBe("workspace:/offline/project");
      await expect(
        client.fetchCatalog({ scope: "workspace", cwd: "/offline/project", force: true }),
      ).resolves.toMatchObject({
        models: [
          {
            id: "model-main",
            provider: "offline-plugin",
            label: "Main model",
            isDefault: true,
            thinkingOptions: [{ id: "fast", label: "Fast", isDefault: true }],
          },
        ],
        modes: [{ id: "build", label: "Build" }],
        defaultModeId: "build",
      });

      const session = await client.createSession({
        provider: "offline-plugin",
        cwd: "/offline/project",
        model: "model-main",
        modeId: "build",
        thinkingOptionId: "deep",
      });
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));

      await expect(session.getRuntimeInfo()).resolves.toEqual({
        provider: "offline-plugin",
        sessionId: session.id,
        model: "model-main",
        modeId: "build",
        thinkingOptionId: "deep",
      });
      await expect(session.listCommands?.()).resolves.toEqual([
        { name: "review", description: "Review changes", argumentHint: "scope", kind: "command" },
      ]);
      await expect(session.getAvailableModes()).resolves.toEqual([{ id: "build", label: "Build" }]);
      await expect(session.getCurrentMode()).resolves.toBe("build");

      const open = sessionOpenInput(harness.inputs);
      harness.emit({
        type: "timeline.item",
        sessionId: open.sessionId,
        timestamp: "2026-12-28T00:00:01.000Z",
        item: { type: "assistant_message", id: "delta", text: "Hello" },
      });
      harness.emit({
        type: "timeline.item",
        sessionId: open.sessionId,
        timestamp: "2026-12-28T00:00:02.000Z",
        item: { type: "assistant_message", id: "delta", text: "Hello world" },
      });
      harness.emit({
        type: "session.usage",
        sessionId: open.sessionId,
        turnId: "turn-default",
        usage: { inputTokens: 5, outputTokens: 8, contextWindowUsedTokens: 20 },
      });
      harness.emit({
        type: "session.notice",
        sessionId: open.sessionId,
        notice: {
          id: "notice-1",
          severity: "warning",
          title: "Offline notice",
          description: "Check state",
        },
      });

      expect(events).toContainEqual(
        expect.objectContaining({
          type: "timeline",
          item: { type: "assistant_message", text: "Hello", messageId: "delta" },
          timestamp: "2026-12-28T00:00:01.000Z",
        }),
      );
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "timeline",
          item: { type: "assistant_message", text: " world", messageId: "delta" },
          timestamp: "2026-12-28T00:00:02.000Z",
        }),
      );
      expect(events).toContainEqual({
        type: "usage_updated",
        provider: "offline-plugin",
        usage: { inputTokens: 5, outputTokens: 8, contextWindowUsedTokens: 20 },
        turnId: "turn-default",
      });
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "timeline",
          item: { type: "notification", level: "warning", message: "Offline notice\nCheck state" },
        }),
      );

      const persistence = session.describePersistence();
      expect(persistence).toEqual({
        provider: "offline-plugin",
        sessionId: 'plugin:{"version":1,"data":{"root":true}}',
        metadata: { pluginProviderPersistence: { version: 1, data: { root: true } } },
      });
      expect((await historyOf(session)).some((event) => event.type === "timeline")).toBe(true);
      await session.close();
    } finally {
      await registry.shutdown();
    }
  });

  test("maps permission requests and honors permission resolution events", async () => {
    const harness = createProviderHarness();
    const registry = new PluginAgentClientRegistry(createTestLogger());
    registry.replace([harness.registration]);
    try {
      const session = await registry.clients()["offline-plugin"]!.createSession({
        provider: "offline-plugin",
        cwd: "/offline/project",
      });
      const open = sessionOpenInput(harness.inputs);
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      harness.emit({
        type: "session.permission",
        sessionId: open.sessionId,
        request: {
          id: "permission-1",
          name: "edit_file",
          kind: "tool",
          title: "Edit file",
          actions: [
            { id: "allow", label: "Allow", behavior: "allow" },
            { id: "deny", label: "Deny", behavior: "deny" },
          ],
        },
      });

      expect(session.getPendingPermissions()).toEqual([
        expect.objectContaining({
          id: "permission-1",
          provider: "offline-plugin",
          name: "edit_file",
        }),
      ]);
      await session.respondToPermission("permission-1", {
        behavior: "allow",
        selectedActionId: "allow",
      });
      expect(harness.inputs).toContainEqual({
        type: "session.permission",
        sessionId: open.sessionId,
        permissionId: "permission-1",
        response: { behavior: "allow", selectedActionId: "allow" },
      });
      expect(session.getPendingPermissions()).toEqual([]);
      expect(events).toContainEqual({
        type: "permission_resolved",
        provider: "offline-plugin",
        requestId: "permission-1",
        resolution: { behavior: "allow", selectedActionId: "allow" },
        turnId: undefined,
      });
      await session.close();
    } finally {
      await registry.shutdown();
    }
  });

  test.each([
    {
      state: "failed" as const,
      error: { message: "provider failed", code: "E_FAIL", diagnostic: "offline" },
    },
    { state: "canceled" as const, error: { message: "user stopped" } },
  ])("translates a $state turn and preserves its failure/cancel data", async ({ state, error }) => {
    const harness = createProviderHarness();
    const registry = new PluginAgentClientRegistry(createTestLogger());
    registry.replace([harness.registration]);
    try {
      const session = await registry.clients()["offline-plugin"]!.createSession({
        provider: "offline-plugin",
        cwd: "/offline/project",
      });
      const open = sessionOpenInput(harness.inputs);
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      harness.emit({
        type: "session.turn",
        sessionId: open.sessionId,
        turnId: "turn-special",
        state: "started",
      });
      harness.emit({
        type: "session.turn",
        sessionId: open.sessionId,
        turnId: "turn-special",
        state,
        error,
      });

      expect(events).toContainEqual({
        type: "turn_started",
        provider: "offline-plugin",
        turnId: "turn-special",
      });
      if (state === "failed") {
        expect(events).toContainEqual({
          type: "turn_failed",
          provider: "offline-plugin",
          turnId: "turn-special",
          error: "provider failed",
          code: "E_FAIL",
          diagnostic: "offline",
        });
      } else {
        expect(events).toContainEqual({
          type: "turn_canceled",
          provider: "offline-plugin",
          turnId: "turn-special",
          reason: "user stopped",
        });
      }
      await session.close();
    } finally {
      await registry.shutdown();
    }
  });

  test("resumes persistence, archives it, and closes the provider connection exactly once", async () => {
    const harness = createProviderHarness();
    const registry = new PluginAgentClientRegistry(createTestLogger());
    registry.replace([harness.registration]);
    try {
      const client = registry.clients()["offline-plugin"]!;
      const session = await client.createSession({
        provider: "offline-plugin",
        cwd: "/offline/project",
      });
      const handle = session.describePersistence();
      if (!handle) throw new Error("Expected plugin persistence handle");
      await session.close();

      const resumed = await client.resumeSession(handle, {
        provider: "offline-plugin",
        cwd: "/offline/project",
      });
      const resumedOpen = harness.inputs.filter(
        (input): input is Extract<ProviderInput, { type: "session.open" }> =>
          input.type === "session.open",
      )[1];
      expect(resumedOpen?.history).toBe("replay");
      expect(resumedOpen?.persistence).toEqual({ version: 1, data: { root: true } });
      const archiveNativeSession = client.archiveNativeSession;
      const unarchiveNativeSession = client.unarchiveNativeSession;
      if (!archiveNativeSession || !unarchiveNativeSession) {
        throw new Error("Plugin client does not expose native archive operations");
      }
      await archiveNativeSession.call(client, handle);
      await unarchiveNativeSession.call(client, handle);
      expect(harness.inputs.filter((input) => input.type === "session.archive")).toHaveLength(1);
      expect(harness.inputs.filter((input) => input.type === "session.unarchive")).toHaveLength(1);
      await resumed.close();
    } finally {
      await registry.shutdown();
    }
    expect(harness.closeCount()).toBe(1);
  });

  test("rejects catalog failures and aborts pending discovery without network access", async () => {
    const harness = createProviderHarness({
      onInput(input, emit) {
        if (input.type === "catalog") {
          emit({
            type: "request.failed",
            requestId: input.requestId,
            error: { message: "offline catalog failed", code: "CATALOG_DOWN" },
          });
          return true;
        }
        return false;
      },
    });
    const registry = new PluginAgentClientRegistry(createTestLogger());
    registry.replace([harness.registration]);
    try {
      const client = registry.clients()["offline-plugin"]!;
      await expect(client.fetchCatalog({ scope: "global", force: true })).rejects.toMatchObject({
        message: "offline catalog failed",
        code: "CATALOG_DOWN",
      });
    } finally {
      await registry.shutdown();
    }

    let resolveCatalogStarted!: () => void;
    const catalogStarted = new Promise<void>((resolve) => {
      resolveCatalogStarted = resolve;
    });
    const pending = createProviderHarness({
      onInput(input) {
        if (input.type !== "catalog") return false;
        resolveCatalogStarted();
        return true;
      },
    });
    const pendingRegistry = new PluginAgentClientRegistry(createTestLogger());
    pendingRegistry.replace([pending.registration]);
    const controller = new AbortController();
    const pendingClient = pendingRegistry.clients()["offline-plugin"]!;
    const pendingPromise = pendingClient.fetchCatalog(
      { scope: "global", force: true },
      { signal: controller.signal, runActivity },
    );
    await catalogStarted;
    controller.abort(new Error("catalog canceled"));
    await expect(pendingPromise).rejects.toThrow("catalog canceled");
    await pendingRegistry.shutdown();
  });
});
