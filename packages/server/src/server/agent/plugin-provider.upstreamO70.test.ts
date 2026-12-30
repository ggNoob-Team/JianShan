import type {
  ProviderConnection,
  ProviderEvent,
  ProviderInput,
  ProviderRegistration,
} from "@getpaseo/plugin/server/provider";
import { describe, expect, test } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import type { AgentStreamEvent } from "./agent-sdk-types.js";
import { PluginAgentClientRegistry } from "./plugin-provider.js";

const CAPABILITIES = ["prompt.message", "prompt.steer", "session.configure", "permission"] as const;

interface Harness {
  registration: ProviderRegistration;
  inputs: ProviderInput[];
  emit(event: ProviderEvent): void;
  closeCount(): number;
}

function createHarness(mode: "stream" | "fail-once" | "disconnect"): Harness {
  let listener: ((event: ProviderEvent) => void) | null = null;
  let closes = 0;
  let promptCount = 0;
  const inputs: ProviderInput[] = [];
  const emit = (event: ProviderEvent): void => listener?.(event);
  const connection: ProviderConnection = {
    version: 1,
    capabilities: CAPABILITIES,
    async send(input) {
      inputs.push(input);
      if (input.type === "session.open") {
        emit({
          type: "session.opened",
          requestId: input.requestId,
          sessionId: input.sessionId,
          capabilities: CAPABILITIES,
          restoration: "core",
          persistence: { version: 1, data: { session: "offline" } },
          cwd: input.config.cwd,
        });
        emit({
          type: "session.config",
          sessionId: input.sessionId,
          config: { models: [], modes: [], thinkingOptions: [], settings: [] },
        });
        emit({ type: "session.ready", requestId: input.requestId, sessionId: input.sessionId });
        return;
      }
      if (input.type === "session.prompt") {
        promptCount += 1;
        if (mode === "fail-once" && promptCount === 1) {
          emit({
            type: "session.prompt_result",
            sessionId: input.sessionId,
            clientMessageId: input.prompt.clientMessageId,
            result: {
              type: "failed",
              error: { message: "offline prompt failed", code: "E_OFFLINE" },
            },
          });
          return;
        }
        emit({
          type: "session.prompt_result",
          sessionId: input.sessionId,
          clientMessageId: input.prompt.clientMessageId,
          result: { type: "turn", turnId: `turn-${promptCount}` },
        });
        emit({
          type: "session.turn",
          sessionId: input.sessionId,
          turnId: `turn-${promptCount}`,
          state: "started",
        });
        if (mode === "stream") {
          emit({
            type: "timeline.item",
            sessionId: input.sessionId,
            item: { type: "assistant_message", id: "assistant-1", text: "first" },
          });
          emit({
            type: "timeline.item",
            sessionId: input.sessionId,
            item: { type: "assistant_message", id: "assistant-1", text: "first second" },
          });
        }
        if (mode === "disconnect") return;
        emit({
          type: "session.turn",
          sessionId: input.sessionId,
          turnId: `turn-${promptCount}`,
          state: "completed",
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
      if (input.type === "session.configure")
        emit({ type: "request.completed", requestId: input.requestId });
      if (input.type === "session.permission")
        emit({
          type: "session.permission_resolved",
          sessionId: input.sessionId,
          permissionId: input.permissionId,
        });
    },
    onEvent(next) {
      listener = next;
      return () => {
        listener = null;
      };
    },
    async close() {
      closes += 1;
    },
  };
  return {
    registration: {
      id: `offline-${mode}`,
      label: `Offline ${mode}`,
      async connect() {
        return connection;
      },
    },
    inputs,
    emit,
    closeCount: () => closes,
  };
}

async function openSession(
  registry: PluginAgentClientRegistry,
  harness: Harness,
): Promise<
  ReturnType<
    ReturnType<PluginAgentClientRegistry["clients"]>[string]["createSession"]
  > extends Promise<infer Session>
    ? Session
    : never
> {
  const client = registry.clients()[harness.registration.id];
  if (!client) throw new Error("Expected offline plugin client");
  return client.createSession({ provider: harness.registration.id, cwd: "/offline" });
}

describe("plugin provider upstream offline RPC flows", () => {
  test("publishes streamed timeline deltas and turn lifecycle in order", async () => {
    const harness = createHarness("stream");
    const registry = new PluginAgentClientRegistry(createTestLogger());
    registry.replace([harness.registration]);
    try {
      const session = await openSession(registry, harness);
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      await session.run("hello");
      expect(
        events.filter((event) => event.type === "timeline").map((event) => event.item),
      ).toEqual([
        { type: "assistant_message", text: "first", messageId: "assistant-1" },
        { type: "assistant_message", text: " second", messageId: "assistant-1" },
      ]);
      expect(events.map((event) => event.type)).toEqual([
        "turn_started",
        "timeline",
        "timeline",
        "turn_completed",
      ]);
      await session.close();
    } finally {
      await registry.shutdown();
    }
  });

  test("surfaces a failed prompt and accepts a following retry", async () => {
    const harness = createHarness("fail-once");
    const registry = new PluginAgentClientRegistry(createTestLogger());
    registry.replace([harness.registration]);
    try {
      const session = await openSession(registry, harness);
      const failed = session.startTurn("first");
      await expect(failed).rejects.toThrow("offline prompt failed");
      const recovered = await session.startTurn("second");
      expect(recovered.turnId).toBe("turn-2");
      expect(harness.inputs.filter((input) => input.type === "session.prompt")).toHaveLength(2);
      await session.close();
    } finally {
      await registry.shutdown();
    }
  });

  test("keeps a pending turn observable when the provider disconnects, then cleans up", async () => {
    const harness = createHarness("disconnect");
    const registry = new PluginAgentClientRegistry(createTestLogger());
    registry.replace([harness.registration]);
    try {
      const session = await openSession(registry, harness);
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      const turn = session.run("disconnect");
      await Promise.resolve();
      harness.emit({
        type: "session.runtime_failed",
        sessionId: harness.inputs.find(
          (input): input is Extract<ProviderInput, { type: "session.open" }> =>
            input.type === "session.open",
        )!.sessionId,
        error: { message: "transport lost", code: "E_DISCONNECT" },
      });
      await expect(turn).rejects.toThrow("transport lost");
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "turn_failed",
          error: "transport lost",
          code: "E_DISCONNECT",
        }),
      );
      await session.close();
      expect(harness.inputs.some((input) => input.type === "session.close")).toBe(true);
    } finally {
      await registry.shutdown();
    }
  });

  test("round-trips configure and permission resolution through provider RPC inputs", async () => {
    const harness = createHarness("stream");
    const registry = new PluginAgentClientRegistry(createTestLogger());
    registry.replace([harness.registration]);
    try {
      const session = await openSession(registry, harness);
      await session.setModel?.("offline-model");
      harness.emit({
        type: "session.permission",
        sessionId: harness.inputs.find(
          (input): input is Extract<ProviderInput, { type: "session.open" }> =>
            input.type === "session.open",
        )!.sessionId,
        request: {
          id: "permission-1",
          name: "edit",
          kind: "tool",
          actions: [{ id: "allow", label: "Allow", behavior: "allow" }],
        },
      });
      const permission = session.getPendingPermissions()[0];
      if (!permission) throw new Error("Expected permission request");
      await session.respondToPermission(permission.id, {
        behavior: "allow",
        selectedActionId: "allow",
      });
      expect(harness.inputs).toContainEqual(
        expect.objectContaining({ type: "session.permission", permissionId: "permission-1" }),
      );
      await session.close();
    } finally {
      await registry.shutdown();
    }
  });
});
