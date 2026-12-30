import { expect, test } from "vitest";
import { encodeDiffFrame, DiffOpcode, type DiffBegin } from "@getpaseo/protocol/binary-frames/diff";
import type { DiffSubscribeResponse } from "@getpaseo/protocol/messages";
import type { OwnedSubscription, SubscriptionObserver } from "../connection/index.js";
import { DiffStreamRouter, type DiffCompare, type DiffState } from "./index.js";

const compare: DiffCompare = {
  cwd: "/repo",
  base: { kind: "rev", rev: "HEAD" },
  head: { kind: "worktree" },
  mergeBase: false,
  highlight: true,
};
function backend(): {
  handle: OwnedSubscription<DiffSubscribeResponse["payload"]>;
  snapshot(value: DiffSubscribeResponse["payload"]): void;
  fail(error: unknown): void;
  released: number;
} {
  let observer: SubscriptionObserver<DiffSubscribeResponse["payload"]> | null = null;
  let resolveReady!: (value: DiffSubscribeResponse["payload"] & { subscriptionId: string }) => void;
  const ready = new Promise<DiffSubscribeResponse["payload"] & { subscriptionId: string }>(
    (resolve) => {
      resolveReady = resolve;
    },
  );
  const state = { released: 0 };
  const handle: OwnedSubscription<DiffSubscribeResponse["payload"]> = {
    get subscriptionId() {
      return "backend-sub";
    },
    ready,
    subscribe(next) {
      observer = next;
      return () => {
        if (observer === next) observer = null;
      };
    },
    async release() {
      state.released += 1;
    },
  };
  return {
    handle,
    snapshot(value) {
      observer?.snapshot(value);
      resolveReady({ ...value, subscriptionId: "backend-sub" });
    },
    fail(error) {
      observer?.error?.(error);
    },
    get released() {
      return state.released;
    },
  };
}

test("modern diff projection parses begin/body/end frames and releases the backend", async () => {
  const failures: unknown[] = [];
  const backends: ReturnType<typeof backend>[] = [];
  const router = new DiffStreamRouter({
    modern: () => {
      const value = backend();
      backends.push(value);
      return value.handle;
    },
    legacy: () => {
      throw new Error("legacy route must not be selected");
    },
    failed: (error) => failures.push(error),
  });
  router.connected(true);
  const states: DiffState[] = [];
  const subscription = router.observe(compare);
  subscription.subscribe({ snapshot: (state) => states.push(state), update: () => {} });
  const begin: DiffBegin = {
    opcode: DiffOpcode.Begin,
    slot: 9,
    revision: 1,
    baseRevision: 0,
    baseSha: "base",
    headSha: "head",
    mergeBaseSha: "merge",
    entries: [
      {
        path: "a.ts",
        oldPath: null,
        change: "modified",
        content: "text",
        additions: 1,
        deletions: 0,
        body: true,
      },
    ],
  };
  backends[0]?.snapshot({
    requestId: "diff-1",
    subscriptionId: "backend-sub",
    slot: 9,
    error: null,
  });
  router.receive(encodeDiffFrame(begin));
  router.receive(
    encodeDiffFrame({
      opcode: DiffOpcode.Bodies,
      slot: 9,
      revision: 1,
      files: [{ path: "a.ts", hunks: [] }],
    }),
  );
  router.receive(
    encodeDiffFrame({
      opcode: DiffOpcode.End,
      slot: 9,
      revision: 1,
      diffTooLarge: false,
      omitted: [],
      error: null,
    }),
  );
  expect(states.at(-1)).toMatchObject({
    phase: "ready",
    revision: 1,
    resolved: { baseSha: "base", headSha: "head" },
    files: [{ path: "a.ts", hunks: [] }],
  });
  expect(failures).toEqual([]);
  await subscription.release();
  expect(backends[0]?.released).toBe(1);
});

test("malformed diff frames become an error state and release the active backend", async () => {
  const backends: ReturnType<typeof backend>[] = [];
  const router = new DiffStreamRouter({
    modern: () => {
      const value = backend();
      backends.push(value);
      return value.handle;
    },
    legacy: () => {
      throw new Error("legacy route must not be selected");
    },
    failed: () => {},
  });
  router.connected(true);
  const states: DiffState[] = [];
  const subscription = router.observe(compare);
  subscription.subscribe({ snapshot: (state) => states.push(state), update: () => {} });
  backends[0]?.snapshot({
    requestId: "diff-2",
    subscriptionId: "backend-sub",
    slot: 10,
    error: null,
  });
  router.receive(new Uint8Array([DiffOpcode.Begin, 10, 255]));
  expect(states.at(-1)).toMatchObject({ phase: "error", error: { code: "UNKNOWN" } });
  expect(backends[0]?.released).toBe(1);
  await subscription.release();
});

test("legacy mode rejects comparisons it cannot map without opening a backend", async () => {
  let legacyCalls = 0;
  const router = new DiffStreamRouter({
    modern: () => {
      throw new Error("modern route must not be selected");
    },
    legacy: () => {
      legacyCalls += 1;
      throw new Error("legacy backend must not open");
    },
    failed: () => {},
  });
  router.connected(false);
  const subscription = router.observe({ ...compare, highlight: false });
  const state = await subscription.ready;
  expect(state).toMatchObject({ phase: "error", error: { code: "INVALID_COMPARE" } });
  expect(legacyCalls).toBe(0);
  await subscription.release();
});
