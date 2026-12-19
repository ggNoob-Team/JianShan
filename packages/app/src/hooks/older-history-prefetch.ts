import type { ProjectedTimelineBeforeFetchPlan } from "@/timeline/timeline-sync-plan";

export interface OlderHistoryPrefetchCursor {
  epoch: string;
  startSeq: number;
}

export interface OlderHistoryPrefetchPage {
  epoch?: string;
  reset?: boolean;
  staleCursor?: boolean;
  endCursor?: { epoch?: string; seq?: number } | null;
  error?: string | null;
}

export interface OlderHistoryPrefetcherDeps<TPage extends OlderHistoryPrefetchPage> {
  fetchPage: (request: ProjectedTimelineBeforeFetchPlan) => Promise<TPage>;
}

export interface OlderHistoryPrefetchHandle<TPage extends OlderHistoryPrefetchPage> {
  promise: Promise<TPage>;
  isApplicable: (page: TPage) => boolean;
}

export function olderHistoryCursorKey(cursor: OlderHistoryPrefetchCursor): string {
  return `${cursor.epoch}:${cursor.startSeq}`;
}

export function isOlderHistoryPageApplicable(
  page: OlderHistoryPrefetchPage,
  cursor: OlderHistoryPrefetchCursor,
): boolean {
  return (
    page.error == null &&
    page.epoch === cursor.epoch &&
    page.reset !== true &&
    page.staleCursor !== true &&
    page.endCursor?.epoch === cursor.epoch &&
    page.endCursor?.seq === cursor.startSeq - 1
  );
}

/**
 * Holds at most one prefetched older-history page. The page is fetched without
 * being applied to the store so it cannot advance the rendered history or show
 * a spinner until the next user gesture consumes it.
 */
export class OlderHistoryPrefetcher<TPage extends OlderHistoryPrefetchPage> {
  private entry: { key: string; promise: Promise<TPage> } | null = null;

  constructor(private readonly deps: OlderHistoryPrefetcherDeps<TPage>) {}

  maybeStart(cursor: OlderHistoryPrefetchCursor, request: ProjectedTimelineBeforeFetchPlan): void {
    const key = olderHistoryCursorKey(cursor);
    if (this.entry?.key === key) {
      return;
    }

    const promise = this.deps.fetchPage(request);
    const entry = { key, promise };
    this.entry = entry;
    void promise.catch(() => {
      if (this.entry === entry) {
        this.entry = null;
      }
    });
  }

  take(cursor: OlderHistoryPrefetchCursor): OlderHistoryPrefetchHandle<TPage> | null {
    const key = olderHistoryCursorKey(cursor);
    const entry = this.entry;
    if (!entry || entry.key !== key) {
      return null;
    }
    this.entry = null;
    return {
      promise: entry.promise,
      isApplicable: (page) => isOlderHistoryPageApplicable(page, cursor),
    };
  }

  clearIfNotKey(key: string | null): void {
    if (this.entry && this.entry.key !== key) {
      this.entry = null;
    }
  }

  invalidate(): void {
    this.entry = null;
  }
}
