/** @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UsageReportEntry } from "@getpaseo/protocol/messages";
import { useReportRefresh } from "./queries";

const runtime = vi.hoisted(() => ({
  client: { listUsageReports: vi.fn() },
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: (serverId: string) => (serverId === "host-a" ? runtime.client : null),
  }),
}));

function wrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client: queryClient }, children);
  };
}

function report(id: string, fetchedAt: string, sourceLabel: string): UsageReportEntry {
  return {
    id,
    sourceId: id,
    sourceLabel,
    account: { label: `${id} account` },
    fetchedAt,
    report: { status: "available", windows: [] },
  };
}

describe("usage report refresh lane V70i", () => {
  beforeEach(() => {
    runtime.client.listUsageReports.mockReset();
  });

  it("replaces only the requested report after a successful refresh", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const oldReport = report("claude", "2026-12-28T10:00:00.000Z", "Claude old");
    const freshReport = report("claude", "2026-12-28T11:00:00.000Z", "Claude fresh");
    queryClient.setQueryData(["usage", "host-a", "reports"], [oldReport]);
    runtime.client.listUsageReports.mockResolvedValue({ reports: [freshReport] });
    const { result } = renderHook(() => useReportRefresh("host-a", oldReport), {
      wrapper: wrapper(queryClient),
    });

    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.refreshState).toBe("idle"));
    expect(runtime.client.listUsageReports).toHaveBeenCalledWith({
      reportIds: ["claude"],
      forceRefresh: true,
    });
    expect(queryClient.getQueryData(["usage", "host-a", "reports"])).toEqual([freshReport]);
  });

  it("keeps the retained report visible while a refresh fails, then recovers on retry", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const retained = report("codex", "2026-12-28T10:00:00.000Z", "Codex");
    const recovered = report("codex", "2026-12-28T12:00:00.000Z", "Codex recovered");
    queryClient.setQueryData(["usage", "host-a", "reports"], [retained]);
    runtime.client.listUsageReports
      .mockRejectedValueOnce(new Error("usage source timed out"))
      .mockResolvedValueOnce({ reports: [recovered] });
    const { result } = renderHook(() => useReportRefresh("host-a", retained), {
      wrapper: wrapper(queryClient),
    });

    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.refreshState).toBe("failed"));
    expect(queryClient.getQueryData(["usage", "host-a", "reports"])).toEqual([
      { ...retained, forecastStale: true },
    ]);

    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.refreshState).toBe("idle"));
    expect(queryClient.getQueryData(["usage", "host-a", "reports"])).toEqual([recovered]);
    expect(runtime.client.listUsageReports).toHaveBeenCalledTimes(2);
  });

  it("reports a client-unavailable refresh failure without creating a cache entry", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const { result } = renderHook(
      () =>
        useReportRefresh("missing-host", report("claude", "2026-12-28T10:00:00.000Z", "Claude")),
      {
        wrapper: wrapper(queryClient),
      },
    );

    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.refreshState).toBe("failed"));
    expect(queryClient.getQueryData(["usage", "missing-host", "reports"])).toBeUndefined();
  });
});
