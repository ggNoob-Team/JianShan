export const HISTORY_START_THRESHOLD_PX = 96;
export const HISTORY_START_PREFETCH_VIEWPORT_MULTIPLIER = 1.5;

export type HistoryStartPaginationState =
  | { status: "dormant" }
  | { status: "ready" }
  | {
      status: "loading";
      requestedProgressKey: string;
      requestedRemoteProgressKey: string | null;
      requestObserved: boolean;
      remoteBatchConsumed: boolean;
    }
  | { status: "settling"; loadedProgressKey: string; remoteBatchConsumed: boolean }
  | { status: "latched" };

export interface HistoryStartPaginationInput {
  distanceFromHistoryStart: number;
  hasOlderHistory: boolean;
  isLoadingOlderHistory: boolean;
  isReady: boolean;
  progressKey: string | null;
  remoteProgressKey?: string | null;
  hasLocalOlderHistory?: boolean;
}

export interface HistoryStartPaginationTransition {
  state: HistoryStartPaginationState;
  shouldLoad: boolean;
}

type LoadingHistoryStartPaginationState = Extract<
  HistoryStartPaginationState,
  { status: "loading" }
>;

export interface HistoryStartPrefetchInput {
  distanceFromHistoryStart: number;
  viewportHeight: number;
  hasOlderHistory: boolean;
  isLoadingOlderHistory: boolean;
}

export function shouldPrefetchOlderHistory(input: HistoryStartPrefetchInput): boolean {
  if (!input.hasOlderHistory || input.isLoadingOlderHistory) {
    return false;
  }
  if (
    !Number.isFinite(input.distanceFromHistoryStart) ||
    !Number.isFinite(input.viewportHeight) ||
    input.viewportHeight <= 0
  ) {
    return false;
  }
  return (
    input.distanceFromHistoryStart > HISTORY_START_THRESHOLD_PX &&
    input.distanceFromHistoryStart <=
      input.viewportHeight * HISTORY_START_PREFETCH_VIEWPORT_MULTIPLIER
  );
}

export function createHistoryStartPaginationState(): HistoryStartPaginationState {
  return { status: "dormant" };
}

export function isHistoryStartLoadingOperation(state: HistoryStartPaginationState): boolean {
  return state.status === "loading" || state.status === "settling";
}

export function rearmHistoryStartPagination(
  state: HistoryStartPaginationState,
): HistoryStartPaginationState {
  return state.status === "dormant" || state.status === "latched" ? { status: "ready" } : state;
}

export function abandonHistoryStartPaginationRequest(
  state: HistoryStartPaginationState,
  requestedProgressKey: string,
): HistoryStartPaginationState {
  if (
    state.status !== "loading" ||
    state.requestObserved ||
    state.requestedProgressKey !== requestedProgressKey
  ) {
    return state;
  }
  return { status: "latched" };
}

function resolveRemoteProgressKey(
  input: HistoryStartPaginationInput,
  fallback: string,
): string | null {
  return input.remoteProgressKey === undefined ? fallback : input.remoteProgressKey;
}

function evaluateLoadingHistoryStart(
  state: LoadingHistoryStartPaginationState,
  input: HistoryStartPaginationInput,
): HistoryStartPaginationTransition {
  if (input.progressKey !== null && input.progressKey !== state.requestedProgressKey) {
    const remoteProgressKey = resolveRemoteProgressKey(input, input.progressKey);
    return {
      state: {
        status: "settling",
        loadedProgressKey: input.progressKey,
        remoteBatchConsumed:
          state.remoteBatchConsumed || remoteProgressKey !== state.requestedRemoteProgressKey,
      },
      shouldLoad: false,
    };
  }
  if (input.isLoadingOlderHistory && !state.requestObserved) {
    return { state: { ...state, requestObserved: true }, shouldLoad: false };
  }
  if (!input.isLoadingOlderHistory && !input.hasOlderHistory) {
    return { state: { status: "latched" }, shouldLoad: false };
  }
  if (
    state.requestObserved &&
    !input.isLoadingOlderHistory &&
    input.progressKey === state.requestedProgressKey
  ) {
    return { state: { status: "latched" }, shouldLoad: false };
  }
  return { state, shouldLoad: false };
}

export function evaluateHistoryStartPagination(
  state: HistoryStartPaginationState,
  input: HistoryStartPaginationInput,
): HistoryStartPaginationTransition {
  if (state.status === "dormant") {
    return { state, shouldLoad: false };
  }
  if (state.status === "loading") {
    return evaluateLoadingHistoryStart(state, input);
  }

  if (state.status === "settling") {
    return { state, shouldLoad: false };
  }

  const isAtHistoryStart = input.distanceFromHistoryStart <= HISTORY_START_THRESHOLD_PX;
  if (!isAtHistoryStart) {
    return state.status === "ready"
      ? { state, shouldLoad: false }
      : { state: { status: "ready" }, shouldLoad: false };
  }
  if (
    state.status === "latched" ||
    !input.isReady ||
    !input.hasOlderHistory ||
    input.isLoadingOlderHistory ||
    input.progressKey === null
  ) {
    return { state, shouldLoad: false };
  }
  const remoteProgressKey = resolveRemoteProgressKey(input, input.progressKey);
  return {
    state: {
      status: "loading",
      requestedProgressKey: input.progressKey,
      requestedRemoteProgressKey: remoteProgressKey,
      requestObserved: false,
      remoteBatchConsumed: false,
    },
    shouldLoad: true,
  };
}

export function settleHistoryStartPagination(
  state: HistoryStartPaginationState,
  input: HistoryStartPaginationInput,
): HistoryStartPaginationTransition {
  if (state.status !== "settling") {
    return { state, shouldLoad: false };
  }
  const isAtHistoryStart = input.distanceFromHistoryStart <= HISTORY_START_THRESHOLD_PX;
  if (!isAtHistoryStart) {
    return { state: { status: "ready" }, shouldLoad: false };
  }
  if (
    !input.isReady ||
    !input.hasOlderHistory ||
    input.isLoadingOlderHistory ||
    input.progressKey === null
  ) {
    return { state: { status: "latched" }, shouldLoad: false };
  }
  // Local window reveals are free and stay inside the same gesture. Once a remote
  // batch has been applied, reveal it locally, then latch before any second fetch.
  if (state.remoteBatchConsumed && input.hasLocalOlderHistory !== true) {
    return { state: { status: "latched" }, shouldLoad: false };
  }
  const remoteProgressKey = resolveRemoteProgressKey(input, input.progressKey);
  return {
    state: {
      status: "loading",
      requestedProgressKey: input.progressKey,
      requestedRemoteProgressKey: remoteProgressKey,
      requestObserved: false,
      remoteBatchConsumed: state.remoteBatchConsumed,
    },
    shouldLoad: true,
  };
}
