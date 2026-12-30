import { describe, expect, test, vi } from "vitest";
vi.hoisted(() => {
  Object.assign(globalThis, { __DEV__: false });
});
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getHosts: () => [],
    getClient: () => null,
    getSnapshot: () => null,
  }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: { getState: () => ({ sessions: {} }) },
}));
vi.mock("@/hooks/use-agent-history", () => ({ fetchAgentHistoryPage: vi.fn() }));

import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { groupArchivedWorkspaces } from "./history";
import {
  inArrivalOrder,
  listOlder,
  listRecent,
  searchListingHost,
  type ArchiveListingHost,
} from "./host-search";
import type { AggregatedAgent } from "@/hooks/use-aggregated-agents";
import type { ArchivedWorkspace } from "./hosts";

function payload(workspaceId: string, name: string, archivedAt: string) {
  return {
    workspaceId,
    projectId: "project",
    projectName: "Project",
    name,
    branch: "main",
    archivedAt,
    agents: [{ id: `${workspaceId}-agent`, title: name, provider: "codex" }],
  };
}

interface ListingHostFixture {
  host: ArchiveListingHost;
  listArchivedWorkspaces: ReturnType<typeof vi.fn>;
}

function listingHost(
  serverId: string,
  replies: Array<{ workspaces: ReturnType<typeof payload>[]; hasMore: boolean }>,
): ListingHostFixture {
  const listArchivedWorkspaces = vi.fn<DaemonClient["listArchivedWorkspaces"]>(async (request) => {
    const reply = replies.shift();
    if (!reply) throw new Error(`no reply for ${serverId}`);
    return { requestId: `${serverId}-${request.limit}`, ...reply };
  });
  return {
    host: { serverId, client: { listArchivedWorkspaces }, head: null },
    listArchivedWorkspaces,
  };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function historyAgent(input: {
  id: string;
  serverId: string;
  workspaceId: string;
  activeAt: string;
  archivedAt: string;
  cwd: string;
}): AggregatedAgent {
  return {
    id: input.id,
    serverId: input.serverId,
    serverLabel: input.serverId,
    title: input.id,
    status: "closed",
    turn: { phase: "open", turnId: null, startedAt: null, cancellationRequestId: null },
    lastActivityAt: new Date(input.activeAt),
    cwd: input.cwd,
    workspaceId: input.workspaceId,
    provider: "codex",
    requiresAttention: false,
    attentionReason: null,
    attentionTimestamp: null,
    archivedAt: new Date(input.archivedAt),
    createdAt: new Date(input.activeAt),
    labels: {},
    projectPlacement: null,
  };
}

describe("archived workspace host search upstream behavior", () => {
  test("maps recent and query listing responses to server-qualified workspaces", async () => {
    const recentFixture = listingHost("host-a", [
      { workspaces: [payload("ws-1", "Billing", "2026-12-30T10:00:00.000Z")], hasMore: false },
    ]);
    const recent = await listRecent(recentFixture.host, false, new AbortController().signal);
    expect(recent[0]).toMatchObject({ key: "host-a:ws-1", serverId: "host-a", name: "Billing" });

    const searchFixture = listingHost("host-b", [
      { workspaces: [payload("ws-2", "Deploy", "2026-12-30T09:00:00.000Z")], hasMore: false },
    ]);
    const searched = await searchListingHost(
      searchFixture.host,
      "Deploy",
      new AbortController().signal,
    );
    expect(searched[0]?.key).toBe("host-b:ws-2");
    expect(searchFixture.listArchivedWorkspaces.mock.calls[0]?.[0]).toMatchObject({
      query: "Deploy",
      includeBackground: true,
    });
  });

  test("pages older archives host by host and advances the cursor from the last row", async () => {
    const fixture = listingHost("host-a", [
      { workspaces: [payload("old-1", "Old one", "2026-12-01T00:00:00.000Z")], hasMore: true },
      { workspaces: [payload("old-2", "Old two", "2026-11-01T00:00:00.000Z")], hasMore: false },
    ]);
    const pages: string[][] = [];
    for await (const page of listOlder(
      [
        {
          host: fixture.host,
          before: { archivedAt: "2026-12-30T00:00:00.000Z", workspaceId: "head" },
        },
      ],
      true,
      new AbortController().signal,
    )) {
      pages.push(page.map((workspace) => workspace.key));
    }
    expect(pages).toEqual([["host-a:old-1"], ["host-a:old-2"]]);
    expect(fixture.listArchivedWorkspaces.mock.calls[1]?.[0].before).toEqual({
      archivedAt: "2026-12-01T00:00:00.000Z",
      workspaceId: "old-1",
    });
  });

  test("keeps fast replies first, throws later failures, and permits cancellation and retry", async () => {
    const archived: ArchivedWorkspace = {
      key: "host-fast:ws",
      serverId: "host-fast",
      workspaceId: "ws",
      name: "Fast",
      projectName: null,
      projectKey: null,
      branch: null,
      archivedAt: new Date("2026-12-30T00:00:00.000Z"),
      agents: [],
    };
    const slow = deferred<ArchivedWorkspace[]>();
    const fast = deferred<ArchivedWorkspace[]>();
    const iterator = inArrivalOrder(
      [() => slow.promise, () => fast.promise],
      new AbortController().signal,
    );
    const firstPage = iterator.next();
    fast.resolve([archived]);
    await expect(firstPage).resolves.toMatchObject({ value: [archived], done: false });
    slow.reject(new Error("host offline"));
    await expect(iterator.next()).rejects.toThrow("host offline");

    const retry = deferred<ArchivedWorkspace[]>();
    const retryIterator = inArrivalOrder([() => retry.promise], new AbortController().signal);
    retry.resolve([]);
    await expect(retryIterator.next()).resolves.toMatchObject({ value: [], done: false });

    const abortController = new AbortController();
    const canceled = deferred<ArchivedWorkspace[]>();
    const canceledIterator = inArrivalOrder([() => canceled.promise], abortController.signal);
    const canceledNext = canceledIterator.next();
    abortController.abort();
    canceled.reject(new Error("disconnect"));
    await expect(canceledNext).resolves.toEqual({ value: undefined, done: true });
  });

  test("folds history by host and workspace while excluding the active host copy", () => {
    const workspaces = groupArchivedWorkspaces({
      agents: [
        historyAgent({
          id: "a-old",
          serverId: "host-a",
          workspaceId: "same",
          activeAt: "2026-12-01T00:00:00.000Z",
          archivedAt: "2026-12-01T01:00:00.000Z",
          cwd: "/repo/a",
        }),
        historyAgent({
          id: "a-new",
          serverId: "host-a",
          workspaceId: "same",
          activeAt: "2026-12-02T00:00:00.000Z",
          archivedAt: "2026-12-02T01:00:00.000Z",
          cwd: "/repo/a",
        }),
        historyAgent({
          id: "b",
          serverId: "host-b",
          workspaceId: "same",
          activeAt: "2026-12-03T00:00:00.000Z",
          archivedAt: "2026-12-03T01:00:00.000Z",
          cwd: "/repo/b",
        }),
      ],
      activeIds: new Map([["host-b", new Set(["same"])]]),
    });
    expect(workspaces.map((workspace) => workspace.key)).toEqual(["host-a:same"]);
    expect(workspaces[0]?.agents.map((agent) => agent.id)).toEqual(["a-new", "a-old"]);
  });
});
