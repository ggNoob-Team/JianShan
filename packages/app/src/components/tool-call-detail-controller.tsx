import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AgentMessage } from "@getpaseo/protocol/agent-message";
import type { ToolCallDetail } from "@getpaseo/protocol/agent-types";
import { useIsCompactFormFactor } from "@/constants/layout";
import { buildToolCallPresentation } from "@/tool-calls/presentation";
import { useTargetAgentTitle } from "@/tool-calls/use-target-agent-title";
import type {
  ToolCallDetailRequest,
  ToolCallDetailResolution,
} from "@/timeline/agent-timeline-item-detail";
import { resolveToolCallIcon } from "@/utils/tool-call-icon";
import { PlanCard } from "./plan-card";
import { ToolCallDetailsContent } from "./tool-call-details";
import { useToolCallSheet, type ToolCallSheetData } from "./tool-call-sheet";

export interface ToolCallControllerInput {
  agentMessage?: AgentMessage;
  serverId?: string;
  toolName: string;
  displayLabel?: string;
  hideSummaryWhenCollapsed?: boolean;
  copyText?: string;
  args?: unknown;
  result?: unknown;
  error?: unknown;
  status: "executing" | "running" | "completed" | "failed" | "canceled";
  detail?: ToolCallDetail;
  cwd?: string;
  metadata?: Record<string, unknown>;
  isLastInSequence?: boolean;
  disableOuterSpacing?: boolean;
  onInlineDetailsHoverChange?: (hovered: boolean) => void;
  onInlineDetailsExpandedChange?: (expanded: boolean) => void;
  onOpenFilePath?: (filePath: string) => void;
  defaultExpanded?: boolean;
  forceInline?: boolean;
  maxDetailHeight?: number;
  detailOmitted?: boolean;
  detailCursor?: { epoch: string; seq: number };
  detailCallId?: string;
  loadDetail?: (request: ToolCallDetailRequest) => Promise<ToolCallDetailResolution>;
}

function resolveEffectiveToolCallDetail(input: {
  resolvedDetail: ToolCallDetailResolution | null;
  useResolvedDetail: boolean;
  detail?: ToolCallDetail;
  args?: unknown;
  result?: unknown;
}): ToolCallDetail | undefined {
  if (input.useResolvedDetail && input.resolvedDetail) {
    return input.resolvedDetail.detail;
  }
  if (input.detail) {
    return input.detail;
  }
  if (input.args !== undefined || input.result !== undefined) {
    return {
      type: "unknown",
      input: input.args ?? null,
      output: input.result ?? null,
    };
  }
  return undefined;
}

function useToolCallDetailState(input: {
  detailOmitted: boolean;
  detailCursor?: { epoch: string; seq: number };
  detailCallId?: string;
  loadDetail?: (request: ToolCallDetailRequest) => Promise<ToolCallDetailResolution>;
  toolName: string;
}) {
  const { detailOmitted, detailCursor, detailCallId, loadDetail, toolName } = input;
  const [resolvedDetail, setResolvedDetail] = useState<ToolCallDetailResolution | null>(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [detailLoadError, setDetailLoadError] = useState<string | null>(null);
  const detailRequestRef = useRef<Promise<ToolCallDetailResolution | null> | null>(null);
  const detailLoadErrorRef = useRef<string | null>(null);

  const needsDetail = detailOmitted && resolvedDetail === null;
  const useResolvedDetail = detailOmitted && resolvedDetail !== null;

  useEffect(() => {
    if (detailOmitted) return;
    setResolvedDetail(null);
    setDetailLoadError(null);
    setIsLoadingDetail(false);
    detailLoadErrorRef.current = null;
  }, [detailOmitted]);

  const detailRequest = useMemo<ToolCallDetailRequest | null>(() => {
    if (!needsDetail || !loadDetail || !detailCursor || !detailCallId) {
      return null;
    }
    return { cursor: detailCursor, callId: detailCallId, name: toolName };
  }, [detailCallId, detailCursor, loadDetail, needsDetail, toolName]);

  const loadDetailOnce = useCallback(async (): Promise<ToolCallDetailResolution | null> => {
    if (!detailRequest || !loadDetail) return null;
    if (detailRequestRef.current) return detailRequestRef.current;

    setIsLoadingDetail(true);
    setDetailLoadError(null);
    detailLoadErrorRef.current = null;
    const request = loadDetail(detailRequest)
      .then((resolved) => {
        setResolvedDetail(resolved);
        return resolved;
      })
      .catch((loadError: unknown) => {
        const message = loadError instanceof Error ? loadError.message : String(loadError);
        detailLoadErrorRef.current = message;
        setDetailLoadError(message);
        return null;
      })
      .finally(() => {
        setIsLoadingDetail(false);
        detailRequestRef.current = null;
      });
    detailRequestRef.current = request;
    return request;
  }, [detailRequest, loadDetail]);

  return {
    resolvedDetail,
    useResolvedDetail,
    needsDetail,
    detailRequest,
    isLoadingDetail,
    detailLoadError,
    detailLoadErrorRef,
    loadDetailOnce,
  };
}

function openToolCallSheetWithDetail(input: {
  request: ToolCallDetailRequest;
  presentation: ReturnType<typeof buildToolCallPresentation>;
  loadDetailOnce: () => Promise<ToolCallDetailResolution | null>;
  loadErrorRef: { current: string | null };
  openToolCall: (data: ToolCallSheetData) => void;
  updateToolCall: (requestKey: string, update: Partial<ToolCallSheetData>) => void;
  toolName: string;
  status: ToolCallControllerInput["status"];
  cwd?: string;
  targetAgentTitle?: string;
}): void {
  const {
    request,
    presentation,
    loadDetailOnce,
    loadErrorRef,
    openToolCall,
    updateToolCall,
    toolName,
    status,
    cwd,
    targetAgentTitle,
  } = input;
  const requestKey = JSON.stringify([
    toolName,
    request.callId,
    request.cursor.epoch,
    request.cursor.seq,
  ]);
  openToolCall({
    requestKey,
    toolName,
    displayName: presentation.displayName,
    summary: presentation.summary,
    errorText: presentation.errorText,
    icon: presentation.icon,
    showLoadingSkeleton: true,
  });

  void (async () => {
    const resolved = await loadDetailOnce();
    if (!resolved) {
      updateToolCall(requestKey, {
        detail: presentation.detail,
        errorText: presentation.errorText,
        showLoadingSkeleton: false,
        loadErrorText: loadErrorRef.current ?? "Timeline item detail is unavailable.",
      });
      return;
    }
    const resolvedPresentation = buildToolCallPresentation({
      agentMessage: resolved.agentMessage,
      toolName,
      status,
      error: resolved.error ?? null,
      detail: resolved.detail,
      metadata: resolved.metadata,
      cwd,
      targetAgentTitle,
      resolveIcon: resolveToolCallIcon,
    });
    updateToolCall(requestKey, {
      displayName: resolvedPresentation.displayName,
      summary: resolvedPresentation.summary,
      detail: resolvedPresentation.detail,
      errorText: resolvedPresentation.errorText,
      loadErrorText: null,
      icon: resolvedPresentation.icon,
      showLoadingSkeleton: false,
    });
  })();
}

function isToolCallLoading(
  status: ToolCallControllerInput["status"],
  isLoadingDetail: boolean,
): boolean {
  return status === "running" || status === "executing" || isLoadingDetail;
}

function resolveEffectiveToolCallData(input: {
  resolvedDetail: ToolCallDetailResolution | null;
  useResolvedDetail: boolean;
  error: unknown;
  agentMessage?: AgentMessage;
  metadata?: Record<string, unknown>;
}): {
  error: unknown;
  agentMessage?: AgentMessage;
  metadata?: Record<string, unknown>;
} {
  if (input.useResolvedDetail && input.resolvedDetail) {
    return {
      error: input.resolvedDetail.error,
      agentMessage: input.resolvedDetail.agentMessage,
      metadata: input.resolvedDetail.metadata,
    };
  }
  return {
    error: input.error ?? null,
    agentMessage: input.agentMessage,
    metadata: input.metadata,
  };
}

function createToolCallOpenFileHandler(
  openFilePath: string | null,
  onOpenFilePath?: (filePath: string) => void,
): (() => void) | undefined {
  if (!openFilePath || !onOpenFilePath) return undefined;
  return () => onOpenFilePath(openFilePath);
}

function renderInlineToolCallDetails(input: {
  shouldRenderInline: boolean;
  toolName: string;
  presentation: ReturnType<typeof buildToolCallPresentation>;
  isLoadingDetail: boolean;
  loadErrorText?: string | null;
  maxHeight?: number;
}): ReactNode {
  if (!input.shouldRenderInline) return null;
  return (
    <ToolCallDetailsContent
      toolName={input.toolName}
      detail={input.isLoadingDetail ? undefined : input.presentation.detail}
      errorText={input.presentation.errorText}
      loadErrorText={input.loadErrorText}
      maxHeight={input.maxHeight}
      showLoadingSkeleton={input.isLoadingDetail || input.presentation.isLoadingDetails}
    />
  );
}

function renderToolCallPlanCard(input: {
  detail?: ToolCallDetail;
  presentation: ReturnType<typeof buildToolCallPresentation>;
  disableOuterSpacing?: boolean;
}): ReactNode {
  if (!input.presentation.isPlan || input.detail?.type !== "plan") return null;
  return (
    <PlanCard
      text={input.detail.text}
      outcome={input.presentation.planOutcome}
      testID="timeline-plan-card"
      disableOuterSpacing={input.disableOuterSpacing}
    />
  );
}

function resolveToolCallBadgeProps(input: {
  displayLabel?: string;
  hideSummaryWhenCollapsed: boolean;
  isExpanded: boolean;
  shouldRenderInline: boolean;
  presentation: ReturnType<typeof buildToolCallPresentation>;
  handleToggle: () => void;
  handleOpenFile?: () => void;
  renderDetails?: () => ReactNode;
  status: ToolCallControllerInput["status"];
  isLoadingDetail: boolean;
}): {
  label: string;
  secondaryLabel?: string;
  isExpanded: boolean;
  onToggle?: () => void;
  onOpenFile?: () => void;
  renderDetails?: () => ReactNode;
  isLoading: boolean;
  isError: boolean;
} {
  return {
    label: input.displayLabel ?? input.presentation.displayName,
    secondaryLabel:
      input.hideSummaryWhenCollapsed && !input.isExpanded ? undefined : input.presentation.summary,
    isExpanded: input.shouldRenderInline && input.isExpanded,
    onToggle: input.presentation.canOpenDetails ? input.handleToggle : undefined,
    onOpenFile: input.handleOpenFile,
    renderDetails:
      input.presentation.canOpenDetails && input.shouldRenderInline
        ? input.renderDetails
        : undefined,
    isLoading: isToolCallLoading(input.status, input.isLoadingDetail),
    isError: input.status === "failed",
  };
}

function useInlineDetailsReporting(input: {
  shouldRenderInline: boolean;
  isExpanded: boolean;
  onInlineDetailsHoverChange?: (hovered: boolean) => void;
  onInlineDetailsExpandedChange?: (expanded: boolean) => void;
}): void {
  const {
    shouldRenderInline,
    isExpanded,
    onInlineDetailsHoverChange,
    onInlineDetailsExpandedChange,
  } = input;

  useEffect(() => {
    if (!onInlineDetailsHoverChange || !shouldRenderInline || isExpanded) {
      return;
    }
    onInlineDetailsHoverChange(false);
  }, [isExpanded, shouldRenderInline, onInlineDetailsHoverChange]);

  useEffect(() => {
    if (!onInlineDetailsExpandedChange) {
      return;
    }
    if (!shouldRenderInline) {
      onInlineDetailsExpandedChange(false);
      return;
    }
    onInlineDetailsExpandedChange(isExpanded);
  }, [isExpanded, shouldRenderInline, onInlineDetailsExpandedChange]);

  useEffect(() => {
    if (!onInlineDetailsExpandedChange) {
      return () => {};
    }
    return () => {
      onInlineDetailsExpandedChange(false);
    };
  }, [onInlineDetailsExpandedChange]);
}

export function useToolCallController(input: ToolCallControllerInput) {
  const {
    agentMessage,
    serverId,
    toolName,
    displayLabel,
    hideSummaryWhenCollapsed = false,
    args,
    result,
    error,
    status,
    detail,
    cwd,
    metadata,
    onInlineDetailsHoverChange,
    onInlineDetailsExpandedChange,
    onOpenFilePath,
    defaultExpanded,
    forceInline = false,
    maxDetailHeight = 400,
    detailOmitted = false,
    detailCursor,
    detailCallId,
    loadDetail,
  } = input;
  const { openToolCall, updateToolCall } = useToolCallSheet();
  const [isExpanded, setIsExpanded] = useState(defaultExpanded ?? false);
  const isMobile = useIsCompactFormFactor();
  const shouldRenderInline = !isMobile || forceInline;
  const {
    resolvedDetail,
    useResolvedDetail,
    needsDetail,
    detailRequest,
    isLoadingDetail,
    detailLoadError,
    detailLoadErrorRef,
    loadDetailOnce,
  } = useToolCallDetailState({ detailOmitted, detailCursor, detailCallId, loadDetail, toolName });

  useInlineDetailsReporting({
    shouldRenderInline,
    isExpanded,
    onInlineDetailsHoverChange,
    onInlineDetailsExpandedChange,
  });

  const effectiveDetail = useMemo(
    () =>
      resolveEffectiveToolCallDetail({ resolvedDetail, useResolvedDetail, detail, args, result }),
    [resolvedDetail, useResolvedDetail, detail, args, result],
  );
  const effectiveData = useMemo(
    () =>
      resolveEffectiveToolCallData({
        resolvedDetail,
        useResolvedDetail,
        error,
        agentMessage,
        metadata,
      }),
    [resolvedDetail, useResolvedDetail, error, agentMessage, metadata],
  );

  const targetAgentTitle = useTargetAgentTitle({ serverId, toolName, detail: effectiveDetail });
  const presentation = useMemo(
    () =>
      buildToolCallPresentation({
        agentMessage: effectiveData.agentMessage,
        toolName,
        status,
        error: effectiveData.error,
        detail: effectiveDetail,
        detailOmitted: needsDetail,
        metadata: effectiveData.metadata,
        cwd,
        targetAgentTitle,
        resolveIcon: resolveToolCallIcon,
      }),
    [toolName, status, effectiveData, effectiveDetail, needsDetail, cwd, targetAgentTitle],
  );

  const handleOpenFile = useMemo(
    () => createToolCallOpenFileHandler(presentation.openFilePath, onOpenFilePath),
    [presentation.openFilePath, onOpenFilePath],
  );

  const handleToggle = useCallback(() => {
    if (!shouldRenderInline) {
      if (detailRequest && loadDetail) {
        openToolCallSheetWithDetail({
          request: detailRequest,
          presentation,
          loadDetailOnce,
          loadErrorRef: detailLoadErrorRef,
          openToolCall,
          updateToolCall,
          toolName,
          status,
          cwd,
          targetAgentTitle,
        });
      } else {
        openToolCall({
          toolName,
          displayName: presentation.displayName,
          summary: presentation.summary,
          detail: presentation.detail,
          errorText: presentation.errorText,
          icon: presentation.icon,
          showLoadingSkeleton: presentation.isLoadingDetails,
        });
      }
      return;
    }

    if (isExpanded) {
      setIsExpanded(false);
      return;
    }
    if (detailRequest && loadDetail) {
      void loadDetailOnce();
    }
    setIsExpanded(true);
  }, [
    shouldRenderInline,
    detailRequest,
    loadDetail,
    openToolCall,
    updateToolCall,
    loadDetailOnce,
    presentation,
    isExpanded,
    toolName,
    status,
    cwd,
    targetAgentTitle,
    detailLoadErrorRef,
  ]);

  const renderDetails = useCallback(
    () =>
      renderInlineToolCallDetails({
        shouldRenderInline,
        toolName,
        presentation,
        isLoadingDetail,
        loadErrorText: detailLoadError,
        maxHeight: maxDetailHeight,
      }),
    [shouldRenderInline, toolName, presentation, isLoadingDetail, detailLoadError, maxDetailHeight],
  );

  const planCard = renderToolCallPlanCard({
    detail: effectiveDetail,
    presentation,
    disableOuterSpacing: input.disableOuterSpacing,
  });
  const badgeProps = resolveToolCallBadgeProps({
    displayLabel,
    hideSummaryWhenCollapsed,
    isExpanded,
    shouldRenderInline,
    presentation,
    handleToggle,
    handleOpenFile,
    renderDetails,
    status,
    isLoadingDetail,
  });

  return { planCard, badgeProps, presentation };
}

const TOOL_CALL_COMPARED_KEYS = [
  "toolName",
  "displayLabel",
  "hideSummaryWhenCollapsed",
  "copyText",
  "serverId",
  "agentMessage",
  "args",
  "result",
  "error",
  "status",
  "detail",
  "cwd",
  "metadata",
  "isLastInSequence",
  "disableOuterSpacing",
  "onOpenFilePath",
  "defaultExpanded",
  "forceInline",
  "maxDetailHeight",
  "detailOmitted",
  "detailCallId",
  "loadDetail",
] as const satisfies readonly (keyof ToolCallControllerInput)[];

export function areToolCallPropsEqual(
  previous: ToolCallControllerInput,
  next: ToolCallControllerInput,
): boolean {
  for (const key of TOOL_CALL_COMPARED_KEYS) {
    if (previous[key] !== next[key]) return false;
  }
  if (previous.detailCursor?.epoch !== next.detailCursor?.epoch) return false;
  if (previous.detailCursor?.seq !== next.detailCursor?.seq) return false;
  return true;
}
