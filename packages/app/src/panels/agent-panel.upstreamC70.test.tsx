/** @vitest-environment jsdom */
import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  type ComponentProps,
  type ReactNode,
} from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient, FetchAgentResult } from "@getpaseo/client/internal/daemon-client";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import type { AgentStreamViewProps, AgentStreamViewHandle } from "@/agent-stream/view";
import type { AgentInputDraft } from "@/composer/draft/input-draft";
import type { ToastState } from "@/components/toast-host";
import type { ViewedTimelineOwner, ViewedTimelineStatus } from "@/timeline/viewed-timeline-sync";
import { CLIENT_SLASH_COMMANDS } from "@/client-slash-commands";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { useCreateFlowStore } from "@/stores/create-flow-store";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import { createUserMessage } from "@/types/stream";
import { workspaceRef } from "@/workspace/ref";
import { AgentConversationPanel, AgentPanelContent, type ConversationSurface } from "./agent-panel";
import {
  createPaneFocusContextValue,
  PaneFocusProvider,
  PaneProvider,
  type PaneContextValue,
} from "./pane-context";

const ports = vi.hoisted(() => ({
  client: {
    fetchAgent: vi.fn<DaemonClient["fetchAgent"]>(),
    clearAgentAttention: vi.fn<DaemonClient["clearAgentAttention"]>(),
  },
  configured: true,
  connected: true,
  archiving: false,
  rewinding: false,
  acceptFetchedAgent: vi.fn<(id: string, result: FetchAgentResult) => void>(),
  acceptAgentSnapshot: vi.fn<(id: string, agent: Agent) => void>(),
  error: vi.fn(),
  archive: vi.fn(async () => undefined),
  unarchive: vi.fn<() => Promise<void>>(),
  close: vi.fn(),
  unpin: vi.fn(),
  navigate: vi.fn(),
  openFolder: vi.fn(),
  outside: vi.fn(),
  scroll: vi.fn(),
  prepare: vi.fn(),
  retry: vi.fn(),
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ports,
  useHostRuntimeClient: () => (ports.configured ? ports.client : null),
  useHostRuntimeConnectionStatus: () => (ports.connected ? "online" : "connecting"),
  useHostRuntimeIsConnected: () => ports.connected,
  useHostRuntimeLastError: () => null,
  useHostRuntimeHelloRejection: () => null,
  useHosts: () => (ports.configured ? [{ serverId: "server-1", label: "Laptop" }] : []),
}));
vi.mock("@/utils/app-visibility", () => ({ getIsAppActivelyVisible: () => true }));
vi.mock("@/hooks/use-archive-agent", () => ({
  useArchiveAgent: () => ({ isArchivingAgent: () => ports.archiving, archiveAgent: ports.archive }),
}));
vi.mock("@/hooks/use-unarchive-agent", () => ({
  useUnarchiveAgent: () => ({
    unarchive: ports.unarchive,
    isUnarchiving: false,
    canUnarchive: true,
  }),
}));
vi.mock("@/mobile-panels/switch-cover", () => ({
  useSwitchDestination: () => null,
  useSwitchDestinationReport: vi.fn(),
}));
vi.mock("@/hosts/host-refusal-alert", () => ({ HostRefusalAlert: () => null }));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToWorkspace: ports.navigate,
}));
vi.mock("@/workspace-tabs/open-supporting-view", () => ({ openWorkspaceChanges: vi.fn() }));
vi.mock("@/workspace/open-in-file-manager/outside-folder", () => ({
  useOpenOutsideWorkspaceFolder: () => ports.outside,
}));
vi.mock("@/file-explorer/workspace-tree", () => ({
  openWorkspaceExplorerDirectory: ports.openFolder,
}));
vi.mock("@/workspace/archive-undo", () => ({ useWorkspaceArchiveUndoRestoringAgent: () => false }));
vi.mock("@/stores/workspace-layout-store", () => {
  const layout = { focusRequest: null, closeTab: ports.close, unpinAgent: ports.unpin };
  return { useWorkspaceLayoutStore: (select: (value: typeof layout) => unknown) => select(layout) };
});
vi.mock("@/components/provider-icons", () => ({ useProviderIcon: () => () => null }));
vi.mock("@/hooks/use-settings", () => ({ useSettings: () => false }));
vi.mock("@/panels/agent-facts-line", () => ({ useAgentFactsLine: () => "Codex · Small" }));
vi.mock("@/panels/agent-tracks", () => ({
  AgentTracks: ({ agentId }: { agentId: string }) => <aside>Tracks for {agentId}</aside>,
}));
vi.mock("@/subagents/parent", () => ({ useParentAgentId: () => null }));
vi.mock("@/actions", () => ({ useActionHandler: vi.fn() }));
vi.mock("@/agent-commands", () => ({ AgentCommandsProvider: Container }));
vi.mock("@/keyboard/shift", () => ({ KeyboardTranslateView: Container }));
vi.mock("@/components/file-drop/file-drop-zone", () => ({ FileDropZone: Container }));
vi.mock("@/components/rewind", () => ({
  useIsRewinding: () => ports.rewinding,
  RewindCommandCenterRegistration: () => null,
  RewindComposerRestoreProvider: Container,
}));
vi.mock("@/chat-rail", () => ({ CHAT_COLUMN_RAIL_DATASET: {}, ChatColumnRailSurface: Container }));
vi.mock("@/components/toast-host", () => ({
  useToastHost: () => ({ api: { error: ports.error }, toast: null, dismiss: vi.fn() }),
  ToastViewport: ({ toast }: { toast: ToastState | null }) =>
    toast ? <div role="status">{toast.content}</div> : null,
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: ports.error }) }));
vi.mock("@/composer/dock", () => ({ ComposerDock: Container }));
function Container({ children }: { children: ReactNode }) {
  return children;
}
vi.mock("@/composer/draft/input-draft", () => ({
  useAgentInputDraft: (): AgentInputDraft => ({
    textSource: { getSnapshot: () => "", subscribe: () => () => undefined },
    editText: vi.fn(),
    replaceText: vi.fn(),
    restoreIfEmpty: () => false,
    textReplacement: { kind: "initial", key: "agent", text: "" },
    attachments: [],
    setAttachments: vi.fn(),
    getRevision: () => 0,
    clear: vi.fn(),
    isHydrated: true,
    attachmentFocusRequestId: 0,
    composerState: null,
  }),
}));
// Observe the rows and viewport operations supplied by the panel, without mounting a native list.
vi.mock("@/agent-stream/view", () => ({
  AgentStreamView: forwardRef<AgentStreamViewHandle, AgentStreamViewProps>(function Stream(
    {
      agentId,
      streamItems,
      routeBottomAnchorRequest,
      onOpenWorkspaceFile,
      onOpenWorkspaceDirectory,
      onInitialHistoryVisibilityChange,
    },
    ref,
  ) {
    useImperativeHandle(
      ref,
      () => ({ scrollToBottom: ports.scroll, prepareForViewportChange: ports.prepare }),
      [],
    );
    const file = useCallback(
      () =>
        onOpenWorkspaceFile?.({
          location: { path: "src/app.ts", lineStart: 19 },
          disposition: "side",
        }),
      [onOpenWorkspaceFile],
    );
    const folder = useCallback(
      () => onOpenWorkspaceDirectory?.("/repo/src"),
      [onOpenWorkspaceDirectory],
    );
    const reveal = useCallback(
      () => onInitialHistoryVisibilityChange?.(true),
      [onInitialHistoryVisibilityChange],
    );
    return (
      <section
        aria-label={`Messages for ${agentId}`}
        data-anchor={routeBottomAnchorRequest?.reason}
      >
        {streamItems.map((row) =>
          row.kind === "user_message" ? <p key={row.id}>{row.text}</p> : null,
        )}
        <button type="button" onClick={file}>
          Open file
        </button>
        <button type="button" onClick={folder}>
          Open folder
        </button>
        <button type="button" onClick={reveal}>
          List positioned
        </button>
      </section>
    );
  }),
}));
vi.mock("@/composer", () => ({
  Composer: ({
    agentId,
    isPaneFocused,
    isSubmitBlocked,
    placeholder,
    onClientSlashCommand,
    onAttentionInputFocus,
    onMessageSent,
    onComposerHeightChange,
  }: ComponentProps<typeof import("@/composer").Composer>) => {
    const clear = useCallback(
      () => void onClientSlashCommand?.(CLIENT_SLASH_COMMANDS[1]),
      [onClientSlashCommand],
    );
    const exit = useCallback(
      () => void onClientSlashCommand?.(CLIENT_SLASH_COMMANDS[0]),
      [onClientSlashCommand],
    );
    const resize = useCallback(() => onComposerHeightChange?.(82), [onComposerHeightChange]);
    return (
      <>
        <textarea
          aria-label={`Reply to ${agentId}`}
          placeholder={placeholder}
          disabled={!isPaneFocused}
          onFocus={onAttentionInputFocus}
        />
        <button type="button" disabled={isSubmitBlocked} onClick={onMessageSent}>
          Send
        </button>
        <button type="button" onClick={resize}>
          Expand editor
        </button>
        <button type="button" onClick={clear}>
          /clear
        </button>
        <button type="button" onClick={exit}>
          /exit
        </button>
      </>
    );
  },
}));
vi.mock("@/composer/draft/workspace-tab", () => ({
  WorkspaceDraftComposer: ({
    onCreated,
    onOpenImportSheet,
  }: ComponentProps<typeof import("@/composer/draft/workspace-tab").WorkspaceDraftComposer>) => {
    const finish = useCallback(() => onCreated(snapshot("created")), [onCreated]);
    return (
      <>
        <button type="button" onClick={onOpenImportSheet}>
          Import
        </button>
        <button type="button" onClick={finish}>
          Finish creation
        </button>
      </>
    );
  },
}));
const workspace = workspaceRef("server-1", "workspace-1");
const { serverId, workspaceId } = workspace;
const retarget = vi.fn<PaneContextValue["retargetCurrentTab"]>();
const pane: PaneContextValue = {
  workspace,
  host: "main",
  tabId: "tab-1",
  target: { kind: "agent", agentId: "one" },
  openTab: vi.fn(),
  openPreferredTarget: vi.fn(),
  closeCurrentTab: vi.fn(),
  retargetCurrentTab: retarget,
  setCurrentTabState: vi.fn(),
  openFileInWorkspace: vi.fn(),
  openImportSheet: vi.fn(),
};
const target = { kind: "agent", agentId: "one" } as const;
const preview: ConversationSurface = {
  kind: "embed",
  id: "details",
  isActive: true,
  claimFocus: vi.fn(),
  composer: null,
};
const editor: ConversationSurface = {
  ...preview,
  composer: { inputMode: "message", placeholder: "Ask here" },
};

function conversation(value: PaneContextValue = pane, focused = true) {
  const focus = createPaneFocusContextValue({ isWorkspaceFocused: true, isPaneFocused: focused });
  return (
    <PaneProvider value={value}>
      <PaneFocusProvider value={focus}>
        <AgentConversationPanel />
      </PaneFocusProvider>
    </PaneProvider>
  );
}
function snapshot(id: string): AgentSnapshotPayload {
  return {
    id,
    workspaceId,
    provider: "codex",
    model: "small",
    currentModeId: "read",
    thinkingOptionId: "high",
    cwd: "/repo",
    status: "idle",
    createdAt: "2026-03-01T00:00:00Z",
    updatedAt: "2026-03-01T00:00:00Z",
    lastUserMessageAt: null,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
    },
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Discuss design",
    labels: {},
  };
}
function publish(record: Agent) {
  useSessionStore.getState().setAgents(serverId, (prev) => new Map(prev).set(record.id, record));
}
function history(id: string, text: string) {
  useSessionStore.getState().applyAgentTimelineResponseState(serverId, id, {
    items: [createUserMessage({ clientMessageId: `${id}:first`, text, timestamp: new Date(0) })],
    head: [],
    range: null,
    older: "none",
    newer: false,
    synchronized: true,
    acknowledgedClientMessageIds: [],
  });
}
function seed(id = "one", overrides: Partial<Agent> = {}) {
  publish({ ...normalizeAgentSnapshot(snapshot(id), serverId), ...overrides });
  history(id, `Hello ${id}`);
}
function timeline(initial: ViewedTimelineStatus) {
  let status = initial;
  const listeners = new Set<() => void>();
  const owner: ViewedTimelineOwner = {
    replaceVisibleAgentIds: vi.fn(),
    replaceOpenTabAgentIds: vi.fn(),
    setActive: vi.fn(),
    setConnected: vi.fn(),
    recoverGap: vi.fn(),
    dispose: vi.fn(),
    applyTimelineResponse: vi.fn(),
    applyStreamEvent: vi.fn(),
    flushStreamAgent: vi.fn(),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getAgentTimelineStatus: () => status,
    getAgentTimelineError: () => (status === "error" ? "History could not be loaded" : null),
    retryVisibleAgentTimeline: ports.retry,
  };
  act(() => useSessionStore.getState().setViewedTimelineSync(serverId, owner));
  return {
    listeners,
    change(next: ViewedTimelineStatus) {
      status = next;
      for (const listener of listeners) listener();
    },
  };
}
function button(name: string) {
  return screen.getByRole("button", { name });
}
beforeEach(() => {
  vi.clearAllMocks();
  ports.configured = true;
  ports.connected = true;
  ports.archiving = false;
  ports.rewinding = false;
  ports.client.clearAgentAttention.mockResolvedValue(undefined);
  ports.acceptFetchedAgent.mockImplementation((id, result) =>
    publish(normalizeAgentSnapshot(result.agent, id)),
  );
  ports.acceptAgentSnapshot.mockImplementation((_id, agent) => publish(agent));
  const store = useSessionStore.getState();
  store.initializeSession(serverId, null);
  store.markCachedDirectoryRestored(serverId);
});
afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(serverId);
  useCreateFlowStore.getState().clearAll();
});

describe("mounted conversation ownership", () => {
  it("resolves a newly configured host, retries a cold history error and waits for first placement", async () => {
    ports.connected = false;
    ports.configured = false;
    const lookup = Promise.withResolvers<FetchAgentResult>();
    ports.client.fetchAgent.mockReturnValueOnce(lookup.promise);
    const sync = timeline("error");
    const view = render(conversation());
    expect(screen.getByText(/Cannot open this agent/).textContent).toBe(
      "Cannot open this agent because server-1 is not configured on this device.",
    );
    expect(ports.client.fetchAgent).not.toHaveBeenCalled();
    ports.connected = true;
    ports.configured = true;
    view.rerender(conversation());
    expect(ports.client.fetchAgent).toHaveBeenCalledExactlyOnceWith({ agentId: "one" });
    expect(screen.getByRole("progressbar").getAttribute("aria-label")).toBe("Loading agent");
    await act(async () => lookup.resolve({ agent: snapshot("one"), project: null }));
    expect(screen.getByTestId("agent-load-error").textContent).toContain(
      "History could not be loaded",
    );
    fireEvent.click(button("Retry"));
    expect(ports.retry).toHaveBeenCalledExactlyOnceWith("one");
    act(() => {
      sync.change("pending");
      useSessionStore.getState().markCachedTimelineRestored(serverId, "one");
    });
    expect(screen.getByRole("progressbar").getAttribute("aria-label")).toBe(
      "Loading agent history",
    );
    act(() => {
      useSessionStore.getState().markAgentHistorySynchronized(serverId, "one");
      sync.change("ready");
    });
    expect(
      within(screen.getByTestId("agent-initial-fill"))
        .getByRole("progressbar")
        .getAttribute("aria-label"),
    ).toBe("Loading agent history");
    expect(
      screen.getByRole("region", { name: "Messages for one" }).getAttribute("data-anchor"),
    ).toBe("initial-entry");
    fireEvent.click(button("List positioned"));
    expect(screen.queryByTestId("agent-initial-fill")).toBeNull();
    act(() => history("one", "Recovered message"));
    expect(screen.getByRole("region", { name: "Messages for one" }).textContent).toContain(
      "Recovered message",
    );
    expect(ports.client.fetchAgent).toHaveBeenCalledTimes(1);
  });
  it("keeps the cached transcript through a refresh failure and releases the old timeline subscription", () => {
    seed();
    const first = timeline("pending");
    const view = render(conversation());
    const transcript = screen.getByRole("region", { name: "Messages for one" });
    expect(transcript.getAttribute("data-anchor")).toBe("resume");
    expect(transcript.textContent).toContain("Hello one");
    expect(screen.getByRole("status").textContent).toBe("Updating messages");
    expect(first.listeners.size).toBe(1);
    act(() => first.change("error"));
    expect(screen.getByTestId("agent-timeline-sync-error").textContent).toBe(
      "Couldn't refresh agent history.Retry",
    );
    fireEvent.click(button("Retry"));
    expect(ports.retry).toHaveBeenCalledExactlyOnceWith("one");
    act(() => first.change("retrying"));
    expect(button("Retrying…").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button("Retrying…"));
    expect(ports.retry).toHaveBeenCalledTimes(1);
    const next = timeline("reattaching");
    expect(next.listeners.size).toBe(1);
    expect(first.listeners.size).toBe(0);
    expect(screen.getByRole("status").textContent).toBe("Reconnecting");
    act(() => {
      history("one", "Fresh answer");
      next.change("ready");
    });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByTestId("agent-timeline-sync-error")).toBeNull();
    expect(screen.getByRole("region", { name: "Messages for one" })).toBe(transcript);
    expect(transcript.textContent).toContain("Fresh answer");
    expect(transcript.textContent).not.toContain("Hello one");
    view.unmount();
    expect(next.listeners.size).toBe(0);
  });
  it("routes file links and composer viewport changes to the current pane and transfers attention on focus", async () => {
    seed("one", { requiresAttention: true, attentionReason: "finished" });
    seed("two", { requiresAttention: true, attentionReason: "error" });
    timeline("ready");
    const view = render(conversation(pane, false));
    expect(screen.getByRole("textbox").hasAttribute("disabled")).toBe(true);
    expect(ports.client.clearAgentAttention).not.toHaveBeenCalled();
    ports.client.clearAgentAttention.mockRejectedValueOnce(new Error("Cannot acknowledge"));
    await act(async () => {
      view.rerender(conversation());
    });
    expect(ports.error).toHaveBeenCalledExactlyOnceWith("Cannot acknowledge");
    await act(async () => {
      fireEvent.focus(screen.getByRole("textbox"));
    });
    expect(ports.client.clearAgentAttention.mock.calls).toEqual([["one"], ["one"]]);
    fireEvent.click(button("Open file"));
    expect(pane.openFileInWorkspace).toHaveBeenCalledExactlyOnceWith({
      location: { path: "src/app.ts", lineStart: 19 },
      disposition: "side",
    });
    fireEvent.click(button("Open folder"));
    expect(ports.openFolder).toHaveBeenCalledExactlyOnceWith({
      workspace,
      directoryPath: "/repo/src",
      isCompact: false,
      onOutsideDirectory: ports.outside,
    });
    fireEvent.click(button("Expand editor"));
    fireEvent.click(button("Send"));
    expect(ports.prepare).toHaveBeenCalledTimes(1);
    expect(ports.scroll).toHaveBeenCalledExactlyOnceWith("message-sent");
    await act(async () =>
      view.rerender(conversation({ ...pane, target: { kind: "agent", agentId: "two" } })),
    );
    expect(ports.client.clearAgentAttention).toHaveBeenLastCalledWith("two");
    expect(screen.queryByText("Hello one")).toBeNull();
    expect(screen.getByRole("region", { name: "Messages for two" }).textContent).toContain(
      "Hello two",
    );
    view.rerender(
      conversation({ ...pane, host: "sheet", target: { kind: "agent", agentId: "two" } }),
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByTestId("agent-pane-subtitle").textContent).toBe("Codex · Small");
  });
  it("unpins before replacing a tab on /clear and closes rather than replacing on /exit", () => {
    seed();
    timeline("ready");
    render(conversation());
    fireEvent.click(button("/clear"));
    expect(ports.unpin).toHaveBeenCalledExactlyOnceWith(workspace.key, "one");
    expect(pane.retargetCurrentTab).toHaveBeenCalledExactlyOnceWith({
      kind: "draft",
      draftId: expect.stringMatching(/.+/),
      setup: {
        cwd: "/repo",
        provider: "codex",
        modeId: "read",
        model: "small",
        thinkingOptionId: "high",
        providerOptions: {},
      },
    });
    expect(ports.close).not.toHaveBeenCalled();
    expect(ports.archive).toHaveBeenCalledExactlyOnceWith({ serverId, agentId: "one" });
    expect(ports.unpin).toHaveBeenCalledBefore(retarget);
    expect(pane.retargetCurrentTab).toHaveBeenCalledBefore(ports.archive);
    fireEvent.click(button("/exit"));
    expect(ports.close).toHaveBeenCalledExactlyOnceWith(workspace.key, "tab-1");
    expect(pane.retargetCurrentTab).toHaveBeenCalledTimes(1);
    expect(ports.archive).toHaveBeenCalledTimes(2);
  });
  it("retains the transcript while archiving and restores its composer after an unarchive retry", async () => {
    seed();
    timeline("ready");
    const view = render(conversation());
    ports.archiving = true;
    view.rerender(conversation());
    expect(screen.getByTestId("agent-archiving-overlay").textContent).toBe(
      "Archiving agent...Please wait while we archive this agent.",
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    ports.archiving = false;
    act(() =>
      publish({ ...normalizeAgentSnapshot(snapshot("one"), serverId), archivedAt: new Date(200) }),
    );
    expect(screen.getByText("This agent is archived").textContent).toBe("This agent is archived");
    expect(screen.queryByTestId("agent-archiving-overlay")).toBeNull();
    ports.unarchive
      .mockRejectedValueOnce(new Error("Archive locked"))
      .mockResolvedValueOnce(undefined);
    await act(async () => {
      fireEvent.click(button("Unarchive"));
    });
    expect(screen.getByTestId("agent-unarchive-error").textContent).toBe("Archive locked");
    await act(async () => {
      fireEvent.click(button("Unarchive"));
    });
    expect(ports.unarchive).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("agent-unarchive-error")).toBeNull();
    act(() => publish(normalizeAgentSnapshot(snapshot("one"), serverId)));
    expect(screen.getByRole("textbox").getAttribute("aria-label")).toBe("Reply to one");
    expect(screen.getByText("Hello one").textContent).toBe("Hello one");
  });
  it("moves the pending prompt from draft to the created agent without remounting the transcript", () => {
    timeline("ready");
    const draftId = "draft-1";
    useCreateFlowStore.getState().setPending({
      serverId,
      workspaceId,
      draftId,
      agentId: null,
      text: "Inspect search",
      clientMessageId: "created:first",
      timestamp: 10,
    });
    const view = render(
      conversation({
        ...pane,
        target: {
          kind: "draft",
          draftId,
          setup: {
            provider: "codex",
            cwd: "/repo",
            model: "small",
            modeId: null,
            thinkingOptionId: null,
            providerOptions: {},
          },
        },
      }),
    );
    const row = screen.getByRole("region", { name: "Messages for tab-1" });
    expect(row.textContent).toContain("Inspect search");
    fireEvent.click(button("Import"));
    expect(pane.openImportSheet).toHaveBeenCalledTimes(1);
    fireEvent.click(button("Finish creation"));
    expect(ports.acceptAgentSnapshot).toHaveBeenCalledExactlyOnceWith(
      serverId,
      expect.objectContaining({
        id: "created",
        workspaceId,
        serverId,
        cwd: "/repo",
        createdAt: new Date("2026-03-01T00:00:00Z"),
      }),
    );
    expect(pane.retargetCurrentTab).toHaveBeenCalledExactlyOnceWith({
      kind: "agent",
      agentId: "created",
    });
    act(() => history("created", "Inspect search"));
    view.rerender(conversation({ ...pane, target: { kind: "agent", agentId: "created" } }));
    expect(screen.getByRole("region", { name: "Messages for created" })).toBe(row);
    expect(screen.getAllByText("Inspect search")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Finish creation" })).toBeNull();
  });
  it("keeps embedded previews passive and opens a fresh workspace draft from an active embedded composer", async () => {
    seed("one", { requiresAttention: true, attentionReason: "finished" });
    timeline("ready");
    const view = render(
      <AgentPanelContent
        serverId={serverId}
        workspace={null}
        surface={preview}
        target={target}
        isPaneFocused
      />,
    );
    expect(screen.getByTestId("agent-pane-subtitle").textContent).toBe("Codex · Small");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(ports.client.clearAgentAttention).not.toHaveBeenCalled();
    await act(async () => {
      view.rerender(
        <AgentPanelContent
          serverId={serverId}
          workspace={null}
          surface={editor}
          target={target}
          isPaneFocused
        />,
      );
    });
    expect(screen.getByRole("textbox").getAttribute("placeholder")).toBe("Ask here");
    expect(ports.client.clearAgentAttention).toHaveBeenCalledExactlyOnceWith("one");
    expect(screen.queryByText("Tracks for one")).toBeNull();
    fireEvent.click(button("/clear"));
    expect(ports.navigate).toHaveBeenCalledExactlyOnceWith({
      serverId,
      workspaceId,
      target: {
        kind: "draft",
        draftId: expect.stringMatching(/.+/),
        setup: expect.objectContaining({ provider: "codex", cwd: "/repo", model: "small" }),
      },
    });
    expect(ports.archive).toHaveBeenCalledExactlyOnceWith({ serverId, agentId: "one" });
    expect(ports.unpin).not.toHaveBeenCalled();
    expect(ports.close).not.toHaveBeenCalled();
  });
});
