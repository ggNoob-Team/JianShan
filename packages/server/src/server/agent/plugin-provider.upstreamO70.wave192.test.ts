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

const CAPS = ["prompt.message", "session.configure", "permission", "session.persistence"] as const;

function harness(): {
  registration: ProviderRegistration;
  inputs: ProviderInput[];
  emit(event: ProviderEvent): void;
} {
  let listener: ((event: ProviderEvent) => void) | null = null;
  const inputs: ProviderInput[] = [];
  const emit = (event: ProviderEvent): void => listener?.(event);
  const connection: ProviderConnection = {
    version: 1,
    capabilities: CAPS,
    async send(input) {
      inputs.push(input);
      if (input.type === "session.open") {
        emit({
          type: "session.opened",
          requestId: input.requestId,
          sessionId: input.sessionId,
          capabilities: CAPS,
          restoration: "core",
          persistence: { version: 1, data: { sessionId: "provider-1" } },
          cwd: input.config.cwd,
        });
        emit({ type: "session.ready", requestId: input.requestId, sessionId: input.sessionId });
      } else if (input.type === "session.configure") {
        emit({ type: "request.completed", requestId: input.requestId });
      } else if (input.type === "session.close") {
        emit({ type: "session.closed", sessionId: input.sessionId });
        emit({ type: "request.completed", requestId: input.requestId });
      } else if (input.type === "session.interrupt") {
        emit({ type: "request.completed", requestId: input.requestId });
      } else if (input.type === "session.permission") {
        emit({
          type: "session.permission_resolved",
          sessionId: input.sessionId,
          permissionId: input.permissionId,
        });
      }
    },
    onEvent(next) {
      listener = next;
      return () => {
        listener = null;
      };
    },
    async close() {},
  };
  return {
    inputs,
    emit,
    registration: {
      id: "wave192-plugin",
      label: "Wave192",
      async connect() {
        return connection;
      },
    },
  };
}

async function sessionOf(
  registry: PluginAgentClientRegistry,
): Promise<
  Awaited<
    ReturnType<
      NonNullable<ReturnType<PluginAgentClientRegistry["clients"]>[string]["createSession"]>
    >
  >
> {
  const client = registry.clients()["wave192-plugin"];
  if (!client) throw new Error("Missing plugin client");
  return client.createSession({ provider: "wave192-plugin", cwd: "/offline" });
}

describe("plugin provider wave192 offline adapter", () => {
  test("applies configuration and preserves persistence handle metadata", async () => {
    const h = harness();
    const registry = new PluginAgentClientRegistry(createTestLogger());
    registry.replace([h.registration]);
    try {
      const session = await sessionOf(registry);
      await session.setMode("full");
      await session.setModel?.("offline-model");
      expect(h.inputs.filter((input) => input.type === "session.configure")).toHaveLength(2);
      expect(session.describePersistence()).toMatchObject({
        provider: "wave192-plugin",
        sessionId: 'plugin:{"version":1,"data":{"sessionId":"provider-1"}}',
      });
      await session.close();
    } finally {
      await registry.shutdown();
    }
  });

  test("translates provider notices and runtime failures into observable stream events", async () => {
    const h = harness();
    const registry = new PluginAgentClientRegistry(createTestLogger());
    registry.replace([h.registration]);
    try {
      const session = await sessionOf(registry);
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      const id = h.inputs.find(
        (input): input is Extract<ProviderInput, { type: "session.open" }> =>
          input.type === "session.open",
      )!.sessionId;
      h.emit({
        type: "session.notice",
        sessionId: id,
        notice: {
          id: "notice",
          severity: "warning",
          title: "Offline warning",
          description: "Retry later",
        },
      });
      h.emit({
        type: "session.runtime_failed",
        sessionId: id,
        error: { message: "offline runtime failed", code: "E_RUNTIME" },
      });
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "timeline",
          item: { type: "notification", level: "warning", message: "Offline warning\nRetry later" },
        }),
      );
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "turn_failed",
          error: "offline runtime failed",
          code: "E_RUNTIME",
        }),
      );
      await session.close();
    } finally {
      await registry.shutdown();
    }
  });

  test("routes permission resolution and interruption through the provider connection", async () => {
    const h = harness();
    const registry = new PluginAgentClientRegistry(createTestLogger());
    registry.replace([h.registration]);
    try {
      const session = await sessionOf(registry);
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      const id = h.inputs.find(
        (input): input is Extract<ProviderInput, { type: "session.open" }> =>
          input.type === "session.open",
      )!.sessionId;
      h.emit({
        type: "session.permission",
        sessionId: id,
        request: {
          id: "perm",
          name: "edit",
          kind: "tool",
          actions: [{ id: "allow", label: "Allow", behavior: "allow" }],
        },
      });
      const permission = session.getPendingPermissions()[0];
      if (!permission) throw new Error("Expected permission");
      await session.respondToPermission(permission.id, {
        behavior: "allow",
        selectedActionId: "allow",
      });
      await session.interrupt();
      expect(h.inputs).toContainEqual(
        expect.objectContaining({ type: "session.permission", permissionId: "perm" }),
      );
      expect(h.inputs.some((input) => input.type === "session.interrupt")).toBe(true);
      expect(events).toContainEqual(
        expect.objectContaining({ type: "permission_resolved", requestId: "perm" }),
      );
      await session.close();
    } finally {
      await registry.shutdown();
    }
  });
});
