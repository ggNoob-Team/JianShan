import { describe, expect, it } from "vitest";
import { defaultHostAppearance } from "@/hosts/appearance";
import {
  createRemoteSshHostConnection,
  findCachedClientName,
  normalizeStoredHostProfile,
  orderHostsLocalFirst,
  resolveActiveHostServerId,
  resolveHostClientName,
  resolveHostRole,
  resolveLocalServerIdFromHosts,
  resolveRemoteLocalHostOnlySameUser,
  upsertHostConnectionInProfiles,
  type HostConnection,
  type HostProfile,
} from "./host-connection";

function makeHost(serverId: string): HostProfile {
  return {
    serverId,
    label: serverId,
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections: [],
    preferredConnectionId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("orderHostsLocalFirst", () => {
  it("moves the local host to the first position", () => {
    const remote = makeHost("srv_remote");
    const local = makeHost("srv_local");
    const anotherRemote = makeHost("srv_another_remote");

    expect(orderHostsLocalFirst([remote, local, anotherRemote], "srv_local")).toEqual([
      local,
      remote,
      anotherRemote,
    ]);
  });

  it("preserves host order when the local host is missing", () => {
    const hosts = [makeHost("srv_remote"), makeHost("srv_another_remote")];

    expect(orderHostsLocalFirst(hosts, "srv_local")).toBe(hosts);
  });

  it("preserves host order when there is no local host", () => {
    const hosts = [makeHost("srv_remote"), makeHost("srv_another_remote")];

    expect(orderHostsLocalFirst(hosts, null)).toBe(hosts);
  });
});

describe("resolveLocalServerIdFromHosts", () => {
  it.each<HostConnection>([
    {
      id: "direct:localhost:6767",
      type: "directTcp",
      endpoint: "localhost:6767",
    },
    {
      id: "direct:127.0.0.1:6767",
      type: "directTcp",
      endpoint: "127.0.0.1:6767",
    },
    {
      id: "direct:[::1]:6767",
      type: "directTcp",
      endpoint: "[::1]:6767",
    },
    {
      id: "socket:/tmp/paseo.sock",
      type: "directSocket",
      path: "/tmp/paseo.sock",
    },
    {
      id: "pipe:/tmp/paseo.pipe",
      type: "directPipe",
      path: "/tmp/paseo.pipe",
    },
  ])("identifies a local $type connection", (connection) => {
    const local = { ...makeHost("srv_local"), connections: [connection] };

    expect(resolveLocalServerIdFromHosts([makeHost("srv_remote"), local])).toBe("srv_local");
  });

  it("rejects non-loopback TCP hosts", () => {
    const remote = {
      ...makeHost("srv_remote"),
      connections: [
        {
          id: "direct:45.40.254.22:4100",
          type: "directTcp" as const,
          endpoint: "45.40.254.22:4100",
        },
      ],
    };

    expect(resolveLocalServerIdFromHosts([remote])).toBeNull();
  });
});

describe("resolveRemoteLocalHostOnlySameUser", () => {
  it("defaults on for a named remote host", () => {
    expect(
      resolveRemoteLocalHostOnlySameUser({
        clientName: "Alice",
        remoteLocalHost: { enabled: true, localServerId: "srv_local" },
      }),
    ).toBe(true);
  });

  it("preserves an explicit off setting", () => {
    expect(
      resolveRemoteLocalHostOnlySameUser({
        clientName: "Alice",
        remoteLocalHost: { enabled: true, localServerId: "srv_local", onlySameUser: false },
      }),
    ).toBe(false);
  });

  it("stays off when the remote pairing link has no clientName", () => {
    expect(
      resolveRemoteLocalHostOnlySameUser({
        clientName: undefined,
        remoteLocalHost: { enabled: true, localServerId: "srv_local" },
      }),
    ).toBe(false);
  });
});

describe("normalizeStoredHostProfile", () => {
  it("normalizes the paired client name", () => {
    const profile = normalizeStoredHostProfile({
      serverId: "srv_named",
      clientName: "  Harmony Emulator  ",
      connections: [{ type: "directTcp", endpoint: "localhost:6767" }],
    });

    expect(profile?.clientName).toBe("Harmony Emulator");
  });

  it("preserves the same-user local-host setting", () => {
    const profile = normalizeStoredHostProfile({
      serverId: "srv_named",
      clientName: "Alice",
      remoteLocalHost: { enabled: true, localServerId: "srv_local", onlySameUser: false },
      connections: [{ type: "directTcp", endpoint: "localhost:6767" }],
    });

    expect(profile?.remoteLocalHost).toEqual({
      enabled: true,
      localServerId: "srv_local",
      onlySameUser: false,
    });
  });

  it("preserves the paired admin role and treats legacy hosts as members", () => {
    const admin = normalizeStoredHostProfile({
      serverId: "srv_admin",
      clientName: "Team admin",
      role: "admin",
      connections: [{ type: "directTcp", endpoint: "localhost:6767" }],
    });

    expect(resolveHostRole({ role: admin?.role })).toBe("admin");
    expect(resolveHostRole({ role: undefined })).toBe("member");
  });

  it("leaves legacy profiles without a client name", () => {
    expect(resolveHostClientName({ clientName: undefined })).toBeUndefined();
    expect(resolveHostClientName({ clientName: "   " })).toBeUndefined();
    expect(resolveHostClientName({ clientName: " 少爷 " })).toBe("少爷");
  });

  it("finds the cached client name for the current client id", () => {
    const agents = [
      { createdBy: { clientId: "cid_other", clientName: "Other" } },
      { createdBy: { clientId: "cid_current", clientName: " 少爷 " } },
      { createdBy: { clientId: "cid_current", clientName: "Ignored" } },
    ];

    expect(findCachedClientName(agents, "cid_current")).toBe("少爷");
    expect(findCachedClientName(agents, "cid_missing")).toBeUndefined();
  });

  it("loads direct TCP connections stored before TLS and password fields existed", () => {
    const profile = normalizeStoredHostProfile({
      serverId: "srv_old",
      label: "Old Host",
      connections: [
        {
          id: "direct:127.0.0.1:6767",
          type: "directTcp",
          endpoint: "127.0.0.1:6767",
        },
      ],
      preferredConnectionId: "direct:127.0.0.1:6767",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });

    expect(profile).not.toBeNull();
    expect(profile?.connections[0]).toEqual({
      id: "direct:localhost:6767",
      type: "directTcp",
      endpoint: "localhost:6767",
      useTls: false,
    });
    expect(profile?.connections[0]).not.toHaveProperty("password");
  });

  it("moves a stored direct TCP password to the host profile", () => {
    const profile = normalizeStoredHostProfile({
      serverId: "srv_legacy",
      connections: [{ type: "directTcp", endpoint: "localhost:6767", password: "old-secret" }],
    });
    expect(profile?.password).toBe("old-secret");
    expect(profile?.connections[0]).not.toHaveProperty("password");
  });

  it("preserves legacy relay ids when TLS is absent", () => {
    const profile = normalizeStoredHostProfile({
      serverId: "srv_relay",
      connections: [
        {
          id: "relay:relay.example.com:80",
          type: "relay",
          relayEndpoint: "relay.example.com:80",
          daemonPublicKeyB64: "pubkey",
        },
      ],
    });

    expect(profile?.connections[0]).toEqual({
      id: "relay:relay.example.com:80",
      type: "relay",
      relayEndpoint: "relay.example.com:80",
      daemonPublicKeyB64: "pubkey",
    });
  });

  it("namespaces relay ids only when TLS is true", () => {
    const profile = normalizeStoredHostProfile({
      serverId: "srv_relay",
      connections: [
        {
          id: "relay:relay.example.com:443",
          type: "relay",
          relayEndpoint: "relay.example.com:443",
          useTls: true,
          daemonPublicKeyB64: "pubkey",
        },
      ],
    });

    expect(profile?.connections[0]).toEqual({
      id: "relay:wss:relay.example.com:443",
      type: "relay",
      relayEndpoint: "relay.example.com:443",
      useTls: true,
      daemonPublicKeyB64: "pubkey",
    });
  });

  it("gives a host stored before appearance existed the default appearance", () => {
    const profile = normalizeStoredHostProfile({
      serverId: "srv_old",
      connections: [
        { id: "socket:/tmp/paseo.sock", type: "directSocket", path: "/tmp/paseo.sock" },
      ],
    });

    expect(profile?.appearance).toEqual({ color: "none", badgeDisplay: null });
  });

  it("loads a stored appearance the user chose", () => {
    const profile = normalizeStoredHostProfile({
      serverId: "srv_new",
      appearance: { color: "teal", badgeDisplay: "icon" },
      connections: [
        { id: "socket:/tmp/paseo.sock", type: "directSocket", path: "/tmp/paseo.sock" },
      ],
    });

    expect(profile?.appearance).toEqual({ color: "teal", badgeDisplay: "icon" });
  });

  it("normalizes stored Remote SSH connection parameters", () => {
    const profile = normalizeStoredHostProfile({
      serverId: "srv_ssh",
      connections: [
        {
          type: "remoteSsh",
          host: " deploy@example.com ",
          sshPort: 2222,
          daemonPort: 7777,
        },
      ],
    });

    expect(profile?.connections[0]).toEqual({
      id: "ssh:deploy%40example.com:2222:7777",
      type: "remoteSsh",
      host: "deploy@example.com",
      sshPort: 2222,
      daemonPort: 7777,
    });
  });
});

describe("createRemoteSshHostConnection", () => {
  it("keeps optional SSH settings absent", () => {
    expect(createRemoteSshHostConnection({ host: "build-box" })).toEqual({
      id: "ssh:build-box::",
      type: "remoteSsh",
      host: "build-box",
    });
  });

  it("rejects invalid SSH destinations and ports", () => {
    expect(() => createRemoteSshHostConnection({ host: "" })).toThrow("SSH host is required");
    expect(() => createRemoteSshHostConnection({ host: "bad host" })).toThrow(
      "SSH host is invalid",
    );
    expect(() => createRemoteSshHostConnection({ host: "build-box", sshPort: 70000 })).toThrow(
      "SSH port must be between 1 and 65535",
    );
    expect(() => createRemoteSshHostConnection({ host: "build-box", daemonPort: 0 })).toThrow(
      "Daemon port must be between 1 and 65535",
    );
  });
});

describe("upsertHostConnectionInProfiles", () => {
  it("stores a changed pairing role", () => {
    const [profile] = upsertHostConnectionInProfiles({
      profiles: [makeHost("srv_role")],
      serverId: "srv_role",
      clientName: "Team admin",
      role: "admin",
      connection: {
        id: "direct:localhost:6767",
        type: "directTcp",
        endpoint: "localhost:6767",
      },
    });

    expect(profile).toMatchObject({ clientName: "Team admin", role: "admin" });
  });

  const connection: HostConnection = {
    id: "socket:/tmp/paseo.sock",
    type: "directSocket",
    path: "/tmp/paseo.sock",
  };

  it("keeps the paired client name when a later link omits it", () => {
    const existing: HostProfile = {
      ...makeHost("srv_named"),
      clientName: "Harmony Emulator",
    };

    const [unchanged] = upsertHostConnectionInProfiles({
      profiles: [existing],
      serverId: "srv_named",
      connection,
    });
    expect(unchanged.clientName).toBe("Harmony Emulator");

    const [renamed] = upsertHostConnectionInProfiles({
      profiles: [existing],
      serverId: "srv_named",
      clientName: "Living Room Tablet",
      connection,
    });
    expect(renamed.clientName).toBe("Living Room Tablet");
  });

  it.each([false, true])(
    "keeps destinations distinct when a persisted route shares an origin (C already saved: %s)",
    (savedC) => {
      const route: HostConnection = { id: "via:srv_a", type: "routed", originServerId: "srv_a" };
      const directB: HostConnection = {
        id: "direct:b:6767",
        type: "directTcp",
        endpoint: "b:6767",
      };
      const directC: HostConnection = {
        id: "direct:c:6767",
        type: "directTcp",
        endpoint: "c:6767",
      };
      const b: HostProfile = {
        ...makeHost("srv_b"),
        label: "My B",
        connections: [route, directB],
        preferredConnectionId: route.id,
      };
      const c: HostProfile = {
        ...makeHost("srv_c"),
        label: "My C",
        connections: [directC],
        preferredConnectionId: directC.id,
      };
      const profiles = upsertHostConnectionInProfiles({
        profiles: savedC ? [b, c] : [b],
        serverId: "srv_c",
        label: "Fleet C",
        connection: route,
      });
      expect(profiles).toHaveLength(2);
      expect(profiles[0]).toEqual(b);
      expect(profiles[1]).toMatchObject({
        serverId: "srv_c",
        label: savedC ? "My C" : "Fleet C",
        connections: savedC ? [directC, route] : [route],
        preferredConnectionId: savedC ? directC.id : route.id,
      });
      expect(
        upsertHostConnectionInProfiles({
          profiles,
          serverId: "srv_b",
          label: "Fleet B",
          connection: route,
        }),
      ).toBe(profiles);
    },
  );

  it("gives a newly discovered host the default appearance", () => {
    const [profile] = upsertHostConnectionInProfiles({
      profiles: [],
      serverId: "srv_new",
      connection,
    });

    expect(profile.appearance).toEqual({ color: "none", badgeDisplay: null });
  });

  it("keeps the appearance the user chose when the host reconnects", () => {
    const existing: HostProfile = {
      ...makeHost("srv_known"),
      appearance: { color: "amber", badgeDisplay: "hidden" },
      connections: [],
    };

    const [profile] = upsertHostConnectionInProfiles({
      profiles: [existing],
      serverId: "srv_known",
      connection,
    });

    expect(profile.appearance).toEqual({ color: "amber", badgeDisplay: "hidden" });
  });

  it("replaces a direct connection when its settings change", () => {
    const existingConnection: HostConnection = {
      id: "direct:example.test:6767",
      type: "directTcp",
      endpoint: "example.test:6767",
      useTls: false,
    };
    const existing: HostProfile = {
      ...makeHost("srv_known"),
      label: "My host",
      password: "old-secret",
      connections: [existingConnection],
      preferredConnectionId: existingConnection.id,
    };
    const replacement: HostConnection = {
      ...existingConnection,
      useTls: true,
    };

    const [profile] = upsertHostConnectionInProfiles({
      profiles: [existing],
      serverId: "srv_known",
      connection: replacement,
      password: "new-secret",
    });

    expect(profile.connections).toEqual([replacement]);
    expect("password" in profile.connections[0]!).toBe(false);
    expect(profile.label).toBe("My host");
    expect(profile.password).toBe("new-secret");
    expect(profile.preferredConnectionId).toBe(replacement.id);
  });

  it("replaces the requested connection and prefers its replacement", () => {
    const direct: HostConnection = {
      id: "direct:example.test:6767",
      type: "directTcp",
      endpoint: "example.test:6767",
    };
    const oldRelay: HostConnection = {
      id: "relay:old-relay.example:443",
      type: "relay",
      relayEndpoint: "old-relay.example:443",
      daemonPublicKeyB64: "old-key",
    };
    const newRelay: HostConnection = {
      id: "relay:new-relay.example:443",
      type: "relay",
      relayEndpoint: "new-relay.example:443",
      daemonPublicKeyB64: "new-key",
    };
    const existing: HostProfile = {
      ...makeHost("srv_known"),
      connections: [direct, oldRelay],
      preferredConnectionId: oldRelay.id,
    };

    const [profile] = upsertHostConnectionInProfiles({
      profiles: [existing],
      serverId: "srv_known",
      connection: newRelay,
      replaceConnectionId: oldRelay.id,
    });

    expect(profile.connections).toEqual([direct, newRelay]);
    expect(profile.preferredConnectionId).toBe(newRelay.id);
  });
});

describe("resolveActiveHostServerId", () => {
  it("uses the selected host when one is set", () => {
    expect(
      resolveActiveHostServerId({
        selectedServerId: "srv_selected",
        localServerId: "srv_local",
        hosts: [makeHost("srv_local"), makeHost("srv_selected")],
        orderedHosts: [makeHost("srv_local"), makeHost("srv_selected")],
      }),
    ).toBe("srv_selected");
  });

  it("falls back to the local host when it is connected", () => {
    expect(
      resolveActiveHostServerId({
        selectedServerId: null,
        localServerId: "srv_local",
        hosts: [makeHost("srv_local"), makeHost("srv_remote")],
        orderedHosts: [makeHost("srv_local"), makeHost("srv_remote")],
      }),
    ).toBe("srv_local");
  });

  it("skips a stopped local daemon and uses the first connected host", () => {
    // Regression: a stopped local daemon's serverId persists but isn't in `hosts`.
    // Falling back to it would resolve the section to an unknown id ("host not found").
    expect(
      resolveActiveHostServerId({
        selectedServerId: null,
        localServerId: "srv_local_stopped",
        hosts: [makeHost("srv_remote")],
        orderedHosts: [makeHost("srv_remote")],
      }),
    ).toBe("srv_remote");
  });

  it("returns null when no hosts are connected", () => {
    expect(
      resolveActiveHostServerId({
        selectedServerId: null,
        localServerId: "srv_local_stopped",
        hosts: [],
        orderedHosts: [],
      }),
    ).toBeNull();
  });

  it("ignores a selected host that is not connected", () => {
    // A stale selection (e.g. the host was removed) must not be used unless it is
    // currently connected, or the section resolves to an unknown id ("host not found").
    expect(
      resolveActiveHostServerId({
        selectedServerId: "srv_stale_selection",
        localServerId: null,
        hosts: [makeHost("srv_remote")],
        orderedHosts: [makeHost("srv_remote")],
      }),
    ).toBe("srv_remote");
  });

  it("falls through a disconnected selection to the connected local host", () => {
    expect(
      resolveActiveHostServerId({
        selectedServerId: "srv_stale_selection",
        localServerId: "srv_local",
        hosts: [makeHost("srv_local"), makeHost("srv_remote")],
        orderedHosts: [makeHost("srv_local"), makeHost("srv_remote")],
      }),
    ).toBe("srv_local");
  });
});
