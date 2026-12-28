import { describe, expect, test } from "vitest";
import { createTempDir } from "../test-utils/temp-dir.js";

import { parseConnectionOfferFromUrl } from "@getpaseo/protocol/connection-offer";

import { generateLocalPairingOffer } from "./pairing-offer.js";

describe("local pairing offer", () => {
  test("advertises the resolvable hosted relay alias by default", async () => {
    const home = await createTempDir("paseo-pairing-offer-");

    const pairing = await generateLocalPairingOffer({ paseoHome: home, includeQr: false });
    const parsed = parseConnectionOfferFromUrl(pairing.url!);

    expect(parsed?.relay.endpoint).toBe("relay-next.paseo.sh:443");
    expect(parsed?.relay.useTls).toBe(true);
  });

  test("carries the requested role in the pairing offer", async () => {
    const home = await createTempDir("paseo-pairing-offer-");

    const pairing = await generateLocalPairingOffer({
      paseoHome: home,
      includeQr: false,
      clientName: "Team admin",
      role: "admin",
    });
    const parsed = parseConnectionOfferFromUrl(pairing.url!);

    expect(parsed?.role).toBe("admin");
  });
});
