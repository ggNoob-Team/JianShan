import { describe, expect, it } from "vitest";
import {
  AgentTimelineItemPayloadSchema,
  ServerInfoStatusPayloadSchema,
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
} from "./messages.js";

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

  it("accepts a summary tool-detail mode only for bounded backward history", () => {
    const request = {
      type: "fetch_agent_timeline_request",
      agentId: "agent-1",
      requestId: "req-summary",
      direction: "before",
      cursor: { epoch: "epoch-1", seq: 25 },
      limit: 160,
      maxBytes: 524_288,
      projection: "projected",
      toolDetailMode: "summary",
    };

    expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
    expect(
      SessionInboundMessageSchema.safeParse({ ...request, toolDetailMode: "preview" }).success,
    ).toBe(false);
  });

  it("retains the detailOmitted marker on tool call items", () => {
    const item = AgentTimelineItemPayloadSchema.parse({
      type: "tool_call",
      callId: "call-1",
      name: "shell",
      status: "completed",
      error: null,
      detail: { type: "shell", command: "echo hello" },
      detailOmitted: true,
    });

    expect(item).toEqual({
      type: "tool_call",
      callId: "call-1",
      name: "shell",
      status: "completed",
      error: null,
      detail: { type: "shell", command: "echo hello" },
      detailOmitted: true,
    });
  });

  it("accepts an on-demand timeline item detail request and response", () => {
    const request = {
      type: "agent.timeline.get_item_detail.request",
      agentId: "agent-1",
      requestId: "req-detail",
      cursor: { epoch: "epoch-1", seq: 42 },
      toolCall: { callId: "call-1", name: "shell" },
    };
    expect(SessionInboundMessageSchema.parse(request)).toEqual(request);

    const response = {
      type: "agent.timeline.get_item_detail.response",
      payload: {
        requestId: "req-detail",
        agentId: "agent-1",
        epoch: "epoch-1",
        staleCursor: false,
        error: null,
        entry: {
          provider: "codex",
          item: {
            type: "tool_call",
            callId: "call-1",
            name: "shell",
            status: "completed",
            error: null,
            detail: { type: "shell", command: "echo hello", output: "hello\n", exitCode: 0 },
          },
          timestamp: "2026-12-19T05:00:00.000Z",
          seqStart: 42,
          seqEnd: 42,
          sourceSeqRanges: [{ startSeq: 42, endSeq: 42 }],
          collapsed: ["tool_lifecycle"],
        },
      },
    };
    expect(SessionOutboundMessageSchema.parse(response)).toEqual(response);
  });

  it("retains the agentTimelineLazyToolDetails server feature", () => {
    const parsed = ServerInfoStatusPayloadSchema.parse({
      status: "server_info",
      serverId: "srv-1",
      features: { agentTimelineLazyToolDetails: true },
    });

    expect(parsed.features?.agentTimelineLazyToolDetails).toBe(true);
  });
});
