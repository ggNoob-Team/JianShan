// Count is projected timeline items, not delta chunks. Fetch responses never return
// tool lifecycle deltas; `sourceSeqRanges` maps projected items back to source seqs.
export const TIMELINE_FETCH_PAGE_SIZE = 40;
// Capable daemons can return a larger, byte-budgeted older-history batch so one
// gesture does not require walking many 40-item pages.
export const TIMELINE_OLDER_HISTORY_PAGE_ITEM_LIMIT = 160;
export const TIMELINE_OLDER_HISTORY_PAGE_BYTE_BUDGET = 512 * 1024;
