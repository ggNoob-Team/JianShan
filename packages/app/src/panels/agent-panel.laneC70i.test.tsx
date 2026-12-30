/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FetchAgentOptions, FetchAgentResult } from "@getpaseo/client/internal/daemon-client";
import type { HostRuntimeConnectionStatus } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { workspaceRef } from "@/workspace/ref";
import { AgentConversationPanel } from "./agent-panel";
import {
  createPaneFocusContextValue,
  PaneFocusProvider,
  PaneProvider,
  type PaneContextValue,
} from "./pane-context";

interface HostFixture {
  client: { fetchAgent: (options: FetchAgentOptions) => Promise<FetchAgentResult | null> } | null;
  status: HostRuntimeConnectionStatus;
  lastError: string | null;
}

const host = vi.hoisted<HostFixture>(() => ({ client: null, status: "offline", lastError: null }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => host.client,
  useHostRuntimeConnectionStatus: () => host.status,
  useHostRuntimeIsConnected: () => host.status === "online",
  useHostRuntimeLastError: () => host.lastError,
  useHostRuntimeHelloRejection: () => null,
  useHosts: () => [{ serverId: "server-1", label: "Dev Host" }],
}));
vi.mock("@/hooks/use-archive-agent", () => ({
  useArchiveAgent: () => ({ isArchivingAgent: () => false }),
}));

// Keep the native navigation tree out of jsdom. Pane identity, session state,
// loading indicators and the retry button come from the app itself.
vi.mock("@/mobile-panels/switch-cover", () => ({
  useSwitchDestination: () => null,
  useSwitchDestinationReport: vi.fn(),
}));
vi.mock("@/hosts/host-refusal-alert", () => ({ HostRefusalAlert: () => null }));
vi.mock("@/stores/navigation-active-workspace-store", () => ({ navigateToWorkspace: vi.fn() }));
vi.mock("@/workspace-tabs/open-supporting-view", () => ({ openWorkspaceChanges: vi.fn() }));
vi.mock("@/workspace/open-in-file-manager/outside-folder", () => ({
  useOpenOutsideWorkspaceFolder: () => vi.fn(),
}));
vi.mock("@/file-explorer/workspace-tree", () => ({ openWorkspaceExplorerDirectory: vi.fn() }));
vi.mock("@/workspace/archive-undo", () => ({ useWorkspaceArchiveUndoRestoringAgent: () => false }));
vi.mock("@/stores/workspace-layout-store", () => ({ useWorkspaceLayoutStore: vi.fn() }));
vi.mock("@/components/provider-icons", () => ({ useProviderIcon: () => () => null }));
vi.mock("@/agent-stream/view", () => ({ AgentStreamView: () => null }));
vi.mock("@/components/archived-agent-callout", () => ({ ArchivedAgentCallout: () => null }));
vi.mock("@/components/file-drop/file-drop-zone", () => ({ FileDropZone: () => null }));
vi.mock("@/components/rewind", () => ({ useIsRewinding: () => false }));
vi.mock("@/components/toast-host", () => ({ useToastHost: vi.fn() }));
vi.mock("@/composer", () => ({ Composer: () => null }));
vi.mock("@/composer/dock", () => ({ ComposerDock: () => null }));
vi.mock("@/composer/draft/workspace-tab", () => ({ WorkspaceDraftComposer: () => null }));
vi.mock("@/composer/draft/timeline", () => ({ useDraftTimeline: vi.fn() }));
vi.mock("@/composer/draft/input-draft", () => ({ useAgentInputDraft: vi.fn() }));
vi.mock("@/panels/agent-facts-line", () => ({ useAgentFactsLine: () => null }));
vi.mock("@/panels/agent-tracks", () => ({ AgentTracks: () => null }));
vi.mock("@/subagents/parent", () => ({ useParentAgentId: () => null }));
vi.mock("@/hooks/use-settings", () => ({ useSettings: vi.fn() }));

const workspace = workspaceRef("server-1", "workspace-1");
const focus = createPaneFocusContextValue({ isWorkspaceFocused: true, isPaneFocused: true });
const pane: PaneContextValue = {
  workspace,
  host: "main",
  tabId: "tab-1",
  target: { kind: "agent", agentId: "agent-1" },
  openTab: vi.fn(),
  openPreferredTarget: vi.fn(),
  closeCurrentTab: vi.fn(),
  retargetCurrentTab: vi.fn(),
  setCurrentTabState: vi.fn(),
  openFileInWorkspace: vi.fn(),
  openImportSheet: vi.fn(),
};

function conversation(value: PaneContextValue = pane) {
  return (
    <PaneProvider value={value}>
      <PaneFocusProvider value={focus}>
        <AgentConversationPanel />
      </PaneFocusProvider>
    </PaneProvider>
  );
}

beforeEach(() => {
  host.client = null;
  host.status = "offline";
  host.lastError = null;
  useSessionStore.getState().initializeSession(workspace.serverId, null);
  useSessionStore.getState().markCachedDirectoryRestored(workspace.serverId);
});
afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(workspace.serverId);
});

describe("agent conversation panel", () => {
  it("replaces offline details with connection and session preparation feedback", () => {
    host.lastError = "Connection interrupted";
    const { rerender } = render(conversation());
    expect(screen.getByText("Reconnecting to Dev Host...").textContent).toBe(
      "Reconnecting to Dev Host...",
    );
    expect(
      screen.getByText("We will show this agent again as soon as the host is reachable.")
        .textContent,
    ).toBe("We will show this agent again as soon as the host is reachable.");
    expect(screen.getByText("Connection interrupted").textContent).toBe(host.lastError);
    host.status = "connecting";
    rerender(conversation());
    expect(screen.queryByText("Connection interrupted")).toBeNull();
    expect(screen.getByText("Connecting to Dev Host...").textContent).toBe(
      "Connecting to Dev Host...",
    );
    expect(screen.getByText("We will show this agent once the host is online.").textContent).toBe(
      "We will show this agent once the host is online.",
    );
    host.status = "online";
    rerender(conversation());
    expect(screen.queryByText("Connecting to Dev Host...")).toBeNull();
    expect(screen.getByText("Preparing Dev Host session...").textContent).toBe(
      "Preparing Dev Host session...",
    );
    expect(screen.getByText("We will show this agent in a moment.").textContent).toBe(
      "We will show this agent in a moment.",
    );
  });

  it("shows a dropped lookup, waits for reconnect on retry and reports the next failure", async () => {
    const first = Promise.withResolvers<null>();
    const retry = Promise.withResolvers<null>();
    const fetchAgent = vi
      .fn<(options: FetchAgentOptions) => Promise<null>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(retry.promise);
    host.client = { fetchAgent };
    host.status = "online";
    const { rerender } = render(conversation());
    expect(fetchAgent.mock.calls).toEqual([[{ agentId: "agent-1" }]]);
    expect(
      screen.getByRole("progressbar", { name: "Loading agent" }).getAttribute("aria-label"),
    ).toBe("Loading agent");

    // A dropped transport retains the client but suppresses the connected effect's automatic fetch.
    host.status = "offline";
    rerender(conversation());
    await act(async () => {
      first.reject(new Error("agent lookup failed"));
    });
    expect(screen.getByTestId("agent-load-error").textContent).toBe(
      "Failed to load agentagent lookup failedRetry",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.queryByTestId("agent-load-error")).toBeNull();
    expect(screen.getByRole("progressbar").getAttribute("aria-label")).toBe("Loading agent");
    expect(fetchAgent).toHaveBeenCalledTimes(1);
    host.status = "online";
    rerender(conversation());
    expect(fetchAgent.mock.calls).toEqual([[{ agentId: "agent-1" }], [{ agentId: "agent-1" }]]);
    host.status = "offline";
    rerender(conversation());
    await act(async () => {
      retry.reject(new Error("retry connection lost"));
    });
    expect(screen.getByTestId("agent-load-error").textContent).toBe(
      "Failed to load agentretry connection lostRetry",
    );
    expect(screen.getByRole("button", { name: "Retry" }).hasAttribute("disabled")).toBe(false);
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("ignores the old lookup after retargeting and settles only the new agent as missing", async () => {
    const oldLookup = Promise.withResolvers<null>();
    const activeLookup = Promise.withResolvers<null>();
    const fetchAgent = vi
      .fn<(options: FetchAgentOptions) => Promise<null>>()
      .mockReturnValueOnce(oldLookup.promise)
      .mockReturnValueOnce(activeLookup.promise);
    host.client = { fetchAgent };
    host.status = "online";
    const { rerender } = render(conversation());
    const next: PaneContextValue = { ...pane, target: { kind: "agent", agentId: "agent-2" } };
    rerender(conversation(next));
    expect(fetchAgent.mock.calls).toEqual([[{ agentId: "agent-1" }], [{ agentId: "agent-2" }]]);
    await act(async () => {
      oldLookup.reject(new Error("Agent not found: agent-1"));
    });
    expect(screen.queryByTestId("agent-not-found")).toBeNull();
    expect(screen.getByRole("progressbar").getAttribute("aria-label")).toBe("Loading agent");
    await act(async () => {
      activeLookup.resolve(null);
    });
    expect(screen.getByTestId("agent-not-found").textContent).toBe("Agent not found");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(fetchAgent).toHaveBeenCalledTimes(2);
  });
});
