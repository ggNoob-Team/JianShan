import { describe, expect, it } from "vitest";
import type { ActiveConnection, HostRuntimeConnectionStatus } from "@/runtime/host-runtime";
import type { DirectSocketHostConnection, HostConnection } from "@/types/host-connection";
import {
  classifyHostBrowserRouting,
  extractBrowserProxyTarget,
  isLoopbackBrowserUrl,
  isLoopbackHost,
  shouldOpenUrlInProxiedWorkspaceBrowser,
  type BrowserRoutingHost,
} from "./classify";

const remoteTcp: HostConnection = {
  id: "direct:10.0.0.5:6767",
  type: "directTcp",
  endpoint: "10.0.0.5:6767",
};
const localSocket = {
  id: "socket:/tmp/paseo.sock",
  type: "directSocket",
  path: "/tmp/paseo.sock",
} satisfies DirectSocketHostConnection;
const routedConnection: HostConnection = {
  id: "via:srv-origin",
  type: "routed",
  originServerId: "srv-origin",
};

function remoteHost(overrides: Partial<BrowserRoutingHost> = {}): BrowserRoutingHost {
  return {
    serverId: "srv-remote",
    connections: [remoteTcp],
    activeConnection: {
      type: "directTcp",
      endpoint: "10.0.0.5:6767",
      display: "10.0.0.5:6767",
    },
    activeConnectionId: remoteTcp.id,
    connectionStatus: "online",
    features: { networkTunnel: true },
    ...overrides,
  };
}

function classifyRemote(overrides: Partial<BrowserRoutingHost> = {}) {
  return classifyHostBrowserRouting({ ...remoteHost(overrides), origin: null });
}

function routedHost(overrides: Partial<BrowserRoutingHost> = {}): BrowserRoutingHost {
  return {
    serverId: "srv-routed",
    connections: [routedConnection],
    activeConnection: { type: "routed", endpoint: "srv-origin", display: "via srv-origin" },
    activeConnectionId: routedConnection.id,
    connectionStatus: "online",
    features: { networkTunnel: true, routedNetworkTunnel: true },
    ...overrides,
  };
}

function originHost(overrides: Partial<BrowserRoutingHost> = {}): BrowserRoutingHost {
  return {
    serverId: "srv-origin",
    connections: [localSocket],
    activeConnection: { type: "directSocket", endpoint: localSocket.path, display: "socket" },
    activeConnectionId: localSocket.id,
    connectionStatus: "online",
    features: { networkTunnel: true, routedNetworkTunnel: true },
    ...overrides,
  };
}

describe("classify public state transitions", () => {
  it("classifies a remote connection as supported, offline, connecting, then supported again", () => {
    expect(classifyRemote()).toEqual({
      kind: "remote",
      support: "supported",
      target: "tcp://10.0.0.5:6767",
    });
    expect(classifyRemote({ connectionStatus: "offline" })).toEqual({
      kind: "remote",
      support: "host_offline",
    });
    expect(classifyRemote({ connectionStatus: "connecting" })).toEqual({
      kind: "remote",
      support: "host_connecting",
    });
    expect(classifyRemote({ connectionStatus: "online" })).toEqual({
      kind: "remote",
      support: "supported",
      target: "tcp://10.0.0.5:6767",
    });
  });

  it.each([
    ["idle", "host_connecting"],
    ["connecting", "host_connecting"],
    ["offline", "host_offline"],
    ["error", "host_offline"],
  ] as const)("maps a disconnected host status %s to %s", (connectionStatus, support) => {
    expect(classifyRemote({ connectionStatus })).toEqual({ kind: "remote", support });
  });

  it("uses the active connection details when its saved id is stale", () => {
    expect(
      classifyRemote({
        activeConnectionId: "stale-connection-id",
        activeConnection: {
          type: "directTcp",
          endpoint: remoteTcp.endpoint,
          display: remoteTcp.endpoint,
        },
      }),
    ).toEqual({
      kind: "remote",
      support: "supported",
      target: "tcp://10.0.0.5:6767",
    });
  });

  it("fails closed when an online host has no saved connection matching its active connection", () => {
    expect(
      classifyRemote({
        activeConnectionId: "stale-connection-id",
        activeConnection: {
          type: "directTcp",
          endpoint: "10.0.0.6:6767",
          display: "10.0.0.6:6767",
        },
      }),
    ).toEqual({ kind: "remote", support: "host_offline" });
  });

  it("keeps a saved local host local while its active connection is not hydrated", () => {
    expect(
      classifyHostBrowserRouting({
        serverId: "srv-local",
        connections: [localSocket],
        activeConnection: null,
        activeConnectionId: null,
        connectionStatus: "offline",
        features: null,
        origin: null,
      }),
    ).toEqual({ kind: "local" });
  });

  it("requires the network tunnel feature before classifying a remote host as supported", () => {
    expect(classifyRemote({ features: null })).toEqual({
      kind: "remote",
      support: "daemon_update_required",
    });
    expect(classifyRemote({ features: {} })).toEqual({
      kind: "remote",
      support: "daemon_update_required",
    });
    expect(classifyRemote({ features: { networkTunnel: false } })).toEqual({
      kind: "remote",
      support: "daemon_update_required",
    });
  });
});

describe("classify routed connection recovery", () => {
  it("reports origin loss, host loss, and recovery without changing the routed target", () => {
    const input = (host: BrowserRoutingHost, origin: BrowserRoutingHost | null) =>
      classifyHostBrowserRouting({ ...host, origin });

    expect(input(routedHost(), originHost())).toEqual({
      kind: "remote",
      support: "supported",
      target: {
        via: "unix:///tmp/paseo.sock",
        serverId: "srv-routed",
        originServerId: "srv-origin",
      },
    });
    expect(input(routedHost(), originHost({ connectionStatus: "offline" }))).toEqual({
      kind: "remote",
      support: "host_offline",
    });
    expect(input(routedHost({ connectionStatus: "offline" }), originHost())).toEqual({
      kind: "remote",
      support: "host_offline",
    });
    expect(input(routedHost(), originHost())).toEqual({
      kind: "remote",
      support: "supported",
      target: {
        via: "unix:///tmp/paseo.sock",
        serverId: "srv-routed",
        originServerId: "srv-origin",
      },
    });
  });

  it("requires routed tunnel support from both daemons after the connections recover", () => {
    expect(
      classifyHostBrowserRouting({
        ...routedHost({ features: { networkTunnel: true } }),
        origin: originHost(),
      }),
    ).toEqual({ kind: "remote", support: "daemon_update_required" });
    expect(
      classifyHostBrowserRouting({
        ...routedHost(),
        origin: originHost({ features: { networkTunnel: true } }),
      }),
    ).toEqual({ kind: "remote", support: "daemon_update_required" });
  });

  it("fails closed when the routed origin identity is unknown or has no matching connection", () => {
    expect(
      classifyHostBrowserRouting({
        ...routedHost(),
        origin: { ...originHost(), serverId: "different-origin" },
      }),
    ).toEqual({ kind: "remote", support: "host_offline" });
    expect(
      classifyHostBrowserRouting({
        ...routedHost(),
        origin: {
          ...originHost(),
          connections: [],
          activeConnection: null,
          activeConnectionId: null,
        },
      }),
    ).toEqual({ kind: "remote", support: "host_offline" });
  });
});

describe("classify platform and transport boundaries", () => {
  it("does not open a supported proxied URL outside Electron", () => {
    const routing = {
      kind: "remote" as const,
      support: "supported" as const,
      target: "tcp://10.0.0.5:6767",
    };

    expect(
      shouldOpenUrlInProxiedWorkspaceBrowser({
        isElectron: false,
        url: "http://localhost:5173",
        routing,
      }),
    ).toBe(false);
    expect(
      shouldOpenUrlInProxiedWorkspaceBrowser({
        isElectron: true,
        url: "http://localhost:5173",
        routing,
      }),
    ).toBe(true);
    expect(
      shouldOpenUrlInProxiedWorkspaceBrowser({
        isElectron: true,
        url: "https://remote.example.com",
        routing,
      }),
    ).toBe(false);
  });

  it("does not proxy local transports and preserves remote transport URIs", () => {
    const localPipe: HostConnection = {
      id: "pipe:paseo",
      type: "directPipe",
      path: "\\\\.\\pipe\\paseo",
    };
    expect(extractBrowserProxyTarget("srv-local", localSocket)).toBeNull();
    expect(extractBrowserProxyTarget("srv-local", localPipe)).toBeNull();
    expect(extractBrowserProxyTarget("srv-remote", remoteTcp)).toBe("tcp://10.0.0.5:6767");
  });

  it.each([
    ["", false],
    ["  ", false],
    ["127.0.0.256", false],
    ["127.1.2.999", false],
    ["localhost.example.com", false],
    [" localhost ", true],
    ["[::1]", true],
  ] as const)("classifies loopback host input %j as %s", (host, expected) => {
    expect(isLoopbackHost(host)).toBe(expected);
  });

  it("rejects non-web URLs and malformed URLs before routing", () => {
    expect(isLoopbackBrowserUrl("ws://localhost:6767")).toBe(false);
    expect(isLoopbackBrowserUrl("file:///tmp/index.html")).toBe(false);
    expect(isLoopbackBrowserUrl("http://127.0.0.256:6767")).toBe(false);
    expect(isLoopbackBrowserUrl("not a URL")).toBe(false);
  });

  it("preserves the public connection status union used for recovery decisions", () => {
    const statuses: HostRuntimeConnectionStatus[] = [
      "idle",
      "connecting",
      "online",
      "offline",
      "error",
    ];
    const routingStates = statuses.map((connectionStatus) => classifyRemote({ connectionStatus }));

    expect(routingStates).toEqual([
      { kind: "remote", support: "host_connecting" },
      { kind: "remote", support: "host_connecting" },
      { kind: "remote", support: "supported", target: "tcp://10.0.0.5:6767" },
      { kind: "remote", support: "host_offline" },
      { kind: "remote", support: "host_offline" },
    ]);
  });

  it("accepts only the documented active connection shapes for a remote route", () => {
    const activeConnection: ActiveConnection = {
      type: "directTcp",
      endpoint: "10.0.0.5:6767",
      display: "10.0.0.5:6767",
    };
    expect(classifyRemote({ activeConnection, activeConnectionId: remoteTcp.id })).toEqual({
      kind: "remote",
      support: "supported",
      target: "tcp://10.0.0.5:6767",
    });
  });
});
