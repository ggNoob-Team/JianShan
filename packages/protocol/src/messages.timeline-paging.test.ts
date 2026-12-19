import { describe, expect, it } from "vitest";
import { ServerInfoStatusPayloadSchema, SessionInboundMessageSchema } from "./messages.js";

const bareTimelineRequest = {
  type: "fetch_agent_timeline_request",
  agentId: "agent-1",
  requestId: "req-1",
};

describe("timeline history paging protocol", () => {
  it("accepts an optional positive maxBytes budget on older-history requests", () => {
    expect(SessionInboundMessageSchema.parse(bareTimelineRequest)).toEqual(bareTimelineRequest);

    const budgeted = {
      type: "fetch_agent_timeline_request",
      agentId: "agent-1",
      requestId: "req-2",
      direction: "before",
      cursor: { epoch: "epoch-1", seq: 25 },
      limit: 160,
      maxBytes: 524_288,
      projection: "projected",
    };
    expect(SessionInboundMessageSchema.parse(budgeted)).toEqual(budgeted);

    for (const maxBytes of [0, -1, 1.5]) {
      expect(SessionInboundMessageSchema.safeParse({ ...budgeted, maxBytes }).success).toBe(false);
    }
  });

  it("retains the agentTimelineHistoryPaging server feature", () => {
    const parsed = ServerInfoStatusPayloadSchema.parse({
      status: "server_info",
      serverId: "srv-1",
      features: { agentTimelineHistoryPaging: true },
    });

    expect(parsed.features?.agentTimelineHistoryPaging).toBe(true);
  });
});
