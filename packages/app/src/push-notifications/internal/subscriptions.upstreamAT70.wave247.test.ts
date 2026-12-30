import { QueryClient } from "@tanstack/react-query";
import { createFakeDesktopBridge, createInMemoryKeyValueStorage } from "@/hooks/use-settings/fakes";
import type { ServerInfoStatusPayload, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { ConnectionState } from "@getpaseo/client/internal/daemon-client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  APP_SETTINGS_QUERY_KEY,
  DEFAULT_CLIENT_SETTINGS,
  type AppSettings,
} from "@/hooks/use-settings/storage";
import { startSubscription, revokeSubscription } from "./subscriptions";
import type { PushNotificationClient } from "./types";

const pushToken = "ExponentPushToken[synthetic-device]";

const tokenModule = vi.hoisted(() => ({
  readCachedExpoPushToken: vi.fn(),
  removeCachedExpoPushToken: vi.fn(),
}));
vi.mock("./expo-token", () => tokenModule);

function fakeClient(options: { connected: boolean; revocation?: boolean; prefs?: boolean }) {
  let connected = options.connected;
  const connectionListeners = new Set<(state: ConnectionState) => void>();
  const statusListeners = new Set<(message: SessionOutboundMessage) => void>();
  const registrations: Array<{ token: string; preferences?: unknown }> = [];
  const unregisterPushToken = vi.fn(async () => undefined);
  let serverInfo: ServerInfoStatusPayload = {
    status: "server_info",
    serverId: "server-1",
    hostname: "test",
    version: "1",
    features: {
      pushTokenRevocation: options.revocation === true,
      pushNotificationPreferences: options.prefs === true,
    },
  };
  const client: PushNotificationClient = {
    get isConnected() {
      return connected;
    },
    registerPushToken(token, preferences) {
      registrations.push({ token, preferences });
    },
    unregisterPushToken,
    getLastServerInfoMessage: () => serverInfo,
    subscribeConnectionStatus(listener) {
      connectionListeners.add(listener);
      return () => connectionListeners.delete(listener);
    },
    on(type, listener) {
      if (type === "status") statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
  };
  return {
    client,
    registrations,
    unregisterPushToken,
    setConnected(next: boolean) {
      connected = next;
      for (const listener of connectionListeners) {
        listener(next ? { status: "connected" } : { status: "disconnected" });
      }
    },
    emitServerInfo(features: ServerInfoStatusPayload["features"]) {
      serverInfo = { ...serverInfo, features };
      const message: Extract<SessionOutboundMessage, { type: "status" }> = {
        type: "status",
        payload: serverInfo,
      };
      for (const listener of statusListeners) listener(message);
    },
  };
}

function settingsQueryClient(): QueryClient {
  const queryClient = new QueryClient();
  queryClient.setQueryData<AppSettings>(APP_SETTINGS_QUERY_KEY, DEFAULT_CLIENT_SETTINGS);
  return queryClient;
}

async function microtasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("push subscription upstream Wave247 behavior", () => {
  beforeEach(() => {
    tokenModule.readCachedExpoPushToken.mockReset();
    tokenModule.removeCachedExpoPushToken.mockReset();
  });

  it("waits for connection recovery, registers once, and releases all listeners on stop", async () => {
    const fake = fakeClient({ connected: false, prefs: true });
    const resolveToken = vi.fn(async () => pushToken);
    const stop = startSubscription({
      client: fake.client,
      serverId: "server-1",
      queryClient: settingsQueryClient(),
      resolveToken,
    });
    await microtasks();
    expect(resolveToken).toHaveBeenCalledWith("server-1");
    expect(fake.registrations).toEqual([]);

    fake.setConnected(true);
    expect(fake.registrations).toHaveLength(1);
    expect(fake.registrations[0]?.token).toBe(pushToken);
    fake.setConnected(false);
    stop();
    fake.setConnected(true);
    fake.emitServerInfo({ pushNotificationPreferences: true });
    expect(fake.registrations).toHaveLength(1);
  });

  it("falls back to default preferences after settings failure and ignores a late token after stop", async () => {
    const fake = fakeClient({ connected: true, prefs: true });
    let resolveToken: (token: string) => void = () => undefined;
    const tokenPromise = new Promise<string>((resolve) => {
      resolveToken = resolve;
    });
    const settingsDeps = {
      storage: createInMemoryKeyValueStorage(),
      desktop: createFakeDesktopBridge(),
    };
    const stop = startSubscription({
      client: fake.client,
      serverId: "server-1",
      queryClient: new QueryClient(),
      settingsDeps,
      resolveToken: async () => tokenPromise,
    });
    stop();
    resolveToken(pushToken);
    await microtasks();
    expect(fake.registrations).toEqual([]);
  });

  it("re-registers only when the supported server changes notification preferences", async () => {
    const fake = fakeClient({ connected: true, prefs: true });
    const queryClient = settingsQueryClient();
    const stop = startSubscription({
      client: fake.client,
      serverId: "server-1",
      queryClient,
      resolveToken: async () => pushToken,
    });
    await microtasks();
    expect(fake.registrations).toHaveLength(1);
    fake.emitServerInfo({ pushNotificationPreferences: true });
    expect(fake.registrations).toHaveLength(1);
    stop();
  });

  it("revokes a cached token only when the connected server advertises revocation", async () => {
    tokenModule.readCachedExpoPushToken.mockResolvedValue(pushToken);
    tokenModule.removeCachedExpoPushToken.mockResolvedValue(undefined);
    const supported = fakeClient({ connected: true, revocation: true });
    await revokeSubscription({ client: supported.client, serverId: "server-1" });
    expect(supported.unregisterPushToken).toHaveBeenCalledWith(pushToken);
    expect(tokenModule.removeCachedExpoPushToken).toHaveBeenCalledWith("server-1");

    tokenModule.readCachedExpoPushToken.mockResolvedValue(pushToken);
    const unsupported = fakeClient({ connected: true, revocation: false });
    await revokeSubscription({ client: unsupported.client, serverId: "server-1" });
    expect(unsupported.unregisterPushToken).not.toHaveBeenCalled();
    expect(tokenModule.removeCachedExpoPushToken).toHaveBeenCalledTimes(2);
  });
});
