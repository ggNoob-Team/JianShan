import { describe, expect, it } from "vitest";
import {
  connectionFromListen,
  defaultLifecycle,
  findCachedClientName,
  hostHasConnection,
  normalizeHostLabel,
  normalizeStoredHostProfile,
  registryHasConnection,
  relayConnectionFromOffer,
  resolveHostClientName,
  resolveHostRole,
  type HostConnection,
  type HostProfile,
} from "./host-connection";
import { defaultHostAppearance } from "@/hosts/appearance";

function host(serverId: string, connections: HostConnection[]): HostProfile {
  return {
    serverId,
    label: serverId,
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections,
    preferredConnectionId: connections[0]?.id ?? null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("host connection deep coverage", () => {
  const listenCases: ReadonlyArray<
    readonly [string, { type: string; path?: string; endpoint?: string }]
  > = [
    ["pipe:// /tmp/paseo.pipe", { type: "directPipe", path: "/tmp/paseo.pipe" }],
    ["unix:///tmp/paseo.sock", { type: "directSocket", path: "/tmp/paseo.sock" }],
    [String.raw`\\.\pipe\paseo`, { type: "directPipe", path: String.raw`\\.\pipe\paseo` }],
    ["/tmp/paseo.sock", { type: "directSocket", path: "/tmp/paseo.sock" }],
    ["127.0.0.1:6767", { type: "directTcp", endpoint: "localhost:6767" }],
  ];

  it.each(listenCases)("parses %s into a stable connection", (listen, expected) => {
    const connection = connectionFromListen(listen);
    expect(connection).toMatchObject(expected);
    expect(connection?.id).toMatch(/^(pipe:|socket:|direct:)/);
  });

  it("rejects blank, malformed, and empty prefixed listen values", () => {
    expect(connectionFromListen("   ")).toBeNull();
    expect(connectionFromListen("unix://   ")).toBeNull();
    expect(connectionFromListen("pipe://   ")).toBeNull();
    expect(connectionFromListen("not a host:port")).toBeNull();
  });

  it("normalizes labels and preserves the empty lifecycle object", () => {
    expect(normalizeHostLabel("  Home laptop  ", "server-1")).toBe("Home laptop");
    expect(normalizeHostLabel("  ", "server-1")).toBe("server-1");
    expect(normalizeHostLabel(undefined, "server-1")).toBe("server-1");
    expect(defaultLifecycle()).toEqual({});
  });

  it("normalizes client identity and role values", () => {
    expect(resolveHostClientName({ clientName: "  Harmony  " })).toBe("Harmony");
    expect(resolveHostClientName({ clientName: "   " })).toBeUndefined();
    expect(resolveHostRole({ role: "admin" })).toBe("admin");
    expect(resolveHostRole({ role: "member" })).toBe("member");
    expect(resolveHostRole({ role: undefined })).toBe("member");
  });

  it("returns the first matching non-empty cached client name", () => {
    const agents = [
      { createdBy: { clientId: "client-1", clientName: "   " } },
      { createdBy: { clientId: "client-1", clientName: "  Phone  " } },
      { createdBy: { clientId: "client-1", clientName: "Later" } },
    ];
    expect(findCachedClientName(agents, "client-1")).toBe("Phone");
    expect(findCachedClientName(agents, "missing")).toBeUndefined();
  });

  it("builds relay ids from explicit and hosted relay TLS policy", () => {
    expect(
      relayConnectionFromOffer({
        v: 2,
        serverId: "server-1",
        relay: { endpoint: "relay.example.com:443", useTls: true },
        daemonPublicKeyB64: "  key-1  ",
      }),
    ).toEqual({
      id: "relay:wss:relay.example.com:443",
      type: "relay",
      relayEndpoint: "relay.example.com:443",
      useTls: true,
      daemonPublicKeyB64: "key-1",
    });
    expect(
      relayConnectionFromOffer({
        v: 2,
        serverId: "server-1",
        relay: { endpoint: "relay.example.com:80", useTls: false },
        daemonPublicKeyB64: "key-2",
      }).id,
    ).toBe("relay:relay.example.com:80");
  });

  it("normalizes stored profiles while discarding invalid connections", () => {
    const profile = normalizeStoredHostProfile({
      serverId: "server-1",
      label: "  Main  ",
      connections: [
        { type: "directTcp", endpoint: "localhost:6767" },
        { type: "directSocket", path: "   " },
        { type: "remoteSsh", host: "dev.example.com", sshPort: 2222, daemonPort: 6767 },
        { type: "relay", relayEndpoint: "relay.example.com:443", daemonPublicKeyB64: " key " },
      ],
      preferredConnectionId: "missing",
    });

    expect(profile).not.toBeNull();
    expect(profile).toMatchObject({ serverId: "server-1", label: "Main" });
    expect(profile?.connections.map((connection) => connection.type)).toEqual([
      "directTcp",
      "remoteSsh",
      "relay",
    ]);
    expect(profile?.preferredConnectionId).toBe(profile?.connections[0]?.id ?? null);
  });

  it("rejects invalid stored profiles and profiles whose connections all normalize away", () => {
    expect(normalizeStoredHostProfile({ serverId: "", connections: [] })).toBeNull();
    expect(
      normalizeStoredHostProfile({
        serverId: "server-1",
        connections: [{ type: "directSocket", path: "   " }],
      }),
    ).toBeNull();
    expect(
      normalizeStoredHostProfile({
        serverId: "server-1",
        connections: [{ type: "remoteSsh", host: "bad host" }],
      }),
    ).toBeNull();
  });

  it("recognizes exact connections across registry profiles", () => {
    const direct: HostConnection = {
      id: "direct:localhost:6767",
      type: "directTcp",
      endpoint: "localhost:6767",
    };
    const same: HostConnection = { ...direct };
    const differentTls: HostConnection = { ...direct, useTls: true };
    const profiles = [host("one", [direct]), host("two", [differentTls])];

    expect(hostHasConnection(profiles[0]!, same)).toBe(true);
    expect(hostHasConnection(profiles[0]!, differentTls)).toBe(false);
    expect(registryHasConnection(profiles, differentTls)).toBe(true);
    expect(registryHasConnection(profiles, { ...direct, endpoint: "localhost:7000" })).toBe(false);
  });
});
