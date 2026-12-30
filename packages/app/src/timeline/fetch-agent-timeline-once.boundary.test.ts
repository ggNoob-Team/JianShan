import { describe, expect, it } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { fetchAgentTimelineOnce } from "./fetch-agent-timeline-once";

type TimelineRequest = Parameters<DaemonClient["fetchAgentTimeline"]>[1];
type TimelinePage = Awaited<ReturnType<DaemonClient["fetchAgentTimeline"]>>;
type TimelineFetcher = (agentId: string, request: TimelineRequest) => Promise<TimelinePage>;

function page(): TimelinePage {
  return {
    requestId: "request-1",
    agentId: "agent-1",
    agent: null,
    direction: "tail",
    projection: "projected",
    epoch: "epoch-1",
    reset: false,
    staleCursor: false,
    gap: false,
    window: { minSeq: 0, maxSeq: 0, nextSeq: 0 },
    startCursor: null,
    endCursor: null,
    hasOlder: false,
    hasNewer: false,
    entries: [],
    error: null,
  };
}

describe("fetchAgentTimelineOnce request lifecycle", () => {
  it("allows a later identical request after the first request rejects", async () => {
    let attempts = 0;
    const fetchAgentTimeline: TimelineFetcher = async (_agentId, _request) => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("temporary disconnect");
      }
      return page();
    };
    const client = { fetchAgentTimeline };
    const request: TimelineRequest = {
      direction: "tail",
      limit: 20,
      projection: "projected",
    };

    await expect(fetchAgentTimelineOnce(client, "agent-1", request)).rejects.toThrow(
      "temporary disconnect",
    );
    await expect(fetchAgentTimelineOnce(client, "agent-1", request)).resolves.toEqual(page());
    expect(attempts).toBe(2);
  });

  it("does not share requests between different agents on the same client", async () => {
    const requests: string[] = [];
    const fetchAgentTimeline: TimelineFetcher = async (agentId, _request) => {
      requests.push(agentId);
      return page();
    };
    const client = { fetchAgentTimeline };
    const request: TimelineRequest = {
      direction: "tail",
      limit: 20,
      projection: "projected",
    };

    await Promise.all([
      fetchAgentTimelineOnce(client, "agent-1", request),
      fetchAgentTimelineOnce(client, "agent-2", request),
    ]);

    expect(requests).toEqual(["agent-1", "agent-2"]);
  });
});
