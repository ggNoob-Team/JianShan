import { defineRpc } from "@getpaseo/plugin";
import type {
  ProviderConnection,
  ProviderEvent,
  ProviderInput,
  ProviderRegistration,
} from "@getpaseo/plugin/server/provider";
import { z } from "zod";
import { setImmediate as nextTurn } from "node:timers/promises";
import { expect, test } from "vitest";
import type { PluginProcessMessage, PluginProcessRequest } from "./plugin-process-protocol.js";
import { createPluginWorker } from "./plugin-process.js";

function channelFixture() {
  const handlers = new Set<(message: PluginProcessRequest) => void>();
  const sent: PluginProcessMessage[] = [];
  let disconnects = 0;
  const channel = {
    send(message: PluginProcessMessage, callback?: () => void) {
      sent.push(message);
      callback?.();
    },
    onMessage(handler: (message: PluginProcessRequest) => void) {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    disconnect() {
      disconnects += 1;
    },
  };
  return {
    channel,
    sent,
    receive: (message: PluginProcessRequest) => {
      const snapshot = [...handlers];
      for (const handler of snapshot) handler(message);
    },
    disconnects: () => disconnects,
  };
}

function providerFixture(): {
  registration: ProviderRegistration;
  events: (event: ProviderEvent) => void;
  inputs: ProviderInput[];
  closes: () => number;
} {
  let listener: ((event: ProviderEvent) => void) | null = null;
  let closeCount = 0;
  const inputs: ProviderInput[] = [];
  const connection: ProviderConnection = {
    version: 1,
    capabilities: ["prompt.message"],
    async send(input) {
      inputs.push(input);
    },
    onEvent(next) {
      listener = next;
      return () => {
        listener = null;
      };
    },
    async close() {
      closeCount += 1;
    },
  };
  return {
    registration: {
      id: "offline-plugin",
      label: "Offline",
      async connect() {
        return connection;
      },
    },
    events: (event) => listener?.(event),
    inputs,
    closes: () => closeCount,
  };
}

const echo = defineRpc({
  name: "offline.echo",
  input: z.object({ value: z.string() }),
  output: z.object({ value: z.string() }),
});

test("recovers an RPC handler after schema failure and correlates provider send/events", async () => {
  const fixture = channelFixture();
  const provider = providerFixture();
  const worker = createPluginWorker({
    channel: fixture.channel,
    contribute(server) {
      server.handle(echo, ({ value }) => ({ value: value.toUpperCase() }));
      server.registerProvider(provider.registration);
      return () => undefined;
    },
  });

  fixture.receive({
    type: "initialize",
    pluginId: "offline",
    bundle: "",
    appVersion: "1",
    pluginDirectory: "/offline",
  });
  fixture.receive({
    type: "paseo_frame",
    data: JSON.stringify({
      type: "session",
      message: {
        type: "status",
        payload: {
          status: "server_info",
          serverId: "offline-daemon",
          hostname: "offline",
          version: "1",
          features: {},
        },
      },
    }),
    isBinary: false,
  });
  for (
    let attempt = 0;
    attempt < 10 && !fixture.sent.some((message) => message.type === "ready");
    attempt += 1
  )
    await nextTurn();
  expect(fixture.sent).toContainEqual(expect.objectContaining({ type: "ready" }));
  fixture.receive({
    type: "invoke",
    requestId: "bad",
    method: "offline.echo",
    input: { value: 3 },
  });
  await nextTurn();
  expect(fixture.sent).toContainEqual(
    expect.objectContaining({ type: "error", requestId: "bad", error: expect.any(String) }),
  );
  fixture.receive({
    type: "invoke",
    requestId: "good",
    method: "offline.echo",
    input: { value: "ok" },
  });
  await nextTurn();
  expect(fixture.sent).toContainEqual({
    type: "result",
    requestId: "good",
    output: { value: "OK" },
  });
  fixture.receive({
    type: "provider.connect",
    providerId: "offline-plugin",
    connectionId: "conn-1",
    request: { versions: [1], capabilities: ["prompt.message"] },
  });
  for (
    let attempt = 0;
    attempt < 10 && !fixture.sent.some((message) => message.type === "provider.connected");
    attempt += 1
  )
    await nextTurn();
  expect(fixture.sent).toContainEqual({
    type: "provider.connected",
    connectionId: "conn-1",
    version: 1,
    capabilities: ["prompt.message"],
  });
  fixture.receive({
    type: "provider.send",
    connectionId: "conn-1",
    acceptanceId: "accept-1",
    input: { type: "catalog", requestId: "catalog-1" },
  });
  await nextTurn();
  expect(provider.inputs).toEqual([{ type: "catalog", requestId: "catalog-1" }]);
  provider.events({ type: "catalog", requestId: "catalog-1", catalog: { models: [], modes: [] } });
  expect(fixture.sent).toContainEqual({
    type: "provider.event",
    connectionId: "conn-1",
    event: { type: "catalog", requestId: "catalog-1", catalog: { models: [], modes: [] } },
  });
  await worker.shutdown();
  await nextTurn();
  expect(provider.closes()).toBe(1);
  expect(fixture.disconnects()).toBe(1);
});

test("closes a late provider connection without leaking it into the channel", async () => {
  const fixture = channelFixture();
  let resolveConnect!: (connection: ProviderConnection) => void;
  const connection: ProviderConnection = {
    version: 1,
    capabilities: [],
    async send() {},
    onEvent: () => () => undefined,
    async close() {},
  };
  const registration: ProviderRegistration = {
    id: "late-plugin",
    label: "Late",
    connect: () =>
      new Promise<ProviderConnection>((resolve) => {
        resolveConnect = resolve;
      }),
  };
  const worker = createPluginWorker({
    channel: fixture.channel,
    contribute(server) {
      server.registerProvider(registration);
      return () => undefined;
    },
  });
  fixture.receive({
    type: "initialize",
    pluginId: "offline",
    bundle: "",
    appVersion: "1",
    pluginDirectory: "/offline",
  });
  fixture.receive({
    type: "paseo_frame",
    data: JSON.stringify({
      type: "session",
      message: {
        type: "status",
        payload: {
          status: "server_info",
          serverId: "offline-daemon",
          hostname: "offline",
          version: "1",
          features: {},
        },
      },
    }),
    isBinary: false,
  });
  fixture.receive({
    type: "initialize",
    pluginId: "offline",
    bundle: "",
    appVersion: "1",
    pluginDirectory: "/offline",
  });
  fixture.receive({
    type: "paseo_frame",
    data: JSON.stringify({
      type: "session",
      message: {
        type: "status",
        payload: {
          status: "server_info",
          serverId: "offline-daemon",
          hostname: "offline",
          version: "1",
          features: {},
        },
      },
    }),
    isBinary: false,
  });
  for (
    let attempt = 0;
    attempt < 10 && !fixture.sent.some((message) => message.type === "ready");
    attempt += 1
  )
    await nextTurn();
  fixture.receive({
    type: "provider.connect",
    providerId: "late-plugin",
    connectionId: "late-1",
    request: { versions: [1], capabilities: [] },
  });
  fixture.receive({ type: "shutdown" });
  resolveConnect(connection);
  await worker.shutdown();
  await nextTurn();
  expect(fixture.sent).not.toContainEqual(
    expect.objectContaining({ type: "provider.connected", connectionId: "late-1" }),
  );
  expect(fixture.disconnects()).toBe(1);
});
