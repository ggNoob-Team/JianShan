import type { ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import { describe, expect, it } from "vitest";
import { fetchAggregatedSchedules, type ScheduleRuntime } from "./aggregated-schedules";

function makeSchedule(id: string): ScheduleSummary {
  return {
    id,
    name: `Schedule ${id}`,
    prompt: "Review the queue",
    cadence: { type: "every", everyMs: 60_000 },
    target: { type: "new-agent", config: { provider: "codex", cwd: "/repo" } },
    status: "active",
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    nextRunAt: "2026-07-02T01:00:00.000Z",
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
  };
}

function runtime(input: {
  clients: Record<
    string,
    {
      scheduleList: () => Promise<{
        requestId: string;
        schedules: ScheduleSummary[];
        error: string | null;
      }>;
    }
  >;
}): ScheduleRuntime {
  return {
    getSnapshot: (serverId) =>
      input.clients[serverId] ? { connectionStatus: "online" } : { connectionStatus: "offline" },
    getClient: (serverId) => input.clients[serverId] ?? null,
  };
}

describe("aggregated schedule recovery lane V70f", () => {
  it("keeps successful host schedules visible while exposing a failed host error", async () => {
    const result = await fetchAggregatedSchedules({
      hosts: [
        { serverId: "host-a", serverName: "Host A" },
        { serverId: "host-b", serverName: "Host B" },
      ],
      runtime: runtime({
        clients: {
          "host-a": {
            scheduleList: async () => ({
              requestId: "request-a",
              schedules: [makeSchedule("schedule-a")],
              error: null,
            }),
          },
          "host-b": {
            scheduleList: async () => ({
              requestId: "request-b",
              schedules: [],
              error: "Host B refused schedule listing",
            }),
          },
        },
      }),
    });

    expect(result).toEqual({
      status: "loaded",
      data: [{ ...makeSchedule("schedule-a"), serverId: "host-a", serverName: "Host A" }],
      hostWarnings: [
        {
          serverId: "host-b",
          serverName: "Host B",
          reason: "request-failed",
        },
      ],
    });
  });

  it("recovers from an all-host failure when a subsequent controlled request succeeds", async () => {
    let failed = true;
    const runtimeInput = runtime({
      clients: {
        "host-a": {
          scheduleList: async () => {
            if (failed) {
              return {
                requestId: "request-a",
                schedules: [],
                error: "Temporary daemon failure",
              };
            }
            return {
              requestId: "request-a-retry",
              schedules: [makeSchedule("schedule-recovered")],
              error: null,
            };
          },
        },
      },
    });
    const request = {
      hosts: [{ serverId: "host-a", serverName: "Host A" }],
      runtime: runtimeInput,
    };

    await expect(fetchAggregatedSchedules(request)).rejects.toThrow(
      "No connected hosts could load schedules",
    );
    failed = false;

    await expect(fetchAggregatedSchedules(request)).resolves.toEqual({
      status: "loaded",
      data: [{ ...makeSchedule("schedule-recovered"), serverId: "host-a", serverName: "Host A" }],
      hostWarnings: [],
    });
  });
});
