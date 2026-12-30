import { describe, expect, it } from "vitest";

import {
  buildDaemonWebSocketUrl,
  buildRelayWebSocketUrl,
  deriveLabelFromEndpoint,
  extractHostPortFromWebSocketUrl,
  isRelayClientWebSocketUrl,
  normalizeHostPort,
  normalizeLoopbackToLocalhost,
  normalizeRelayProtocolVersion,
  parseConnectionUri,
  parseHostPort,
  parseRelayConnectionUri,
  serializeConnectionUri,
  serializeConnectionUriForStorage,
  serializeRelayConnectionUri,
  shouldUseTlsForDefaultHostedRelay,
} from "./daemon-endpoints.js";

describe("daemon endpoint protocol edge cases", () => {
  it("parses and normalizes IPv4, IPv6, whitespace, and loopback endpoints", () => {
    expect(parseHostPort("  example.test:65535 ")).toEqual({
      host: "example.test",
      port: 65535,
      isIpv6: false,
    });
    expect(parseHostPort("[2001:db8::1]:443")).toEqual({
      host: "2001:db8::1",
      port: 443,
      isIpv6: true,
    });
    expect(normalizeHostPort(" [::1]:6767 ")).toBe("[::1]:6767");
    expect(normalizeLoopbackToLocalhost("127.0.0.1:6767")).toBe("localhost:6767");
    expect(normalizeLoopbackToLocalhost("0.0.0.0:80")).toBe("localhost:80");
    expect(normalizeLoopbackToLocalhost("[::1]:443")).toBe("localhost:443");
    expect(normalizeLoopbackToLocalhost("[::]:443")).toBe("localhost:443");
    expect(normalizeLoopbackToLocalhost("[2001:db8::1]:443")).toBe("[2001:db8::1]:443");
  });

  it("rejects malformed hosts and ports with actionable errors", () => {
    for (const [value, message] of [
      ["", "Host is required"],
      ["host", "Invalid host:port"],
      ["host:0", "port must be between 1 and 65535"],
      ["host:65536", "port must be between 1 and 65535"],
      ["[::1]", "Invalid host:port"],
      ["[]:12", "Invalid host:port"],
      ["host:x", "Invalid host:port"],
    ] as const) {
      expect(() => parseHostPort(value)).toThrow(message);
    }
    expect(deriveLabelFromEndpoint("bad")).toBe("Unnamed Host");
    expect(deriveLabelFromEndpoint("host.test:123")).toBe("host.test");
  });

  it("parses connection URIs without URL behavior and keeps storage passwords private", () => {
    expect(parseConnectionUri(" tcp://[::1]:6767?ssl=true&password=a%20b#ignored ")).toEqual({
      host: "::1",
      port: 6767,
      isIpv6: true,
      useTls: true,
      password: "a b",
    });
    expect(serializeConnectionUri({ host: "::1", port: 6767, isIpv6: true, useTls: true })).toBe(
      "tcp://[::1]:6767?ssl=true",
    );
    expect(
      serializeConnectionUriForStorage({
        host: "example.test",
        port: 443,
        isIpv6: false,
        useTls: false,
        password: "a b+c",
      }),
    ).toBe("tcp://example.test:443?password=a+b%2Bc");
    expect(() => parseConnectionUri("")).toThrow("Connection URI is required");
    expect(() => parseConnectionUri("localhost:6767")).toThrow("Invalid connection URI");
    expect(() => parseConnectionUri("udp://localhost:6767")).toThrow("protocol must be tcp");
    expect(() => parseConnectionUri("tcp://user@localhost:6767")).toThrow("userinfo");
    expect(() => parseConnectionUri("tcp://localhost")).toThrow("port is required");
    expect(() => parseConnectionUri("tcp://:6767")).toThrow("host is required");
    expect(() => parseConnectionUri("tcp://localhost:0")).toThrow("port must be between");
    expect(() => parseConnectionUri("tcp://[::1]6767")).toThrow("port is required");
  });

  it("parses, serializes, and rejects relay URI variants", () => {
    const parsed = parseRelayConnectionUri(
      "  relay://relay.test:1234/server%20id?key=abc%2Bdef&ssl=true&password=p%20w&key=ignored  ",
    );
    expect(parsed).toEqual({
      offer: {
        v: 2,
        serverId: "server id",
        daemonPublicKeyB64: "abc+def",
        relay: { endpoint: "relay.test:1234", useTls: true },
      },
      password: "p w",
    });
    expect(serializeRelayConnectionUri(parsed)).toBe(
      "relay://relay.test:1234/server%20id?key=abc%2Bdef&ssl=true&password=p+w",
    );
    expect(parseRelayConnectionUri("relay://relay.test:1234/server?key=k")).toEqual({
      offer: {
        v: 2,
        serverId: "server",
        daemonPublicKeyB64: "k",
        relay: { endpoint: "relay.test:1234", useTls: false },
      },
    });
    expect(
      parseRelayConnectionUri("paseo://ignored#connect=relay%3A%2F%2Frelay.test%3A1%2Fs%3Fkey%3Dk")
        .offer.serverId,
    ).toBe("s");
    for (const value of [
      "http://relay.test/s?key=k",
      "relay://user@relay.test/s?key=k",
      "relay://relay.test/s",
      "relay://relay.test/?key=k",
      "relay://relay.test/s?key=%ZZ",
      "relay://relay.test/s?key=k%ZZ",
      "relay://relay.test:0/s?key=k",
    ]) {
      expect(() => parseRelayConnectionUri(value)).toThrow();
    }
  });

  it("normalizes relay protocol versions and builds routed websocket URLs", () => {
    expect(normalizeRelayProtocolVersion(undefined)).toBe("2");
    expect(normalizeRelayProtocolVersion(null, "1")).toBe("1");
    expect(normalizeRelayProtocolVersion(" 1 ")).toBe("1");
    expect(normalizeRelayProtocolVersion(2)).toBe("2");
    expect(normalizeRelayProtocolVersion(" ", "1")).toBe("1");
    expect(normalizeRelayProtocolVersion(true)).toBe("2");
    expect(() => normalizeRelayProtocolVersion("3")).toThrow("Relay version");

    expect(buildDaemonWebSocketUrl("[::1]:6767", { useTls: false })).toBe("ws://[::1]:6767/ws");
    const hosted = new URL(
      buildRelayWebSocketUrl({
        endpoint: "relay.paseo.sh:443",
        useTls: true,
        serverId: "srv id",
        role: "client",
        connectionId: "conn",
        version: 1,
      }),
    );
    expect(hosted.hostname).toBe("relay-next.paseo.sh");
    expect(hosted.searchParams.get("serverId")).toBe("srv id");
    expect(hosted.searchParams.get("role")).toBe("client");
    expect(hosted.searchParams.get("connectionId")).toBe("conn");
    expect(hosted.searchParams.get("v")).toBe("1");
    expect(
      buildRelayWebSocketUrl({
        endpoint: "relay.test:80",
        useTls: false,
        serverId: "s",
        role: "server",
      }),
    ).toBe("ws://relay.test/ws?serverId=s&role=server&v=2");
  });

  it("extracts websocket endpoints and classifies relay clients", () => {
    expect(extractHostPortFromWebSocketUrl("wss://example.test/ws")).toBe("example.test:443");
    expect(extractHostPortFromWebSocketUrl("ws://example.test:8080/ws///")).toBe(
      "example.test:8080",
    );
    expect(extractHostPortFromWebSocketUrl("wss://[::1]/ws")).toBe("[::1]:443");
    expect(isRelayClientWebSocketUrl("wss://relay.test/ws?role=client&serverId=s")).toBe(true);
    expect(isRelayClientWebSocketUrl("wss://relay.test/ws?role=server&serverId=s")).toBe(false);
    expect(isRelayClientWebSocketUrl("not a url")).toBe(false);
    for (const value of ["http://example.test/ws", "wss://example.test/nope", "wss:///ws"]) {
      expect(() => extractHostPortFromWebSocketUrl(value)).toThrow();
    }
    expect(shouldUseTlsForDefaultHostedRelay("relay.test:443")).toBe(true);
    expect(shouldUseTlsForDefaultHostedRelay("relay.test:80")).toBe(false);
    expect(shouldUseTlsForDefaultHostedRelay("bad")).toBe(false);
  });
});
