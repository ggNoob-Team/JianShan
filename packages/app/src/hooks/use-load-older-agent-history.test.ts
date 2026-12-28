import { describe, expect, it, vi } from "vitest";
import type { ToastApi, ToastShowOptions } from "@/components/toast-host";
import type { AgentTimelineCursorState } from "@/stores/session-store";
import {
  TIMELINE_FETCH_PAGE_SIZE,
  TIMELINE_OLDER_HISTORY_PAGE_BYTE_BUDGET,
  TIMELINE_OLDER_HISTORY_PAGE_ITEM_LIMIT,
} from "@/timeline/timeline-fetch-policy";
import {
  loadOlderAgentHistory,
  resolveOlderHistoryPageBudget,
  resolveOlderHistoryToolDetailMode,
  type LoadOlderAgentHistoryClient,
} from "./use-load-older-agent-history";

const agentId = "agent-1";

interface FakeClient extends LoadOlderAgentHistoryClient {
  calls: Array<{
    agentId: string;
    request: Parameters<LoadOlderAgentHistoryClient["fetchAgentTimeline"]>[1];
  }>;
}

function createClient(behavior: () => Promise<void> = async () => undefined): FakeClient {
  const calls: FakeClient["calls"] = [];
  return {
    calls,
    fetchAgentTimeline: async (id, request) => {
      calls.push({ agentId: id, request });
      await behavior();
    },
  };
}

interface FakeInFlight {
  values: boolean[];
  setInFlight(value: boolean): void;
  get current(): boolean;
}

function createInFlight(initial = false): FakeInFlight {
  const values: boolean[] = [initial];
  return {
    values,
    setInFlight(value) {
      values.push(value);
    },
    get current() {
      return values[values.length - 1] ?? initial;
    },
  };
}

interface FakeToast extends ToastApi {
  shown: Array<{ message: unknown; options: ToastShowOptions | undefined }>;
}

function createToast(): FakeToast {
  const shown: FakeToast["shown"] = [];
  return {
    shown,
    show: (message, options) => {
      shown.push({ message, options });
      return () => {};
    },
    copied: () => {},
    error: () => {},
  };
}

interface FakeLogger {
  warnings: unknown[][];
  warn: (...args: unknown[]) => void;
}

function createLogger(): FakeLogger {
  const warnings: unknown[][] = [];
  return {
    warnings,
    warn: (...args) => {
      warnings.push(args);
    },
  };
}

const someCursor: AgentTimelineCursorState = { epoch: "epoch-1", startSeq: 10, endSeq: 20 };

describe("loadOlderAgentHistory", () => {
  it("no-ops without a cursor", async () => {
    const client = createClient();
    const inFlight = createInFlight();

    const started = await loadOlderAgentHistory(agentId, {
      client,
      cursor: undefined,
      hasOlder: true,
      isLoadingOlder: false,
      setInFlight: inFlight.setInFlight,
    });

    expect(client.calls).toEqual([]);
    expect(inFlight.values).toEqual([false]);
    expect(started).toBe(false);
  });

  it("no-ops when the daemon says no older history exists", async () => {
    const client = createClient();
    const inFlight = createInFlight();

    const started = await loadOlderAgentHistory(agentId, {
      client,
      cursor: someCursor,
      hasOlder: false,
      isLoadingOlder: false,
      setInFlight: inFlight.setInFlight,
    });

    expect(client.calls).toEqual([]);
    expect(inFlight.values).toEqual([false]);
    expect(started).toBe(false);
  });

  it("no-ops when a request is already in flight", async () => {
    const client = createClient();
    const inFlight = createInFlight(true);

    const started = await loadOlderAgentHistory(agentId, {
      client,
      cursor: someCursor,
      hasOlder: true,
      isLoadingOlder: true,
      setInFlight: inFlight.setInFlight,
    });

    expect(client.calls).toEqual([]);
    expect(inFlight.values).toEqual([true]);
    expect(started).toBe(false);
  });

  it("requests the page before the current start cursor and clears in-flight on success", async () => {
    const client = createClient();
    const inFlight = createInFlight();

    const started = await loadOlderAgentHistory(agentId, {
      client,
      cursor: someCursor,
      hasOlder: true,
      isLoadingOlder: false,
      setInFlight: inFlight.setInFlight,
    });

    expect(client.calls).toEqual([
      {
        agentId,
        request: {
          direction: "before",
          cursor: { epoch: "epoch-1", seq: 10 },
          limit: TIMELINE_FETCH_PAGE_SIZE,
          projection: "projected",
          wholeTurns: true,
          timeout: 10_000,
        },
      },
    ]);
    expect(inFlight.values).toEqual([false, true, false]);
    expect(started).toBe(true);
  });

  it("uses the larger byte-budgeted plan when a history budget is available", async () => {
    const client = createClient();
    const inFlight = createInFlight();

    await loadOlderAgentHistory(agentId, {
      client,
      cursor: someCursor,
      hasOlder: true,
      isLoadingOlder: false,
      setInFlight: inFlight.setInFlight,
      budget: {
        limit: TIMELINE_OLDER_HISTORY_PAGE_ITEM_LIMIT,
        maxBytes: TIMELINE_OLDER_HISTORY_PAGE_BYTE_BUDGET,
      },
    });

    expect(client.calls).toEqual([
      {
        agentId,
        request: {
          direction: "before",
          cursor: { epoch: "epoch-1", seq: 10 },
          limit: TIMELINE_OLDER_HISTORY_PAGE_ITEM_LIMIT,
          maxBytes: TIMELINE_OLDER_HISTORY_PAGE_BYTE_BUDGET,
          projection: "projected",
          wholeTurns: true,
          timeout: 10_000,
        },
      },
    ]);
  });

  it("requests compact tool details when the daemon advertises lazy tool details", async () => {
    const client = createClient();
    const inFlight = createInFlight();

    await loadOlderAgentHistory(agentId, {
      client,
      cursor: someCursor,
      hasOlder: true,
      isLoadingOlder: false,
      setInFlight: inFlight.setInFlight,
      budget: {
        limit: TIMELINE_OLDER_HISTORY_PAGE_ITEM_LIMIT,
        maxBytes: TIMELINE_OLDER_HISTORY_PAGE_BYTE_BUDGET,
      },
      toolDetailMode: "summary",
    });

    expect(client.calls).toEqual([
      {
        agentId,
        request: {
          direction: "before",
          cursor: { epoch: "epoch-1", seq: 10 },
          limit: TIMELINE_OLDER_HISTORY_PAGE_ITEM_LIMIT,
          maxBytes: TIMELINE_OLDER_HISTORY_PAGE_BYTE_BUDGET,
          projection: "projected",
          wholeTurns: true,
          timeout: 10_000,
          toolDetailMode: "summary",
        },
      },
    ]);
  });

  it("enables the larger history budget only when the daemon advertises it", () => {
    expect(resolveOlderHistoryPageBudget(undefined)).toBeNull();
    expect(resolveOlderHistoryPageBudget({ features: {} })).toBeNull();
    expect(
      resolveOlderHistoryPageBudget({ features: { agentTimelineHistoryPaging: false } }),
    ).toBeNull();
    expect(
      resolveOlderHistoryPageBudget({ features: { agentTimelineHistoryPaging: true } }),
    ).toEqual({
      limit: TIMELINE_OLDER_HISTORY_PAGE_ITEM_LIMIT,
      maxBytes: TIMELINE_OLDER_HISTORY_PAGE_BYTE_BUDGET,
    });
  });

  it("requests lazy tool details only when the daemon advertises the capability", () => {
    expect(resolveOlderHistoryToolDetailMode(undefined)).toBeUndefined();
    expect(resolveOlderHistoryToolDetailMode({ features: {} })).toBeUndefined();
    expect(
      resolveOlderHistoryToolDetailMode({ features: { agentTimelineLazyToolDetails: false } }),
    ).toBeUndefined();
    expect(
      resolveOlderHistoryToolDetailMode({ features: { agentTimelineLazyToolDetails: true } }),
    ).toBe("summary");
  });

  it("applies an applicable prefetched page without sending another request", async () => {
    const client = createClient();
    const inFlight = createInFlight();
    const prefetchedPage = { epoch: "epoch-1", endCursor: { epoch: "epoch-1", seq: 9 } };
    const apply = vi.fn(() => true);

    const started = await loadOlderAgentHistory(agentId, {
      client,
      cursor: someCursor,
      hasOlder: true,
      isLoadingOlder: false,
      setInFlight: inFlight.setInFlight,
      prefetched: {
        promise: Promise.resolve(prefetchedPage),
        isApplicable: (page) => page === prefetchedPage,
        apply,
      },
    });

    expect(client.calls).toEqual([]);
    expect(apply).toHaveBeenCalledWith(prefetchedPage);
    expect(inFlight.values).toEqual([false, true, false]);
    expect(started).toBe(true);
  });

  it("falls back to a normal fetch when the prefetched page is stale", async () => {
    const client = createClient();
    const inFlight = createInFlight();
    const apply = vi.fn(() => true);

    await loadOlderAgentHistory(agentId, {
      client,
      cursor: someCursor,
      hasOlder: true,
      isLoadingOlder: false,
      setInFlight: inFlight.setInFlight,
      prefetched: {
        promise: Promise.resolve({ epoch: "stale" }),
        isApplicable: () => false,
        apply,
      },
    });

    expect(client.calls).toHaveLength(1);
    expect(apply).not.toHaveBeenCalled();
    expect(inFlight.values).toEqual([false, true, false]);
  });

  it("falls back to a normal fetch when the prefetched page cannot be applied", async () => {
    const client = createClient();
    const inFlight = createInFlight();
    const apply = vi.fn(() => false);

    await loadOlderAgentHistory(agentId, {
      client,
      cursor: someCursor,
      hasOlder: true,
      isLoadingOlder: false,
      setInFlight: inFlight.setInFlight,
      prefetched: {
        promise: Promise.resolve({ epoch: "epoch-1" }),
        isApplicable: () => true,
        apply,
      },
    });

    expect(apply).toHaveBeenCalledTimes(1);
    expect(client.calls).toHaveLength(1);
    expect(inFlight.values).toEqual([false, true, false]);
  });

  it("falls back silently when the background prefetch rejects", async () => {
    const client = createClient();
    const inFlight = createInFlight();
    const apply = vi.fn(() => true);
    const toast = createToast();
    const prefetchedPromise = Promise.reject(new Error("prefetch failed"));
    void prefetchedPromise.catch(() => undefined);

    await loadOlderAgentHistory(agentId, {
      client,
      cursor: someCursor,
      hasOlder: true,
      isLoadingOlder: false,
      setInFlight: inFlight.setInFlight,
      toast,
      prefetched: {
        promise: prefetchedPromise,
        isApplicable: () => true,
        apply,
      },
    });

    expect(client.calls).toHaveLength(1);
    expect(apply).not.toHaveBeenCalled();
    expect(toast.shown).toEqual([]);
    expect(inFlight.values).toEqual([false, true, false]);
  });

  it("shows a panel toast, warns, and clears in-flight on failure", async () => {
    const error = new Error("network");
    const client = createClient(async () => {
      throw error;
    });
    const inFlight = createInFlight();
    const toast = createToast();
    const logger = createLogger();

    const applied = await loadOlderAgentHistory(agentId, {
      client,
      cursor: someCursor,
      hasOlder: true,
      isLoadingOlder: false,
      setInFlight: inFlight.setInFlight,
      toast,
      logger,
    });

    expect(applied).toBe(false);
    expect(client.calls).toHaveLength(1);
    expect(toast.shown).toEqual([
      {
        message: "Couldn't load older history",
        options: { durationMs: 2200, testID: "agent-load-older-history-toast" },
      },
    ]);
    expect(logger.warnings).toEqual([
      ["[Timeline] failed to load older agent history", agentId, error],
    ]);
    expect(inFlight.values).toEqual([false, true, false]);
  });
});
