import type { AgentTimelineItem, ToolCallDetail, ToolCallTimelineItem } from "./agent-sdk-types.js";

const TOOL_HISTORY_ERROR_PREVIEW_CHARS = 512;

interface DetailCompaction {
  detail: ToolCallDetail;
  omitted: boolean;
}

interface ErrorCompaction {
  error: unknown;
  omitted: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasCompactableValue(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isRecord(value)) return Object.keys(value).length > 0;
  return true;
}

type ShellDetail = Extract<ToolCallDetail, { type: "shell" }>;
type ReadDetail = Extract<ToolCallDetail, { type: "read" }>;
type WriteDetail = Extract<ToolCallDetail, { type: "write" }>;
type EditDetail = Extract<ToolCallDetail, { type: "edit" }>;
type SearchDetail = Extract<ToolCallDetail, { type: "search" }>;
type FetchDetail = Extract<ToolCallDetail, { type: "fetch" }>;
type WorktreeSetupDetail = Extract<ToolCallDetail, { type: "worktree_setup" }>;
type SubAgentDetail = Extract<ToolCallDetail, { type: "sub_agent" }>;
type PlainTextDetail = Extract<ToolCallDetail, { type: "plain_text" }>;
type UnknownDetail = Extract<ToolCallDetail, { type: "unknown" }>;

function omitOutput(detail: ShellDetail, output: ShellDetail["output"]): DetailCompaction {
  if (!hasCompactableValue(output)) return { detail, omitted: false };
  const { output: _output, ...rest } = detail;
  return { detail: rest, omitted: true };
}

function compactReadDetail(detail: ReadDetail): DetailCompaction {
  if (!hasCompactableValue(detail.content)) return { detail, omitted: false };
  const { content: _content, ...rest } = detail;
  return { detail: rest, omitted: true };
}

function compactWriteDetail(detail: WriteDetail): DetailCompaction {
  if (!hasCompactableValue(detail.content)) return { detail, omitted: false };
  const { content: _content, ...rest } = detail;
  return { detail: rest, omitted: true };
}

function compactEditDetail(detail: EditDetail): DetailCompaction {
  const omitted =
    hasCompactableValue(detail.oldString) ||
    hasCompactableValue(detail.newString) ||
    hasCompactableValue(detail.unifiedDiff);
  if (!omitted) return { detail, omitted: false };
  const {
    oldString: _oldString,
    newString: _newString,
    unifiedDiff: _unifiedDiff,
    ...rest
  } = detail;
  return { detail: rest, omitted: true };
}

function compactSearchDetail(detail: SearchDetail): DetailCompaction {
  const omitted =
    hasCompactableValue(detail.content) ||
    (detail.filePaths?.length ?? 0) > 0 ||
    (detail.webResults?.length ?? 0) > 0 ||
    (detail.annotations?.length ?? 0) > 0;
  if (!omitted) return { detail, omitted: false };
  const {
    content: _content,
    filePaths: _filePaths,
    webResults: _webResults,
    annotations: _annotations,
    ...rest
  } = detail;
  return { detail: rest, omitted: true };
}

function compactFetchDetail(detail: FetchDetail): DetailCompaction {
  if (!hasCompactableValue(detail.result)) return { detail, omitted: false };
  const { result: _result, ...rest } = detail;
  return { detail: rest, omitted: true };
}

function compactWorktreeSetupDetail(detail: WorktreeSetupDetail): DetailCompaction {
  if (detail.log.length === 0 && detail.commands.length === 0) {
    return { detail, omitted: false };
  }
  return { detail: { ...detail, log: "", commands: [] }, omitted: true };
}

function compactSubAgentDetail(detail: SubAgentDetail): DetailCompaction {
  if (detail.log.length === 0 && (detail.actions?.length ?? 0) === 0) {
    return { detail, omitted: false };
  }
  const { actions: _actions, ...rest } = detail;
  return { detail: { ...rest, log: "" }, omitted: true };
}

function compactPlainTextDetail(detail: PlainTextDetail): DetailCompaction {
  if (!hasCompactableValue(detail.text)) return { detail, omitted: false };
  const { text: _text, ...rest } = detail;
  return { detail: rest, omitted: true };
}

function compactUnknownDetail(detail: UnknownDetail): DetailCompaction {
  if (!hasCompactableValue(detail.output)) return { detail, omitted: false };
  return { detail: { ...detail, output: null }, omitted: true };
}

function compactToolDetail(detail: ToolCallDetail): DetailCompaction {
  switch (detail.type) {
    case "shell":
      return omitOutput(detail, detail.output);
    case "read":
      return compactReadDetail(detail);
    case "write":
      return compactWriteDetail(detail);
    case "edit":
      return compactEditDetail(detail);
    case "search":
      return compactSearchDetail(detail);
    case "fetch":
      return compactFetchDetail(detail);
    case "worktree_setup":
      return compactWorktreeSetupDetail(detail);
    case "sub_agent":
      return compactSubAgentDetail(detail);
    case "plain_text":
      return compactPlainTextDetail(detail);
    case "plan":
      // Plan approval cards render the proposed plan immediately from this text.
      return { detail, omitted: false };
    case "unknown":
      return compactUnknownDetail(detail);
  }
}

function compactToolError(error: unknown): ErrorCompaction {
  if (typeof error === "string" && error.length > TOOL_HISTORY_ERROR_PREVIEW_CHARS) {
    return {
      error: `${error.slice(0, TOOL_HISTORY_ERROR_PREVIEW_CHARS)}…`,
      omitted: true,
    };
  }
  if (
    isRecord(error) &&
    typeof error.content === "string" &&
    error.content.length > TOOL_HISTORY_ERROR_PREVIEW_CHARS
  ) {
    return {
      error: {
        ...error,
        content: `${error.content.slice(0, TOOL_HISTORY_ERROR_PREVIEW_CHARS)}…`,
      },
      omitted: true,
    };
  }
  return { error, omitted: false };
}

/**
 * Build the compact wire form used by older-history pages. The daemon keeps the
 * complete projected item; this projection is response-only and never mutates
 * stored timeline rows. Items that already omit details are returned unchanged
 * so repeated compaction is idempotent.
 */
export function compactTimelineItemForHistory(item: AgentTimelineItem): AgentTimelineItem {
  if (item.type !== "tool_call" || item.detailOmitted === true) {
    return item;
  }

  const compactedDetail = compactToolDetail(item.detail);
  const compactedError =
    item.status === "failed" ? compactToolError(item.error) : { error: item.error, omitted: false };
  const compactedAgentMessage =
    item.agentMessage && item.agentMessage.text.length > 0
      ? { ...item.agentMessage, text: "" }
      : item.agentMessage;
  const agentMessageChanged = compactedAgentMessage !== item.agentMessage;

  if (!compactedDetail.omitted && !compactedError.omitted && !agentMessageChanged) {
    return item;
  }

  const compacted = {
    ...item,
    detail: compactedDetail.detail,
    ...(compactedError.omitted ? { error: compactedError.error } : {}),
    ...(agentMessageChanged ? { agentMessage: compactedAgentMessage } : {}),
    detailOmitted: true,
  } as ToolCallTimelineItem;

  return compacted;
}
