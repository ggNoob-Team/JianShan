/** @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import React, { type ReactNode, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UserComposerAttachment } from "@/attachments/types";
import type { ForgeSearchClient } from "@/git/use-forge-search-query";
import type { ForgeSearchItem, ForgeSearchResponse } from "@getpaseo/protocol/messages";
import { useComposerForgeAutoAttach } from "./forge-auto-attach";

type ForgePayload = ForgeSearchResponse["payload"];

const pullRequest: ForgeSearchItem = {
  kind: "change_request",
  number: 44,
  title: "Composer attachment",
  url: "https://github.com/acme/paseo/pull/44",
  state: "open",
  body: null,
  labels: [],
  baseRefName: "main",
  headRefName: "feature",
};

function payload(items: ForgeSearchItem[]): ForgePayload {
  return { items, authState: "authenticated", error: null, requestId: "local" };
}

function deferred<T>() {
  let resolvePromise: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

function useHarness(searchForge: ForgeSearchClient["searchForge"]) {
  const [text, setText] = useState("");
  const [cwd, setCwd] = useState("/repo");
  const [connected, setConnected] = useState(true);
  const [client, setClient] = useState<ForgeSearchClient | null>({ searchForge });
  const [attachments, setAttachments] = useState<UserComposerAttachment[]>([]);
  const autoAttach = useComposerForgeAutoAttach({
    text,
    remoteUrl: "git@github.com:acme/paseo.git",
    attachments,
    client,
    isConnected: connected,
    enabled: true,
    serverId: "server-1",
    cwd,
    setAttachments,
  });
  return {
    setText,
    setCwd,
    setConnected,
    setClient,
    attachments,
    isResolving: autoAttach.isResolving,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("forge attachment recovery flows", () => {
  it("clears the resolving state when search succeeds without a matching forge item", async () => {
    vi.useFakeTimers();
    const searchForge = vi.fn(async () => payload([]));
    const { result } = renderHook(() => useHarness(searchForge), { wrapper: wrapper() });

    act(() => result.current.setText("Review https://github.com/acme/paseo/pull/44"));
    expect(result.current.isResolving).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
      await Promise.resolve();
    });

    expect(result.current.attachments).toEqual([]);
    expect(result.current.isResolving).toBe(false);
    expect(searchForge).toHaveBeenCalledExactlyOnceWith({ cwd: "/repo", query: "44", limit: 20 });
  });

  it("releases a pending lookup when the workspace target changes before it resolves", async () => {
    vi.useFakeTimers();
    const pendingSearch = deferred<ForgePayload>();
    const searchForge = vi.fn(() => pendingSearch.promise);
    const { result } = renderHook(() => useHarness(searchForge), { wrapper: wrapper() });

    act(() => result.current.setText("Review https://github.com/acme/paseo/pull/44"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
      await Promise.resolve();
    });
    expect(result.current.isResolving).toBe(true);

    act(() => result.current.setCwd("/other-workspace"));
    expect(result.current.isResolving).toBe(false);
    pendingSearch.resolve(payload([pullRequest]));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.attachments).toEqual([]);
  });

  it("does not start a lookup after the host disconnects during the debounce window", async () => {
    vi.useFakeTimers();
    const searchForge = vi.fn(async () => payload([pullRequest]));
    const { result } = renderHook(() => useHarness(searchForge), { wrapper: wrapper() });

    act(() => {
      result.current.setText("Review https://github.com/acme/paseo/pull/44");
      result.current.setConnected(false);
      result.current.setClient(null);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
      await Promise.resolve();
    });

    expect(searchForge).not.toHaveBeenCalled();
    expect(result.current.attachments).toEqual([]);
    expect(result.current.isResolving).toBe(false);
  });
});
