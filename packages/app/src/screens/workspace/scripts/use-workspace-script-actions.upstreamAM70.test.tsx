/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import {
  useWorkspaceScriptActions,
  type UseWorkspaceScriptActionsInput,
  type WorkspaceScriptActions,
} from "./use-workspace-script-actions";

type ScriptClient = NonNullable<UseWorkspaceScriptActionsInput["client"]>;
type StartResult = Awaited<ReturnType<ScriptClient["startWorkspaceScript"]>>;
type KillResult = Awaited<ReturnType<ScriptClient["killTerminal"]>>;
type TunnelProviderResult = Awaited<ReturnType<ScriptClient["listTunnelProviders"]>>;
type OpenTunnelResult = Awaited<ReturnType<ScriptClient["openWorkspaceScriptTunnel"]>>;
type CloseTunnelResult = Awaited<ReturnType<ScriptClient["closeWorkspaceScriptTunnel"]>>;
type WorkspaceScript = WorkspaceDescriptor["scripts"][number];

const harness = vi.hoisted(() => {
  const sessionState = {
    sessions: {} as Record<
      string,
      { serverInfo?: { features?: { workspaceScriptTunnels?: boolean } } }
    >,
  };
  const toast = {
    show: vi.fn(),
    copied: vi.fn(),
  };
  return { sessionState, toast };
});

vi.mock("@/stores/session-store", () => ({
  useSessionStore: <T,>(selector: (state: typeof harness.sessionState) => T): T =>
    selector(harness.sessionState),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeSnapshot: () => ({ activeConnection: null }),
}));

vi.mock("@/contexts/toast-api-context", () => ({
  useToast: () => harness.toast,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/utils/clipboard", () => ({
  copyToClipboard: vi.fn(async () => undefined),
}));

vi.mock("@/utils/workspace-script-links", () => ({
  resolveWorkspaceScriptLink: () => null,
}));

vi.mock("@/data/query", () => ({
  useFetchQuery: () => ({
    data: undefined,
    error: null,
    isError: false,
    isFetching: false,
    isPending: false,
    isStale: false,
    refetch: vi.fn(async () => undefined),
  }),
}));

function script(
  scriptName: string,
  lifecycle: WorkspaceScript["lifecycle"],
  terminalId: string | null = null,
): WorkspaceScript {
  return {
    scriptName,
    type: "script",
    hostname: `${scriptName}.paseo.localhost`,
    port: null,
    localProxyUrl: null,
    publicProxyUrl: null,
    proxyUrl: null,
    tunnel: null,
    lifecycle,
    health: null,
    exitCode: null,
    terminalId,
  };
}

function startResult(workspaceId: string, scriptName: string, terminalId: string): StartResult {
  return {
    requestId: `start-${scriptName}`,
    workspaceId,
    scriptName,
    terminalId,
    error: null,
  };
}

function killResult(terminalId: string): KillResult {
  return { requestId: `kill-${terminalId}`, terminalId, success: true };
}

function tunnelProvidersResult(): TunnelProviderResult {
  return { requestId: "providers", providers: [] };
}

function openTunnelResult(workspaceId: string): OpenTunnelResult {
  return { requestId: "open", workspaceId, error: null };
}

function closeTunnelResult(workspaceId: string): CloseTunnelResult {
  return { requestId: "close", workspaceId, error: null };
}

function createClient() {
  const startWorkspaceScript = vi.fn<ScriptClient["startWorkspaceScript"]>();
  startWorkspaceScript.mockImplementation(async (workspaceId, scriptName) =>
    startResult(workspaceId, scriptName, `terminal-${scriptName}`),
  );
  const killTerminal = vi.fn<ScriptClient["killTerminal"]>();
  killTerminal.mockImplementation(async (terminalId) => killResult(terminalId));
  const listTunnelProviders = vi.fn<ScriptClient["listTunnelProviders"]>();
  listTunnelProviders.mockImplementation(async () => tunnelProvidersResult());
  const openWorkspaceScriptTunnel = vi.fn<ScriptClient["openWorkspaceScriptTunnel"]>();
  openWorkspaceScriptTunnel.mockImplementation(async ({ workspaceId }) =>
    openTunnelResult(workspaceId),
  );
  const closeWorkspaceScriptTunnel = vi.fn<ScriptClient["closeWorkspaceScriptTunnel"]>();
  closeWorkspaceScriptTunnel.mockImplementation(async ({ workspaceId }) =>
    closeTunnelResult(workspaceId),
  );
  return {
    startWorkspaceScript,
    killTerminal,
    listTunnelProviders,
    openWorkspaceScriptTunnel,
    closeWorkspaceScriptTunnel,
  };
}

interface ActionProbeProps {
  client: ScriptClient | null;
  serverId: string;
  workspaceId: string;
  scripts: WorkspaceScript[];
  onScriptTerminalStarted?: (terminalId: string) => void;
}

function renderActionProbe(props: ActionProbeProps): {
  actions: () => WorkspaceScriptActions;
  rerender: (next: ActionProbeProps) => void;
} {
  let current: WorkspaceScriptActions | null = null;
  function ActionProbe(nextProps: ActionProbeProps) {
    current = useWorkspaceScriptActions(nextProps);
    return null;
  }
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <ActionProbe {...props} />
    </QueryClientProvider>,
  );
  return {
    actions: () => {
      if (!current) throw new Error("workspace script actions are not mounted");
      return current;
    },
    rerender: (next) =>
      rendered.rerender(
        <QueryClientProvider client={queryClient}>
          <ActionProbe {...next} />
        </QueryClientProvider>,
      ),
  };
}

function settle(): Promise<void> {
  return act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

afterEach(() => {
  cleanup();
  harness.sessionState.sessions = {};
  harness.toast.show.mockReset();
  harness.toast.copied.mockReset();
  vi.restoreAllMocks();
});

describe("useWorkspaceScriptActions offline lifecycle", () => {
  it("starts a script through the scoped workspace and reports its terminal", async () => {
    const client = createClient();
    const terminalStarted = vi.fn();
    const probe = renderActionProbe({
      client,
      serverId: "host-a",
      workspaceId: "workspace-a",
      scripts: [script("dev", "stopped")],
      onScriptTerminalStarted: terminalStarted,
    });

    await settle();
    await act(async () => {
      probe.actions().start("dev");
      await Promise.resolve();
    });

    expect(client.startWorkspaceScript).toHaveBeenCalledWith("workspace-a", "dev");
    await waitFor(() => expect(terminalStarted).toHaveBeenCalledWith("terminal-dev"));
    await waitFor(() => expect(probe.actions().isStartPending).toBe(false));
  });

  it("retries a failed start and clears the actionable error after success", async () => {
    const client = createClient();
    client.startWorkspaceScript
      .mockRejectedValueOnce(new Error("daemon disconnected"))
      .mockResolvedValueOnce(startResult("workspace-a", "dev", "terminal-retry"));
    const probe = renderActionProbe({
      client,
      serverId: "host-a",
      workspaceId: "workspace-a",
      scripts: [script("dev", "stopped")],
    });

    await settle();
    await act(async () => {
      probe.actions().start("dev");
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(harness.toast.show).toHaveBeenCalledWith("daemon disconnected", { variant: "error" }),
    );

    await act(async () => {
      probe.actions().start("dev");
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(client.startWorkspaceScript).toHaveBeenCalledTimes(2);
    expect(client.startWorkspaceScript).toHaveBeenLastCalledWith("workspace-a", "dev");
    expect(probe.actions().isStartPending).toBe(false);
  });

  it("restarts only after the daemon reports the script stopped", async () => {
    const client = createClient();
    const kill = deferred<KillResult>();
    const start = deferred<StartResult>();
    client.killTerminal.mockReturnValueOnce(kill.promise);
    client.startWorkspaceScript.mockReturnValueOnce(start.promise);
    const running = [script("dev", "running", "terminal-dev")];
    const probe = renderActionProbe({
      client,
      serverId: "host-a",
      workspaceId: "workspace-a",
      scripts: running,
    });

    await settle();
    await act(async () => {
      probe.actions().restart("dev");
      await Promise.resolve();
    });
    expect(client.killTerminal).toHaveBeenCalledWith("terminal-dev");
    expect(client.startWorkspaceScript).not.toHaveBeenCalled();

    await act(async () => {
      kill.resolve(killResult("terminal-dev"));
      await kill.promise;
    });
    probe.rerender({
      client,
      serverId: "host-a",
      workspaceId: "workspace-a",
      scripts: [script("dev", "stopped")],
    });
    await settle();

    expect(client.startWorkspaceScript).toHaveBeenCalledWith("workspace-a", "dev");
    start.resolve(startResult("workspace-a", "dev", "terminal-restarted"));
    await waitFor(() => expect(probe.actions().isStartPending).toBe(false));
  });

  it("keeps concurrent start and stop operations scoped to their own scripts", async () => {
    const client = createClient();
    const start = deferred<StartResult>();
    const kill = deferred<KillResult>();
    client.startWorkspaceScript.mockReturnValueOnce(start.promise);
    client.killTerminal.mockReturnValueOnce(kill.promise);
    const probe = renderActionProbe({
      client,
      serverId: "host-a",
      workspaceId: "workspace-a",
      scripts: [script("dev", "stopped"), script("worker", "running", "terminal-worker")],
    });

    await settle();
    await act(async () => {
      probe.actions().start("dev");
      probe.actions().stop("worker");
      await Promise.resolve();
    });
    expect(client.startWorkspaceScript).toHaveBeenCalledWith("workspace-a", "dev");
    expect(client.killTerminal).toHaveBeenCalledWith("terminal-worker");
    await waitFor(() => {
      expect(probe.actions().isStartPending).toBe(true);
      expect(probe.actions().isStopPending).toBe(true);
    });

    await act(async () => {
      start.resolve(startResult("workspace-a", "dev", "terminal-dev"));
      kill.resolve(killResult("terminal-worker"));
      await Promise.all([start.promise, kill.promise]);
    });
    await waitFor(() => {
      expect(probe.actions().isStartPending).toBe(false);
      expect(probe.actions().isStopPending).toBe(false);
    });
  });

  it("isolates workspace scope and reports a disconnected client as an actionable failure", async () => {
    const client = createClient();
    const first = renderActionProbe({
      client,
      serverId: "host-east",
      workspaceId: "workspace-east",
      scripts: [script("dev", "stopped")],
    });
    const second = renderActionProbe({
      client,
      serverId: "host-west",
      workspaceId: "workspace-west",
      scripts: [script("dev", "stopped")],
    });

    await settle();
    await act(async () => {
      first.actions().start("dev");
      second.actions().start("dev");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(client.startWorkspaceScript).toHaveBeenNthCalledWith(1, "workspace-east", "dev");
    expect(client.startWorkspaceScript).toHaveBeenNthCalledWith(2, "workspace-west", "dev");

    const disconnected = renderActionProbe({
      client: null,
      serverId: "host-offline",
      workspaceId: "workspace-offline",
      scripts: [script("dev", "stopped")],
    });
    await settle();
    await act(async () => {
      disconnected.actions().start("dev");
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(harness.toast.show).toHaveBeenCalledWith("common.errors.daemonClientUnavailable", {
        variant: "error",
      }),
    );
  });
});

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: Error) => void;
} {
  let resolvePromise!: (value: T) => void;
  let rejectPromise!: (reason: Error) => void;
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}
