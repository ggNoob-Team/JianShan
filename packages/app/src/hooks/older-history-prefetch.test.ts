import { describe, expect, it, vi } from "vitest";
import type { ProjectedTimelineBeforeFetchPlan } from "@/timeline/timeline-sync-plan";
import {
  OlderHistoryPrefetcher,
  isOlderHistoryPageApplicable,
  olderHistoryCursorKey,
  type OlderHistoryPrefetchPage,
} from "./older-history-prefetch";

const cursor = { epoch: "epoch-1", startSeq: 21 };
const request: ProjectedTimelineBeforeFetchPlan = {
  direction: "before",
  cursor: { epoch: "epoch-1", seq: 21 },
  limit: 160,
  maxBytes: 524_288,
  projection: "projected",
  wholeTurns: true,
};

function page(overrides: Partial<OlderHistoryPrefetchPage> = {}): OlderHistoryPrefetchPage {
  return {
    epoch: "epoch-1",
    reset: false,
    staleCursor: false,
    endCursor: { epoch: "epoch-1", seq: 20 },
    error: null,
    ...overrides,
  };
}

describe("older history prefetcher", () => {
  it("accepts only a page adjacent to the exact cursor and epoch", () => {
    expect(olderHistoryCursorKey(cursor)).toBe("epoch-1:21");
    expect(isOlderHistoryPageApplicable(page(), cursor)).toBe(true);
    expect(isOlderHistoryPageApplicable(page({ epoch: "epoch-2" }), cursor)).toBe(false);
    expect(isOlderHistoryPageApplicable(page({ reset: true }), cursor)).toBe(false);
    expect(isOlderHistoryPageApplicable(page({ staleCursor: true }), cursor)).toBe(false);
    expect(
      isOlderHistoryPageApplicable(page({ endCursor: { epoch: "epoch-1", seq: 19 } }), cursor),
    ).toBe(false);
    expect(isOlderHistoryPageApplicable(page({ endCursor: null }), cursor)).toBe(false);
    expect(isOlderHistoryPageApplicable(page({ error: "failed" }), cursor)).toBe(false);
  });

  it("fetches at most one page for a cursor and returns it only to that cursor", async () => {
    const pending = Promise.resolve(page());
    const fetchPage = vi.fn(() => pending);
    const prefetcher = new OlderHistoryPrefetcher({ fetchPage });

    prefetcher.maybeStart(cursor, request);
    prefetcher.maybeStart(cursor, request);

    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(fetchPage).toHaveBeenCalledWith(request);
    expect(prefetcher.take({ epoch: "epoch-1", startSeq: 20 })).toBeNull();

    const handle = prefetcher.take(cursor);
    expect(handle).not.toBeNull();
    await expect(handle?.promise).resolves.toEqual(page());
    expect(handle?.isApplicable(page())).toBe(true);
    expect(prefetcher.take(cursor)).toBeNull();
  });

  it("can prefetch the next cursor after the previous page was taken", async () => {
    const fetchPage = vi.fn((input: ProjectedTimelineBeforeFetchPlan) =>
      Promise.resolve(page({ endCursor: { epoch: "epoch-1", seq: input.cursor.seq - 1 } })),
    );
    const prefetcher = new OlderHistoryPrefetcher({ fetchPage });

    prefetcher.maybeStart(cursor, request);
    await prefetcher.take(cursor)?.promise;
    const nextCursor = { epoch: "epoch-1", startSeq: 20 };
    prefetcher.maybeStart(nextCursor, {
      ...request,
      cursor: { epoch: "epoch-1", seq: 20 },
    });

    expect(fetchPage).toHaveBeenCalledTimes(2);
    const next = prefetcher.take(nextCursor);
    await expect(next?.promise).resolves.toEqual(
      page({ endCursor: { epoch: "epoch-1", seq: 19 } }),
    );
    expect(next?.isApplicable(page({ endCursor: { epoch: "epoch-1", seq: 19 } }))).toBe(true);
  });

  it("silently drops a failed prefetch so the user request can retry", async () => {
    const rejection = Promise.reject(new Error("network"));
    const prefetcher = new OlderHistoryPrefetcher({
      fetchPage: () => rejection,
    });

    prefetcher.maybeStart(cursor, request);
    const handle = prefetcher.take(cursor);
    await expect(handle?.promise).rejects.toThrow("network");
    expect(prefetcher.take(cursor)).toBeNull();
  });

  it("clears stale entries when the cursor changes or the owner invalidates", () => {
    const fetchPage = vi.fn(() => new Promise<OlderHistoryPrefetchPage>(() => {}));
    const prefetcher = new OlderHistoryPrefetcher({ fetchPage });

    prefetcher.maybeStart(cursor, request);
    prefetcher.clearIfNotKey(olderHistoryCursorKey(cursor));
    expect(prefetcher.take(cursor)).not.toBeNull();

    prefetcher.maybeStart(cursor, request);
    prefetcher.clearIfNotKey("epoch-2:0");
    expect(prefetcher.take(cursor)).toBeNull();

    prefetcher.maybeStart(cursor, request);
    prefetcher.invalidate();
    expect(prefetcher.take(cursor)).toBeNull();
  });
});
