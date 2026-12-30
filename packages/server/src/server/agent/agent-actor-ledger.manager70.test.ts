import { describe, expect, test } from "vitest";

import { InMemoryAgentActorLedger } from "./agent-actor-ledger.js";

describe("in-memory actor ledger recovery", () => {
  test("coalesces duplicate client messages while filling provider metadata later", async () => {
    const ledger = new InMemoryAgentActorLedger();
    const actor = { clientId: "tablet", clientName: "Tablet" };

    await ledger.record({
      agentId: "agent-1",
      clientMessageId: "message-1",
      text: "hello",
      actor,
      recordedAt: "2026-12-01T00:00:00.000Z",
    });
    await ledger.record({
      agentId: "agent-1",
      clientMessageId: "message-1",
      text: "hello",
      actor,
      recordedAt: "2026-12-01T00:00:00.000Z",
      providerMessageId: "provider-1",
      turnId: "turn-1",
      outcome: "accepted",
    });
    await ledger.record({
      agentId: "agent-1",
      clientMessageId: "message-2",
      text: "second",
      actor: { clientId: "cli" },
      recordedAt: "2026-12-01T00:00:01.000Z",
    });

    await expect(ledger.list("agent-1")).resolves.toEqual([
      {
        clientMessageId: "message-1",
        textDigest: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
        actor,
        recordedAt: "2026-12-01T00:00:00.000Z",
        characters: 5,
        providerMessageId: "provider-1",
        turnId: "turn-1",
        outcome: "accepted",
      },
      {
        clientMessageId: "message-2",
        textDigest: "16367aacb67a4a017c8da8ab95682ccb390863780f7114dda0a0e0c55644c7c4",
        actor: { clientId: "cli" },
        recordedAt: "2026-12-01T00:00:01.000Z",
        characters: 6,
      },
    ]);
  });

  test("does not create a ledger entry when only a provider id arrives for an unknown message", async () => {
    const ledger = new InMemoryAgentActorLedger();

    await ledger.setProviderMessageId("missing-agent", "missing-message", "provider-1");

    await expect(ledger.list("missing-agent")).resolves.toEqual([]);
  });
});
