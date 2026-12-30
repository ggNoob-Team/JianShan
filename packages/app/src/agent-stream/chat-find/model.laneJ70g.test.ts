import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatFindModel, type ChatFindOperations } from "./model";
import type { StreamItem } from "@/types/stream";

function response(
  locations: Array<{ seq: number; role: "user" | "assistant"; count?: number }>,
  nextCursor: number | null = null,
  epoch = "epoch",
) {
  return {
    agentId: "agent",
    requestId: "request",
    epoch,
    locations,
    nextCursor,
    error: null,
  };
}

function message(seq: number, role: "user" | "assistant" = "assistant"): StreamItem {
  const common = {
    id: `${role}-${seq}`,
    text: "needle",
    timestamp: new Date(0),
    timelineCursor: { epoch: "epoch", seq, anchorSeq: seq },
  };
  return role === "assistant"
    ? { ...common, kind: "assistant_message" }
    : { ...common, kind: "user_message" };
}

function waitForPhase(model: ChatFindModel, phase: "ready" | "error"): Promise<void> {
  if (model.getSnapshot().phase === phase) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = model.subscribe(() => {
      if (model.getSnapshot().phase !== phase) return;
      unsubscribe();
      resolve();
    });
  });
}

async function runSearch(model: ChatFindModel, phase: "ready" | "error" = "ready"): Promise<void> {
  model.open();
  model.setQuery("needle");
  const settled = waitForPhase(model, phase);
  vi.advanceTimersByTime(120);
  await settled;
}

describe("ChatFindModel lane J state flows", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("paginates search results, resolves the first loaded target, and preserves occurrence totals", async () => {
    const searches: Array<string | number | undefined> = [];
    const reveals: Array<{ id: string; occurrence: number }> = [];
    const operations: ChatFindOperations = {
      async search(_query, cursor) {
        searches.push(cursor);
        return cursor === undefined
          ? response([{ seq: 1, role: "assistant", count: 2 }], 7)
          : response([{ seq: 2, role: "assistant" }]);
      },
      async load() {},
      async reveal(id, _query, occurrence) {
        reveals.push({ id, occurrence });
        return { occurrence, count: id === "assistant-1" ? 2 : 1 };
      },
      clear: vi.fn(),
    };
    const model = new ChatFindModel(operations);
    model.updateHistory("epoch", [message(1), message(2)], null);

    try {
      await runSearch(model);

      expect(searches).toEqual([undefined, 7]);
      expect(reveals).toEqual([{ id: "assistant-1", occurrence: 0 }]);
      expect(model.getSnapshot()).toMatchObject({
        open: true,
        query: "needle",
        phase: "ready",
        selectedItemId: "assistant-1",
        occurrence: 0,
        count: 3,
        failure: null,
      });

      model.next();
      await waitForPhase(model, "ready");
      expect(reveals).toEqual([
        { id: "assistant-1", occurrence: 0 },
        { id: "assistant-1", occurrence: 1 },
      ]);
      expect(model.getSnapshot().occurrence).toBe(1);
    } finally {
      model.close();
    }
  });

  it("loads an unresolved location and waits for history before revealing it", async () => {
    const loaded: number[] = [];
    const revealed: string[] = [];
    let model!: ChatFindModel;
    const operations: ChatFindOperations = {
      async search() {
        return response([{ seq: 4, role: "assistant" }]);
      },
      async load(_epoch, seq) {
        loaded.push(seq);
        model.updateHistory("epoch", [message(4)], null);
      },
      async reveal(id) {
        revealed.push(id);
        return { occurrence: 0, count: 1 };
      },
      clear: vi.fn(),
    };
    model = new ChatFindModel(operations);
    model.updateHistory("epoch", [], null);

    try {
      await runSearch(model);

      expect(loaded).toEqual([4]);
      expect(revealed).toEqual(["assistant-4"]);
      expect(model.getSnapshot()).toMatchObject({
        phase: "ready",
        selectedItemId: "assistant-4",
        count: 1,
        failure: null,
      });
    } finally {
      model.close();
    }
  });

  it("reports reveal failures and allows retry after a connection failure", async () => {
    let disconnected = true;
    const clear = vi.fn();
    const operations: ChatFindOperations = {
      async search() {
        if (disconnected) throw new Error("offline");
        return response([{ seq: 1, role: "assistant" }]);
      },
      async load() {},
      async reveal() {
        throw new Error("renderer failed");
      },
      clear,
    };
    const model = new ChatFindModel(operations);
    model.updateHistory("epoch", [message(1)], null);

    try {
      await runSearch(model, "error");
      expect(model.getSnapshot()).toMatchObject({ phase: "error", failure: "connection" });

      disconnected = false;
      await runSearch(model, "error");
      expect(model.getSnapshot()).toMatchObject({ phase: "error", failure: "reveal" });
      expect(clear).toHaveBeenCalled();
    } finally {
      model.close();
    }
  });

  it("distinguishes timeline changes while a search is open and clears state on close", async () => {
    const operations: ChatFindOperations = {
      async search() {
        return response([{ seq: 1, role: "assistant" }]);
      },
      async load() {},
      async reveal() {
        return { occurrence: 0, count: 1 };
      },
      clear: vi.fn(),
    };
    const model = new ChatFindModel(operations);
    model.updateHistory("epoch", [message(1)], null);

    await runSearch(model);
    expect(model.getSnapshot().phase).toBe("ready");

    model.updateHistory("new-epoch", [message(1)], 1);
    expect(model.getSnapshot()).toMatchObject({ phase: "error", failure: "historyChanged" });

    model.close();
    expect(model.getSnapshot()).toEqual({
      open: false,
      query: "needle",
      phase: "idle",
      selectedItemId: null,
      occurrence: 0,
      count: 0,
      failure: null,
    });
  });
});
