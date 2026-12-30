/** @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import type {
  AggregatedSchedule,
  FetchAggregatedSchedulesResult,
} from "@/schedules/aggregated-schedules";
import { schedulesQueryBaseKey } from "@/schedules/aggregated-schedules";
import { useScheduleMutations } from "./use-schedule-mutations";

const runtime = vi.hoisted(() => ({
  available: true,
  client: {
    scheduleCreate: vi.fn(),
    scheduleUpdate: vi.fn(),
    schedulePause: vi.fn(),
    scheduleResume: vi.fn(),
    scheduleDelete: vi.fn(),
    scheduleRunOnce: vi.fn(),
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/stores/session-store", () => ({
  useSessionStore: {
    getState: () => ({
      sessions: runtime.available ? { "host-a": { client: runtime.client } } : {},
    }),
  },
}));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function expectRejected(promise: Promise<void>, message: string): Promise<void> {
  await expect(promise).rejects.toThrow(message);
}

function schedule(overrides: Partial<AggregatedSchedule> = {}): AggregatedSchedule {
  const base: ScheduleSummary = {
    id: "schedule-1",
    name: "Nightly review",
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
  return { ...base, serverId: "host-a", serverName: "Host A", ...overrides };
}

function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function wrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client: queryClient }, children);
  };
}

function seedSchedule(queryClient: QueryClient): void {
  const loaded: FetchAggregatedSchedulesResult = {
    status: "loaded",
    data: [schedule()],
    hostWarnings: [],
  };
  queryClient.setQueryData([...schedulesQueryBaseKey, "lane-v70f"], loaded);
}

describe("useScheduleMutations lane V70f", () => {
  beforeEach(() => {
    runtime.available = true;
    for (const method of Object.values(runtime.client)) {
      method.mockReset();
      method.mockResolvedValue({ error: null });
    }
  });

  afterEach(() => {
    runtime.available = true;
  });

  it("creates and edits through the selected host, then retries an edit after a daemon error", async () => {
    const queryClient = createQueryClient();
    const { result } = renderHook(() => useScheduleMutations({ serverId: "host-a" }), {
      wrapper: wrapper(queryClient),
    });
    const createInput = {
      prompt: "Review the queue",
      name: "Nightly review",
      cadence: { type: "cron" as const, expression: "0 9 * * 1-5", timezone: "UTC" },
      target: { type: "new-agent" as const, config: { provider: "codex", cwd: "/repo" } },
    };
    const updateInput = {
      id: "schedule-1",
      prompt: "Review the queue and report",
      maxRuns: 4,
    };

    await result.current.createSchedule(createInput);
    expect(runtime.client.scheduleCreate).toHaveBeenCalledWith(createInput);

    runtime.client.scheduleUpdate
      .mockResolvedValueOnce({ error: "daemon rejected the edit" })
      .mockResolvedValueOnce({ error: null });
    await expect(result.current.updateSchedule(updateInput)).rejects.toThrow(
      "daemon rejected the edit",
    );
    await result.current.updateSchedule(updateInput);
    expect(runtime.client.scheduleUpdate).toHaveBeenCalledTimes(2);
    expect(runtime.client.scheduleUpdate).toHaveBeenLastCalledWith(updateInput);
  });

  it("optimistically pauses, rolls back on a visible request failure, and settles pending state", async () => {
    const queryClient = createQueryClient();
    seedSchedule(queryClient);
    const request = deferred<{ error: string | null }>();
    runtime.client.schedulePause.mockReturnValue(request.promise);
    const { result } = renderHook(() => useScheduleMutations({ serverId: "host-a" }), {
      wrapper: wrapper(queryClient),
    });

    let pausePromise!: Promise<void>;
    act(() => {
      pausePromise = result.current.pauseSchedule("schedule-1");
    });
    await waitFor(() => expect(result.current.isPausing).toBe(true));
    expect(
      queryClient.getQueryData<FetchAggregatedSchedulesResult>([
        ...schedulesQueryBaseKey,
        "lane-v70f",
      ])?.data[0]?.status,
    ).toBe("paused");

    request.reject(new Error("host went offline"));
    await act(async () => {
      await expectRejected(pausePromise, "host went offline");
    });
    await waitFor(() => expect(result.current.isPausing).toBe(false));
    expect(
      queryClient.getQueryData<FetchAggregatedSchedulesResult>([
        ...schedulesQueryBaseKey,
        "lane-v70f",
      ])?.data[0]?.status,
    ).toBe("active");
    expect(runtime.client.schedulePause).toHaveBeenCalledWith({ id: "schedule-1" });
  });

  it("manages resume, run-now, and delete with host-scoped payloads and cache removal", async () => {
    const queryClient = createQueryClient();
    seedSchedule(queryClient);
    const { result } = renderHook(() => useScheduleMutations({ serverId: "host-a" }), {
      wrapper: wrapper(queryClient),
    });

    await result.current.resumeSchedule("schedule-1");
    await result.current.runScheduleNow("schedule-1");
    await result.current.deleteSchedule("schedule-1");

    expect(runtime.client.scheduleResume).toHaveBeenCalledWith({ id: "schedule-1" });
    expect(runtime.client.scheduleRunOnce).toHaveBeenCalledWith({ id: "schedule-1" });
    expect(runtime.client.scheduleDelete).toHaveBeenCalledWith({ id: "schedule-1" });
    expect(
      queryClient.getQueryData<FetchAggregatedSchedulesResult>([
        ...schedulesQueryBaseKey,
        "lane-v70f",
      ])?.data,
    ).toEqual([]);
  });

  it("reports an unavailable host instead of attempting an offline request", async () => {
    runtime.available = false;
    const queryClient = createQueryClient();
    const { result } = renderHook(() => useScheduleMutations({ serverId: "host-a" }), {
      wrapper: wrapper(queryClient),
    });

    await expect(
      result.current.createSchedule({
        prompt: "Offline attempt",
        cadence: { type: "cron", expression: "0 9 * * *" },
        target: { type: "new-agent", config: { provider: "codex", cwd: "/repo" } },
      }),
    ).rejects.toThrow("common.errors.daemonClientUnavailable");
    expect(runtime.client.scheduleCreate).not.toHaveBeenCalled();
  });
});
