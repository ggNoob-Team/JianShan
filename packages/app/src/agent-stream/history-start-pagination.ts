import type { HistoryStartSettleOutcome } from "./history-start-settle-scheduler";

export const HISTORY_START_THRESHOLD_PX = 96;

const HISTORY_START_PREFETCH_VIEWPORT_MULTIPLIER = 1.5;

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

export interface HistoryStartPaginationInput {
  distanceFromHistoryStart: number;
  isUnderfilled: boolean;
  hasOlderHistory: boolean;
  isLoadingOlderHistory: boolean;
  isReady: boolean;
  progressKey: string | null;
  remoteProgressKey?: string | null;
}

export interface HistoryStartPaginationState {
  status: "dormant" | "ready" | "loading" | "settling" | "latched" | "failed";
  visible: boolean;
}

export function isHistoryStartLoadingOperation(state: HistoryStartPaginationState): boolean {
  return state.status === "loading" || state.status === "settling";
}

/** Owns one pagination operation, including the initial viewport reveal. */
export function createHistoryStartPagination(input: {
  initiallyVisible: boolean;
  read: () => HistoryStartPaginationInput | null;
  load: () => Promise<boolean>;
  changed: (state: HistoryStartPaginationState) => void;
  scheduleSettle: () => void;
}) {
  let state: HistoryStartPaginationState = { status: "dormant", visible: input.initiallyVisible };
  let requestedKey: string | null = null;
  let requestedRemoteKey: string | null = null;
  let completed = false;
  let fill = false;
  let generation = 0;
  let timeout: ReturnType<typeof setTimeout> | undefined;

  const publish = (status: HistoryStartPaginationState["status"], visible = state.visible) => {
    if (status === state.status && visible === state.visible) return;
    state = { status, visible };
    input.changed(state);
  };
  const clear = () => {
    generation++;
    clearTimeout(timeout);
    timeout = undefined;
  };
  const finish = (status: HistoryStartPaginationState["status"]) => {
    clear();
    publish(status, true);
  };
  const fail = () => finish("failed");

  const watchProgress = (geometry: HistoryStartPaginationInput | null) => {
    if (completed && !geometry?.isReady) {
      clearTimeout(timeout);
      timeout = undefined;
    } else if (timeout === undefined) {
      const request = generation;
      timeout = setTimeout(() => {
        timeout = undefined;
        // A completed request waits for its retained view to become measurable again.
        // Unfinished requests still time out even while the view is inactive.
        if (request === generation && (!completed || input.read()?.isReady)) fail();
      }, 15_000);
    }
  };

  function observeLoadedPage(geometry: HistoryStartPaginationInput) {
    if (!completed) return;
    if (geometry.progressKey !== null && geometry.progressKey !== requestedKey) {
      publish("settling");
      input.scheduleSettle();
    } else if (!geometry.hasOlderHistory) {
      finish("dormant");
    }
  }

  const update = () => {
    const geometry = input.read();
    if (isHistoryStartLoadingOperation(state)) watchProgress(geometry);
    if (!geometry) return;
    if (state.status === "loading") {
      observeLoadedPage(geometry);
      return;
    }
    if (state.status === "settling") {
      // Readiness can come back without a resize (panel activation, scroll, prompt jump).
      // Re-arm the settle pass so a pending transition is not stranded.
      input.scheduleSettle();
      return;
    }
    if (state.status === "failed" || state.status === "latched" || !geometry.isReady) return;
    const atStart = geometry.distanceFromHistoryStart <= HISTORY_START_THRESHOLD_PX;
    if (state.status === "dormant" && !geometry.isUnderfilled) {
      publish("dormant", true);
      return;
    }
    if (!atStart || (!geometry.isUnderfilled && state.status !== "ready")) return;
    if (!geometry.hasOlderHistory) {
      finish("dormant");
      return;
    }
    if (geometry.isLoadingOlderHistory || geometry.progressKey === null) return;
    fill = geometry.isUnderfilled;
    requestedKey = geometry.progressKey;
    requestedRemoteKey = geometry.remoteProgressKey ?? null;
    completed = false;
    publish("loading");
    const request = ++generation;
    watchProgress(geometry);
    void input.load().then(
      (applied) => {
        if (request !== generation) return undefined;
        if (!applied) {
          fail();
          return undefined;
        }
        completed = true;
        update();
        return undefined;
      },
      () => {
        if (request === generation) fail();
      },
    );
  };
  return {
    get state() {
      return state;
    },
    update,
    settle(): HistoryStartSettleOutcome {
      if (state.status !== "settling") return "done";
      const geometry = input.read();
      if (!geometry) {
        // A completed request waits for its retained view to become measurable again.
        watchProgress(geometry);
        return "done";
      }
      if (!geometry.isReady) {
        watchProgress(geometry);
        return "retry";
      }
      clear();
      if (fill && !geometry.isUnderfilled) {
        publish("dormant", true);
      } else if (geometry.distanceFromHistoryStart > HISTORY_START_THRESHOLD_PX) {
        publish("ready", true);
      } else if (!geometry.hasOlderHistory) {
        publish("dormant", true);
      } else if (requestedRemoteKey !== null && requestedRemoteKey !== geometry.remoteProgressKey) {
        // Revealing the mounted window is local. A remote batch still at the edge
        // waits for new input instead of draining history on a tall viewport.
        publish("latched", true);
      } else {
        publish("ready");
        update();
      }
      return "done";
    },
    rearm() {
      if (!isHistoryStartLoadingOperation(state)) publish("ready", true);
      update();
    },
    reveal() {
      publish(state.status, true);
    },
    reset(visible: boolean) {
      clear();
      publish("dormant", visible);
    },
    dispose: clear,
  };
}

export function isNativeHistoryVisible(placed: boolean, paginationVisible: boolean): boolean {
  return placed && paginationVisible;
}
