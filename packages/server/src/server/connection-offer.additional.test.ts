import { describe, expect, it } from "vitest";
import {
  buildOfferEndpoints,
  createConnectionOfferV2,
  encodeOfferToFragmentUrl,
} from "./connection-offer.js";

describe("connection offer helpers", () => {
  it("includes a wildcard LAN endpoint and localhost fallback", () => {
    process.env.PASEO_PRIMARY_LAN_IP = "192.0.2.10";
    try {
      expect(buildOfferEndpoints({ listenHost: "0.0.0.0", port: 6767 })).toEqual([
        "192.0.2.10:6767",
        "localhost:6767",
      ]);
    } finally {
      delete process.env.PASEO_PRIMARY_LAN_IP;
    }
  });

  it("omits the daemon host for loopback listeners and encodes a versioned offer", async () => {
    expect(buildOfferEndpoints({ listenHost: "127.0.0.1", port: 6767 })).toEqual([
      "localhost:6767",
    ]);
    const offer = await createConnectionOfferV2({
      serverId: "server-1",
      daemonPublicKeyB64: "key",
      relay: { endpoint: "relay.example", useTls: true },
      clientName: "Phone",
      role: "admin",
    });
    expect(offer).toMatchObject({ v: 2, serverId: "server-1", clientName: "Phone", role: "admin" });
    expect(encodeOfferToFragmentUrl({ offer, appBaseUrl: "https://paseo.example/" })).toMatch(
      /^https:\/\/paseo\.example\/#offer=/,
    );
  });
});
