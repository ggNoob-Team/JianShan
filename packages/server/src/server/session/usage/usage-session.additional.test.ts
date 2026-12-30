import pino from "pino";
import { describe, expect, it } from "vitest";
import type { SessionOutboundMessage } from "../../messages.js";
import { UsageSession } from "./usage-session.js";

describe("usage session failure envelopes", () => {
  it("serializes non-Error report failures", async () => {
    const emitted: SessionOutboundMessage[] = [];
    const usage = new UsageSession({
      emit: (message) => emitted.push(message),
      isEnabled: () => true,
      runtime: {
        async listUsageReports() {
          throw "quota unavailable";
        },
        async listLegacyUsage() {
          return { fetchedAt: "2026-01-01T00:00:00.000Z", providers: [] };
        },
      },
      logger: pino({ level: "silent" }),
    });
    await usage.handleListReports({
      type: "usage.list_reports.request",
      requestId: "report-1",
      forceRefresh: true,
    });
    expect(emitted).toEqual([
      {
        type: "usage.list_reports.response",
        payload: { requestId: "report-1", error: "quota unavailable" },
      },
    ]);
  });
});
