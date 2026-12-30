import { describe, expect, it } from "vitest";
import type { ConnectionLinkImport } from "@/runtime/host-runtime";
import { openPairScan } from "./add-host/internal/pair-scan-model";

const RELAY_LINK = "relay://pairing-token";

function scanner(outcome: ConnectionLinkImport) {
  const events: string[] = [];
  const model = openPairScan({
    importConnectionLink: async (link) => {
      events.push(`import:${link}`);
      return outcome;
    },
    onConnected: (serverId) => events.push(`connected:${serverId}`),
  });
  return { events, model };
}

async function settle() {
  await Promise.resolve();
  await Promise.resolve();
}

describe("pair scan lifecycle ownership", () => {
  it("accepts relay links and notifies subscribers for each state transition", async () => {
    const { events, model } = scanner({ status: "connected", serverId: "server-1" });
    const states: string[] = [];
    const unsubscribe = model.subscribe(() => states.push(model.getState().status));

    model.scan(RELAY_LINK);
    await settle();

    expect(events).toEqual([`import:${RELAY_LINK}`, "connected:server-1"]);
    expect(states).toEqual(["pairing", "connected"]);
    unsubscribe();
  });

  it("stops notifying an unsubscribed listener while keeping the scan state live", async () => {
    const { model } = scanner({ status: "cancelled" });
    let notifications = 0;
    const unsubscribe = model.subscribe(() => {
      notifications += 1;
    });
    unsubscribe();

    model.scan(RELAY_LINK);
    await settle();

    expect(notifications).toBe(0);
    expect(model.getState()).toEqual({ status: "stopped", error: null });
  });

  it("ignores scans after close, including a result that resolves later", async () => {
    let finish: ((outcome: ConnectionLinkImport) => void) | undefined;
    const model = openPairScan({
      importConnectionLink: () =>
        new Promise<ConnectionLinkImport>((resolve) => {
          finish = resolve;
        }),
      onConnected: () => {
        throw new Error("closed scan must not connect");
      },
    });

    model.scan(RELAY_LINK);
    model.close();
    expect(finish).toBeTypeOf("function");
    finish?.({ status: "connected", serverId: "server-1" });
    await settle();

    expect(model.getState()).toEqual({ status: "pairing" });
  });
});
