/** @vitest-environment jsdom */

import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";
import type { AgentSlashCommand } from "@/agent-commands";
import type { PluginClientSlashCommand } from "@/plugins/client-slash-commands";

interface DirectorySuggestionResponse {
  entries?: Array<{ path: string; kind: string }>;
  directories?: string[];
  error?: string | null;
}

interface DirectorySuggestionRequest {
  cwd: string;
  query: string;
  limit: number;
  includeFiles: boolean;
  includeDirectories: boolean;
}

interface TestDaemonClient {
  listCommands: (input: {
    agentId: string;
    draftConfig?: unknown;
  }) => Promise<{ commands: AgentSlashCommand[] }>;
  getDirectorySuggestions: (
    input: DirectorySuggestionRequest,
  ) => Promise<DirectorySuggestionResponse>;
}

const runtime = vi.hoisted(() => ({
  clients: new Map<string, TestDaemonClient>(),
  connected: true,
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: (serverId: string) => runtime.clients.get(serverId) ?? null,
  useHostRuntimeIsConnected: () => runtime.connected,
}));

import { useAgentAutocomplete } from "./use-agent-autocomplete";

const SERVER_ID = "server-autocomplete";
const AGENT_ID = "agent-autocomplete";
const WORKSPACE_CWD = "/repo";

function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    serverId: SERVER_ID,
    id: AGENT_ID,
    provider: "codex",
    status: "running",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date("2026-12-28T00:00:00.000Z"),
    updatedAt: new Date("2026-12-28T00:00:00.000Z"),
    lastUserMessageAt: null,
    lastActivityAt: new Date("2026-12-28T00:00:00.000Z"),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Autocomplete agent",
    cwd: WORKSPACE_CWD,
    model: null,
    parentAgentId: null,
    labels: {},
    archivedAt: null,
    ...overrides,
  };
}

function resetSession(cwd = WORKSPACE_CWD): void {
  useSessionStore.setState({ sessions: {}, agentLastActivity: new Map() });
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, null);
  store.setAgents(SERVER_ID, new Map([[AGENT_ID, makeAgent({ cwd })]]));
}

function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
}

function wrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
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

function commandResponse(commands: AgentSlashCommand[]) {
  return { commands };
}

function command(name: string, kind?: string): AgentSlashCommand {
  return { name, description: `${name} description`, argumentHint: "", ...(kind ? { kind } : {}) };
}

function pluginCommand(name: string): PluginClientSlashCommand {
  return {
    pluginId: "plugin-autocomplete",
    name,
    description: `${name} plugin command`,
    argumentHint: "",
    run: async () => {},
  };
}

function optionLabels(options: readonly { label: string }[]): string[] {
  return options.map((option) => option.label);
}

function baseInput(overrides: Partial<Parameters<typeof useAgentAutocomplete>[0]> = {}) {
  return {
    userInput: "",
    cursorIndex: 0,
    setUserInput: () => {},
    serverId: SERVER_ID,
    agentId: AGENT_ID,
    ...overrides,
  };
}

describe("useAgentAutocomplete", () => {
  beforeEach(() => {
    runtime.connected = true;
    runtime.clients.clear();
    resetSession();
  });

  afterEach(() => {
    vi.useRealTimers();
    runtime.clients.clear();
    useSessionStore.setState({ sessions: {}, agentLastActivity: new Map() });
  });

  it("moves from command loading to ranked options and replaces the active command", async () => {
    const pending = deferred<{ commands: AgentSlashCommand[] }>();
    const calls: Array<{ agentId: string; draftConfig?: unknown }> = [];
    const client: TestDaemonClient = {
      listCommands: (input) => {
        calls.push(input);
        return pending.promise;
      },
      getDirectorySuggestions: async () => ({ entries: [] }),
    };
    runtime.clients.set(SERVER_ID, client);

    let value = "/sta";
    const setUserInput = vi.fn((nextValue: string) => {
      value = nextValue;
    });
    const onAutocompleteApplied = vi.fn();
    const queryClient = createQueryClient();
    const { result, unmount } = renderHook(
      () =>
        useAgentAutocomplete(
          baseInput({
            userInput: value,
            cursorIndex: value.length,
            setUserInput,
            onAutocompleteApplied,
          }),
        ),
      { wrapper: wrapper(queryClient) },
    );

    await waitFor(() => expect(calls).toEqual([{ agentId: AGENT_ID, draftConfig: undefined }]));
    await waitFor(() => expect(result.current.status?.kind).toBe("loading"));
    expect(result.current.isVisible).toBe(true);
    expect(result.current.options).toEqual([]);

    pending.resolve(commandResponse([command("status"), command("start"), command("different")]));

    await waitFor(() =>
      expect(optionLabels(result.current.options)).toEqual(["/status", "/start"]),
    );
    expect(result.current.isVisible).toBe(true);
    expect(result.current.status).toBeNull();
    expect(result.current.selectedIndex).toBe(1);

    act(() => {
      result.current.onSelectOption(result.current.options[0]!);
    });

    expect(setUserInput).toHaveBeenCalledWith("/status ");
    expect(onAutocompleteApplied).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("limits inline autocomplete to provider skills and preserves surrounding text on replacement", async () => {
    const client: TestDaemonClient = {
      listCommands: async () =>
        commandResponse([command("skill-build", "skill"), command("skill-task", "task")]),
      getDirectorySuggestions: async () => ({ entries: [] }),
    };
    runtime.clients.set(SERVER_ID, client);

    let value = "Please /skill";
    const setUserInput = vi.fn((nextValue: string) => {
      value = nextValue;
    });
    const onAutocompleteApplied = vi.fn();
    const queryClient = createQueryClient();
    const { result, unmount } = renderHook(
      () =>
        useAgentAutocomplete(
          baseInput({
            userInput: value,
            cursorIndex: value.length,
            setUserInput,
            onAutocompleteApplied,
            pluginClientSlashCommands: [pluginCommand("skill-plugin")],
          }),
        ),
      { wrapper: wrapper(queryClient) },
    );

    await waitFor(() => expect(optionLabels(result.current.options)).toEqual(["/skill-build"]));
    expect(result.current.options[0]).toMatchObject({ type: "provider_command" });

    act(() => {
      result.current.onSelectOption(result.current.options[0]!);
    });

    expect(setUserInput).toHaveBeenCalledWith("Please /skill-build ");
    expect(onAutocompleteApplied).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("shows the empty command state after a successful query with no matches", async () => {
    const client: TestDaemonClient = {
      listCommands: async () => commandResponse([]),
      getDirectorySuggestions: async () => ({ entries: [] }),
    };
    runtime.clients.set(SERVER_ID, client);

    const queryClient = createQueryClient();
    const { result, unmount } = renderHook(
      () =>
        useAgentAutocomplete(
          baseInput({
            userInput: "/missing",
            cursorIndex: "/missing".length,
          }),
        ),
      { wrapper: wrapper(queryClient) },
    );

    await waitFor(() =>
      expect(result.current.status).toEqual({
        kind: "empty",
        message: "agentAutocomplete.noCommands",
      }),
    );
    expect(result.current.options).toEqual([]);
    expect(result.current.isVisible).toBe(true);
    unmount();
  });

  it("executes an immediate built-in command instead of inserting it", async () => {
    const client: TestDaemonClient = {
      listCommands: async () => commandResponse([]),
      getDirectorySuggestions: async () => ({ entries: [] }),
    };
    runtime.clients.set(SERVER_ID, client);

    const setUserInput = vi.fn();
    const onClientSlashCommand = vi.fn();
    const queryClient = createQueryClient();
    const { result, unmount } = renderHook(
      () =>
        useAgentAutocomplete(
          baseInput({
            userInput: "/ex",
            cursorIndex: 3,
            setUserInput,
            onClientSlashCommand,
            canExecuteClientSlashCommand: true,
          }),
        ),
      { wrapper: wrapper(queryClient) },
    );

    await waitFor(() => expect(optionLabels(result.current.options)).toEqual(["/exit"]));

    act(() => {
      result.current.onSelectOption(result.current.options[0]!);
    });

    expect(onClientSlashCommand).toHaveBeenCalledWith(
      expect.objectContaining({ name: "exit", execution: "immediate" }),
    );
    expect(setUserInput).not.toHaveBeenCalled();
    unmount();
  });

  it("shows file loading, replaces a mention, and exposes the daemon error after a retryable query state", async () => {
    const requests: string[] = [];
    const first = deferred<DirectorySuggestionResponse>();
    const second = deferred<DirectorySuggestionResponse>();
    const client: TestDaemonClient = {
      listCommands: async () => commandResponse([]),
      getDirectorySuggestions: ({ query }) => {
        requests.push(query);
        return requests.length === 1 ? first.promise : second.promise;
      },
    };
    runtime.clients.set(SERVER_ID, client);

    let value = "Open @src";
    const setUserInput = vi.fn((nextValue: string) => {
      value = nextValue;
    });
    const onAutocompleteApplied = vi.fn();
    const queryClient = createQueryClient();
    const { result, rerender, unmount } = renderHook(
      () =>
        useAgentAutocomplete(
          baseInput({
            userInput: value,
            cursorIndex: value.length,
            setUserInput,
            onAutocompleteApplied,
          }),
        ),
      { wrapper: wrapper(queryClient) },
    );

    await waitFor(() => expect(requests).toEqual(["src"]));
    expect(result.current.isVisible).toBe(true);
    expect(result.current.status?.kind).toBe("loading");
    expect(result.current.options).toEqual([]);

    first.resolve({
      entries: [
        { path: "src/index.ts", kind: "file" },
        { path: "src", kind: "directory" },
        { path: "ignored", kind: "socket" },
      ],
    });

    await waitFor(() =>
      expect(optionLabels(result.current.options)).toEqual(["src", "src/index.ts"]),
    );
    expect(result.current.status).toBeNull();

    act(() => {
      result.current.onSelectOption(result.current.options[0]!);
    });

    expect(setUserInput).toHaveBeenCalledWith('Open "src"');
    expect(onAutocompleteApplied).toHaveBeenCalledTimes(1);

    vi.useFakeTimers();
    value = "Open @error";
    act(() => rerender());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180);
    });
    expect(requests).toEqual(["src", "error"]);
    vi.useRealTimers();

    second.reject(new Error("workspace lookup failed"));
    await waitFor(() =>
      expect(result.current.status).toMatchObject({
        kind: "error",
        title: "agentAutocomplete.filesFailed",
        reason: "workspace lookup failed",
      }),
    );
    expect(result.current.isVisible).toBe(true);
    unmount();
  });

  it("ignores a stale file response after the active query changes", async () => {
    const requests: string[] = [];
    const pending = new Map<string, ReturnType<typeof deferred<DirectorySuggestionResponse>>>();
    const client: TestDaemonClient = {
      listCommands: async () => commandResponse([]),
      getDirectorySuggestions: ({ query }) => {
        requests.push(query);
        const request = deferred<DirectorySuggestionResponse>();
        pending.set(query, request);
        return request.promise;
      },
    };
    runtime.clients.set(SERVER_ID, client);

    let value = "@a";
    const setUserInput = vi.fn((nextValue: string) => {
      value = nextValue;
    });
    const queryClient = createQueryClient();
    const { result, rerender, unmount } = renderHook(
      () =>
        useAgentAutocomplete(
          baseInput({
            userInput: value,
            cursorIndex: value.length,
            setUserInput,
          }),
        ),
      { wrapper: wrapper(queryClient) },
    );

    await waitFor(() => expect(requests).toEqual(["a"]));
    vi.useFakeTimers();
    value = "@ab";
    act(() => rerender());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180);
    });
    expect(requests).toEqual(["a", "ab"]);
    vi.useRealTimers();

    pending.get("ab")!.resolve({
      entries: [{ path: "new-result.ts", kind: "file" }],
    });
    await waitFor(() => expect(optionLabels(result.current.options)).toEqual(["new-result.ts"]));

    pending.get("a")!.resolve({
      entries: [{ path: "old-result.ts", kind: "file" }],
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(optionLabels(result.current.options)).toEqual(["new-result.ts"]);
    expect(setUserInput).not.toHaveBeenCalled();
    unmount();
  });
});
