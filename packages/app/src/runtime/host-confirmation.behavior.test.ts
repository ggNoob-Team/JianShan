import { describe, expect, it } from "vitest";
import { defaultHostAppearance } from "@/hosts/appearance";
import type { ConnectionOffer } from "@getpaseo/protocol/connection-offer";
import type { HostProfile, RelayHostConnection } from "@/types/host-connection";
import { HostConfirmations } from "./host-confirmation";

const offer: ConnectionOffer = {
  v: 2,
  serverId: "server-1",
  daemonPublicKeyB64: "abcdEFGHijklMNOPqrstUVWX",
  relay: { endpoint: "relay.example.com:443", useTls: true },
};

function savedHost(connections: HostProfile["connections"]): HostProfile {
  return {
    serverId: "server-1",
    label: "Laptop",
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections,
    preferredConnectionId: connections[0]?.id ?? null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("HostConfirmations", () => {
  it("auto-approves an offer that exactly matches a saved relay connection", async () => {
    const confirmations = new HostConfirmations();
    const connection: RelayHostConnection = {
      id: "relay:wss:relay.example.com:443",
      type: "relay",
      relayEndpoint: "relay.example.com:443",
      useTls: true,
      daemonPublicKeyB64: offer.daemonPublicKeyB64,
    };

    await expect(confirmations.confirmLink(offer, [savedHost([connection])])).resolves.toBe(true);
    expect(confirmations.getPending()).toBeNull();
  });

  it("cancels the older request and ignores stale answers when a newer request replaces it", async () => {
    const confirmations = new HostConfirmations();
    const snapshots: Array<number | null> = [];
    confirmations.subscribe(() => snapshots.push(confirmations.getPending()?.id ?? null));

    const first = confirmations.confirmLink(offer, []);
    const secondOffer: ConnectionOffer = { ...offer, serverId: "server-2" };
    const second = confirmations.confirmLink(secondOffer, []);
    const current = confirmations.getPending();

    await expect(first).resolves.toBe(false);
    expect(current).not.toBeNull();
    confirmations.answer(1, true);
    expect(confirmations.getPending()?.serverId).toBe("server-2");
    confirmations.answer(current!.id, false);
    await expect(second).resolves.toBe(false);
    expect(confirmations.getPending()).toBeNull();
    expect(snapshots).toEqual([1, 2, null]);
  });

  it("reports changed connections as a distinct pending confirmation", async () => {
    const confirmations = new HostConfirmations();
    const pendingPromise = confirmations.confirmLink(offer, [
      savedHost([
        {
          id: "relay:wss:old.example.com",
          type: "relay",
          relayEndpoint: "old.example.com",
          useTls: true,
          daemonPublicKeyB64: offer.daemonPublicKeyB64,
        },
      ]),
    ]);

    const pending = confirmations.getPending();
    expect(pending).toMatchObject({
      id: 1,
      serverId: "server-1",
      kind: "changedConnection",
      relayEndpoint: "relay.example.com:443",
    });
    confirmations.answer(pending!.id, true);
    await expect(pendingPromise).resolves.toBe(true);
  });
});
