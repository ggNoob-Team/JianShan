/** @vitest-environment jsdom */

import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { providerSnapshotIcons } from "@/data/provider-icons";
import { providersSnapshotQueryKey } from "@/data/providers-snapshot";
import { useSessionStore } from "@/stores/session-store";
import type { ProvidersSnapshotClient } from "./use-providers-snapshot";

const SERVER_ID = "snapshot-lane-host";
const WORKSPACE_CWD = "/offline/repo";

type SnapshotResult = Awaited<ReturnType<DaemonClient["getProvidersSnapshot"]>>;
type SnapshotOptions = Parameters<DaemonClient["getProvidersSnapshot"]>[0];
type RefreshResult = Awaited<ReturnType<DaemonClient["refreshProvidersSnapshot"]>>;
type RefreshOptions = Parameters<DaemonClient["refreshProvidersSnapshot"]>[0];
type OfflineResponse = SnapshotResult | Error | Promise<SnapshotResult>;

interface OfflineSnapshotClient extends ProvidersSnapshotClient {
  getCalls: SnapshotOptions[];
  refreshCalls: RefreshOptions[];
}

const runtime = vi.hoisted(() => ({
  clients: new Map<string, ProvidersSnapshotClient>(),
  connected: false,
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: (serverId: string) => runtime.clients.get(serverId) ?? null,
  useHostRuntimeIsConnected: () => runtime.connected,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { useProvidersSnapshot } from "./use-providers-snapshot";

function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 60_000 },
      mutations: { retry: false },
    },
  });
}

function wrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client: queryClient }, children);
  };
}

function providerIds(entries: readonly ProviderSnapshotEntry[] | undefined): string[] {
  return entries?.map((entry) => entry.provider) ?? [];
}

function snapshot(provider: string, generatedAt = "2026-12-28T00:00:00.000Z"): SnapshotResult {
  const entry: ProviderSnapshotEntry = {
    provider,
    status: "ready",
    enabled: true,
    label: provider,
  };
  return {
    entries: [entry],
    generatedAt,
    requestId: `${provider}-${generatedAt}`,
  };
}

function createSequenceClient(responses: readonly OfflineResponse[]): OfflineSnapshotClient {
  const remaining = [...responses];
  const getCalls: SnapshotOptions[] = [];
  const refreshCalls: RefreshOptions[] = [];
  return {
    getCalls,
    refreshCalls,
    async getProvidersSnapshot(options) {
      getCalls.push(options ?? {});
      const response = remaining.shift();
      if (!response) {
        throw new Error("No offline provider snapshot response configured");
      }
      if (response instanceof Error) {
        throw response;
      }
      return response;
    },
    async refreshProvidersSnapshot(options): Promise<RefreshResult> {
      refreshCalls.push(options ?? {});
      return { acknowledged: true, requestId: "refresh-lane" };
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function resetHostSession(): void {
  useSessionStore.setState({ sessions: {}, agentLastActivity: new Map() });
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, null);
  store.updateSessionServerInfo(SERVER_ID, {
    serverId: SERVER_ID,
    hostname: "offline-snapshot-host",
    version: "laneAC70g",
    features: { providersSnapshot: true },
  });
}

beforeEach(() => {
  runtime.connected = false;
  runtime.clients.clear();
  providerSnapshotIcons.setState(new Map(), true);
  resetHostSession();
});

afterEach(() => {
  cleanup();
  runtime.connected = false;
  runtime.clients.clear();
  providerSnapshotIcons.setState(new Map(), true);
  useSessionStore.setState({ sessions: {}, agentLastActivity: new Map() });
});

describe("useProvidersSnapshot offline recovery and lifecycle", () => {
  it("recovers when a disconnected host comes online and applies its workspace snapshot", async () => {
    const client = createSequenceClient([snapshot("codex")]);
    runtime.clients.set(SERVER_ID, client);
    const queryClient = createQueryClient();
    const { result, rerender, unmount } = renderHook(
      () => useProvidersSnapshot(SERVER_ID, { cwd: WORKSPACE_CWD }),
      { wrapper: wrapper(queryClient) },
    );

    expect(result.current.supportsSnapshot).toBe(true);
    expect(result.current.entries).toBeUndefined();
    expect(client.getCalls).toEqual([]);

    runtime.connected = true;
    rerender();

    await waitFor(() => expect(client.getCalls).toEqual([{ cwd: WORKSPACE_CWD }]));
    await waitFor(() => expect(providerIds(result.current.entries)).toEqual(["codex"]));
    expect(result.current.error).toBeNull();
    expect(result.current.isLoading).toBe(false);

    unmount();
  });

  it("refetches after a transient daemon failure and clears the error on recovery", async () => {
    runtime.connected = true;
    const client = createSequenceClient([
      new Error("snapshot temporarily unavailable"),
      snapshot("pi"),
    ]);
    runtime.clients.set(SERVER_ID, client);
    const queryClient = createQueryClient();
    const { result, unmount } = renderHook(() => useProvidersSnapshot(SERVER_ID), {
      wrapper: wrapper(queryClient),
    });

    await waitFor(() => expect(result.current.error).toBe("snapshot temporarily unavailable"));
    expect(client.getCalls).toEqual([{}]);
    expect(result.current.entries).toBeUndefined();

    act(() => {
      result.current.refetchIfStale("claude");
    });

    await waitFor(() => expect(client.getCalls).toEqual([{}, {}]));
    await waitFor(() => expect(providerIds(result.current.entries)).toEqual(["pi"]));
    expect(result.current.error).toBeNull();
    expect(result.current.isFetching).toBe(false);

    unmount();
  });

  it("discards a stale response after the workspace scope changes", async () => {
    runtime.connected = true;
    const oldRequest = deferred<SnapshotResult>();
    const getCalls: SnapshotOptions[] = [];
    const client: OfflineSnapshotClient = {
      getCalls,
      refreshCalls: [],
      async getProvidersSnapshot(options) {
        getCalls.push(options ?? {});
        if (options?.cwd === "/old/repo") {
          return oldRequest.promise;
        }
        return snapshot("fresh", "2026-12-28T00:01:00.000Z");
      },
      async refreshProvidersSnapshot() {
        return { acknowledged: true, requestId: "refresh-lane" };
      },
    };
    runtime.clients.set(SERVER_ID, client);
    const queryClient = createQueryClient();
    const { result, rerender, unmount } = renderHook(
      ({ cwd }: { cwd: string }) => useProvidersSnapshot(SERVER_ID, { cwd }),
      {
        initialProps: { cwd: "/old/repo" },
        wrapper: wrapper(queryClient),
      },
    );

    await waitFor(() => expect(getCalls).toEqual([{ cwd: "/old/repo" }]));

    rerender({ cwd: "/new/repo" });

    await waitFor(() => expect(getCalls).toEqual([{ cwd: "/old/repo" }, { cwd: "/new/repo" }]));
    await waitFor(() => expect(providerIds(result.current.entries)).toEqual(["fresh"]));

    await act(async () => {
      oldRequest.resolve(snapshot("stale", "2026-12-28T00:02:00.000Z"));
      await oldRequest.promise;
    });

    expect(providerIds(result.current.entries)).toEqual(["fresh"]);
    expect(
      queryClient.getQueryData(providersSnapshotQueryKey(SERVER_ID, "/old/repo")),
    ).toBeUndefined();

    unmount();
  });

  it("releases the query observer and ignores a late response after unmount", async () => {
    runtime.connected = true;
    const request = deferred<SnapshotResult>();
    const client: OfflineSnapshotClient = {
      getCalls: [],
      refreshCalls: [],
      async getProvidersSnapshot(options) {
        client.getCalls.push(options ?? {});
        return request.promise;
      },
      async refreshProvidersSnapshot() {
        return { acknowledged: true, requestId: "refresh-lane" };
      },
    };
    runtime.clients.set(SERVER_ID, client);
    const queryClient = createQueryClient();
    const queryKey = providersSnapshotQueryKey(SERVER_ID, "/cleanup/repo");
    const { unmount } = renderHook(
      () => useProvidersSnapshot(SERVER_ID, { cwd: "/cleanup/repo" }),
      { wrapper: wrapper(queryClient) },
    );

    await waitFor(() => expect(client.getCalls).toEqual([{ cwd: "/cleanup/repo" }]));
    const query = queryClient.getQueryCache().find({ queryKey, exact: true });
    expect(query?.getObserversCount()).toBe(1);

    unmount();

    expect(query?.getObserversCount()).toBe(0);
    await act(async () => {
      request.resolve(snapshot("late"));
      await request.promise;
    });
    expect(queryClient.getQueryData(queryKey)).toBeUndefined();
  });
});
