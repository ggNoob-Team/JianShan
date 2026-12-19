import { describe, expect, it } from "vitest";
import {
  abandonHistoryStartPaginationRequest,
  createHistoryStartPaginationState,
  evaluateHistoryStartPagination,
  isHistoryStartLoadingOperation,
  rearmHistoryStartPagination,
  settleHistoryStartPagination,
  shouldPrefetchOlderHistory,
  type HistoryStartPaginationInput,
} from "./history-start-pagination";

function createArmedHistoryStartPaginationState() {
  return rearmHistoryStartPagination(createHistoryStartPaginationState());
}

const visibleHistoryStart: HistoryStartPaginationInput = {
  distanceFromHistoryStart: 0,
  hasOlderHistory: true,
  isLoadingOlderHistory: false,
  isReady: true,
  progressKey: "epoch-1:20",
};

describe("history start pagination", () => {
  it("treats locally revealed history as progress before remote pagination", () => {
    const historyStart = {
      ...visibleHistoryStart,
      progressKey: "epoch-1:20:20",
      remoteProgressKey: "epoch-1:20",
      hasLocalOlderHistory: true,
    };
    const first = evaluateHistoryStartPagination(
      createArmedHistoryStartPaginationState(),
      historyStart,
    );
    const localReveal = evaluateHistoryStartPagination(first.state, {
      ...historyStart,
      progressKey: "epoch-1:20:local-60",
    });

    expect(first.shouldLoad).toBe(true);
    expect(localReveal.state).toEqual({
      status: "settling",
      loadedProgressKey: "epoch-1:20:local-60",
      remoteBatchConsumed: false,
    });

    const revealed = settleHistoryStartPagination(localReveal.state, {
      ...historyStart,
      progressKey: "epoch-1:20:local-60",
    });
    expect(revealed.shouldLoad).toBe(true);
    expect(revealed.state).toMatchObject({
      status: "loading",
      requestedProgressKey: "epoch-1:20:local-60",
      requestedRemoteProgressKey: "epoch-1:20",
      remoteBatchConsumed: false,
    });

    const remotePage = evaluateHistoryStartPagination(revealed.state, {
      ...historyStart,
      progressKey: "epoch-1:10:40",
      remoteProgressKey: "epoch-1:10",
    });
    expect(remotePage.state).toEqual({
      status: "settling",
      loadedProgressKey: "epoch-1:10:40",
      remoteBatchConsumed: true,
    });
  });
  it("waits for user scroll intent before loading", () => {
    const dormant = createHistoryStartPaginationState();
    const evaluated = evaluateHistoryStartPagination(dormant, visibleHistoryStart);

    expect(evaluated).toEqual({ state: { status: "dormant" }, shouldLoad: false });
  });

  it("waits for anchored page geometry before authorizing another page", () => {
    const first = evaluateHistoryStartPagination(
      createArmedHistoryStartPaginationState(),
      visibleHistoryStart,
    );
    const inFlight = evaluateHistoryStartPagination(first.state, {
      ...visibleHistoryStart,
      isLoadingOlderHistory: true,
    });
    const pageApplied = evaluateHistoryStartPagination(inFlight.state, {
      ...visibleHistoryStart,
      isLoadingOlderHistory: true,
      progressKey: "epoch-1:10",
    });

    expect([first.shouldLoad, inFlight.shouldLoad, pageApplied.shouldLoad]).toEqual([
      true,
      false,
      false,
    ]);
    expect(pageApplied.state).toEqual({
      status: "settling",
      loadedProgressKey: "epoch-1:10",
      remoteBatchConsumed: true,
    });
  });

  it("reveals one remote batch locally after fetching, then latches before another fetch", () => {
    const remotePageProgress = {
      ...visibleHistoryStart,
      progressKey: "epoch-1:10:40",
      remoteProgressKey: "epoch-1:10",
      hasLocalOlderHistory: true,
    };
    const loaded = evaluateHistoryStartPagination(
      {
        status: "loading",
        requestedProgressKey: "epoch-1:20:0",
        requestedRemoteProgressKey: "epoch-1:20",
        requestObserved: true,
        remoteBatchConsumed: false,
      },
      remotePageProgress,
    );
    expect(loaded.state).toEqual({
      status: "settling",
      loadedProgressKey: "epoch-1:10:40",
      remoteBatchConsumed: true,
    });

    const reveal = settleHistoryStartPagination(loaded.state, {
      ...remotePageProgress,
      isLoadingOlderHistory: false,
    });
    expect(reveal.shouldLoad).toBe(true);
    expect(reveal.state).toMatchObject({
      status: "loading",
      requestedProgressKey: "epoch-1:10:40",
      requestedRemoteProgressKey: "epoch-1:10",
      remoteBatchConsumed: true,
    });

    const localReveal = evaluateHistoryStartPagination(reveal.state, {
      ...remotePageProgress,
      progressKey: "epoch-1:10:0",
      hasLocalOlderHistory: false,
      isLoadingOlderHistory: false,
    });
    const settled = settleHistoryStartPagination(localReveal.state, {
      ...remotePageProgress,
      progressKey: "epoch-1:10:0",
      hasLocalOlderHistory: false,
    });

    expect(localReveal.state).toEqual({
      status: "settling",
      loadedProgressKey: "epoch-1:10:0",
      remoteBatchConsumed: true,
    });
    expect(settled).toEqual({ state: { status: "latched" }, shouldLoad: false });
  });

  it("loads one page each time anchored geometry leaves and returns to history start", () => {
    const first = evaluateHistoryStartPagination(
      createArmedHistoryStartPaginationState(),
      visibleHistoryStart,
    );
    const pageApplied = evaluateHistoryStartPagination(first.state, {
      ...visibleHistoryStart,
      progressKey: "epoch-1:10",
    });
    const settledAway = settleHistoryStartPagination(pageApplied.state, {
      ...visibleHistoryStart,
      distanceFromHistoryStart: 300,
      progressKey: "epoch-1:10",
    });
    const returned = evaluateHistoryStartPagination(settledAway.state, {
      ...visibleHistoryStart,
      progressKey: "epoch-1:10",
    });

    expect([
      first.shouldLoad,
      pageApplied.shouldLoad,
      settledAway.shouldLoad,
      returned.shouldLoad,
    ]).toEqual([true, false, false, true]);
  });

  it("loads one bounded batch per gesture even when anchored geometry remains at history start", () => {
    const first = evaluateHistoryStartPagination(
      createArmedHistoryStartPaginationState(),
      visibleHistoryStart,
    );
    const pageApplied = evaluateHistoryStartPagination(first.state, {
      ...visibleHistoryStart,
      progressKey: "epoch-1:10",
    });
    const settled = settleHistoryStartPagination(pageApplied.state, {
      ...visibleHistoryStart,
      progressKey: "epoch-1:10",
    });

    expect(settled).toEqual({ state: { status: "latched" }, shouldLoad: false });
    expect(isHistoryStartLoadingOperation(first.state)).toBe(true);
    expect(isHistoryStartLoadingOperation(pageApplied.state)).toBe(true);
    expect(isHistoryStartLoadingOperation(settled.state)).toBe(false);

    const rearmed = rearmHistoryStartPagination(settled.state);
    const nextGesture = evaluateHistoryStartPagination(rearmed, {
      ...visibleHistoryStart,
      progressKey: "epoch-1:10",
    });
    expect(rearmed).toEqual({ status: "ready" });
    expect(nextGesture.shouldLoad).toBe(true);
  });

  it("latches a request that finishes without cursor progress", () => {
    const first = evaluateHistoryStartPagination(
      createArmedHistoryStartPaginationState(),
      visibleHistoryStart,
    );
    const inFlight = evaluateHistoryStartPagination(first.state, {
      ...visibleHistoryStart,
      isLoadingOlderHistory: true,
    });
    const finished = evaluateHistoryStartPagination(inFlight.state, visibleHistoryStart);
    const duplicate = evaluateHistoryStartPagination(finished.state, visibleHistoryStart);
    const away = evaluateHistoryStartPagination(duplicate.state, {
      ...visibleHistoryStart,
      distanceFromHistoryStart: 300,
    });

    expect(finished.state).toEqual({ status: "latched" });
    expect([finished.shouldLoad, duplicate.shouldLoad, away.shouldLoad]).toEqual([
      false,
      false,
      false,
    ]);
    expect(away.state).toEqual({ status: "ready" });
  });

  it("allows another user attempt after a request finishes without progress", () => {
    const first = evaluateHistoryStartPagination(
      createArmedHistoryStartPaginationState(),
      visibleHistoryStart,
    );
    const inFlight = evaluateHistoryStartPagination(first.state, {
      ...visibleHistoryStart,
      isLoadingOlderHistory: true,
    });
    const failed = evaluateHistoryStartPagination(inFlight.state, visibleHistoryStart);
    const retried = evaluateHistoryStartPagination(
      rearmHistoryStartPagination(failed.state),
      visibleHistoryStart,
    );

    expect(failed.state).toEqual({ status: "latched" });
    expect(retried.shouldLoad).toBe(true);
  });

  it("latches an attempt that becomes invalid before entering flight", () => {
    const requested = evaluateHistoryStartPagination(
      createArmedHistoryStartPaginationState(),
      visibleHistoryStart,
    );

    expect(abandonHistoryStartPaginationRequest(requested.state, "epoch-1:20")).toEqual({
      status: "latched",
    });
  });

  it("does not mistake repeated edge observations for a finished request", () => {
    const first = evaluateHistoryStartPagination(
      createArmedHistoryStartPaginationState(),
      visibleHistoryStart,
    );
    const repeated = evaluateHistoryStartPagination(first.state, visibleHistoryStart);

    expect(repeated.state).toBe(first.state);
    expect(repeated.shouldLoad).toBe(false);
  });

  it("waits while history loading is unavailable or already active", () => {
    const state = createArmedHistoryStartPaginationState();

    expect([
      evaluateHistoryStartPagination(state, { ...visibleHistoryStart, isReady: false }).shouldLoad,
      evaluateHistoryStartPagination(state, { ...visibleHistoryStart, hasOlderHistory: false })
        .shouldLoad,
      evaluateHistoryStartPagination(state, { ...visibleHistoryStart, isLoadingOlderHistory: true })
        .shouldLoad,
      evaluateHistoryStartPagination(state, { ...visibleHistoryStart, progressKey: null })
        .shouldLoad,
    ]).toEqual([false, false, false, false]);
  });
});

describe("history start prefetch window", () => {
  const base = {
    viewportHeight: 400,
    hasOlderHistory: true,
    isLoadingOlderHistory: false,
  };

  it("prefetches only after entering 1.5 viewports while outside the load edge", () => {
    expect(shouldPrefetchOlderHistory({ ...base, distanceFromHistoryStart: 600 })).toBe(true);
    expect(shouldPrefetchOlderHistory({ ...base, distanceFromHistoryStart: 97 })).toBe(true);
    expect(shouldPrefetchOlderHistory({ ...base, distanceFromHistoryStart: 96 })).toBe(false);
    expect(shouldPrefetchOlderHistory({ ...base, distanceFromHistoryStart: 601 })).toBe(false);
  });

  it("does not prefetch without older history, during a load, or without viewport geometry", () => {
    expect(
      shouldPrefetchOlderHistory({
        ...base,
        distanceFromHistoryStart: 200,
        hasOlderHistory: false,
      }),
    ).toBe(false);
    expect(
      shouldPrefetchOlderHistory({
        ...base,
        distanceFromHistoryStart: 200,
        isLoadingOlderHistory: true,
      }),
    ).toBe(false);
    expect(
      shouldPrefetchOlderHistory({
        ...base,
        distanceFromHistoryStart: 200,
        viewportHeight: 0,
      }),
    ).toBe(false);
    expect(
      shouldPrefetchOlderHistory({
        ...base,
        distanceFromHistoryStart: Number.NaN,
      }),
    ).toBe(false);
  });
});
