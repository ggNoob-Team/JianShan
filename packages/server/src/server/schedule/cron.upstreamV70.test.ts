import { describe, expect, test } from "vitest";
import { computeNextRunAt, validateScheduleCadence } from "./cron.js";

describe("schedule cron upstream V70", () => {
  test("computes rolling intervals and preserves timezone wall-clock semantics across DST", () => {
    expect(
      computeNextRunAt(
        { type: "every", everyMs: 90_000 },
        new Date("2026-12-29T00:00:00.000Z"),
      ).toISOString(),
    ).toBe("2026-12-29T00:01:30.000Z");
    expect(
      computeNextRunAt(
        { type: "cron", expression: "0 9 * * 1-5", timezone: "America/New_York" },
        new Date("2026-03-06T13:59:00.000Z"),
      ).toISOString(),
    ).toBe("2026-03-06T14:00:00.000Z");
    expect(
      computeNextRunAt(
        { type: "cron", expression: "0 9 * * 1-5", timezone: "America/New_York" },
        new Date("2026-11-02T13:59:00.000Z"),
      ).toISOString(),
    ).toBe("2026-11-02T14:00:00.000Z");
  });

  test("rejects malformed cadence and invalid timezones before scheduling", () => {
    expect(() => validateScheduleCadence({ type: "cron", expression: "* * *" })).toThrow(
      "Cron expressions must have 5 fields",
    );
    expect(() =>
      validateScheduleCadence({ type: "cron", expression: "0 9 * * *", timezone: "No/SuchZone" }),
    ).toThrow("Invalid cron time zone: No/SuchZone");
  });
});
