import { describe, expect, it } from "vitest";
import type { UsageReportEntry } from "@getpaseo/protocol/messages";
import { runUsageCommand } from "./index.js";

const options = { daemonTarget: { kind: "endpoint" as const, host: "usage.test:6767" } };
const report: UsageReportEntry = {
  id: "codex:work",
  sourceId: "codex",
  sourceLabel: "Codex",
  account: { label: "Work" },
  fetchedAt: "2026-12-28T00:00:00Z",
  report: { status: "error", error: "Usage provider unavailable" },
};

function host(args: {
  supported?: boolean;
  reports?: UsageReportEntry[];
  queries?: Array<{ agentId?: string; forceRefresh?: boolean; reportIds?: string[] } | undefined>;
}) {
  let closed = 0;
  const queries = args.queries ?? [];
  return {
    queries,
    get closed() {
      return closed;
    },
    connect: async () => ({
      getLastServerInfoMessage: () => ({ features: { usageSources: args.supported ?? true } }),
      listUsageReports: async (query?: {
        agentId?: string;
        forceRefresh?: boolean;
        reportIds?: string[];
      }) => {
        queries.push(query);
        const reports = args.reports ?? [report];
        return {
          requestId: "request-1",
          reports: query?.reportIds
            ? reports.filter((entry) => query.reportIds?.includes(entry.id))
            : reports,
        };
      },
      close: async () => {
        closed += 1;
      },
    }),
  };
}

describe("usage CLI command failure and refresh behavior", () => {
  it("rejects an unsupported host and still closes the daemon client", async () => {
    const daemon = host({ supported: false });

    await expect(runUsageCommand(options, { kind: "list" }, daemon.connect)).rejects.toMatchObject({
      code: "UNSUPPORTED_HOST",
      message: "Update the host to use usage reports.",
    });
    expect(daemon.closed).toBe(1);
    expect(daemon.queries).toEqual([]);
  });

  it("discovers an unknown report before returning a not-found error", async () => {
    const daemon = host({ reports: [report] });

    await expect(
      runUsageCommand(options, { kind: "inspect", id: "missing-report" }, daemon.connect),
    ).rejects.toMatchObject({
      code: "REPORT_NOT_FOUND",
      message: "Unknown usage report: missing-report",
    });
    expect(daemon.queries).toEqual([
      undefined,
      { reportIds: ["missing-report"], forceRefresh: undefined },
    ]);
    expect(daemon.closed).toBe(1);
  });

  it("refreshes only a known inspected report and returns the refreshed entry", async () => {
    const refreshed: UsageReportEntry = {
      ...report,
      fetchedAt: "2026-12-28T01:00:00Z",
      report: { status: "error", error: "still unavailable" },
    };
    const daemon = host({ reports: [report] });
    let calls = 0;
    const connect = async () => ({
      getLastServerInfoMessage: () => ({ features: { usageSources: true } }),
      listUsageReports: async (query?: { reportIds?: string[]; forceRefresh?: boolean }) => {
        daemon.queries.push(query);
        calls += 1;
        return {
          requestId: `request-${calls}`,
          reports: calls === 1 ? [report] : [refreshed],
        };
      },
      close: async () => undefined,
    });

    const result = await runUsageCommand(
      { ...options, refresh: true },
      { kind: "inspect", id: report.id },
      connect,
    );

    expect(result.data).toEqual(refreshed);
    expect(daemon.queries).toEqual([undefined, { reportIds: [report.id], forceRefresh: true }]);
  });
});
