/** @vitest-environment jsdom */
import {
  Fragment,
  useCallback,
  useState,
  type ChangeEvent,
  type ComponentProps,
  type ReactNode,
} from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AgentSnapshotPayload, ServerInfoStatusPayload } from "@getpaseo/protocol/messages";
import type { AgentInputDraft } from "@/composer/draft/input-draft";
import type { AdaptiveModalSheetProps } from "@/components/adaptive-modal-sheet";
import type { ComboboxItemProps, ComboboxProps } from "@/components/ui/combobox";
import type { LaunchTarget } from "@/new-workspace-launch/target";
import type { HostProjectListItem } from "@/projects/host-projects";
import type { HostProfile } from "@/types/host-connection";
import { defaultHostAppearance } from "@/hosts/appearance";
import { i18n } from "@/i18n/i18next";
import { useSessionStore } from "@/stores/session-store";
import { useCreateFlowStore } from "@/stores/create-flow-store";
import { useWorkspaceDraftSubmissionStore } from "@/stores/workspace-draft-submission-store";
import { buildTerminalsQueryKey } from "./workspace/terminals/state";
import { NewWorkspaceScreen } from "./new-workspace-screen";

void i18n;
type WorkspaceReply = Awaited<ReturnType<DaemonClient["createWorkspace"]>>;
type EditorProps = ComponentProps<typeof import("@/composer").Composer>;
const serverId = "server-1";
const draftId = "draft-1";
const timestamp = "2026-04-30T10:00:00.000Z";
const info: ServerInfoStatusPayload = {
  status: "server_info",
  serverId,
  hostname: null,
  version: null,
  features: {
    workspaceMultiplicity: true,
    projectlessWorkspaces: true,
    projectAdd: true,
    stableProjectIdentity: true,
  },
};
const host: HostProfile = {
  serverId,
  label: "Local",
  connections: [],
  appearance: defaultHostAppearance(),
  lifecycle: {},
  preferredConnectionId: null,
  createdAt: timestamp,
  updatedAt: timestamp,
};
const projects: HostProjectListItem[] = [
  {
    viewKey: "api",
    projectKey: null,
    projectName: "API",
    projectKind: "git",
    iconWorkingDir: "/repo/api",
    hosts: [
      { serverId, projectId: "api", iconWorkingDir: "/repo/api", worktreeSupport: "supported" },
    ],
    workspaceKeys: [],
  },
];
const env = vi.hoisted(() => ({
  path: "/new",
  connected: true,
  hosts: new Array<HostProfile>(),
  navigate: vi.fn(),
  navigateToAgent: vi.fn(),
  overview: vi.fn(),
  toast: vi.fn(),
  acceptWorkspaceSnapshots: vi.fn(),
  acceptProjectSnapshot: vi.fn(),
  updatePreferences: vi.fn(async () => undefined),
  clearDraft: vi.fn<AgentInputDraft["clear"]>(),
  client: {
    createWorkspace: vi.fn<DaemonClient["createWorkspace"]>(),
    createTerminal: vi.fn<DaemonClient["createTerminal"]>(),
    sendTerminalInput: vi.fn<DaemonClient["sendTerminalInput"]>(),
    fetchRecentProviderSessions: vi.fn<DaemonClient["fetchRecentProviderSessions"]>(),
    importAgent: vi.fn<DaemonClient["importAgent"]>(),
    addProject: vi.fn<DaemonClient["addProject"]>(),
    getLastServerInfoMessage: vi.fn<DaemonClient["getLastServerInfoMessage"]>(),
    isConnected: true,
  },
}));
const { client } = env;
let launchTarget: LaunchTarget;
let queryClient: QueryClient;

vi.mock("expo-router/react-navigation", () => ({ useIsFocused: () => true }));
vi.mock("expo-router", () => ({ usePathname: () => env.path }));
vi.mock("@/runtime/host-runtime", () => {
  const getClient = (id: string) => (id === serverId && env.connected ? env.client : null);
  return {
    useHosts: () => env.hosts,
    useHostRuntimeClient: getClient,
    useHostRuntimeIsConnected: (id: string) => getClient(id) !== null,
    useHostRuntimeConnectionStatuses: () =>
      new Map([[serverId, env.connected ? "online" : "offline"]]),
    getHostRuntimeStore: () => ({
      getClient,
      acceptWorkspaceSnapshots: env.acceptWorkspaceSnapshots,
      acceptProjectSnapshot: env.acceptProjectSnapshot,
    }),
  };
});
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspace: () => null,
  useWorkspaceStructure: () => ({ projects }),
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToWorkspace: env.navigate,
  useLastWorkspaceSelection: () => null,
}));
vi.mock("@/actions", () => ({ useActionHandler: vi.fn(), useActionScope: vi.fn() }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: env.toast }) }));
vi.mock("@/navigation/settings-navigation", () => ({ openHostOverview: env.overview }));
vi.mock("@/utils/navigate-to-agent", () => ({ navigateToAgent: env.navigateToAgent }));
vi.mock("@/hooks/use-is-local-daemon", () => ({ useLocalDaemonServerId: () => serverId }));
vi.mock("@/hosts/add-host", () => ({ useAddHost: () => vi.fn() }));
vi.mock("@/hosts/host-chooser", () => ({ useHostChooser: () => vi.fn() }));
vi.mock("@/hooks/use-open-add-project", () => ({ useOpenAddProject: () => vi.fn() }));
vi.mock("@/hooks/use-daemon-config", () => ({ useDaemonConfig: () => ({ config: null }) }));
vi.mock("@/hooks/use-form-preferences", () => ({
  useFormPreferences: () => ({
    preferences: { isolation: "local", launchTarget },
    updatePreferences: env.updatePreferences,
  }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => {
  const entries = [{ provider: "codex", label: "Codex", enabled: true }];
  return { useProvidersSnapshot: () => ({ entries, supportsSnapshot: true }) };
});
vi.mock("@/git/use-status-query", () => ({ useCheckoutStatusQuery: () => ({ status: null }) }));
vi.mock("@/git/use-pr-status-query", () => ({
  useCheckoutPrStatusQuery: () => ({ forge: "github" }),
}));
vi.mock("@/git/use-forge-search-query", () => ({
  useForgeSearchQuery: () => ({ data: undefined, isFetching: false }),
}));
vi.mock("@/git/checkout-status-cache", () => ({ ensureCheckoutStatus: vi.fn() }));
vi.mock("@/utils/terminal-default-colors", () => ({
  getActiveTerminalDefaultColors: () => undefined,
}));
vi.mock("@/plugins/new-workspace-items", () => ({ PluginNewWorkspaceItems: () => null }));
vi.mock("@/projects/icons", () => ({ useProjectIcons: () => new Map() }));
vi.mock("@/components/project-icon-view", () => ({ ProjectIconView: () => null }));
vi.mock("@/hosts/host-status-icon", () => ({ HostStatusIcon: () => null }));
vi.mock("@/components/provider-icons", () => {
  const Icon = () => null;
  return { useProviderIcon: () => Icon, useProviderIcons: () => () => Icon };
});
vi.mock("@/keyboard", () => ({
  useShortcutKeys: () => null,
  useHardwareKeyboardPresent: () => false,
}));
vi.mock("@/components/desktop/titlebar-drag-region", () => ({ TitlebarDragRegion: () => null }));
vi.mock("@/components/headers/menu-header", () => ({
  MenuHeader: ({ rightContent }: { rightContent?: ReactNode }) => rightContent,
}));
vi.mock("./new-workspace/form/launch-control", () => ({ LaunchControl: () => null }));
function Container({ children }: { children?: ReactNode }) {
  return children;
}
vi.mock("@/components/file-drop/file-drop-zone", () => ({ FileDropZone: Container }));
vi.mock("@/composer/dock", () => ({ ComposerDock: Container }));
vi.mock("@/components/hosts/host-picker", () => ({ HostPicker: Container }));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: Container,
  TooltipTrigger: Container,
  TooltipContent: () => null,
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({ visible, header, children, onClose }: AdaptiveModalSheetProps) =>
    visible ? (
      <div role="dialog" aria-label={header?.title}>
        {header?.subtitle}
        <button type="button" onClick={onClose}>
          Close import
        </button>
        {children}
      </div>
    ) : null,
  SheetHeaderIconButton: () => null,
}));
// Replace portal positioning, leaving the screen's own options and selection handlers intact.
vi.mock("@/components/ui/combobox", () => ({
  Combobox: ({ open, options, onSelect, value, renderOption, footer }: ComboboxProps) =>
    open ? (
      <div>
        {options.map((option) => (
          <Fragment key={option.id}>
            {renderOption?.({
              option,
              selected: value === option.id,
              active: false,
              onPress: () => onSelect(option.id),
            })}
          </Fragment>
        ))}
        {footer}
      </div>
    ) : null,
  ComboboxItem: ({ label, onPress, testID, disabled }: ComboboxItemProps) => (
    <button type="button" disabled={disabled} data-testid={testID} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("@/attachments/service", () => ({ prepareImageAttachmentsForSend: vi.fn() }));
vi.mock("@/stores/draft-store", () => ({
  useDraftStore: { getState: () => ({ drafts: {}, flushDraftText: vi.fn() }) },
}));
vi.mock("@/composer/draft/input-draft", () => {
  const composerState = {
    selectedProvider: "codex",
    effectiveModeId: "default",
    effectiveModelId: "model-1",
    effectiveThinkingOptionId: "standard",
    providerOptions: {},
    selectedSystemPrompt: "",
    metadata: {},
    persistFormPreferences: vi.fn(async () => undefined),
  } satisfies Partial<NonNullable<AgentInputDraft["composerState"]>>;
  return {
    useAgentInputDraft: () => {
      const [text, editText] = useState("");
      const [attachments, setAttachments] = useState<AgentInputDraft["attachments"]>([]);
      return {
        textSource: { getSnapshot: () => text },
        editText,
        attachments,
        setAttachments,
        composerState,
        clear: env.clearDraft,
      };
    },
  };
});
// Keep the screen's submit contract while avoiding the native rich editor and provider controls.
vi.mock("@/composer", () => ({
  Composer: ({
    textSource,
    onChangeText,
    onSubmitMessage,
    attachments,
    cwd,
    isSubmitLoading,
    isSubmitBlocked,
    submitButtonAccessibilityLabel,
    error,
  }: EditorProps) => {
    const handleEdit = useCallback(
      (event: ChangeEvent<HTMLTextAreaElement>) => {
        onChangeText(event.target.value);
      },
      [onChangeText],
    );
    const handleSubmit = useCallback(() => {
      void onSubmitMessage?.({ text: textSource.getSnapshot(), attachments, cwd });
    }, [onSubmitMessage, textSource, attachments, cwd]);
    return (
      <>
        <textarea aria-label="Prompt" value={textSource.getSnapshot()} onChange={handleEdit} />
        <button type="button" disabled={isSubmitLoading || isSubmitBlocked} onClick={handleSubmit}>
          {submitButtonAccessibilityLabel}
        </button>
        {error ? <div role="alert">{error}</div> : null}
      </>
    );
  },
}));

const workspace: NonNullable<WorkspaceReply["workspace"]> = {
  id: "ws-1",
  projectId: null,
  projectDisplayName: null,
  projectRootPath: null,
  projectKind: null,
  workspaceDirectory: "/managed/ws-1",
  workspaceKind: "directory",
  name: "New workspace",
  status: "done",
  statusEnteredAt: null,
  archivingAt: null,
  activityAt: null,
  diffStat: null,
  scripts: [],
};
const created: WorkspaceReply = { requestId: "r1", setupTerminalId: null, error: null, workspace };
const agent: AgentSnapshotPayload = {
  id: "agent-1",
  provider: "codex",
  cwd: "/repo/api",
  model: null,
  createdAt: timestamp,
  updatedAt: timestamp,
  lastUserMessageAt: timestamp,
  status: "idle",
  capabilities: {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsDynamicModes: false,
    supportsMcpServers: false,
    supportsReasoningStream: false,
    supportsToolInvocations: true,
  },
  currentModeId: null,
  availableModes: [],
  pendingPermissions: [],
  persistence: null,
  title: null,
  labels: {},
};
function page() {
  return (
    <QueryClientProvider client={queryClient}>
      <NewWorkspaceScreen serverId={serverId} draftId={draftId} noProject />
    </QueryClientProvider>
  );
}
function button(name: string) {
  return screen.getByRole("button", { name });
}
async function submit(name = "Create") {
  await act(async () => {
    fireEvent.click(button(name));
  });
}
function edit(text: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Prompt" }), { target: { value: text } });
}

beforeEach(() => {
  vi.clearAllMocks();
  env.path = "/new";
  env.connected = true;
  env.hosts = [{ ...host, clientName: "Developer" }];
  launchTarget = { kind: "chat" };
  client.getLastServerInfoMessage.mockReturnValue(info);
  client.createWorkspace.mockReset().mockResolvedValue(created);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  const store = useSessionStore.getState();
  store.initializeSession(serverId, null);
  store.updateSessionServerInfo(serverId, info);
  store.setHasHydratedWorkspaces(serverId, true);
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  useSessionStore.getState().clearSession(serverId);
  useCreateFlowStore.setState({ pendingByDraftId: {} });
  useWorkspaceDraftSubmissionStore.setState({ pendingByDraftId: {}, setupByDraftId: {} });
});

describe("New workspace screen", () => {
  it("waits for a managed directory before opening it and never starts an agent for empty input", async () => {
    const reply = Promise.withResolvers<WorkspaceReply>();
    client.createWorkspace.mockReturnValueOnce(reply.promise);
    render(page());
    expect(screen.getByTestId("new-workspace-project-picker-trigger").textContent).toContain(
      "No project",
    );
    await submit();
    expect(client.createWorkspace).toHaveBeenCalledExactlyOnceWith({
      source: { kind: "managed_directory" },
      agent: undefined,
      idempotencyKey: expect.stringMatching(/^draft-1:.+/),
      onEvent: undefined,
    });
    expect(button("Create").hasAttribute("disabled")).toBe(true);
    expect(env.navigate).not.toHaveBeenCalled();
    await act(async () => reply.resolve(created));
    expect(env.acceptWorkspaceSnapshots).toHaveBeenCalledExactlyOnceWith(serverId, [
      expect.objectContaining({ id: "ws-1", status: "done", workspaceDirectory: "/managed/ws-1" }),
    ]);
    expect(env.acceptWorkspaceSnapshots).toHaveBeenCalledBefore(env.navigate);
    expect(env.navigate).toHaveBeenCalledExactlyOnceWith({ serverId, workspaceId: "ws-1" });
  });
  it("takes an unnamed local device to Host overview, then allows creation after assigning a role", async () => {
    env.hosts = [host];
    const view = render(page());
    await submit();
    const message = "This device has no role name. Set one in the Host overview first.";
    expect(screen.getByText(message).textContent).toBe(message);
    expect(env.toast).toHaveBeenCalledExactlyOnceWith(message);
    expect(client.createWorkspace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Open Host overview"));
    expect(env.overview).toHaveBeenCalledExactlyOnceWith(serverId);
    env.hosts = [{ ...host, clientName: "Developer" }];
    view.rerender(page());
    expect(screen.queryByText(message)).toBeNull();
    await submit();
    expect(env.navigate).toHaveBeenCalledExactlyOnceWith({ serverId, workspaceId: "ws-1" });
  });
  it("keeps the project and prompt across disconnect and creation failure, then hands off one draft on workspace_ready", async () => {
    env.connected = false;
    const view = render(page());
    fireEvent.click(screen.getByTestId("new-workspace-project-picker-trigger"));
    fireEvent.click(screen.getByTestId("new-workspace-project-picker-option-api"));
    expect(screen.getByTestId("workspace-create-isolation-trigger").textContent).toContain(
      "Project directory",
    );
    edit("Review middleware");
    await submit();
    expect(screen.getByRole("alert").textContent).toBe("Host is not connected");
    expect(client.createWorkspace).not.toHaveBeenCalled();
    env.connected = true;
    view.rerender(page());
    client.createWorkspace.mockResolvedValueOnce({
      ...created,
      workspace: null,
      error: "Directory unavailable",
    });
    await submit();
    expect(screen.getByRole("alert").textContent).toBe("Directory unavailable");
    expect(screen.getByRole("textbox")).toHaveProperty("value", "Review middleware");
    expect(env.navigate).not.toHaveBeenCalled();
    expect(env.clearDraft).not.toHaveBeenCalled();
    const reply = Promise.withResolvers<WorkspaceReply>();
    client.createWorkspace.mockReturnValueOnce(reply.promise);
    await submit();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(client.createWorkspace).toHaveBeenCalledTimes(2);
    const [request] = client.createWorkspace.mock.calls[1];
    expect(request).toMatchObject({
      source: { kind: "directory", path: "/repo/api", projectId: "api" },
      idempotencyKey: client.createWorkspace.mock.calls[0][0].idempotencyKey,
      firstAgentContext: { prompt: "Review middleware", attachments: [] },
      agent: {
        config: { provider: "codex", cwd: "/repo/api", model: "model-1" },
        initialPrompt: "Review middleware",
        clientMessageId: "draft-1:initial-message",
      },
    });
    if (!request.idempotencyKey || !request.onEvent)
      throw new Error("Expected progress subscription");
    const ready = {
      ...workspace,
      projectId: "api",
      projectDisplayName: "API",
      projectKind: "git" as const,
      projectRootPath: "/repo/api",
      workspaceDirectory: "/repo/api",
    };
    const event = {
      kind: "workspace" as const,
      phase: "workspace_ready" as const,
      idempotencyKey: request.idempotencyKey,
      revision: 1,
      workspaceId: ready.id,
      workspace: ready,
      agentId: null,
      error: null,
    };
    const publish = request.onEvent;
    act(() => {
      publish(event);
      publish({ ...event, revision: 2 });
    });
    expect(env.navigate).toHaveBeenCalledExactlyOnceWith({
      serverId,
      workspaceId: ready.id,
      target: { kind: "draft", draftId },
    });
    expect(env.clearDraft).toHaveBeenCalledExactlyOnceWith("sent");
    const pending = useWorkspaceDraftSubmissionStore.getState().pendingByDraftId[draftId];
    expect(pending).toMatchObject({
      serverId,
      workspaceId: ready.id,
      cwd: "/repo/api",
      provider: "codex",
      model: "model-1",
      text: "Review middleware",
      clientMessageId: "draft-1:initial-message",
    });
    await act(async () => reply.resolve({ ...created, workspace: ready, agent }));
    await expect(pending.agentCreation?.result).resolves.toEqual(agent);
    expect(env.navigate).toHaveBeenCalledTimes(1);
  });
  it("reports a late failure by toast and merges a background retry without stealing navigation", async () => {
    const first = Promise.withResolvers<WorkspaceReply>();
    const retry = Promise.withResolvers<WorkspaceReply>();
    client.createWorkspace.mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
    const view = render(page());
    await submit();
    env.path = "/settings";
    view.rerender(page());
    await act(async () => first.reject(new Error("Host stopped")));
    expect(env.toast).toHaveBeenCalledExactlyOnceWith("Host stopped");
    env.path = "/new";
    view.rerender(page());
    expect(screen.getByRole("alert").textContent).toBe("Host stopped");
    await submit();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(client.createWorkspace).toHaveBeenCalledTimes(2);
    env.path = "/settings";
    view.rerender(page());
    await act(async () => retry.resolve(created));
    expect(env.acceptWorkspaceSnapshots).toHaveBeenCalledExactlyOnceWith(serverId, [
      expect.objectContaining({ id: "ws-1" }),
    ]);
    expect(env.navigate).not.toHaveBeenCalled();
    env.path = "/new";
    view.rerender(page());
    expect(button("Create").hasAttribute("disabled")).toBe(false);
  });
  it("reuses the created workspace after terminal startup fails and sends the command only to the retry", async () => {
    launchTarget = { kind: "terminal", profileId: "blank" };
    const terminal = {
      id: "term-1",
      name: "Shell",
      cwd: workspace.workspaceDirectory,
      workspaceId: workspace.id,
    };
    client.createTerminal
      .mockResolvedValueOnce({ requestId: "t1", terminal: null, error: "No available terminals" })
      .mockResolvedValueOnce({ requestId: "t2", terminal, error: null });
    render(page());
    edit("  echo hello  ");
    await submit("Launch");
    expect(screen.getByRole("alert").textContent).toBe("No available terminals");
    expect(client.sendTerminalInput).not.toHaveBeenCalled();
    expect(env.navigate).not.toHaveBeenCalled();
    await submit("Launch");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(client.createWorkspace).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        source: { kind: "managed_directory" },
        firstAgentContext: { prompt: "echo hello", attachments: [] },
        agent: undefined,
      }),
    );
    expect(client.createTerminal).toHaveBeenCalledTimes(2);
    expect(client.sendTerminalInput).toHaveBeenCalledExactlyOnceWith("term-1", {
      type: "input",
      data: "echo hello\r",
    });
    expect(
      queryClient.getQueryData(
        buildTerminalsQueryKey(serverId, workspace.workspaceDirectory, workspace.id),
      ),
    ).toEqual({
      cwd: workspace.workspaceDirectory,
      requestId: "terminal-create-term-1",
      terminals: [{ id: "term-1", name: "Shell" }],
    });
    expect(env.navigate).toHaveBeenCalledExactlyOnceWith({
      serverId,
      workspaceId: "ws-1",
      target: { kind: "terminal", terminalId: "term-1" },
    });
  });
  it("closes the session chooser without importing and retries listing and import into a new workspace", async () => {
    client.fetchRecentProviderSessions
      .mockRejectedValueOnce(new Error("Provider offline"))
      .mockResolvedValue({
        requestId: "list",
        entries: [
          {
            providerId: "codex",
            providerLabel: "Codex",
            providerHandleId: "session-1",
            cwd: agent.cwd,
            title: "Previous chat",
            firstPromptPreview: null,
            lastPromptPreview: "Check routing",
            lastActivityAt: timestamp,
          },
        ],
      });
    client.importAgent
      .mockRejectedValueOnce(new Error("Session busy"))
      .mockResolvedValueOnce(agent);
    client.addProject.mockResolvedValueOnce({
      requestId: "project",
      project: {
        projectId: "api",
        projectDisplayName: "API",
        projectRootPath: agent.cwd,
        projectKind: "git",
      },
      error: null,
      errorCode: null,
    });
    render(page());
    fireEvent.click(screen.getByTestId("new-workspace-import-session"));
    expect(screen.getByRole("dialog", { name: "Import session" }).textContent).toContain(
      "Sessions on Local",
    );
    expect((await screen.findByTestId("import-session-provider-errors")).textContent).toContain(
      "Could not load Codex sessions",
    );
    expect(screen.getByText("Provider offline").textContent).toBe("Provider offline");
    fireEvent.click(screen.getByTestId("import-session-retry-codex"));
    expect((await screen.findByText("Previous chat")).textContent).toBe("Previous chat");
    expect(screen.queryByTestId("import-session-provider-errors")).toBeNull();
    expect(client.fetchRecentProviderSessions).toHaveBeenCalledTimes(2);
    expect(client.fetchRecentProviderSessions).toHaveBeenLastCalledWith({
      providers: ["codex"],
      limit: 15,
    });
    fireEvent.click(button("Close import"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(client.importAgent).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("new-workspace-import-session"));
    const row = "import-session-session-codex-session-1";
    fireEvent.click(await screen.findByTestId(row));
    expect((await screen.findByText("Could not import selected session.")).textContent).toBe(
      "Could not import selected session.",
    );
    expect(env.navigateToAgent).not.toHaveBeenCalled();
    expect(client.addProject).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId(row));
    await waitFor(() =>
      expect(env.navigateToAgent).toHaveBeenCalledExactlyOnceWith({ serverId, agentId: agent.id }),
    );
    expect(client.importAgent).toHaveBeenCalledTimes(2);
    expect(client.importAgent).toHaveBeenLastCalledWith({
      providerId: "codex",
      providerHandleId: "session-1",
      cwd: agent.cwd,
      newWorkspace: true,
    });
    expect(client.addProject).toHaveBeenCalledExactlyOnceWith(agent.cwd);
    expect(env.acceptProjectSnapshot).toHaveBeenCalledBefore(env.navigateToAgent);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(client.createWorkspace).not.toHaveBeenCalled();
  });
});
