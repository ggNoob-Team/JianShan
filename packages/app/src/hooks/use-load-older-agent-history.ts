import { useCallback, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { FetchAgentTimelinePayload } from "@getpaseo/client/internal/daemon-client";
import type { ToastApi } from "@/components/toast-host";
import { i18n } from "@/i18n/i18next";
import {
  selectAgentTimelineState,
  useSessionStore,
  type AgentTimelineCursorState,
} from "@/stores/session-store";
import {
  TIMELINE_OLDER_HISTORY_PAGE_BYTE_BUDGET,
  TIMELINE_OLDER_HISTORY_PAGE_ITEM_LIMIT,
} from "@/timeline/timeline-fetch-policy";
import { planTimelineOlderFetch } from "@/timeline/timeline-sync-plan";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { OlderHistoryPrefetcher, olderHistoryCursorKey } from "./older-history-prefetch";

export interface OlderHistoryPageBudget {
  limit: number;
  maxBytes: number;
}

interface HistoryPagingFeatureSource {
  features?: {
    agentTimelineHistoryPaging?: boolean;
    agentTimelineLazyToolDetails?: boolean;
  } | null;
}

export function resolveOlderHistoryPageBudget(
  serverInfo: HistoryPagingFeatureSource | null | undefined,
): OlderHistoryPageBudget | null {
  return serverInfo?.features?.agentTimelineHistoryPaging === true
    ? {
        limit: TIMELINE_OLDER_HISTORY_PAGE_ITEM_LIMIT,
        maxBytes: TIMELINE_OLDER_HISTORY_PAGE_BYTE_BUDGET,
      }
    : null;
}

export function resolveOlderHistoryToolDetailMode(
  serverInfo: HistoryPagingFeatureSource | null | undefined,
): "summary" | undefined {
  return serverInfo?.features?.agentTimelineLazyToolDetails === true ? "summary" : undefined;
}

export interface LoadOlderAgentHistoryClient {
  fetchAgentTimeline: (
    agentId: string,
    request: {
      direction: "before";
      cursor: { epoch: string; seq: number };
      limit: number;
      maxBytes?: number;
      projection: "projected";
      wholeTurns: true;
      toolDetailMode?: "summary";
      timeout: number;
    },
  ) => Promise<unknown>;
}

export interface LoadOlderAgentHistoryLogger {
  warn: (...args: unknown[]) => void;
}

export interface LoadOlderAgentHistoryPrefetched<TPage> {
  promise: Promise<TPage>;
  isApplicable: (page: TPage) => boolean;
  apply: (page: TPage) => boolean;
}

export interface LoadOlderAgentHistoryDeps<TPage = unknown> {
  client: LoadOlderAgentHistoryClient | null;
  cursor: AgentTimelineCursorState | undefined;
  hasOlder: boolean;
  isLoadingOlder: boolean;
  setInFlight: (value: boolean) => void;
  toast?: ToastApi | null;
  logger?: LoadOlderAgentHistoryLogger;
  failedMessage?: string;
  budget?: OlderHistoryPageBudget | null;
  toolDetailMode?: "summary";
  prefetched?: LoadOlderAgentHistoryPrefetched<TPage> | null;
}

export async function loadOlderAgentHistory<TPage = unknown>(
  agentId: string,
  deps: LoadOlderAgentHistoryDeps<TPage>,
): Promise<boolean> {
  const {
    client,
    cursor,
    hasOlder,
    isLoadingOlder,
    setInFlight,
    toast,
    logger,
    failedMessage,
    budget,
    toolDetailMode,
    prefetched,
  } = deps;
  if (isLoadingOlder) {
    return false;
  }
  if (!client || !cursor || !hasOlder) {
    return false;
  }

  setInFlight(true);
  try {
    let applied = false;
    if (prefetched) {
      try {
        const page = await prefetched.promise;
        if (prefetched.isApplicable(page)) {
          applied = prefetched.apply(page);
        }
      } catch {
        // Prefetch is best-effort. Fall through to the normal user-triggered fetch.
      }
    }

    if (!applied) {
      await client.fetchAgentTimeline(agentId, {
        ...planTimelineOlderFetch(
          { epoch: cursor.epoch, seq: cursor.startSeq },
          {
            ...budget,
            ...(toolDetailMode ? { toolDetailMode } : {}),
          },
        ),
        timeout: 10_000,
      });
    }
  } catch (error) {
    (logger ?? console).warn("[Timeline] failed to load older agent history", agentId, error);
    toast?.show(failedMessage ?? i18n.t("loadOlderHistory.failed"), {
      durationMs: 2200,
      testID: "agent-load-older-history-toast",
    });
    return false;
  } finally {
    setInFlight(false);
  }
  return true;
}

export function useLoadOlderAgentHistory({
  serverId,
  agentId,
  toast,
}: {
  serverId: string;
  agentId: string;
  toast?: ToastApi | null;
}) {
  const { t } = useTranslation();
  const hasOlder = useSessionStore((state) => {
    const timeline = selectAgentTimelineState(state.sessions[serverId], agentId);
    return timeline.status === "synced" && timeline.older === "available";
  });
  const isLoadingOlder =
    useSessionStore((state) =>
      state.sessions[serverId]?.agentTimelineOlderFetchInFlight.get(agentId),
    ) === true;
  const progressKey = useSessionStore((state) => {
    const timeline = selectAgentTimelineState(state.sessions[serverId], agentId);
    const cursor = timeline.status === "synced" ? timeline.range : null;
    return cursor
      ? olderHistoryCursorKey({ epoch: cursor.epoch, startSeq: cursor.startSeq })
      : null;
  });
  const prefetcher = useMemo(
    () =>
      new OlderHistoryPrefetcher<FetchAgentTimelinePayload>({
        fetchPage: (request) =>
          getHostRuntimeStore().prefetchAgentTimelinePage(serverId, agentId, {
            ...request,
            timeout: 10_000,
          }),
      }),
    [agentId, serverId],
  );
  useEffect(
    () => () => {
      prefetcher.invalidate();
    },
    [prefetcher],
  );
  useEffect(() => {
    if (progressKey === null) {
      prefetcher.invalidate();
    } else {
      prefetcher.clearIfNotKey(progressKey);
    }
  }, [prefetcher, progressKey]);

  const setOlderFetchInFlight = useSessionStore(
    (state) => state.setAgentTimelineOlderFetchInFlight,
  );

  const setInFlight = useCallback(
    (value: boolean) => {
      setOlderFetchInFlight(serverId, (prev) => {
        if (prev.get(agentId) === value) {
          return prev;
        }
        const next = new Map(prev);
        next.set(agentId, value);
        return next;
      });
    },
    [agentId, serverId, setOlderFetchInFlight],
  );

  const prefetchOlder = useCallback(() => {
    const session = useSessionStore.getState().sessions[serverId];
    const timeline = selectAgentTimelineState(session, agentId);
    if (
      !session?.client ||
      timeline.status !== "synced" ||
      timeline.older !== "available" ||
      !timeline.range ||
      session.agentTimelineOlderFetchInFlight.get(agentId) === true
    ) {
      return;
    }
    const budget = resolveOlderHistoryPageBudget(session.serverInfo);
    if (!budget) {
      return;
    }
    const toolDetailMode = resolveOlderHistoryToolDetailMode(session.serverInfo);
    const cursor = { epoch: timeline.range.epoch, startSeq: timeline.range.startSeq };
    prefetcher.maybeStart(
      cursor,
      planTimelineOlderFetch(
        { epoch: cursor.epoch, seq: cursor.startSeq },
        { ...budget, ...(toolDetailMode ? { toolDetailMode } : {}) },
      ),
    );
  }, [agentId, prefetcher, serverId]);

  const loadOlder = useCallback(async (): Promise<boolean> => {
    const session = useSessionStore.getState().sessions[serverId];
    const timeline = selectAgentTimelineState(session, agentId);
    const cursor = timeline.status === "synced" ? (timeline.range ?? undefined) : undefined;
    const currentHasOlder = timeline.status === "synced" && timeline.older === "available";
    const currentIsLoadingOlder = session?.agentTimelineOlderFetchInFlight.get(agentId) === true;
    const budget = resolveOlderHistoryPageBudget(session?.serverInfo);
    const toolDetailMode = resolveOlderHistoryToolDetailMode(session?.serverInfo);
    const prefetched =
      !currentIsLoadingOlder && session?.client && cursor && currentHasOlder
        ? prefetcher.take({ epoch: cursor.epoch, startSeq: cursor.startSeq })
        : null;
    return await loadOlderAgentHistory(agentId, {
      client: session?.client
        ? {
            fetchAgentTimeline: (timelineAgentId, request) =>
              getHostRuntimeStore().fetchAgentTimeline(serverId, timelineAgentId, request),
          }
        : null,
      cursor,
      hasOlder: currentHasOlder,
      isLoadingOlder: currentIsLoadingOlder,
      setInFlight,
      toast,
      failedMessage: t("loadOlderHistory.failed"),
      budget,
      toolDetailMode,
      prefetched:
        prefetched && cursor
          ? {
              promise: prefetched.promise,
              isApplicable: (page) => {
                if (!prefetched.isApplicable(page)) return false;
                const currentTimeline = selectAgentTimelineState(
                  useSessionStore.getState().sessions[serverId],
                  agentId,
                );
                return (
                  currentTimeline.status === "synced" &&
                  currentTimeline.range?.epoch === cursor.epoch &&
                  currentTimeline.range?.startSeq === cursor.startSeq
                );
              },
              apply: (page) => {
                return getHostRuntimeStore().applyAgentTimelinePage(serverId, agentId, page);
              },
            }
          : null,
    });
  }, [agentId, prefetcher, serverId, setInFlight, toast, t]);

  return {
    isLoadingOlder,
    hasOlder,
    progressKey,
    loadOlder,
    prefetchOlder,
  };
}
