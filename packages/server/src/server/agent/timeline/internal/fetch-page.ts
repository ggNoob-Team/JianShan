import { compactTimelineItemForHistory } from "../../agent-timeline-compact.js";
import { limitAgentTimelineItemContent } from "../../agent-timeline-content.js";
import type {
  AgentTimelineFetchOptions,
  AgentTimelineFetchResult,
} from "../../agent-timeline-store-types.js";
import {
  continuesProjectedTurn,
  type ProjectedTimelinePageOptions,
  type ProjectedTimelinePageSelection,
} from "../../timeline-projection.js";

const DEFAULT_TIMELINE_FETCH_LIMIT = 200;

const PROJECTED_ENTRY_ENVELOPE_BYTES = 256;

/** Trim in display order, never by seqEnd: a tool update can outlive its anchor. */
function budgetBackwardPage(
  page: ProjectedTimelinePageSelection,
  options: AgentTimelineFetchOptions,
): ProjectedTimelinePageSelection {
  const { entries } = page;
  const { maxBytes } = options;
  if (!maxBytes || maxBytes < 0 || !Number.isFinite(maxBytes) || entries.length < 2) return page;

  let remaining = maxBytes;
  let start = entries.length;
  while (start > 0) {
    const { item, sourceSeqRanges, turnMetrics } = entries[start - 1];
    const bounded = limitAgentTimelineItemContent(item);
    const wireItem =
      options.toolDetailMode === "summary" ? compactTimelineItemForHistory(bounded) : bounded;
    // Exclude daemon-only fields such as expanded provider prompts from the wire estimate.
    remaining -=
      PROJECTED_ENTRY_ENVELOPE_BYTES +
      Buffer.byteLength(JSON.stringify({ item: wireItem, sourceSeqRanges, turnMetrics }));
    if (remaining < 0 && start < entries.length) break;
    start--;
    if (remaining <= 0) break;
  }
  if (start === 0) return page;

  if (options.wholeTurns) {
    // Pick the first complete turn that fits, or keep the newest even if oversized.
    // A source span crossing a turn boundary binds the two turns together.
    let boundary = 0;
    let coveredThrough = entries[0].seqEnd;
    for (let i = 1; i < entries.length; i++) {
      if (
        coveredThrough < entries[i].seqStart &&
        !continuesProjectedTurn(entries[i - 1], entries[i])
      ) {
        boundary = i;
        if (i >= start) break;
      }
      coveredThrough = Math.max(coveredThrough, entries[i].seqEnd);
    }
    start = boundary;
    if (start === 0) return page;
  }
  const startSeq = entries[start].seqStart;
  return {
    ...page,
    entries: entries.slice(start),
    startSeq,
    hasOlder: true,
    retirements: page.retirements.filter((retirement) => retirement.seq >= startSeq),
  };
}

export interface TimelinePageHistory {
  epoch: string;
  /** 0 before any commit. */
  minSeq: number;
  nextSeq: number;
  retirementCount: number;
  activeSegmentStartSeq: number;
}

/**
 * The fetch contract every backend shares: cursor validation, gap and stale-cursor resets, and the
 * served item budget. `selectPage` is the backend's projected page selection.
 */
export function fetchTimelinePage(input: {
  history: TimelinePageHistory;
  options: AgentTimelineFetchOptions;
  selectPage: (options: ProjectedTimelinePageOptions) => ProjectedTimelinePageSelection;
}): AgentTimelineFetchResult {
  const { history, options } = input;
  const direction = options.direction ?? "tail";
  const cursor = options.cursor;
  const hasRows = history.minSeq !== 0;
  const window = {
    minSeq: history.minSeq,
    maxSeq: history.nextSeq - 1,
    nextSeq: history.nextSeq,
  };
  const staleCursor =
    cursor !== undefined &&
    (cursor.epoch !== history.epoch ||
      (cursor.retirementCount !== undefined && cursor.retirementCount !== history.retirementCount));
  // An after cursor is a gap when history it needs was dropped, or when it is ahead of the
  // history (lost commits, a restored database): left alone, the client would drop new rows.
  const gap =
    !staleCursor &&
    direction === "after" &&
    cursor !== undefined &&
    ((hasRows && cursor.seq < history.minSeq - 1) || cursor.seq > window.maxSeq);
  const reset = staleCursor || gap;
  const selected = input.selectPage({
    bounds: window,
    direction: reset ? "tail" : direction,
    cursorSeq: cursor?.seq,
    limit: options.limit ?? DEFAULT_TIMELINE_FETCH_LIMIT,
    wholeTurns: options.wholeTurns,
  });
  const page = direction === "before" && !reset ? budgetBackwardPage(selected, options) : selected;
  return {
    epoch: history.epoch,
    direction,
    reset,
    staleCursor,
    gap,
    window,
    hasOlder: page.hasOlder,
    hasNewer: page.hasNewer,
    startSeq: page.startSeq,
    endSeq: page.endSeq,
    // Stored rows are already within budget; this bounds assistant and reasoning merges.
    rows: page.entries.map((entry) =>
      Object.assign({ seq: entry.seqEnd }, entry, {
        item: limitAgentTimelineItemContent(entry.item),
      }),
    ),
    retirements: page.retirements,
    retirementCount: history.retirementCount,
    activeSegmentStartSeq: history.activeSegmentStartSeq,
  };
}
