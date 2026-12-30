import { describe, expect, it } from "vitest";
import { resolveUsageView, settleReports, upsertReport } from "./model";
import type { UsageReportEntry } from "./types";

function report(id: string, fetchedAt: string): UsageReportEntry {
  return {
    id,
    sourceId: id,
    sourceLabel: id.toUpperCase(),
    account: {},
    fetchedAt,
    report: { status: "available", windows: [] },
  };
}

describe("usage report workflow", () => {
  it("keeps a newer streamed copy when an older list response arrives", () => {
    const shown = report("claude", "2026-12-28T10:00:00.000Z");
    const streamed = report("claude", "2026-12-28T11:00:00.000Z");

    expect(upsertReport([shown], streamed)).toEqual([streamed]);
    expect(upsertReport([streamed], shown)).toEqual([streamed]);
  });

  it("settles in the displayed order while dropping missing reports and appending new ones", () => {
    const first = report("first", "2026-12-28T10:00:00.000Z");
    const second = report("second", "2026-12-28T10:01:00.000Z");
    const replacement = report("first", "2026-12-28T10:02:00.000Z");
    const newReport = report("new", "2026-12-28T10:03:00.000Z");

    expect(settleReports([first, second], [newReport, replacement])).toEqual([
      replacement,
      newReport,
    ]);
  });

  it("keeps retained data visible while a refresh fails", () => {
    const retained = report("claude", "2026-12-28T10:00:00.000Z");

    expect(
      resolveUsageView({
        hostLabel: "Workstation",
        isConnected: true,
        supportsUsage: true,
        query: { data: [retained], error: new Error("refresh failed"), isFetching: false },
      }),
    ).toEqual({ kind: "ready", reports: [retained], isRefreshing: false, refreshFailed: false });
  });

  it("exposes a query error when no retained report can be shown", () => {
    expect(
      resolveUsageView({
        hostLabel: "Workstation",
        isConnected: true,
        supportsUsage: true,
        query: { data: undefined, error: new Error("refresh failed"), isFetching: false },
      }),
    ).toEqual({ kind: "error", message: "refresh failed" });
  });
});
