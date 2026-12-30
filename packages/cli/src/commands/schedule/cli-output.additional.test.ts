import { describe, expect, it } from "vitest";
import { render } from "../../output/render.js";
import { createScheduleInspectRows, toScheduleLogRow } from "./schema.js";
import { formatCadence, formatDurationMs, formatTarget, toScheduleRow } from "./shared.js";
import type { ScheduleRecord, ScheduleRunRecord } from "./types.js";

const schedule: ScheduleRecord = {
  id: "schedule-123",
  name: null,
  prompt: "run the checks",
  cadence: { type: "cron", expression: "0 9 * * *", timezone: "UTC" },
  target: { type: "new-agent", config: { provider: "codex", model: "gpt-5", cwd: "/repo" } },
  status: "active",
  createdAt: "2026-12-28T00:00:00.000Z",
  updatedAt: "2026-12-28T00:01:00.000Z",
  nextRunAt: "2026-12-29T09:00:00.000Z",
  lastRunAt: null,
  pausedAt: null,
  expiresAt: null,
  maxRuns: null,
  runs: [],
};

describe("schedule CLI presentation", () => {
  it("formats cadence, target, and durations for human output", () => {
    expect(formatCadence(schedule.cadence)).toBe("cron:0 9 * * * (UTC)");
    expect(formatTarget(schedule.target)).toBe("new-agent:codex/gpt-5");
    expect(formatTarget({ type: "agent", agentId: "abcdefghi" })).toBe("agent:abcdefg");
    expect(formatDurationMs(3_661_000)).toBe("1h1m1s");
  });

  it("turns records into stable table rows and inspect key/value rows", () => {
    expect(toScheduleRow(schedule)).toMatchObject({
      id: "schedule-123",
      name: null,
      target: "new-agent:codex/gpt-5",
    });
    expect(createScheduleInspectRows(schedule)).toContainEqual({
      key: "Prompt",
      value: "run the checks",
    });
    const run: ScheduleRunRecord = {
      id: "run-123456789",
      scheduledFor: "x",
      startedAt: "y",
      endedAt: null,
      status: "failed",
      agentId: "abcdefghi",
      output: null,
      error: "boom",
    };
    expect(toScheduleLogRow(run)).toEqual({
      id: run.id,
      status: "failed",
      startedAt: "y",
      agentId: "abcdefg",
      output: null,
      error: "boom",
    });
  });

  it("renders inspect rows as useful JSON instead of presentation-only fragments", () => {
    const rows = createScheduleInspectRows(schedule);
    expect(
      render(
        {
          type: "list",
          data: rows,
          schema: { idField: "key", columns: [], serialize: () => schedule },
        },
        { format: "json" },
      ),
    ).toContain('"prompt": "run the checks"');
  });
});
