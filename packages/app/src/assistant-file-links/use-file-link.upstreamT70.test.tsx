/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import React, { useCallback, useMemo, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToastApi } from "@/components/toast-host";
import { AssistantFileLinkResolverProvider } from "./provider";
import type { DirectorySuggestionResult } from "./resolver";
import { useAssistantFileLinkActions, useFileLink } from "./use-file-link";

const { openExternalUrl } = vi.hoisted(() => ({ openExternalUrl: vi.fn(async () => undefined) }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl }));

function suggestions(entries: DirectorySuggestionResult["entries"]): DirectorySuggestionResult {
  return { entries, error: null };
}

function toast(): ToastApi {
  return { show: vi.fn(), copied: vi.fn(), error: vi.fn() };
}

function wrapper(input: {
  getDirectorySuggestions: (query: {
    query: string;
    cwd: string;
    includeFiles: true;
    includeDirectories: false;
    matchMode: "suffix";
    limit: number;
  }) => Promise<DirectorySuggestionResult>;
  opened: Array<{ path: string; disposition: string }>;
}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    const client = useMemo(() => ({ getDirectorySuggestions: input.getDirectorySuggestions }), []);
    const openWorkspaceFile = useCallback((target: { path: string }, disposition: string) => {
      input.opened.push({ path: target.path, disposition });
    }, []);
    const toastValue = useMemo(() => toast(), []);
    return (
      <QueryClientProvider client={queryClient}>
        <AssistantFileLinkResolverProvider
          client={client}
          serverId="server-1"
          workspaceRoot="/repo"
          onOpenWorkspaceFile={openWorkspaceFile}
          toast={toastValue}
        >
          {children}
        </AssistantFileLinkResolverProvider>
      </QueryClientProvider>
    );
  };
}

afterEach(() => {
  cleanup();
  openExternalUrl.mockClear();
});

describe("useFileLink upstream contract", () => {
  it("opens a resolved absolute file without lookup and exposes its tooltip target", async () => {
    const opened: Array<{ path: string; disposition: string }> = [];
    const getDirectorySuggestions = vi.fn(async () => suggestions([]));
    const { result } = renderHook(
      () => useFileLink({ href: "/repo/src/index.ts:4", text: "/repo/src/index.ts:4" }),
      { wrapper: wrapper({ getDirectorySuggestions, opened }) },
    );
    expect(result.current.target).toEqual({
      raw: "/repo/src/index.ts:4",
      path: "/repo/src/index.ts",
      lineStart: 4,
      lineEnd: undefined,
    });
    expect(result.current.tooltipPath).toBe("src/index.ts:4");
    act(() => result.current.onPress());
    await waitFor(() =>
      expect(opened).toEqual([{ path: "/repo/src/index.ts", disposition: "preferred" }]),
    );
    expect(getDirectorySuggestions).not.toHaveBeenCalled();
  });

  it("routes external links to the external opener and keeps file actions disabled", () => {
    const opened: Array<{ path: string; disposition: string }> = [];
    const { result } = renderHook(() => useAssistantFileLinkActions(), {
      wrapper: wrapper({ getDirectorySuggestions: async () => suggestions([]), opened }),
    });
    const source = { href: "https://example.test/docs", text: "docs" };
    expect(result.current.canOpen(source)).toBe(true);
    expect(result.current.canResolveFile(source)).toBe(false);
    expect(result.current.inspect(source)).toEqual({
      kind: "url",
      url: "https://example.test/docs",
    });
    act(() => result.current.open(source, "main"));
    expect(openExternalUrl).toHaveBeenCalledWith("https://example.test/docs");
    expect(opened).toEqual([]);
  });

  it("recovers after a failed lookup and opens the later successful result", async () => {
    const opened: Array<{ path: string; disposition: string }> = [];
    const getDirectorySuggestions = vi
      .fn()
      .mockResolvedValueOnce({ entries: [], error: "offline" })
      .mockResolvedValueOnce(suggestions([{ path: "docs/readme.md", kind: "file" }]));
    const { result } = renderHook(
      () => useFileLink({ href: "readme.md", text: "readme.md", markup: "linkify" }),
      { wrapper: wrapper({ getDirectorySuggestions, opened }) },
    );
    act(() => result.current.onPress());
    await waitFor(() => expect(getDirectorySuggestions).toHaveBeenCalledOnce());
    act(() => result.current.onPress());
    await waitFor(() =>
      expect(opened).toEqual([{ path: "/repo/docs/readme.md", disposition: "preferred" }]),
    );
    expect(getDirectorySuggestions).toHaveBeenCalledTimes(2);
  });
});
