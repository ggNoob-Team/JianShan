import { describe, expect, it } from "vitest";
import { AgentMessageSchema } from "./agent-message.js";

describe("AgentMessageSchema", () => {
  it("parses a message with optional sender metadata", () => {
    const input = {
      event: "permission-required",
      sender: { id: "agent-1", serverId: "server-1", title: "Build agent" },
      text: "Approve the command",
    } as const;

    expect(AgentMessageSchema.parse(input)).toEqual(input);
  });

  it.each(["message", "finished", "errored", "permission-required", "closed"] as const)(
    "accepts the %s event",
    (event) => {
      expect(AgentMessageSchema.parse({ event, sender: { id: "agent-1" }, text: "" })).toEqual({
        event,
        sender: { id: "agent-1" },
        text: "",
      });
    },
  );

  it("rejects an empty sender id and unknown event", () => {
    expect(
      AgentMessageSchema.safeParse({ event: "message", sender: { id: "" }, text: "hello" }).success,
    ).toBe(false);
    expect(
      AgentMessageSchema.safeParse({ event: "started", sender: { id: "agent-1" }, text: "hello" })
        .success,
    ).toBe(false);
  });
});
