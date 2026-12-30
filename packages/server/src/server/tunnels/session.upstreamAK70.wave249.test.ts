import { describe, expect, it, vi } from "vitest";
import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { TunnelExposure, TunnelProviderInfo } from "@getpaseo/protocol/tunnels";
import { SessionDelivery } from "../session/owned-subscriptions/index.js";
import { TunnelError, type TunnelManager, type TunnelManagerEvent } from "./manager.js";
import { TunnelSession } from "./session.js";

const provider: TunnelProviderInfo = {
  id: "memory-provider",
  pluginId: "memory-plugin",
  label: "Memory provider",
  availability: { status: "available", detail: "memory" },
};

const exposure: TunnelExposure = {
  id: "exposure-1",
  providerId: "memory-provider",
  target: { host: "127.0.0.1", port: 8080, label: "memory target", slug: "memory" },
  state: "ready",
  url: "https://memory.example.test",
  stability: "ephemeral",
  detail: null,
  error: null,
  createdAt: "2026-12-30T00:00:00.000Z",
  updatedAt: "2026-12-30T00:00:01.000Z",
};

interface MemoryManager {
  manager: Pick<
    TunnelManager,
    "listProviders" | "listExposures" | "expose" | "close" | "subscribe"
  >;
  emit(event: TunnelManagerEvent): void;
  subscribeCalls: number;
  unsubscribeCalls: number;
}

function createManager(): MemoryManager {
  const listeners = new Set<(event: TunnelManagerEvent) => void>();
  const state = {
    subscribeCalls: 0,
    unsubscribeCalls: 0,
  };
  const manager: MemoryManager["manager"] = {
    listProviders: vi.fn(async () => [provider]),
    listExposures: vi.fn(() => [exposure]),
    expose: vi.fn(async () => exposure),
    close: vi.fn(async () => true),
    subscribe: vi.fn((listener: (event: TunnelManagerEvent) => void) => {
      state.subscribeCalls += 1;
      listeners.add(listener);
      return () => {
        state.unsubscribeCalls += 1;
        listeners.delete(listener);
      };
    }),
  };
  return {
    manager,
    emit(event) {
      for (const listener of listeners) listener(event);
    },
    get subscribeCalls() {
      return state.subscribeCalls;
    },
    get unsubscribeCalls() {
      return state.unsubscribeCalls;
    },
  };
}

async function dispatch(
  manager: MemoryManager["manager"],
  message: SessionInboundMessage,
  source: object = {},
): Promise<SessionOutboundMessage[]> {
  const emitted: SessionOutboundMessage[] = [];
  const delivery = new SessionDelivery((_socket, outbound) => {
    emitted.push(outbound);
  });
  const session = new TunnelSession(manager, delivery, (outbound) => emitted.push(outbound));
  await delivery.request(source, message, async () => {
    await session.dispatch(message);
  });
  await delivery.close();
  return emitted;
}

describe("TunnelSession Wave249 dispatch ownership", () => {
  it("dispatches provider, exposure list, open, and close requests with typed payloads", async () => {
    const fake = createManager();
    const source = {};
    const emitted: SessionOutboundMessage[] = [];
    const delivery = new SessionDelivery((_socket, outbound) => {
      emitted.push(outbound);
    });
    const session = new TunnelSession(fake.manager, delivery, (outbound) => emitted.push(outbound));

    await delivery.request(
      source,
      { type: "tunnel.providers.list.request", requestId: "providers" },
      () =>
        session.dispatch({ type: "tunnel.providers.list.request", requestId: "providers" }) ??
        Promise.resolve(),
    );
    await delivery.request(
      source,
      { type: "tunnel.exposures.list.request", requestId: "list", observe: false },
      () =>
        session.dispatch({
          type: "tunnel.exposures.list.request",
          requestId: "list",
          observe: false,
        }) ?? Promise.resolve(),
    );
    await delivery.request(
      source,
      {
        type: "tunnel.exposure.open.request",
        requestId: "open",
        providerId: provider.id,
        host: "127.0.0.1",
        port: 8080,
      },
      () =>
        session.dispatch({
          type: "tunnel.exposure.open.request",
          requestId: "open",
          providerId: provider.id,
          host: "127.0.0.1",
          port: 8080,
        }) ?? Promise.resolve(),
    );
    await delivery.request(
      source,
      { type: "tunnel.exposure.close.request", requestId: "close", exposureId: exposure.id },
      () =>
        session.dispatch({
          type: "tunnel.exposure.close.request",
          requestId: "close",
          exposureId: exposure.id,
        }) ?? Promise.resolve(),
    );

    expect(emitted).toEqual([
      {
        type: "tunnel.providers.list.response",
        payload: { requestId: "providers", providers: [provider] },
      },
      {
        type: "tunnel.exposures.list.response",
        payload: { requestId: "list", exposures: [exposure] },
      },
      { type: "tunnel.exposure.open.response", payload: { requestId: "open", exposure } },
      {
        type: "tunnel.exposure.close.response",
        payload: { requestId: "close", exposureId: exposure.id, closed: true },
      },
    ]);
    expect(fake.manager.expose).toHaveBeenCalledTimes(1);
    expect(fake.manager.close).toHaveBeenCalledWith(exposure.id);
    await delivery.close();
  });

  it("owns observed exposure subscriptions by source and releases them on delivery detach", async () => {
    const fake = createManager();
    const source = {};
    const emitted: SessionOutboundMessage[] = [];
    const delivery = new SessionDelivery((_socket, outbound) => {
      emitted.push(outbound);
    });
    const session = new TunnelSession(fake.manager, delivery, (outbound) => emitted.push(outbound));
    const message = {
      type: "tunnel.exposures.list.request" as const,
      requestId: "observe",
      observe: true,
    };

    await delivery.request(source, message, () => session.dispatch(message) ?? Promise.resolve());
    const response = emitted[0];
    if (response?.type !== "tunnel.exposures.list.response")
      throw new Error("Missing exposure response");
    expect(response.payload.subscriptionId).toEqual(expect.any(String));
    expect(fake.subscribeCalls).toBe(1);

    fake.emit({ type: "exposure.changed", exposure: { ...exposure, state: "reconnecting" } });
    expect(emitted[1]).toMatchObject({
      type: "tunnel.exposure.changed",
      payload: { exposure: { state: "reconnecting" } },
    });

    await delivery.detach(source);
    expect(fake.unsubscribeCalls).toBe(1);
    const countAfterDetach = emitted.length;
    fake.emit({ type: "exposure.changed", exposure });
    expect(emitted).toHaveLength(countAfterDetach);
    await delivery.close();
  });

  it("returns correlated TunnelError failures and recovers for a later successful dispatch", async () => {
    const fake = createManager();
    const failing = vi.fn(async () => {
      throw new TunnelError("provider_not_found", "memory provider is unavailable");
    });
    fake.manager = { ...fake.manager, expose: failing };
    const failed = await dispatch(fake.manager, {
      type: "tunnel.exposure.open.request",
      requestId: "failed-open",
      providerId: "missing-provider",
      host: "127.0.0.1",
      port: 8080,
    });
    expect(failed).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "failed-open",
          requestType: "tunnel.exposure.open.request",
          code: "provider_not_found",
          error: "memory provider is unavailable",
        },
      },
    ]);

    const recovered = await dispatch(fake.manager, {
      type: "tunnel.exposures.list.request",
      requestId: "recovered-list",
      observe: false,
    });
    expect(recovered).toEqual([
      {
        type: "tunnel.exposures.list.response",
        payload: { requestId: "recovered-list", exposures: [exposure] },
      },
    ]);
  });

  it("ignores non-tunnel dispatch and converts non-request failures without inventing a request id", async () => {
    const fake = createManager();
    const emitted: SessionOutboundMessage[] = [];
    const delivery = new SessionDelivery((_socket, outbound) => {
      emitted.push(outbound);
    });
    const unrelatedSession = new TunnelSession(fake.manager, delivery, (outbound) =>
      emitted.push(outbound),
    );
    const unrelated: SessionInboundMessage = {
      type: "ping",
      requestId: "ping-request",
      clientSentAt: 0,
    };
    expect(unrelatedSession.dispatch(unrelated)).toBeUndefined();

    const failingManager = {
      ...fake.manager,
      listProviders: vi.fn(async () => {
        throw new Error("synthetic provider failure");
      }),
    };
    const session = new TunnelSession(failingManager, delivery, (outbound) =>
      emitted.push(outbound),
    );
    const request = { type: "tunnel.providers.list.request", requestId: "failure" } as const;
    await delivery.request({}, request, () => session.dispatch(request) ?? Promise.resolve());
    expect(emitted).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "failure",
          requestType: "tunnel.providers.list.request",
          code: "tunnel_error",
          error: "synthetic provider failure",
        },
      },
    ]);
    await delivery.close();
  });
});
