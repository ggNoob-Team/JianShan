import type { ProviderEvent } from "@getpaseo/plugin/server/provider";
import { describe, expect, it } from "vitest";
import { createDirectExampleProvider } from "../../../plugin-examples/provider-direct/server/provider.js";

async function settleProviderQueue(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("provider-direct example", () => {
  it("rejects clients that do not support the provider protocol", async () => {
    await expect(
      createDirectExampleProvider().connect({ versions: [99], capabilities: [] }),
    ).rejects.toThrow("Provider protocol version 1 is required");
  });

  it("replays persisted history and advertises the session command surface", async () => {
    const connection = await createDirectExampleProvider().connect({
      versions: [1],
      capabilities: ["session.persistence"],
    });
    const events: ProviderEvent[] = [];
    connection.onEvent((event: ProviderEvent) => events.push(event));

    await connection.send({
      type: "session.open",
      requestId: "open-1",
      sessionId: "session-1",
      config: {
        cwd: "/repo",
        env: {},
        mcpServers: {},
        settings: {},
        persist: true,
        title: "Restored example",
      },
      persistence: { version: 1, data: { nativeSessionId: "old-session" } },
      history: "replay",
    });
    await settleProviderQueue();

    expect(events).toEqual([
      expect.objectContaining({
        type: "session.opened",
        requestId: "open-1",
        sessionId: "session-1",
        restoration: "core",
        title: "Restored example",
        persistence: { version: 1, data: { nativeSessionId: "old-session" } },
      }),
      expect.objectContaining({ type: "session.config", sessionId: "session-1" }),
      {
        type: "session.commands",
        sessionId: "session-1",
        commands: [{ name: "reset", description: "Reset the example provider state" }],
      },
      {
        type: "timeline.item",
        sessionId: "session-1",
        item: { type: "assistant_message", id: "replayed-1", text: "Restored from persistence" },
      },
      { type: "session.ready", requestId: "open-1", sessionId: "session-1" },
    ]);

    await connection.close();
  });

  it("does not dispatch queued work after close and rejects later sends", async () => {
    const connection = await createDirectExampleProvider().connect({
      versions: [1],
      capabilities: [],
    });
    const events: ProviderEvent[] = [];
    connection.onEvent((event: ProviderEvent) => events.push(event));

    const queuedSend = connection.send({ type: "catalog", requestId: "catalog-1" });
    await connection.close();
    await queuedSend;
    await settleProviderQueue();

    expect(events).toEqual([]);
    await expect(connection.send({ type: "catalog", requestId: "catalog-2" })).rejects.toThrow(
      "Provider connection is closed",
    );
  });
});
